import SwiftUI
import PDFKit

/// Geometry stays in PDF page space, independently of zoom, rotation and interface appearance.
struct PhoneMark: Codable, Identifiable {
    struct Fragment: Codable {
        let page: Int
        let bounds: CGRect
    }
    var id = UUID()
    let fragments: [Fragment]
    let quote: String
    var note: String?
    var page: Int { fragments.first?.page ?? 0 }
}

struct PhoneNotes: Codable {
    var bookmarks = Set<Int>()
    var marks = [PhoneMark]()
}

@MainActor
final class PhoneSession: ObservableObject, Identifiable {
    let id = UUID()
    @Published var document: PhoneDocument
    init(_ document: PhoneDocument) { self.document = document }
}

@MainActor
final class PhoneDocument: ObservableObject, Identifiable {
    let id = UUID()
    let document: PDFDocument
    let view = PDFView()
    private(set) var paper: LocalPaper
    @Published private(set) var notes = PhoneNotes()
    @Published private(set) var page: Int
    @Published var message = ""
    private var rendered: [UUID: [PDFAnnotation]] = [:]
    private var store: URL { paper.folder.appending(path: paper.revision + ".reader.json") }
    var isBookmarked: Bool { notes.bookmarks.contains(page) }
    var title: String { (paper.title as NSString).deletingPathExtension }

    init(_ item: LocalPaper) throws {
        var paper = try LocalPaper.read(item.folder)
        let source = try paper.open()
        guard let pdf = PDFDocument(data: source.bytes), !pdf.isLocked, pdf.pageCount == paper.pages else {
            throw RpcError.runtime("无法读取这份 PDF")
        }
        document = pdf
        page = min(max(paper.page - 1, 0), pdf.pageCount - 1)
        paper.opened = Date()
        self.paper = paper
        if FileManager.default.fileExists(atPath: store.path) {
            notes = try JSONDecoder().decode(PhoneNotes.self, from: Data(contentsOf: store))
            guard notes.bookmarks.allSatisfy({ (0..<pdf.pageCount).contains($0) }),
                  notes.marks.allSatisfy({ !$0.fragments.isEmpty && $0.fragments.allSatisfy {
                      (0..<pdf.pageCount).contains($0.page) && !$0.bounds.isEmpty
                  } }) else { throw RpcError.runtime("本机批注与文稿不匹配") }
        }
        for mark in notes.marks { render(mark) }
        try paper.save()
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.displayBox = .cropBox
        view.backgroundColor = .secondarySystemBackground
        view.document = document
        view.autoScales = true
    }

    @Published var searching = false
    @Published var query = ""
    @Published private(set) var results = [PDFSelection]()
    @Published private(set) var resultIndex = 0
    @Published private(set) var finding = false
    private var needle = ""

    func search() async {
        needle = ""
        if document.isFinding { document.cancelFindString() }
        if !results.isEmpty { view.clearSelection() }
        results = []
        resultIndex = 0
        finding = false
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard searching, !text.isEmpty else { return }
        do {
            try await Task.sleep(for: .milliseconds(230))
            while document.isFinding { try await Task.sleep(for: .milliseconds(40)) }
        } catch { return }
        guard !Task.isCancelled else { return }
        needle = text
        finding = true
        document.beginFindString(text, withOptions: .caseInsensitive)
    }

    func found(_ selection: PDFSelection) {
        guard finding, !needle.isEmpty, searching else { return }
        results.append(selection)
        if results.count == 1 { showResult(0) }
    }

    func endSearch() { finding = false }

    func showResult(_ delta: Int) {
        guard !results.isEmpty else { return }
        resultIndex = (resultIndex + delta + results.count) % results.count
        let result = results[resultIndex]
        jump { view.go(to: result) }
        view.setCurrentSelection(result, animate: false)
    }

    func rememberPage() {
        guard let current = view.currentPage else { return }
        let index = document.index(for: current)
        guard index != page, (0..<document.pageCount).contains(index) else { return }
        page = index
        paper.page = index + 1
        do { try paper.save() } catch { message = "未能保存阅读位置" }
    }

    struct Place: Equatable {
        let page: Int
        let point: CGPoint?
        let scale: CGFloat?
    }
    @Published private(set) var trail = ReadingTrail<Place>()
    private var place: Place {
        let destination = view.currentDestination
        let current = view.currentPage
        let index = current.map { document.index(for: $0) } ?? page
        // A partially visible adjacent page can own the viewport's top left.
        let point = destination?.page === current ? destination?.point : nil
        return Place(page: (0..<document.pageCount).contains(index) ? index : page,
                     point: point, scale: view.autoScales ? nil : view.scaleFactor)
    }

    func jump(_ move: () -> Void) {
        // PDFKit can defer the actual scroll until the following layout pass.
        trail.leave(place)
        move()
    }

    func travel(forward: Bool) {
        let origin = place
        var update = trail
        guard let target = update.travel(from: origin, forward: forward),
              let page = document.page(at: target.page) else { return }
        trail = update
        if let scale = target.scale {
            view.autoScales = false
            view.scaleFactor = min(view.maxScaleFactor, max(view.minScaleFactor, scale))
        } else if !view.autoScales { view.autoScales = true }
        if let point = target.point {
            view.go(to: PDFDestination(page: page, at: point))
        } else { view.go(to: page) }
    }

    func go(_ index: Int, recording: Bool = true) {
        guard (0..<document.pageCount).contains(index), let target = document.page(at: index) else { return }
        if recording && target !== view.currentPage { jump { view.go(to: target) } }
        else { view.go(to: target) }
    }

    lazy var headings = PDFHeading.read(document)

    @discardableResult
    private func commit(_ next: PhoneNotes) -> Bool {
        do {
            try JSONEncoder().encode(next).write(to: store, options: [.atomic, .completeFileProtection])
            notes = next
            return true
        } catch {
            message = "未能保存，请检查本机存储空间后重试"
            return false
        }
    }

    func bookmark(_ index: Int) {
        guard (0..<document.pageCount).contains(index) else { return }
        var next = notes
        if !next.bookmarks.insert(index).inserted { next.bookmarks.remove(index) }
        commit(next)
    }

    func selectedMark() -> PhoneMark? {
        guard let selection = view.currentSelection,
              let text = selection.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        var parts = [PhoneMark.Fragment]()
        for line in selection.selectionsByLine() {
            for target in line.pages {
                let rect = line.bounds(for: target).intersection(target.bounds(for: .cropBox))
                if !rect.isEmpty { parts.append(.init(page: document.index(for: target), bounds: rect)) }
            }
        }
        return parts.isEmpty ? nil : PhoneMark(fragments: parts, quote: text)
    }

    func draft() -> PhoneMark {
        var note = selectedMark() ?? PhoneMark(fragments: [], quote: "")
        if let target = document.page(at: note.fragments.first?.page ?? page) {
            let bounds = target.bounds(for: .cropBox)
            let y = note.fragments.first?.bounds.maxY ?? (bounds.maxY - 14)
            let icon = CGRect(x: max(bounds.minX, bounds.maxX - 30), y: max(bounds.minY, min(bounds.maxY, y) - 20),
                              width: 18, height: 18)
            note = PhoneMark(fragments: [.init(page: document.index(for: target), bounds: icon)], quote: note.quote)
        }
        note.note = ""
        return note
    }

    @discardableResult
    func save(_ mark: PhoneMark) -> Bool {
        guard !mark.fragments.isEmpty else { return false }
        var next = notes
        if let i = next.marks.firstIndex(where: { $0.id == mark.id }) { next.marks[i] = mark }
        else { next.marks.append(mark) }
        guard commit(next) else { return false }
        unrender(mark)
        render(mark)
        view.clearSelection()
        return true
    }

    func remove(_ mark: PhoneMark) {
        var next = notes
        next.marks.removeAll { $0.id == mark.id }
        if commit(next) { unrender(mark) }
    }

    private func render(_ mark: PhoneMark) {
        for part in mark.fragments {
            guard let target = document.page(at: part.page) else { continue }
            let annotation = PDFAnnotation(bounds: part.bounds, forType: mark.note == nil ? .highlight : .text,
                                           withProperties: nil)
            annotation.color = mark.note == nil ? UIColor.systemYellow.withAlphaComponent(0.5) : .systemBlue
            annotation.contents = mark.note ?? mark.quote
            if mark.note != nil { annotation.iconType = .comment }
            target.addAnnotation(annotation)
            rendered[mark.id, default: []].append(annotation)
        }
    }

    private func unrender(_ mark: PhoneMark) {
        for annotation in rendered.removeValue(forKey: mark.id) ?? [] {
            annotation.page?.removeAnnotation(annotation)
        }
    }

    func export() throws -> URL {
        let dir = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appending(path: "TeXline.pdf")
        if notes.marks.isEmpty { try FileManager.default.copyItem(at: paper.original, to: url) }
        else {
            guard let bytes = document.dataRepresentation() else { throw RpcError.runtime("无法导出批注") }
            try bytes.write(to: url, options: [.atomic, .completeFileProtection])
        }
        return url
    }
}
