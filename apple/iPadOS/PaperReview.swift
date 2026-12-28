import CryptoKit
import PDFKit
import PencilKit
import SwiftUI

func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

struct ReviewFile: Identifiable {
    let id = UUID()
    let path: String
    let bytes: Data
    let revision: String
    let local: LocalPaper?
    let workspace: UUID?
    let folder: URL
    let page: Int
    let onReturn: (Int) -> Void

    init(path: String, bytes: Data, page: Int, workspace: UUID?, host: String, local: LocalPaper? = nil,
         onReturn: @escaping (Int) -> Void) {
        self.path = path
        self.bytes = bytes
        self.revision = digest(bytes)
        self.workspace = workspace
        self.local = local
        self.folder = local?.folder ?? URL.applicationSupportDirectory.appending(path: "PaperReviews", directoryHint: .isDirectory)
            .appending(path: digest(Data((host + "\n" + path).utf8)), directoryHint: .isDirectory)
        self.page = page
        self.onReturn = onReturn
    }
}

enum InkTool: String, CaseIterable {
    case pen = "笔", marker = "荧光笔", eraser = "橡皮擦"
    var icon: String {
        switch self {
        case .pen: "pencil.tip"
        case .marker: "highlighter"
        case .eraser: "eraser"
        }
    }
    var tool: PKTool {
        switch self {
        case .pen: PKInkingTool(.pen, color: UIColor(red: 0.83, green: 0.13, blue: 0.17, alpha: 1), width: 1.8)
        case .marker: PKInkingTool(.marker, color: .systemYellow, width: 14)
        case .eraser: PKEraserTool(.vector)
        }
    }
}

// Keep ink undo separate from the WebKit editor and from other pages.
private final class ReviewCanvas: PKCanvasView {
    let pageUndo = UndoManager()
    override var undoManager: UndoManager? { pageUndo }
}

@MainActor
final class PaperReview: ObservableObject, Identifiable {
    let id = UUID()
    let file: ReviewFile
    let document: PDFDocument
    let canvas: PKCanvasView = ReviewCanvas()
    var startWithInk = false
    @Published var local: LocalPaper?
    @Published var index: Int
    @Published var tool: InkTool = .pen
    @Published var finger = false
    @Published var notice = ""
    @Published var sending = false
    @Published var changed = false
    @Published var hasInk = false
    @Published var older: [URL] = []
    @Published private(set) var trail = ReadingTrail<Int>()
    private var drawings: [Int: Data] = [:]
    var inkPages: [Int] {
        var result = drawings.keys.filter { $0 != index }
        if !canvas.drawing.strokes.isEmpty { result.append(index) }
        return result.sorted()
    }
    private var needsRetry = false
    private var saveTask: Task<Void, Never>?
    private var revisionDir: URL { file.folder.appending(path: file.revision, directoryHint: .isDirectory) }
    var inkURL: URL { revisionDir.appending(path: "ink.plist") }
    private(set) var previousTool: InkTool = .pen

    init(file: ReviewFile) throws {
        guard let doc = PDFDocument(data: file.bytes), !doc.isLocked, doc.pageCount > 0 else {
            throw RpcError.runtime("PDF 无法读取")
        }
        self.local = file.local
        self.file = file
        self.document = doc
        index = max(0, min(file.page - 1, doc.pageCount - 1))
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.isScrollEnabled = false
        canvas.overrideUserInterfaceStyle = .light
        if FileManager.default.fileExists(atPath: inkURL.path) {
            drawings = try PropertyListDecoder().decode([Int: Data].self, from: Data(contentsOf: inkURL))
            for (page, raw) in drawings {
                guard (0..<doc.pageCount).contains(page) else { throw RpcError.runtime("批注页码无效") }
                _ = try PKDrawing(data: raw)
            }
            hasInk = !drawings.isEmpty
        }
        if local == nil { refreshHistory() }
        loadPage()
    }

    private func refreshHistory() {
        let urls = (try? FileManager.default.contentsOfDirectory(at: file.folder, includingPropertiesForKeys: nil)) ?? []
        older = urls.filter {
            $0.lastPathComponent != file.revision && FileManager.default.fileExists(atPath: $0.appending(path: "ink.plist").path)
        }.sorted { Self.date($0) > Self.date($1) }
    }

    static func date(_ dir: URL) -> Date {
        guard let text = try? String(contentsOf: dir.appending(path: "updated"), encoding: .utf8),
              let timestamp = Double(text) else { return .distantPast }
        return Date(timeIntervalSince1970: timestamp)
    }

    func choose(_ newTool: InkTool) {
        if tool != newTool { previousTool = tool; tool = newTool }
    }

    func pencil(_ action: UIPencilPreferredAction) {
        if action == .ignore { return }
        if #available(iOS 17.5, *), action == .runSystemShortcut { return }
        if action == .switchEraser { choose(tool == .eraser ? previousTool : .eraser) }
        else if action == .switchPrevious { choose(tool == previousTool ? .marker : previousTool) }
        else { choose(tool == .marker ? .pen : .marker) }
    }

    func jump(to page: Int) {
        let origin = index
        seek(page)
        if origin != index { trail.leave(origin) }
    }

    func travel(forward: Bool) {
        var update = trail
        guard let target = update.travel(from: index, forward: forward) else { return }
        seek(target)
        if index == target { trail = update }
    }

    func turn(_ delta: Int) {
        seek(index + delta)
    }

    func seek(_ page: Int) {
        guard page != index, document.pageCount > page, page >= 0, flush() else { return }
        index = page
        loadPage()
        flush()
    }

    private func loadPage() {
        canvas.drawing = drawings[index].flatMap { try? PKDrawing(data: $0) } ?? PKDrawing()
        canvas.undoManager?.removeAllActions()
    }

    func markChanged() {
        changed = true
        hasInk = !canvas.drawing.strokes.isEmpty || drawings.keys.contains { $0 != index }
        notice = ""
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
            _ = self?.flush()
        }
    }

    @discardableResult
    func flush() -> Bool {
        saveTask?.cancel()
        let raw = canvas.drawing.strokes.isEmpty ? nil : canvas.drawing.dataRepresentation()
        let modified = drawings[index] != raw
        if modified { needsRetry = true; changed = true; drawings[index] = raw }
        hasInk = !drawings.isEmpty
        do {
            if var item = local, item.page != index + 1 || needsRetry {
                item.page = index + 1
                if needsRetry {
                    item.receipt = nil
                    item.delivered = nil
                    item.destination = nil
                    item.clearPacket()
                }
                try item.save()
                local = item
            }
            guard changed else { return true }
            if !modified && !needsRetry { changed = false; return true }
            needsRetry = true
            let fm = FileManager.default
            if drawings.isEmpty {
                if fm.fileExists(atPath: revisionDir.path) { try fm.removeItem(at: revisionDir) }
            } else {
                try fm.createDirectory(at: revisionDir, withIntermediateDirectories: true)
                let original = revisionDir.appending(path: "source.pdf")
                if local == nil && !fm.fileExists(atPath: original.path) {
                    try file.bytes.write(to: original, options: [.atomic, .completeFileProtection])
                }
                let stamp = Data(String(Date().timeIntervalSince1970).utf8)
                try stamp.write(to: revisionDir.appending(path: "updated"), options: [.atomic, .completeFileProtection])
                try PropertyListEncoder().encode(drawings).write(to: inkURL, options: [.atomic, .completeFileProtection])
            }
            needsRetry = false
            changed = false
            return true
        } catch {
            notice = "本机保存失败，请先共享导出"
            return false
        }
    }

    func removeHistory(_ dir: URL) {
        guard older.contains(dir) else { return }
        do { try FileManager.default.removeItem(at: dir); refreshHistory() }
        catch { notice = "未能删除旧稿" }
    }

    // Map PencilKit's top-left, rotated crop rectangle back into unrotated PDF user space.
    // A separate PDFKit document preserves searchable text, links and underlying fonts.
    func export(history: URL? = nil) throws -> Data {
        let source: Data
        let sheets: [Int: Data]
        if let history {
            guard older.contains(history) else { throw RpcError.runtime("找不到旧稿") }
            source = try Data(contentsOf: history.appending(path: "source.pdf"))
            guard digest(source) == history.lastPathComponent else { throw RpcError.runtime("旧稿版本不一致") }
            sheets = try PropertyListDecoder().decode([Int: Data].self, from: Data(contentsOf: history.appending(path: "ink.plist")))
        } else {
            flush()
            source = file.bytes
            sheets = drawings
        }
        guard !sheets.isEmpty, let pdf = PDFDocument(data: source), pdf.allowsCommenting else {
            throw RpcError.runtime("没有可导出的批注或文档禁止批注")
        }
        for (number, raw) in sheets {
            guard let page = pdf.page(at: number), let ref = page.pageRef else { throw RpcError.runtime("无法读取批注页") }
            let rect = Self.rect(page)
            let inverse = ref.getDrawingTransform(.cropBox, rect: rect, rotate: 0, preserveAspectRatio: true).inverted()
            let box = page.bounds(for: .cropBox)
            for stroke in try PKDrawing(data: raw).strokes {
                let line = UIBezierPath()
                for (i, sample) in stroke.path.interpolatedPoints(by: .distance(1)).enumerated() {
                    let point = sample.location.applying(stroke.transform)
                    let p = CGPoint(x: point.x, y: rect.height - point.y).applying(inverse)
                    if i == 0 { line.move(to: p) } else { line.addLine(to: p) }
                }
                guard !line.isEmpty else { continue }
                if line.bounds.size == .zero { line.addLine(to: CGPoint(x: line.currentPoint.x + 0.1, y: line.currentPoint.y)) }
                let marker = stroke.ink.inkType == .marker
                let width: CGFloat = marker ? 12 : 1.45
                let bounds = line.bounds.insetBy(dx: -width, dy: -width).intersection(box)
                guard !bounds.isEmpty else { continue }
                line.apply(CGAffineTransform(translationX: -bounds.minX, y: -bounds.minY))
                let note = PDFAnnotation(bounds: bounds, forType: .ink, withProperties: nil)
                note.color = stroke.ink.color.withAlphaComponent(marker ? 0.32 : 1)
                let border = PDFBorder()
                border.lineWidth = width
                note.border = border
                note.add(line)
                page.addAnnotation(note)
            }
        }
        guard let result = pdf.dataRepresentation() else { throw RpcError.runtime("PDF 导出失败") }
        return result
    }

    static func rect(_ page: PDFPage) -> CGRect {
        let size = page.bounds(for: .cropBox).size
        return CGRect(origin: .zero, size: page.rotation % 180 == 0 ? size : CGSize(width: size.height, height: size.width))
    }

    func send(_ transport: RemoteRpcTransport) async {
        guard !sending, let workspace = file.workspace else { return }
        sending = true
        defer { sending = false }
        do {
            let name = try await transport.sendReview(path: file.path, revision: file.revision, data: export(), workspace: workspace)
            notice = "已发送 " + name
        } catch { notice = error.localizedDescription }
    }
}

// A copy belongs to exactly one destination revision and page. Never modify
// the previous PDF, its drawing, or other pages in order to import one page.
struct InkSource {
    let history: URL?
    let local: LocalPaper?
    init(history: URL) { self.history = history; local = nil }
    init(local: LocalPaper) { self.local = local; history = nil }
}

@MainActor
struct InkCopy: Identifiable {
    let id = UUID()
    let reviewID: UUID
    let destination: Int
    let source: InkSource
    let original: PDFDocument
    let notes: [Int: Data]
    let pages: [Int]

    func compatible(_ index: Int, with target: PDFPage) -> Bool {
        guard let old = original.page(at: index), old.rotation == target.rotation,
              old.bounds(for: .cropBox) == target.bounds(for: .cropBox),
              old.bounds(for: .mediaBox) == target.bounds(for: .mediaBox) else { return false }
        let size = PaperReview.rect(target).size
        return size.width > 0 && size.height > 0 && size.width.isFinite && size.height.isFinite
    }
}

extension PaperReview {
    private func copyData(_ source: InkSource) throws -> (Data, [Int: Data]) {
        let invalid = RpcError.runtime(String(localized: "ink.unavailable"))
        guard !sending, document.allowsCommenting, canvas.drawing.strokes.isEmpty,
              drawings[index] == nil, !needsRetry else { throw invalid }
        let bytes: Data
        let plist: URL
        if let dir = source.history {
            guard local == nil, older.contains(dir) else { throw invalid }
            bytes = try Data(contentsOf: dir.appending(path: "source.pdf"), options: .mappedIfSafe)
            guard digest(bytes) == dir.lastPathComponent else { throw invalid }
            plist = dir.appending(path: "ink.plist")
        } else if let paper = source.local, let local {
            let saved = try LocalPaper.read(paper.folder)
            guard saved.id != local.id, saved.revision == paper.revision,
                  saved.revision != local.revision, saved.origin == local.origin,
                  saved.originalPath == local.originalPath, saved.title == local.title else { throw invalid }
            bytes = try saved.open().bytes
            plist = saved.ink
        } else { throw invalid }
        let notes = try PropertyListDecoder().decode([Int: Data].self, from: Data(contentsOf: plist))
        return (bytes, notes)
    }

    func planInkCopy(_ source: InkSource) throws -> InkCopy {
        let (bytes, notes) = try copyData(source)
        let pages = notes.keys.sorted()
        guard !pages.isEmpty, let pdf = PDFDocument(data: bytes), !pdf.isLocked,
              pages.allSatisfy({ (0..<pdf.pageCount).contains($0) }) else {
            throw RpcError.runtime(String(localized: "ink.unavailable"))
        }
        return InkCopy(reviewID: id, destination: index, source: source, original: pdf,
                       notes: notes, pages: pages)
    }

    func acceptInkCopy(_ plan: InkCopy, from page: Int) throws {
        let invalid = RpcError.runtime(String(localized: "ink.unavailable"))
        guard plan.reviewID == id, plan.destination == index, let target = document.page(at: index),
              let raw = plan.notes[page], plan.compatible(page, with: target) else { throw invalid }
        // Re-check after confirmation. A second scene can modify the file
        // while the comparison sheet is open.
        guard try copyData(plan.source).1[page] == raw else { throw invalid }
        if let local {
            let current = try LocalPaper.read(local.folder)
            guard current.revision == file.revision, try current.open().revision == file.revision else { throw invalid }
        }
        if FileManager.default.fileExists(atPath: inkURL.path) {
            guard try PropertyListDecoder().decode([Int: Data].self, from: Data(contentsOf: inkURL)) == drawings else { throw invalid }
        } else if !drawings.isEmpty { throw invalid }
        let drawing = try PKDrawing(data: raw)
        guard !drawing.strokes.isEmpty else { throw invalid }
        replaceInk(drawing)
    }

    private func replaceInk(_ drawing: PKDrawing) {
        let previous = canvas.drawing.dataRepresentation()
        let page = index
        canvas.drawing = drawing
        canvas.undoManager?.registerUndo(withTarget: self) { review in
            MainActor.assumeIsolated {
                if review.index == page, let restored = try? PKDrawing(data: previous) { review.replaceInk(restored) }
            }
        }
        markChanged()
        flush()
    }
}
