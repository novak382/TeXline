import AppKit
import Quartz

/// Only the visible label and stable buffer identity cross the bridge. A menu item
/// must never select a different document when another tab closes or moves.
struct WorkspaceTab: Equatable {
    let id: String
    let title: String
    let active: Bool
    let dirty: Bool

    init?(_ value: JSONValue) {
        guard let fields = value.objectValue else { return nil }
        let key = fields.string("id")
        let name = String(fields.string("title").prefix(240))
            .components(separatedBy:.controlCharacters).joined(separator:" ")
        guard !key.isEmpty, key.utf8.count <= 256, !name.isEmpty else { return nil }
        id = key
        title = name
        active = fields.bool("active")
        dirty = fields.bool("dirty")
    }
}

/// Work in AppKit points, including screens whose origin is below or left of the main display.
enum WorkspaceFrames {
    static func fit(_ frame: NSRect, in visible: NSRect, minimum: NSSize) -> NSRect {
        let width = min(visible.width, max(minimum.width, frame.width))
        let height = min(visible.height, max(minimum.height, frame.height))
        return NSRect(x: min(visible.maxX - width, max(visible.minX, frame.minX)),
                      y: min(visible.maxY - height, max(visible.minY, frame.minY)),
                      width: width, height: height)
    }

    static func columns(in frame: NSRect, count: Int, ratio: CGFloat = 0.52) -> [NSRect]? {
        guard (2...3).contains(count), ratio.isFinite, frame.height >= 460 else { return nil }
        let gap: CGFloat = 8
        let usable = frame.width - CGFloat(count - 1) * gap
        let source = floor(usable * (count == 3 ? 0.36 : ratio))
        let second = count == 3 ? floor(usable * 0.32) : usable - source
        let third = usable - source - second
        guard source >= 450, second >= 400, count == 2 || third >= 380 else { return nil }
        var x = frame.minX
        return [source, second, third].prefix(count).map { width in
            defer { x += width + gap }
            return NSRect(x:x, y:frame.minY, width:width, height:frame.height)
        }
    }
}

/// No extra WebView or temporary export. This is always the saved file, never a buffer snapshot.
@MainActor
final class SavedFilePreview: NSPanel {
    static func file(_ path: String, source: Bool) -> URL? {
        guard path.hasPrefix("/"), !path.utf8.contains(0) else { return nil }
        let url = URL(fileURLWithPath: path).standardizedFileURL
        let allowed = source ? ["tex", "ltx", "bib", "sty", "cls", "txt", "md"] : ["pdf"]
        guard allowed.contains(url.pathExtension.lowercased()),
              let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              info.isRegularFile == true, info.isSymbolicLink == false,
              FileManager.default.isReadableFile(atPath: url.path) else { return nil }
        return url
    }

    static func make(file: URL, relativeTo window: NSWindow, title: String) -> SavedFilePreview? {
        let area = window.screen?.visibleFrame ?? window.frame
        let frame = NSRect(x:window.frame.midX - 330, y:window.frame.midY - 350, width:660, height:700)
        let bounds = WorkspaceFrames.fit(frame, in:area.insetBy(dx:16, dy:30), minimum:.zero)
        guard let view = QLPreviewView(frame: NSRect(origin:.zero, size:bounds.size)) else { return nil }
        let panel = SavedFilePreview(contentRect:bounds, styleMask:[.titled, .closable, .resizable],
                                     backing:.buffered, defer:false)
        panel.title = title + " — " + file.lastPathComponent
        panel.isReleasedWhenClosed = false
        panel.isRestorable = false
        panel.isExcludedFromWindowsMenu = true
        panel.isFloatingPanel = true
        panel.collectionBehavior = [.fullScreenAuxiliary]
        view.shouldCloseWithWindow = true
        panel.contentView = view
        view.previewItem = file as NSURL
        return panel
    }
    override func cancelOperation(_ sender: Any?) { close() }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 49 || event.keyCode == 53 { close() }
        else { super.keyDown(with:event) }
    }
}

/// Localize the AppKit menu in the editor's language, independently of the system locale.
/// Dynamic file names are inserted separately.
@MainActor
enum WorkspaceMenu {
    static func english(_ main: NSMenu) {
        let titles = [
            "关于 TeXline":"About TeXline", "隐私政策":"Privacy Policy", "设置…":"Settings…",
            "隐藏 TeXline":"Hide TeXline", "退出 TeXline":"Quit TeXline", "文件":"File",
            "新建":"New", "打开…":"Open…", "授权项目文件夹…":"Allow Project Folder…",
            "移除项目文件夹授权…":"Forget Project Folders…", "快速打开…":"Quick Open…",
            "当前目录中的文件":"Files in Current Folder", "保存":"Save", "另存为…":"Save As…",
            "关闭标签页或窗口":"Close Tab or Window", "编辑":"Edit", "撤销":"Undo", "重做":"Redo",
            "剪切":"Cut", "拷贝":"Copy", "粘贴":"Paste", "全选":"Select All", "查找…":"Find…",
            "显示上下文菜单":"Show Context Menu", "显示":"View", "界面外观":"Appearance",
            "跟随系统":"System", "深色":"Dark", "浅色":"Light", "iOS 联动…":"Connect iOS…",
            "命令面板…":"Command Palette…", "编辑器菜单":"Editor Menu", "选择章节":"Select Section",
            "切换侧栏":"Toggle Sidebar", "切换专注模式":"Toggle Focus Mode",
            "上一个标签页":"Previous Tab", "下一个标签页":"Next Tab", "排版":"Typeset",
            "编译或停止":"Compile or Stop", "选择编译引擎…":"Select Engine…",
            "快速修复错误":"Quick Fix", "定位到 PDF 或返回源码":"Sync Source and PDF",
            "定位到预览中心对应的源码":"Jump to Source at Preview Center", "切换指向引用":"Toggle Point to Cite",
            "打开或隐藏预览":"Toggle Preview", "在源码与预览间切换":"Switch Source and Preview",
            "灯箱对比":"Compare", "查看菜单":"View Menu", "更多操作":"More Actions",
            "上一页":"Previous Page", "下一页":"Next Page", "返回上次阅读位置":"Back",
            "放大":"Zoom In", "缩小":"Zoom Out", "实际大小":"Actual Size", "切换适合页宽与实际大小":"Toggle Fit Width",
            "最小化":"Minimize", "关闭窗口":"Close Window"
        ]
        func translate(_ menu: NSMenu) {
            if let label = titles[menu.title] { menu.title = label }
            for item in menu.items {
                if let label = titles[item.title] { item.title = label }
                if let sub = item.submenu { translate(sub) }
            }
        }
        translate(main)
    }
}
