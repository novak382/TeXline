import AppKit
import CryptoKit
import Foundation
import PDFKit
import UniformTypeIdentifiers

/// Native macOS filesystem, SHA-256 atomic I/O, zero-polling DispatchSource watchers,
/// cloud-sync folder detection, native NSOpenPanel/NSSavePanel dialogs, and PDF printing.
public final class FileAndWatchService: @unchecked Sendable {
    private let lock = NSLock()
    // All service instances, including the companion's private support directory, share these locks.
    private static let writeLocks = (0..<64).map { _ in NSLock() }
    private var fileWatcher: DirectoryFileWatcher?
    private var paperWatch: PaperWatch?
    private var pdfWatcher: DirectoryFileWatcher?
    private let appSupportDir: URL

    public init(supportDirectory: URL? = nil) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
        self.appSupportDir = supportDirectory ?? base.appendingPathComponent("TeXline", isDirectory: true)
        try? FileManager.default.createDirectory(at: appSupportDir, withIntermediateDirectories: true)
    }

    public var supportDirectory: URL { appSupportDir }

    // MARK: - Hashing & Path Helpers

    public static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    public static func normalizedPath(_ raw: String) -> String {
        URL(fileURLWithPath: raw).standardizedFileURL.path
    }

    public static func isPathInsideRoot(_ candidate: String, root: String) -> Bool {
        let rootUrl = URL(fileURLWithPath: root).resolvingSymlinksInPath().standardizedFileURL
        let candUrl = URL(fileURLWithPath: candidate).resolvingSymlinksInPath().standardizedFileURL
        let rootPrefix = rootUrl.path.hasSuffix("/") ? rootUrl.path : rootUrl.path + "/"
        return candUrl.path == rootUrl.path || candUrl.path.hasPrefix(rootPrefix)
    }

    // MARK: - Core File RPCs

    public func read(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        guard !path.isEmpty else { return .object(["ok": .bool(false), "error": .string("missing path")]) }
        let url = URL(fileURLWithPath: path)
        guard let data = try? Data(contentsOf: url) else {
            return .object(["ok": .bool(false), "error": .string("cannot read file")])
        }
        let hasBom = data.count >= 3 && data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF
        let textData = hasBom ? data.dropFirst(3) : data[...]
        guard let content = String(data: textData, encoding: .utf8) else {
            return .object(["ok": .bool(false), "error": .string("Invalid UTF-8")])
        }
        let pdf = url.deletingPathExtension().appendingPathExtension("pdf")
        let sha = Self.sha256Hex(data)
        let attrs = try? FileManager.default.attributesOfItem(atPath: path)
        let mtimeMs = ((attrs?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0) * 1000.0
        return .object([
            "ok": .bool(true),
            "path": .string(path),
            "content": .string(content),
            "sha256": .string(sha),
            "hasBom": .bool(hasBom),
            "stat": stat(path: path),
            "existingPdf": .string(FileManager.default.fileExists(atPath: pdf.path) ? pdf.path : ""),
            "size": .number(Double(data.count)),
            "mtimeMs": .number(mtimeMs),
        ])
    }

    public func write(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        guard !path.isEmpty, let content = params["content"]?.stringValue else {
            return .object(["ok": .bool(false), "error": .string("missing path or content")])
        }
        let hasBom = params.bool("preserveBom", default: params.bool("hasBom"))
        var payload = Data()
        if hasBom { payload.append(contentsOf: [0xEF, 0xBB, 0xBF]) }
        payload.append(Data(content.utf8))
        return writeBytes(payload, to: URL(fileURLWithPath: path), expectedSha: params.string("expectedSha256"))
    }

    func writeBytes(_ payload: Data, to targetUrl: URL, expectedSha: String) -> JSONValue {
        let fm = FileManager.default
        let path = targetUrl.path
        let exclusive = expectedSha == "__ABSENT__" || (expectedSha.isEmpty && targetUrl.pathExtension.lowercased() == "tex")

        do {
            let dir = targetUrl.deletingLastPathComponent()
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let tmpName = ".texline-tmp-\(UUID().uuidString)"
            let tmpUrl = dir.appendingPathComponent(tmpName)
            defer { try? fm.removeItem(at: tmpUrl) }
            try payload.write(to: tmpUrl, options: .withoutOverwriting)
            let key = dir.resolvingSymlinksInPath().standardizedFileURL
                .appendingPathComponent(targetUrl.lastPathComponent).path.lowercased()
            let writeLock = Self.writeLocks[key.hashValue & (Self.writeLocks.count - 1)]
            writeLock.lock()
            defer { writeLock.unlock() }
            if exclusive {
                // A link creates the destination atomically without replacing a concurrent save.
                if Darwin.link(tmpUrl.path, targetUrl.path) != 0 {
                    if errno == EEXIST {
                        var hash = ""
                        if (try? fm.attributesOfItem(atPath: path)[.type] as? FileAttributeType) == .typeRegular,
                           let current = try? Data(contentsOf: targetUrl, options: .mappedIfSafe) {
                            hash = Self.sha256Hex(current)
                        }
                        return .object(["ok": .bool(false), "conflict": .bool(true), "currentSha256": .string(hash)])
                    }
                    throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
                }
            } else {
                if !expectedSha.isEmpty {
                    let current = try? Data(contentsOf: targetUrl)
                    let hash = current.map(Self.sha256Hex) ?? ""
                    guard hash == expectedSha else {
                        return .object(["ok": .bool(false), "conflict": .bool(true), "currentSha256": .string(hash)])
                    }
                }
                if Darwin.rename(tmpUrl.path, targetUrl.path) != 0 {
                    throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
                }
            }
            let attrs = try? fm.attributesOfItem(atPath: path)
            let mtimeMs = ((attrs?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0) * 1000.0
            return .object([
                "ok": .bool(true),
                "path": .string(path),
                "sha256": .string(Self.sha256Hex(payload)),
                "stat": stat(path: path),
                "size": .number(Double(payload.count)),
                "mtimeMs": .number(mtimeMs),
            ])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func stat(path: String) -> JSONValue {
        guard !path.isEmpty else { return .object(["exists": .bool(false)]) }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir),
              let attrs = try? FileManager.default.attributesOfItem(atPath: path) else {
            return .object(["exists": .bool(false)])
        }
        let mtimeMs = ((attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0) * 1000.0
        let size = (attrs[.size] as? NSNumber)?.doubleValue ?? 0
        return .object([
            "exists": .bool(true),
            "isDir": .bool(isDir.boolValue),
            "mtimeMs": .number(mtimeMs),
            "size": .number(size),
        ])
    }

    public func statMany(params: [String: JSONValue]) -> JSONValue {
        .array(params.stringArray("paths").map { stat(path: $0) })
    }

    public func create(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        let isDir = params.bool("isDir")
        let content = params.string("content")
        guard !path.isEmpty else { return .object(["ok": .bool(false), "error": .string("missing path")]) }
        let fm = FileManager.default
        if fm.fileExists(atPath: path) {
            return .object(["ok": .bool(false), "error": .string("already exists")])
        }
        do {
            if isDir {
                try fm.createDirectory(atPath: path, withIntermediateDirectories: true)
                return rpcOk(["path": .string(path)])
            }
            return write(params: [
                "path": .string(path),
                "content": .string(content),
                "expectedSha256": .string("__ABSENT__"),
            ])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func copy(params: [String: JSONValue]) -> JSONValue {
        let src = params.string("srcPath", default: params.string("src", default: params.string("from")))
        let dst = params.string("dstPath", default: params.string("dst", default: params.string("to")))
        guard !src.isEmpty, !dst.isEmpty else { return .object(["ok": .bool(false), "error": .string("missing src/dst")]) }
        do {
            let dstUrl = URL(fileURLWithPath: dst)
            try FileManager.default.createDirectory(at: dstUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.copyItem(atPath: src, toPath: dst)
            return rpcOk(["path": .string(dst)])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func delete(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        guard !path.isEmpty else { return .object(["ok": .bool(false), "error": .string("missing path")]) }
        do {
            let url = URL(fileURLWithPath: path)
            var trashed: NSURL?
            try FileManager.default.trashItem(at: url, resultingItemURL: &trashed)
            return rpcOk(["trashed": .bool(true)])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func renameMove(params: [String: JSONValue]) -> JSONValue {
        let from = params.string("from").isEmpty ? params.string("oldPath") : params.string("from")
        let to = params.string("to").isEmpty ? params.string("newPath") : params.string("to")
        guard !from.isEmpty, !to.isEmpty else { return .object(["ok": .bool(false), "error": .string("missing from/to")]) }
        do {
            let dstUrl = URL(fileURLWithPath: to)
            try FileManager.default.createDirectory(at: dstUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.moveItem(atPath: from, toPath: to)
            return rpcOk(["path": .string(to)])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func exportCopy(params: [String: JSONValue]) -> JSONValue {
        let src = params.string("srcPath").isEmpty ? (params.string("src").isEmpty ? params.string("path") : params.string("src")) : params.string("srcPath")
        let dst = params.string("dstPath").isEmpty ? (params.string("dst").isEmpty ? params.string("targetPath") : params.string("dst")) : params.string("dstPath")
        return copy(params: ["src": .string(src), "dst": .string(dst)])
    }

    public func copyAssetToFigures(params: [String: JSONValue]) -> JSONValue {
        let src = params.string("srcFile", default: params.string("srcPath", default: params.string("src")))
        let docDir = params.string("docDir")
        let figuresSubdir = params.string("subdir", default: "figures")
        guard !src.isEmpty, !docDir.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("missing srcPath or docDir")])
        }
        let srcUrl = URL(fileURLWithPath: src)
        let figDir = URL(fileURLWithPath: docDir).appendingPathComponent(figuresSubdir, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: figDir, withIntermediateDirectories: true)
            var dstName = srcUrl.lastPathComponent
            var dstUrl = figDir.appendingPathComponent(dstName)
            var idx = 1
            while FileManager.default.fileExists(atPath: dstUrl.path) && dstUrl.standardizedFileURL != srcUrl.standardizedFileURL {
                let stem = srcUrl.deletingPathExtension().lastPathComponent
                let ext = srcUrl.pathExtension
                dstName = ext.isEmpty ? "\(stem)-\(idx)" : "\(stem)-\(idx).\(ext)"
                dstUrl = figDir.appendingPathComponent(dstName)
                idx += 1
            }
            if dstUrl.standardizedFileURL != srcUrl.standardizedFileURL {
                try FileManager.default.copyItem(at: srcUrl, to: dstUrl)
            }
            let relPath = "\(figuresSubdir)/\(dstName)"
            return rpcOk(["path": .string(dstUrl.path), "relPath": .string(relPath)])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    @MainActor
    public func saveClipboardImage(params: [String: JSONValue]) -> JSONValue {
        let docDir = params.string("docDir")
        let subdir = params.string("subdir", default: "figures")
        guard !docDir.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("missing docDir")])
        }
        let pb = NSPasteboard.general
        guard let image = NSImage(pasteboard: pb),
              let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else {
            return .object(["ok": .bool(false), "error": .string("clipboard has no image")])
        }
        let figDir = URL(fileURLWithPath: docDir).appendingPathComponent(subdir, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: figDir, withIntermediateDirectories: true)
            let formatter = DateFormatter()
            formatter.dateFormat = "yyyyMMdd-HHmmss"
            let fileName = "paste-\(formatter.string(from: Date())).png"
            let dst = figDir.appendingPathComponent(fileName)
            try png.write(to: dst, options: .atomic)
            return rpcOk(["path": .string(dst.path), "relPath": .string("\(subdir)/\(fileName)")])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    // MARK: - Native AppKit Dialogs & Finder Integration

    @MainActor
    public func openDialog(params: [String: JSONValue]) -> JSONValue {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        if let dir = params["defaultDir"]?.stringValue, !dir.isEmpty {
            panel.directoryURL = URL(fileURLWithPath: dir)
        }
        let exts = params.bool("ipad") ? ["tex", "pdf"] : params.stringArray("extensions")
        if !exts.isEmpty {
            panel.allowedContentTypes = exts.compactMap { UTType(filenameExtension: $0.trimmingCharacters(in: CharacterSet(charactersIn: "."))) }
        }
        guard panel.runModal() == .OK, let url = panel.url else {
            return .object(["ok": .bool(false), "cancelled": .bool(true)])
        }
        return rpcOk(["path": .string(url.path)])
    }

    @MainActor
    public func saveDialog(params: [String: JSONValue]) -> JSONValue {
        let panel = NSSavePanel()
        panel.canCreateDirectories = true
        if let name = params["defaultName"]?.stringValue, !name.isEmpty {
            panel.nameFieldStringValue = name
        }
        if let dir = params["defaultDir"]?.stringValue, !dir.isEmpty {
            panel.directoryURL = URL(fileURLWithPath: dir)
        }
        guard panel.runModal() == .OK, let url = panel.url else {
            return .object(["ok": .bool(false), "cancelled": .bool(true)])
        }
        return rpcOk(["path": .string(url.path)])
    }

    @MainActor
    public func pickFolder(params: [String: JSONValue]) -> JSONValue {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        if let dir = params["defaultDir"]?.stringValue, !dir.isEmpty {
            panel.directoryURL = URL(fileURLWithPath: dir)
        }
        guard panel.runModal() == .OK, let url = panel.url else {
            return .object(["ok": .bool(false), "cancelled": .bool(true)])
        }
        return rpcOk(["path": .string(url.path)])
    }

    @MainActor
    public func pickImages(params: [String: JSONValue]) -> JSONValue {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.png, .jpeg, .pdf, .svg, .webP, .tiff]
        if let dir = params["defaultDir"]?.stringValue, !dir.isEmpty {
            panel.directoryURL = URL(fileURLWithPath: dir)
        }
        guard panel.runModal() == .OK else {
            return .object(["ok": .bool(false), "cancelled": .bool(true), "paths": .array([])])
        }
        return rpcOk(["paths": .array(panel.urls.map { .string($0.path) })])
    }

    @MainActor
    public func revealInExplorer(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        guard !path.isEmpty else { return .object(["ok": .bool(false)]) }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
        return rpcOk()
    }

    @MainActor
    public func printPdf(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("pdfPath").isEmpty ? params.string("path") : params.string("pdfPath")
        guard !path.isEmpty, let doc = PDFDocument(url: URL(fileURLWithPath: path)) else {
            return .object(["ok": .bool(false), "error": .string("cannot open pdf for printing")])
        }
        let printInfo = NSPrintInfo.shared
        guard let op = doc.printOperation(for: printInfo, scalingMode: .pageScaleToFit, autoRotate: true) else {
            return .object(["ok": .bool(false), "error": .string("print operation unavailable")])
        }
        op.showsPrintPanel = true
        op.showsProgressPanel = true
        op.run()
        return rpcOk()
    }

    // MARK: - Cloud Sync Folder Detection & Conflict Copies

    public func isDropboxPath(params: [String: JSONValue]) -> JSONValue {
        let rawPath = params.string("path")
        let customDirs = params.stringArray("customDirs")
        let norm = Self.normalizedPath(rawPath)
        let home = NSHomeDirectory()

        let knownRoots: [(String, String)] = [
            ("\(home)/Library/CloudStorage/Dropbox", "Dropbox"),
            ("\(home)/Dropbox", "Dropbox"),
            ("\(home)/Library/Mobile Documents/com~apple~CloudDocs", "iCloud"),
            ("\(home)/OneDrive", "OneDrive"),
            ("\(home)/Google Drive", "Google Drive"),
        ]

        for (root, provider) in knownRoots {
            if norm == root || norm.hasPrefix(root + "/") {
                return .object([
                    "isDropbox": .bool(provider == "Dropbox"),
                    "isSync": .bool(true),
                    "provider": .string(provider),
                    "rootDir": .string(root),
                ])
            }
        }

        let cloudStorage = "\(home)/Library/CloudStorage/"
        if norm.hasPrefix(cloudStorage) {
            let rest = String(norm.dropFirst(cloudStorage.count))
            let firstComp = rest.split(separator: "/").first.map(String.init) ?? "CloudStorage"
            let rootDir = cloudStorage + firstComp
            let lower = firstComp.lowercased()
            let provider = lower.contains("dropbox") ? "Dropbox"
                : lower.contains("onedrive") ? "OneDrive"
                : lower.contains("googledrive") ? "Google Drive"
                : firstComp
            return .object([
                "isDropbox": .bool(provider == "Dropbox"),
                "isSync": .bool(true),
                "provider": .string(provider),
                "rootDir": .string(rootDir),
            ])
        }

        for custom in customDirs where !custom.isEmpty {
            let cNorm = Self.normalizedPath(custom)
            if norm == cNorm || norm.hasPrefix(cNorm + "/") {
                return .object([
                    "isDropbox": .bool(false),
                    "isSync": .bool(true),
                    "provider": .string("Custom Sync"),
                    "rootDir": .string(cNorm),
                ])
            }
        }

        return .object([
            "isDropbox": .bool(false),
            "isSync": .bool(false),
            "provider": .string(""),
            "rootDir": .string(""),
        ])
    }

    public func listConflictCopies(params: [String: JSONValue]) -> JSONValue {
        let docPath = params.string("path")
        guard !docPath.isEmpty else { return rpcOk(["files": .array([])]) }
        let docUrl = URL(fileURLWithPath: docPath)
        let dir = docUrl.deletingLastPathComponent()
        let stem = docUrl.deletingPathExtension().lastPathComponent
        let ext = docUrl.pathExtension.lowercased()

        let entries = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey])) ?? []
        var matches: [JSONValue] = []
        for url in entries {
            if url.standardizedFileURL == docUrl.standardizedFileURL { continue }
            let name = url.lastPathComponent
            let lower = name.lowercased()
            guard url.pathExtension.lowercased() == ext else { continue }
            let isConflict = lower.contains("conflicted copy")
                || lower.contains("conflict")
                || (name.hasPrefix(stem + " (") && name.contains(")"))
                || (name.hasPrefix(stem + "-") && lower.contains("mac"))
            if isConflict {
                let vals = try? url.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
                let mtimeMs = (vals?.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000.0
                matches.append(.object([
                    "name": .string(name),
                    "path": .string(url.path),
                    "mtimeMs": .number(mtimeMs),
                    "size": .number(Double(vals?.fileSize ?? 0)),
                ]))
            }
        }
        return rpcOk(["files": .array(matches)])
    }

    public func archiveConflictCopy(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        guard !path.isEmpty else { return .object(["ok": .bool(false), "error": .string("missing path")]) }
        let srcUrl = URL(fileURLWithPath: path)
        let archiveDir = srcUrl.deletingLastPathComponent().appendingPathComponent(".texline-conflicts", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: archiveDir, withIntermediateDirectories: true)
            let dst = archiveDir.appendingPathComponent(srcUrl.lastPathComponent)
            try FileManager.default.moveItem(at: srcUrl, to: dst)
            return rpcOk(["archivedPath": .string(dst.path)])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    // MARK: - Project & Store RPCs

    public func listProjectFiles(params: [String: JSONValue]) -> JSONValue {
        let root = params.string("docDir", default: params.string("dir", default: params.string("rootDir")))
        let maxDepth = max(1, min(6, params.int("maxDepth", default: 4)))
        guard !root.isEmpty else { return .array([]) }
        let rootUrl = URL(fileURLWithPath: root).standardizedFileURL
        let ignored: Set<String> = [".git", ".texline-cache", ".texline-conflicts", "node_modules", ".DS_Store"]
        var results: [JSONValue] = []

        func walk(_ dir: URL, relPrefix: String, depth: Int) {
            if depth > maxDepth || results.count >= 600 { return }
            guard let items = try? FileManager.default.contentsOfDirectory(
                at: dir,
                includingPropertiesForKeys: [.isDirectoryKey],
                options: [.skipsPackageDescendants]
            ) else { return }
            let sorted = items.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
            for item in sorted {
                let name = item.lastPathComponent
                if ignored.contains(name) || name.hasPrefix("._") { continue }
                let isDir = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                let rel = relPrefix.isEmpty ? name : "\(relPrefix)/\(name)"
                results.append(.object([
                    "name": .string(name),
                    "relPath": .string(rel),
                    "fullPath": .string(item.path),
                    "isDir": .bool(isDir),
                    "depth": .number(Double(depth)),
                ]))
                if isDir && depth < maxDepth {
                    walk(item, relPrefix: rel, depth: depth + 1)
                }
            }
        }

        walk(rootUrl, relPrefix: "", depth: 0)
        return .array(results)
    }

    public func listProjectFigures(params: [String: JSONValue]) -> JSONValue {
        let root = params.string("docDir", default: params.string("dir", default: params.string("rootDir")))
        guard !root.isEmpty else { return rpcOk(["files": .array([])]) }
        let exts: Set<String> = ["png", "jpg", "jpeg", "pdf", "eps", "svg", "webp"]
        let rootUrl = URL(fileURLWithPath: root).standardizedFileURL
        let rootPrefix = rootUrl.path.hasSuffix("/") ? rootUrl.path : rootUrl.path + "/"
        var figures: [JSONValue] = []

        if let enumerator = FileManager.default.enumerator(at: rootUrl, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles]) {
            for case let url as URL in enumerator {
                if figures.count >= 300 { break }
                let rel = url.path.hasPrefix(rootPrefix) ? String(url.path.dropFirst(rootPrefix.count)) : url.lastPathComponent
                if rel.contains(".texline-cache/") || rel.contains(".git/") { continue }
                let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                if !isDir && exts.contains(url.pathExtension.lowercased()) {
                    figures.append(.string(rel))
                }
            }
        }
        return rpcOk(["files": .array(figures)])
    }

    public func readLocalSnippets(params: [String: JSONValue]) -> JSONValue {
        let root = params.string("docDir", default: params.string("dir", default: params.string("rootDir")))
        let missing = rpcOk(["exists": .bool(false), "content": .string("")])
        guard !root.isEmpty else { return missing }
        let url = URL(fileURLWithPath: root).appendingPathComponent(".texline-snippets.json")
        guard let attrs = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]) else { return missing }
        guard attrs.isRegularFile == true, attrs.isSymbolicLink == false, (attrs.fileSize ?? Int.max) <= 512 * 1024,
              let text = try? String(contentsOf: url, encoding: .utf8) else {
            return .object(["ok": .bool(false), "exists": .bool(true)])
        }
        return rpcOk(["exists": .bool(true), "content": .string(text)])
    }

    private func storeFileUrl(_ params: [String: JSONValue]) -> URL? {
        let key = params.string("key")
        let rel = params.string("relPath", default: key.isEmpty ? "" : "\(key).json")
        let dir = appSupportDir.appendingPathComponent("store", isDirectory: true)
        let url = dir.appendingPathComponent(rel)
        guard rel.hasSuffix(".json"), !rel.hasPrefix("/"), !rel.split(separator: "/").contains(".."),
              Self.isPathInsideRoot(url.path, root: dir.path) else { return nil }
        return url
    }

    public func storeReadJson(params: [String: JSONValue]) -> JSONValue {
        guard let url = storeFileUrl(params) else { return .object(["ok": .bool(false), "status": .string("io_error")]) }
        guard FileManager.default.fileExists(atPath: url.path) else {
            return rpcOk(["exists": .bool(false), "status": .string("missing"), "data": .null])
        }
        guard let data = try? Data(contentsOf: url), let parsed = JSONValue.parse(data: data) else {
            return .object(["ok": .bool(false), "exists": .bool(true), "status": .string("parse_error")])
        }
        return rpcOk(["exists": .bool(true), "status": .string("ok"), "sha256": .string(Self.sha256Hex(data)), "data": parsed])
    }

    public func storeWriteJson(params: [String: JSONValue]) -> JSONValue {
        guard let url = storeFileUrl(params) else { return .object(["ok": .bool(false), "error": .string("invalid store path")]) }
        let value = params["data"] ?? params["value"] ?? .object([:])
        return write(params: [
            "path": .string(url.path), "content": .string(value.toJSONString()),
            "expectedSha256": .string(params.string("expectedSha256")),
        ])
    }

    // MARK: - Zero-Polling Watchers

    public func watchFile(path: String, dependencyRoot: String = "", dependencies: [String] = [],
                          onChanged: @escaping @Sendable (String) -> Void) {
        lock.lock()
        paperWatch?.stop()
        paperWatch = path.isEmpty || dependencies.isEmpty ? nil : PaperWatch(root: dependencyRoot,
            paths: dependencies.filter { $0 != path }, notify: onChanged)
        fileWatcher?.stop()
        fileWatcher = path.isEmpty ? nil : DirectoryFileWatcher(targetPath: path, onChanged: onChanged)
        lock.unlock()
    }

    public func watchPdf(path: String, onChanged: @escaping @Sendable (String) -> Void) {
        lock.lock()
        pdfWatcher?.stop()
        pdfWatcher = path.isEmpty ? nil : DirectoryFileWatcher(targetPath: path, onChanged: onChanged)
        lock.unlock()
    }
}

/// Watch the file for in-place writes and its parent for atomic replacements.
final class DirectoryFileWatcher: @unchecked Sendable {
    private let targetPath: String
    private let onChanged: @Sendable (String) -> Void
    private let queue = DispatchQueue(label: "dev.texline.fs-watch")
    private var directorySource: DispatchSourceFileSystemObject?
    private var fileSource: DispatchSourceFileSystemObject?
    private var lastSignature: String
    private var debounceWork: DispatchWorkItem?
    private var stopped = false

    init(targetPath: String, onChanged: @escaping @Sendable (String) -> Void) {
        self.targetPath = targetPath
        self.onChanged = onChanged
        self.lastSignature = Self.signature(for: targetPath)
        let parent = URL(fileURLWithPath: targetPath).deletingLastPathComponent().path
        queue.sync {
            directorySource = watch(parent)
            fileSource = watch(targetPath)
        }
    }

    deinit {
        directorySource?.cancel()
        fileSource?.cancel()
    }

    private func watch(_ path: String) -> DispatchSourceFileSystemObject? {
        let fd = open(path, O_EVTONLY | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        let src = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd,
            eventMask: [.write, .rename, .attrib, .extend, .delete, .revoke],
            queue: queue
        )
        src.setEventHandler { [weak self] in self?.scheduleCheck() }
        src.setCancelHandler { close(fd) }
        src.resume()
        return src
    }

    private func scheduleCheck() {
        guard !stopped else { return }
        debounceWork?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self, !self.stopped else { return }
            let next = Self.signature(for: self.targetPath)
            guard next != self.lastSignature else { return }
            self.lastSignature = next
            self.fileSource?.cancel()
            self.fileSource = self.watch(self.targetPath)
            self.onChanged(self.targetPath)
        }
        debounceWork = item
        queue.asyncAfter(deadline: .now() + .milliseconds(120), execute: item)
    }

    func stop() {
        queue.sync {
            stopped = true
            debounceWork?.cancel()
            directorySource?.cancel()
            fileSource?.cancel()
        }
    }

    fileprivate static func signature(for path: String) -> String {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: path) else { return "" }
        let mtime = (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        let size = (attrs[.size] as? NSNumber)?.int64Value ?? 0
        let inode = (attrs[.systemFileNumber] as? NSNumber)?.uint64Value ?? 0
        return "\(inode)-\(mtime)-\(size)"
    }
}

/// One queue per visible graph. In-place saves signal the file, atomic
/// replacements signal its parent. Siblings share the directory descriptor.
private final class PaperWatch: @unchecked Sendable {
    private let queue = DispatchQueue(label: "dev.texline.paper-watch", qos: .utility)
    private let notify: @Sendable (String) -> Void
    private var signatures: [String: String] = [:]
    private var sources: [String: DispatchSourceFileSystemObject] = [:]
    private var pending = Set<String>()
    private var scheduled = false
    private var stopped = false

    init(root: String, paths: [String], notify: @escaping @Sendable (String) -> Void) {
        self.notify = notify
        queue.async { [weak self] in self?.start(root, paths) }
    }

    private func start(_ root: String, _ paths: [String]) {
        guard root.hasPrefix("/"), root != "/", !root.contains("\0") else { return }
        var folders: [String: Set<String>] = [:]
        for path in Set(paths.prefix(192)) {
            guard path.hasPrefix("/"), !path.contains("\0"),
                  ["tex", "ltx", "latex", "bib"].contains(URL(fileURLWithPath: path).pathExtension.lowercased()),
                  FileAndWatchService.isPathInsideRoot(path, root: root) else { continue }
            signatures[path] = DirectoryFileWatcher.signature(for: path)
            folders[URL(fileURLWithPath: path).deletingLastPathComponent().path, default: []].insert(path)
            watch(path, affected: [path])
        }
        for (parent, children) in folders { watch(parent, affected: children) }
    }

    private func watch(_ path: String, affected: Set<String>) {
        let fd = Darwin.open(path, O_EVTONLY | O_CLOEXEC | O_NOFOLLOW)
        guard fd >= 0 else { return }
        let src = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd,
            eventMask: [.write, .rename, .attrib, .extend, .delete, .revoke], queue: queue)
        src.setCancelHandler { Darwin.close(fd) }
        src.setEventHandler { [weak self] in
            guard let self, !self.stopped else { return }
            self.pending.formUnion(affected)
            if self.scheduled { return }
            self.scheduled = true
            self.queue.asyncAfter(deadline: .now() + .milliseconds(100)) { [weak self] in self?.check() }
        }
        sources[path] = src
        src.resume()
    }

    private func check() {
        guard !stopped else { return }
        scheduled = false
        let paths = pending
        pending.removeAll(keepingCapacity: true)
        for path in paths {
            let next = DirectoryFileWatcher.signature(for: path)
            if signatures[path] == next { continue }
            signatures[path] = next
            sources.removeValue(forKey: path)?.cancel()
            if !next.isEmpty { watch(path, affected: [path]) }
            notify(path)
        }
    }

    func stop() {
        queue.async { [self] in
            stopped = true
            for source in sources.values { source.cancel() }
            sources.removeAll()
        }
    }
    deinit { for source in sources.values { source.cancel() } }
}
