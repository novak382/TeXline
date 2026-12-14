#if TEXLINE_STORE
import AppKit

/// A file picked in Finder does not grant access to adjacent inputs, caches
/// or atomic replacement files. Keep only directories explicitly chosen here.
@MainActor
final class ProjectAccess {
    private let key = "TeXlineProjectBookmarks"
    private var active: [URL] = []
    private var bookmarks: [Data] {
        get { UserDefaults.standard.array(forKey: key) as? [Data] ?? [] }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    init() {
        var entries = bookmarks
        for (index, data) in entries.enumerated() {
            var stale = false
            guard let url = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope, .withoutUI],
                                     relativeTo: nil, bookmarkDataIsStale: &stale),
                  url.startAccessingSecurityScopedResource() else { continue }
            active.append(url)
            if stale, let replacement = try? url.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil) {
                entries[index] = replacement
            }
        }
        bookmarks = entries
    }

    func chooseFolder(near directory: URL? = nil) -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.directoryURL = directory
        panel.prompt = "允许访问"
        panel.message = "选择项目文件夹，用于保存文稿、读取子文件和编译 PDF"
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        if active.contains(url) { return url }
        do {
            let data = try url.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil)
            bookmarks.append(data)
            if url.startAccessingSecurityScopedResource() { active.append(url) }
        } catch { NSAlert(error: error).runModal() }
        return url
    }

    func ensureFolder(for path: String) -> Bool {
        let folder = URL(fileURLWithPath: path).deletingLastPathComponent()
        if FileManager.default.isWritableFile(atPath: folder.path) { return true }
        guard let url = chooseFolder(near: folder) else { return false }
        return FileAndWatchService.isPathInsideRoot(path, root: url.path)
    }

    func clear() {
        let alert = NSAlert()
        alert.messageText = "移除所有项目文件夹授权？"
        alert.informativeText = "请先保存文稿，系统授予的临时权限将在退出后失效"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "移除")
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        for url in active { url.stopAccessingSecurityScopedResource() }
        active.removeAll()
        UserDefaults.standard.removeObject(forKey: key)
    }
}
#endif
