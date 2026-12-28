import SwiftUI
import PDFKit
import PencilKit
import UniformTypeIdentifiers

struct DesktopTarget: Codable, Equatable {
    let host: String
    let port: Int
    let tls: Bool
    let root: String
    @MainActor init?(_ transport: RemoteRpcTransport) {
        guard let root = transport.workspaceRoot else { return nil }
        host = transport.profile.host
        port = transport.profile.port
        tls = transport.profile.useTLS
        self.root = root
    }
    var label: String { "\(host):\(port) · \(root)" }
}

struct LocalPaper: Codable, Identifiable {
    static let base = URL.applicationSupportDirectory.appending(path: "LocalPapers", directoryHint: .isDirectory)
    let id: UUID
    let title: String
    let revision: String
    let pages: Int
    let origin: DesktopTarget?
    let originalPath: String?
    var page: Int
    var opened = Date()
    var receipt: String?
    var delivered: String?
    var destination: DesktopTarget?
    var folder: URL { Self.base.appending(path: id.uuidString, directoryHint: .isDirectory) }
    var original: URL { folder.appending(path: "original.pdf") }
    var ink: URL { folder.appending(path: revision, directoryHint: .isDirectory).appending(path: "ink.plist") }
    var thumbnail: URL { folder.appending(path: "cover.jpg") }
    var record: URL { folder.appending(path: "paper.json") }
    var packet: URL { folder.appending(path: "outgoing.pdf") }
    var packetStamp: URL { folder.appending(path: "outgoing.sha") }
    var hasInk: Bool { FileManager.default.fileExists(atPath: ink.path) }
    var pending: Bool { hasInk && receipt == nil }
    func save() throws {
        try JSONEncoder().encode(self).write(to: record, options: [.atomic, .completeFileProtection])
    }
    static func read(_ dir: URL) throws -> Self {
        let value = try JSONDecoder().decode(Self.self, from: Data(contentsOf: dir.appending(path: "paper.json")))
        guard value.id.uuidString == dir.lastPathComponent, value.revision.count == 64,
              value.revision.allSatisfy(\.isHexDigit) else { throw RpcError.runtime("本机记录无效") }
        return value
    }
    func open() throws -> ReviewFile {
        let bytes = try Data(contentsOf: original, options: .mappedIfSafe)
        let file = ReviewFile(path: title, bytes: bytes, page: page, workspace: nil, host: "", local: self) { _ in }
        guard file.revision == revision else { throw RpcError.runtime("本机 PDF 与批注版本不一致") }
        return file
    }
    func clearPacket() {
        for file in [packet, packetStamp] { try? FileManager.default.removeItem(at: file) }
    }
    // Retry the identical exported bytes, including PDFKit's generated document ID.
    func payload(stamp: String, create: () throws -> Data) throws -> Data {
        if let meta = try? String(contentsOf: packetStamp, encoding: .utf8),
           let bytes = try? Data(contentsOf: packet, options: .mappedIfSafe),
           meta == stamp + digest(bytes) { return bytes }
        let bytes = try create()
        guard bytes.count <= 64 * 1024 * 1024 else { throw RpcError.runtime("超过 64 MiB，请使用共享") }
        try bytes.write(to: packet, options: [.atomic, .completeFileProtection])
        try Data((stamp + digest(bytes)).utf8).write(to: packetStamp, options: [.atomic, .completeFileProtection])
        return bytes
    }
}

@MainActor
final class LocalLibrary: ObservableObject {
    @Published private(set) var papers: [LocalPaper] = []
    @Published var message = ""
    @Published var busy = false
    var pending: [LocalPaper] { papers.filter(\.pending) }

    init() { reload() }
    func reload() {
        guard let dirs = try? FileManager.default.contentsOfDirectory(at: LocalPaper.base, includingPropertiesForKeys: nil) else { return }
        papers = dirs.compactMap { try? LocalPaper.read($0) }.sorted { $0.opened > $1.opened }
    }

    func remove(_ paper: LocalPaper) {
        do { try FileManager.default.removeItem(at: paper.folder); reload() }
        catch { message = "移除失败，请重试" }
    }

    func importURL(_ url: URL) async throws -> PaperReview {
        try open(await importPaper(url))
    }

    func importPaper(_ url: URL) async throws -> LocalPaper {
        guard url.isFileURL, !busy else { throw RpcError.runtime("请先完成当前导入") }
        busy = true
        defer { busy = false }
        let bytes = try await Task.detached(priority: .userInitiated) {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var issue: NSError?
            var result: Result<Data, Error>?
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &issue) { file in
                result = Result { try Data(contentsOf: file) }
            }
            if let issue { throw issue }
            guard let result else { throw RpcError.runtime("无法读取文件") }
            return try result.get()
        }.value
        return try add(bytes, name: url.lastPathComponent)
    }

    func add(_ data: Data, name: String, origin: DesktopTarget? = nil, path: String? = nil,
             page: Int = 1, seedInk: Data? = nil) throws -> LocalPaper {
        let revision = digest(data)
        if let match = papers.first(where: { $0.revision == revision && $0.origin == origin && $0.originalPath == path }) {
            if seedInk == nil || (try? Data(contentsOf: match.ink)) == seedInk { return match }
        }
        guard data.prefix(1024).range(of: Data("%PDF-".utf8)) != nil,
              let doc = PDFDocument(data: data), !doc.isLocked, let first = doc.page(at: 0) else {
            throw RpcError.runtime("无法打开 PDF，请检查文件是否完整或需要密码")
        }
        let item = LocalPaper(id: UUID(), title: name, revision: revision, pages: doc.pageCount, origin: origin,
                              originalPath: path, page: max(1, min(doc.pageCount, page)))
        let fm = FileManager.default
        try fm.createDirectory(at: item.folder, withIntermediateDirectories: true)
        do {
            try data.write(to: item.original, options: [.atomic, .completeFileProtection])
            if let seedInk {
                try fm.createDirectory(at: item.ink.deletingLastPathComponent(), withIntermediateDirectories: true)
                try seedInk.write(to: item.ink, options: [.atomic, .completeFileProtection])
            }
            let cover = first.thumbnail(of: CGSize(width: 210, height: 274), for: .cropBox)
            try cover.jpegData(compressionQuality: 0.85)?.write(to: item.thumbnail, options: [.atomic, .completeFileProtection])
            try item.save()
        } catch {
            try? fm.removeItem(at: item.folder)
            throw error
        }
        reload()
        return item
    }

    func open(_ paper: LocalPaper) throws -> PaperReview {
        var fresh = try LocalPaper.read(paper.folder)
        fresh.opened = Date()
        let model = try PaperReview(file: fresh.open())
        try fresh.save()
        reload()
        return model
    }

    func keep(_ review: PaperReview, transport: RemoteRpcTransport) throws {
        guard let target = DesktopTarget(transport), review.file.workspace == transport.workspaceID,
              review.flush() else { throw RpcError.runtime("暂时无法保存这份文稿") }
        let path = review.file.path
        let name = path.replacingOccurrences(of: "\\", with: "/").split(separator: "/").last.map(String.init) ?? "PDF"
        let seed = review.hasInk ? try Data(contentsOf: review.inkURL) : nil
        _ = try add(review.file.bytes, name: name, origin: target, path: path, page: review.index + 1, seedInk: seed)
    }
}

extension PaperReview {
    func syncCopy(_ transport: RemoteRpcTransport, to approved: DesktopTarget, workspace: UUID) async throws {
        guard !sending, flush(), hasInk, let loaded = local else { throw RpcError.runtime("请先保存批注") }
        var item = try LocalPaper.read(loaded.folder)
        guard item.revision == loaded.revision else { throw RpcError.runtime(String(localized:"ink.unavailable")) }
        guard approved == DesktopTarget(transport), workspace == transport.workspaceID,
              transport.connectionState == .connected else { throw RpcError.runtime("连接已更改，请重新确认电脑") }
        guard item.origin == nil || item.origin == approved else { throw RpcError.runtime("请连接原电脑和项目，或使用共享") }
        let stamp = digest(try Data(contentsOf: item.ink))
        guard stamp == savedStamp else { throw RpcError.runtime(String(localized:"ink.conflict")) }
        if item.receipt == stamp, item.destination == approved { notice = "已同步"; return }
        sending = true
        defer { sending = false }
        let bytes = try item.payload(stamp: stamp) { try export() }
        let name = try await transport.sendReview(path: item.originalPath ?? "", revision: item.revision,
                                                  data: bytes, workspace: workspace, inboxName: item.title)
        guard try digest(Data(contentsOf: item.ink)) == stamp else { throw RpcError.runtime("本机又有新批注，请再次同步") }
        item.receipt = stamp
        item.delivered = name
        item.destination = approved
        item.page = index + 1
        try item.save()
        local = item
        item.clearPacket()
        notice = "已同步至 TeXline Reviews / " + name
    }
}
