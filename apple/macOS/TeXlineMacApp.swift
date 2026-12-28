import AppKit
import SwiftUI
import WebKit

/// Native macOS application entry point preserving TeXline's independent Editor + PDF dual-window
/// architecture, native menu bar, multi-display rescue, and macOS 26 Liquid Glass floating chrome.
#if !TEXLINE_SMOKE
@main
#endif
@MainActor
public struct TeXlineMacMain {
    public static func main() {
        if let code = LocalAgentControl.headless(CommandLine.arguments) { exit(code) }
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = TeXlineMacDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}

@MainActor
public final class TeXlineMacDelegate: NSObject, NSApplicationDelegate {
    private let controller = TeXlineMacController()

    public func applicationDidFinishLaunching(_ notification: Notification) {
        controller.start()
    }

    public func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.isFileURL {
            controller.openExternalFile(path: url.path)
        }
    }

    public func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        controller.requestEditorClose() ? .terminateCancel : .terminateNow
    }

    public func applicationWillTerminate(_ notification: Notification) {
        controller.texService.cancelHistory()
        controller.localAgent.stop()
        controller.ipadSharing.stop()
    }

    public func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@MainActor
private final class MacWebView: WKWebView {
    private var scale: CGFloat = 1
    private func webPoint(_ event: NSEvent) -> CGPoint {
        let point = convert(event.locationInWindow, from: nil)
        return CGPoint(x: point.x, y: isFlipped ? point.y : bounds.height - point.y)
    }
    override func magnify(with event: NSEvent) {
        let point = webPoint(event)
        if event.phase == .began {
            scale = 1
            AppleInteractions.gesture(self, kind: "begin", point: point)
        }
        scale *= 1 + event.magnification
        let kind = event.phase == .cancelled ? "cancel" : event.phase == .ended ? "end" : "change"
        AppleInteractions.gesture(self, kind: kind, point: point, scale: scale)
    }
    override func smartMagnify(with event: NSEvent) {
        AppleInteractions.gesture(self, kind: "fit", point: webPoint(event))
    }
}

@MainActor
final class TeXlineWindowSlot: NSObject, NSWindowDelegate {
    let role: String
    let generation: UInt64
    let window: NSWindow
    let webView: WKWebView
    let bridge: TeXlineWebViewBridge
    var onClosed: ((UInt64) -> Void)?
    var onStateChanged: ((String, Bool, Bool) -> Void)?
    private var sentWindowState: (zoomed:Bool, full:Bool)?

    init(
        role: String,
        generation: UInt64,
        frame: NSRect,
        title: String,
        distDir: URL?,
        nativeGlass: Bool,
        onRpc: @escaping @MainActor (RpcRequest, TeXlineWebViewBridge) async throws -> JSONValue
    ) {
        self.role = role
        self.generation = generation
        self.bridge = TeXlineWebViewBridge(role: role, generation: generation, onRpc: onRpc)
        let cfg = TeXlineWebViewBridge.makeConfiguration(
            platform: "macos",
            nativeGlass: nativeGlass,
            distDirectory: distDir,
            bridge: bridge
        )
        #if TEXLINE_SMOKE
        MacSmoke.prepare(cfg)
        #endif
        let wv = MacWebView(frame: NSRect(origin: .zero, size: frame.size), configuration: cfg)
        wv.autoresizingMask = [.width, .height]
        self.webView = wv
        self.bridge.webView = wv

        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        let win = NSWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: false)
        win.isReleasedWhenClosed = false
        win.tabbingMode = .disallowed // Each role already owns its own editor tabs or viewer.
        win.isRestorable = false
        win.title = title
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.isMovableByWindowBackground = false
        win.contentView = wv
        self.window = win
        super.init()
        win.delegate = self
    }

    func present(focus: Bool) {
        #if !TEXLINE_SMOKE
        if focus && window.isMiniaturized { window.deminiaturize(nil) }
        if focus { window.makeKeyAndOrderFront(nil) }
        else { window.orderFront(nil) }
        #endif
    }

    func loadApp() {
        let query = role == "pdf" ? "?window=pdf" : ""
        if let url = URL(string: "texline-app://app/index.html\(query)") {
            webView.load(URLRequest(url: url))
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard role == "editor", bridge.isReady else { return true }
        bridge.emit(event: "app.beforeClose", data: .object([:]))
        return false
    }

    func windowWillClose(_ notification: Notification) {
        bridge.onChrome = nil
        bridge.releasePaperSurface()
        bridge.menuPresenter.dismiss()
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "texline")
        window.contentView = nil
        onClosed?(generation)
        onClosed = nil
        onStateChanged = nil
    }

    private func publishState(full:Bool) {
        let zoomed = window.isZoomed
        guard sentWindowState?.zoomed != zoomed || sentWindowState?.full != full else { return }
        sentWindowState = (zoomed,full)
        onStateChanged?(role,zoomed,full)
    }

    func windowDidResize(_ notification: Notification) {
        publishState(full:window.styleMask.contains(.fullScreen))
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        publishState(full:true)
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        publishState(full:false)
    }
}

@MainActor
public final class TeXlineMacController: NSObject, NSMenuItemValidation, NSWindowDelegate {
    #if TEXLINE_STORE
    let projectAccess = ProjectAccess()
    @objc private func authorizeProject() { _ = projectAccess.chooseFolder() }
    @objc private func clearProjects() { projectAccess.clear() }
    #endif

    @objc private func showPrivacy() {
        let alert = NSAlert()
        alert.messageText = "隐私政策"
        alert.informativeText = ApplePrivacy.notice
        alert.addButton(withTitle: "完成")
        alert.runModal()
    }

    public let fileService: FileAndWatchService

    public init(fileService: FileAndWatchService = FileAndWatchService()) {
        self.fileService = fileService
        super.init()
        // Finder may deliver openURLs before applicationDidFinishLaunching.
        loadSettingsFromDisk()
    }
    public lazy var texService = TexEngineService(fileService: fileService)
    public lazy var agentService = KeychainAndAgentService(texService: texService, fileService: fileService)
    lazy var ipadSharing = IPadSharing(self)
    lazy var localAgent = LocalAgentControl(self)
    var presentedPDF: String { activePdfPath }
    private lazy var dispatcher = RpcDispatcher(controller: self)

    private(set) var editorSlot: TeXlineWindowSlot?
    private(set) var pdfSlot: TeXlineWindowSlot?
    private var pdfGlassDockHost: NSHostingView<NativePdfLiquidGlassDock>?
    private var pdfDockState = NativePdfLiquidGlassDock.StateModel()

    private var nextGeneration: UInt64 = 1
    private var settings: [String: JSONValue] = [:]
    private var initialFile: String = ""
    private var activePdfPath: String = ""
    private var sourcePath = ""
    private(set) var previewPanel: SavedFilePreview?
    private var priorFrames: [UInt64: (frame:NSRect, minimized:Bool)] = [:]
    private var tabList = [WorkspaceTab]()
    private var tabMenuItem: NSMenuItem?
    private var slots: [TeXlineWindowSlot] { [editorSlot, pdfSlot, mapSlot].compactMap { $0 } }
    private var activePdfTitle: String = "PDF"
    private var pdfAwaitingRender = false
    private var pendingPdfRestore: JSONValue?
    private var pendingForwardSync: JSONValue?
    private var pendingPdfSyncMeta: JSONValue?
    private let bootStart = Date()

    private var settingsUrl: URL {
        fileService.supportDirectory.appendingPathComponent("settings.json")
    }

    private var distDirectory: URL? {
        if let res = Bundle.main.resourceURL?.appendingPathComponent("dist"),
           FileManager.default.fileExists(atPath: res.appendingPathComponent("index.html").path) {
            return res
        }
        return nil
    }

    public func start() {
        // Preserve explicitly enabled palettes when upgrading a pre-system build.
        if UserDefaults.standard.object(forKey: AppleAppearance.key) == nil,
           settings["enabledExtensions"]?.objectValue?["appearanceThemes"] == .bool(true) {
            let id = settings["themePalette"]?.stringValue
            let dark = id.map { TeXlineThemeManifest.chrome(for: $0).isDark }
                ?? settings.bool("darkTheme")
            (dark ? AppleAppearance.dark : .light).select()
        }
        AppleAppearance.current.apply()
        installMainMenu()
        NotificationCenter.default.addObserver(self, selector: #selector(refreshAppearanceMenu),
                                               name: AppleAppearance.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector:#selector(displayChanged(_:)),
            name:NSApplication.didChangeScreenParametersNotification, object:nil)
        if editorSlot == nil { openEditorWindow() }
    }

    // AppKit close/quit uses the same multi-buffer save prompt as the web UI.
    // The approved window.close RPC calls close() directly, bypassing windowShouldClose.
    func requestEditorClose() -> Bool {
        guard let editorSlot, editorSlot.bridge.isReady else { return false }
        editorSlot.present(focus: true)
        editorSlot.bridge.emit(event: "app.beforeClose", data: .object([:]))
        return true
    }

    public func openExternalFile(path: String) {
        if editorSlot == nil {
            initialFile = path
            openEditorWindow()
        } else {
            editorSlot?.bridge.emit(event: "app.openFile", data: .object(["path": .string(path)]))
            editorSlot?.present(focus: true)
        }
    }

    // MARK: - Window Creation & Lifecycle

    private func openEditorWindow() {
        let gen = nextGeneration; nextGeneration += 1
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 80, y: 80, width: 1280, height: 820)
        let frame = NSRect(
            x: screenFrame.minX + 48,
            y: screenFrame.minY + 48,
            width: min(980, screenFrame.width * 0.52),
            height: min(820, screenFrame.height - 96)
        )
        let slot = TeXlineWindowSlot(
            role: "editor",
            generation: gen,
            frame: frame,
            title: "TeXline",
            distDir: distDirectory,
            nativeGlass: false,
            onRpc: { [weak self] req, bridge in
                guard let self else { throw RpcError.runtime("controller released") }
                return try await self.dispatcher.dispatch(req, from: bridge)
            }
        )
        slot.onClosed = { [weak self] closedGen in
            guard let self, self.editorSlot?.generation == closedGen else { return }
            self.previewPanel?.close()
            self.priorFrames.removeAll()
            self.sourcePath = ""
            self.tabList.removeAll()
            self.refreshTabMenu()
            self.localAgent.stop()
            self.ipadSharing.stop()
            self.texService.cancelHistory()
            self.fileService.watchFile(path: "") { _ in }
            self.mapSlot?.window.close()
            self.editorSlot = nil
            self.pdfSlot?.window.close()
        }
        slot.onStateChanged = { [weak self] _, zoomed, full in
            self?.editorSlot?.bridge.emit(event: "window.state", data: .object([
                "maximized": .bool(zoomed),
                "fullscreen": .bool(full),
            ]))
        }
        slot.bridge.onChrome = { [weak slot, weak self] state in
            guard let self, let slot, self.editorSlot === slot else { return }
            if let metadata = state["tabs"]?.arrayValue {
                let next = metadata.compactMap(WorkspaceTab.init)
                if next != self.tabList {
                    self.tabList = next
                    self.refreshTabMenu()
                }
                let edited = state.bool("edited")
                if edited != slot.window.isDocumentEdited { slot.window.isDocumentEdited = edited }
            }
            for button: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
                slot.window.standardWindowButton(button)?.isHidden = state.bool("focus")
            }
        }
        editorSlot = slot
        configureFrame(slot)
        slot.loadApp()
        slot.present(focus: true)
        #if !TEXLINE_SMOKE
        NSApp.activate()
        #endif
    }

    public func openPdfWindow(params: [String: JSONValue]) -> JSONValue {
        let pdfPath = params.string("pdfPath").isEmpty ? params.string("path") : params.string("pdfPath")
        let title = params.string("title", default: pdfPath.isEmpty ? "PDF" : URL(fileURLWithPath: pdfPath).lastPathComponent)
        let focus = params.bool("focus", default: false)
        // A forward SyncTeX jump focuses the current document. Reloading here would
        // replace the page nodes just after the highlight was attached to them.
        let previousPath = activePdfPath
        if pdfPath != previousPath && !pdfPath.isEmpty { previewPanel?.close() }
        let focusOnly = focus && previousPath == pdfPath
        if !pdfPath.isEmpty { activePdfPath = pdfPath }
        activePdfTitle = title
        if let existing = pdfSlot {
            existing.window.title = title
            if !existing.bridge.isReady {
                pendingPdfSyncMeta = params["syncMeta"]
            } else if focusOnly {
                if let meta = params["syncMeta"] { existing.bridge.emit(event: "pdf.syncMeta", data: meta) }
            } else if !pdfPath.isEmpty {
                pdfDockState.hasPreviousBuild = pdfDockState.totalPages > 0 && pdfPath == previousPath
                pdfDockState.isStale = false
                refreshPdfDock()
                pdfAwaitingRender = true
                pendingForwardSync = nil
                var loadPayload: [String: JSONValue] = ["pdfPath": .string(pdfPath), "title": .string(title)]
                if let meta = params["syncMeta"] { loadPayload["syncMeta"] = meta }
                existing.bridge.emit(event: "pdf.load", data: .object(loadPayload))
            }
            existing.present(focus: focus)
            return rpcOk(["reused": .bool(true)])
        }

        let gen = nextGeneration; nextGeneration += 1
        let screenFrame = editorSlot?.window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 80, y: 80, width: 1280, height: 820)
        let editorRight = editorSlot?.window.frame.maxX ?? (screenFrame.minX + screenFrame.width * 0.5)
        let w = max(460, min(screenFrame.width * 0.46, screenFrame.maxX - editorRight - 16))
        let frame = NSRect(
            x: min(editorRight + 12, screenFrame.maxX - w),
            y: editorSlot?.window.frame.minY ?? (screenFrame.minY + 48),
            width: w,
            height: editorSlot?.window.frame.height ?? min(820, screenFrame.height - 96)
        )

        pendingPdfSyncMeta = params["syncMeta"]
        pdfAwaitingRender = true
        pdfDockState = .init()
        let supportsGlass = AnyView.supportsNativeAppleLiquidGlass
        let slot = TeXlineWindowSlot(
            role: "pdf",
            generation: gen,
            frame: frame,
            title: title,
            distDir: distDirectory,
            nativeGlass: supportsGlass,
            onRpc: { [weak self] req, bridge in
                guard let self else { throw RpcError.runtime("controller released") }
                return try await self.dispatcher.dispatch(req, from: bridge)
            }
        )
        slot.onClosed = { [weak self] closedGen in
            guard let self, self.pdfSlot?.generation == closedGen else { return }
            self.previewPanel?.close()
            self.priorFrames.removeValue(forKey:closedGen)
            self.ipadSharing.pdfClosed()
            self.pdfSlot = nil
            self.pdfGlassDockHost?.removeFromSuperview()
            self.pdfGlassDockHost = nil
            self.pendingPdfRestore = nil
            self.pendingPdfSyncMeta = nil
            self.pendingForwardSync = nil
            self.pdfAwaitingRender = false
        }
        slot.onStateChanged = { [weak self] _, zoomed, full in
            self?.pdfSlot?.bridge.emit(event: "window.state", data: .object([
                "maximized": .bool(zoomed),
                "fullscreen": .bool(full),
            ]))
        }
        slot.bridge.onChrome = { [weak self] state in
            guard let self, self.pdfSlot?.generation == gen else { return }
            self.pdfDockState.citeArmed = state.bool("cite")
            self.pdfDockState.diffActive = state.bool("diff")
            self.refreshPdfDock()
        }
        pdfSlot = slot
        configureFrame(slot)
        if supportsGlass {
            attachNativePdfLiquidGlassDock(to: slot)
        }
        slot.loadApp()
        slot.present(focus: focus)
        return rpcOk(["reused": .bool(false)])
    }

    private func attachNativePdfLiquidGlassDock(to slot: TeXlineWindowSlot) {
        let dock = makePdfDockView()
        let host = NSHostingView(rootView: dock)
        host.translatesAutoresizingMaskIntoConstraints = false
        slot.webView.addSubview(host)
        NSLayoutConstraint.activate([
            host.centerXAnchor.constraint(equalTo: slot.webView.centerXAnchor),
            host.bottomAnchor.constraint(equalTo: slot.webView.bottomAnchor, constant: -16),
        ])
        pdfGlassDockHost = host
    }

    private func refreshPdfDock() {
        guard let host = pdfGlassDockHost, host.rootView.state != pdfDockState else { return }
        host.rootView = makePdfDockView()
    }

    private func makePdfDockView() -> NativePdfLiquidGlassDock {
        NativePdfLiquidGlassDock(
            state: pdfDockState,
            onPrevPage: { [weak self] in self?.pdfSlot?.bridge.emit(event: "pdf.dockAction", data: .object(["action": .string("prevPage")])) },
            onNextPage: { [weak self] in self?.pdfSlot?.bridge.emit(event: "pdf.dockAction", data: .object(["action": .string("nextPage")])) },
            onZoomOut: { [weak self] in self?.pdfSlot?.bridge.emit(event: "pdf.dockAction", data: .object(["action": .string("zoomOut")])) },
            onZoomIn: { [weak self] in self?.pdfSlot?.bridge.emit(event: "pdf.dockAction", data: .object(["action": .string("zoomIn")])) },
            onToggleFit: { [weak self] in
                self?.pdfSlot?.webView.evaluateJavaScript("document.getElementById('pdf-zoom-label')?.click()", completionHandler: nil)
            },
            onGoToPage: { [weak self] page in
                let script = """
                (()=>{const input=document.getElementById('pdf-page-input');
                if(input){input.value='\(page)';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))}})()
                """
                self?.pdfSlot?.webView.evaluateJavaScript(script, completionHandler: nil)
            },
            onToggleLightTable: { [weak self] in self?.pdfSlot?.bridge.emit(event: "pdf.dockAction", data: .object(["action": .string("toggleLightTable")])) },
            onToggleCiteMode: { [weak self] in self?.pdfSlot?.bridge.emit(event: "pdf.dockAction", data: .object(["action": .string("toggleCiteMode")])) },
            onCompile: { [weak self] in self?.editorSlot?.bridge.emit(event: "editor.requestCompile", data: .object([:])) }
        )
    }

    // MARK: - App Init, Settings & Window RPCs

    public func appInit(from bridge: TeXlineWebViewBridge) -> JSONValue {
        let win = slot(for: bridge)?.window
        let elapsedMs = Int(Date().timeIntervalSince(bootStart) * 1000.0)
        var out: [String: JSONValue] = [
            "version": .string(TeXlineVersion.current),
            "role": .string(bridge.role),
            "initialFile": .string(initialFile),
            "bootElapsedMs": .number(Double(elapsedMs)),
            "activePdfPath": .string(activePdfPath),
            "activePdfTitle": .string(activePdfTitle),
            "maximized": .bool(win?.isZoomed ?? false),
            "fullscreen": .bool(win?.styleMask.contains(.fullScreen) ?? false),
            "dpiScale": .number(Double(win?.backingScaleFactor ?? 2.0)),
            "allowCapture": .bool(false),
            "verifyDir": .string(""),
            "texTools": texService.detectTools(),
            "settings": .object(settings),
        ]
        if bridge.role == "map" {
            return .object(["role": .string("map"), "version": .string(TeXlineVersion.current),
                            "maximized": .bool(win?.isZoomed ?? false), "settings": mapSettings])
        }
        if bridge.role == "pdf" {
            if let r = pendingPdfRestore { out["pendingPdfRestore"] = r; pendingPdfRestore = nil }
            if let f = pendingForwardSync { out["pendingForwardSync"] = f; pendingForwardSync = nil }
            if let m = pendingPdfSyncMeta { out["pendingPdfSyncMeta"] = m; pendingPdfSyncMeta = nil }
        }
        return .object(out)
    }

    private var mapSettings: JSONValue {
        let keys: Set<String> = ["language", "themePalette", "darkTheme", "reduceMotion", "fontSize", "uiScale"]
        return .object(settings.filter { keys.contains($0.key) })
    }

    public func saveSettings(params: [String: JSONValue]) -> JSONValue {
        let patch = params.object("__patch") ?? params.object("patch") ?? params.object("settings") ?? params
        let previousLanguage = settings["language"]
        let remember = settings.bool("rememberWorkspaceLayout", default:true)
        for (k, v) in patch {
            settings[k] = v
        }
        try? Data(JSONValue.object(settings).toJSONString().utf8).write(to: settingsUrl, options: .atomic)
        if previousLanguage != settings["language"] { installMainMenu() }
        else if patch["recentFiles"] != nil { refreshRecentMenu() }
        if remember != settings.bool("rememberWorkspaceLayout", default:true) {
            for slot in slots { configureFrame(slot) }
        }
        let payload = JSONValue.object(settings)
        editorSlot?.bridge.emit(event: "settings.updated", data: payload)
        pdfSlot?.bridge.emit(event: "settings.updated", data: payload)
        mapSlot?.bridge.emit(event: "settings.updated", data: mapSettings)
        return rpcOk()
    }

    // Only the editor owns source state. The reader window receives the
    // editor's graph and can request navigation, never write or compile.
    private var mapReady = false
    private(set) var mapSlot: TeXlineWindowSlot?

    func openMap(focus: Bool) -> JSONValue {
        if let existing = mapSlot {
            if existing.window.isMiniaturized { existing.window.deminiaturize(nil) }
            existing.present(focus: focus)
            return rpcOk(["generation": .number(Double(existing.generation)), "ready": .bool(mapReady)])
        }
        guard let editorSlot, let screen = editorSlot.window.screen ?? NSScreen.main else {
            return .object(["ok": .bool(false)])
        }
        let generation = nextGeneration
        nextGeneration += 1
        let visible = screen.visibleFrame
        let width = min(visible.width, max(540, floor(visible.width * 0.48)))
        let height = min(visible.height, max(460, floor(visible.height * 0.84)))
        let frame = NSRect(x: visible.maxX - width, y: visible.midY - height / 2, width: width, height: height)
        let slot = TeXlineWindowSlot(role: "map", generation: generation, frame: frame, title: "Paper Map",
                                      distDir: distDirectory, nativeGlass: false) { [weak self] req, bridge in
            guard let self else { throw RpcError.runtime("controller released") }
            return try await self.dispatcher.dispatch(req, from: bridge)
        }
        slot.window.minSize = NSSize(width: 380, height: 340)
        slot.onClosed = { [weak self] closed in
            guard let self, closed == self.mapSlot?.generation else { return }
            self.mapReady = false
            self.mapSlot = nil
            self.priorFrames.removeValue(forKey:closed)
            self.emitToEditor(event: "map.closed", data: .object(["generation": .number(Double(closed))]))
        }
        slot.onStateChanged = { [weak self] _, zoomed, full in
            guard let slot = self?.mapSlot, slot.generation == generation else { return }
            slot.bridge.emit(event: "window.state", data: .object(["maximized": .bool(zoomed), "fullscreen": .bool(full)]))
        }
        mapSlot = slot
        configureFrame(slot)
        mapReady = false
        slot.loadApp()
        slot.present(focus: focus)
        return rpcOk(["generation": .number(Double(generation)), "ready": .bool(false)])
    }

    func routeMap(_ params: [String: JSONValue], from sender: TeXlineWebViewBridge, close: Bool) -> JSONValue {
        let denied = JSONValue.object(["ok": .bool(false)])
        guard let slot = mapSlot, let editor = editorSlot?.bridge else { return denied }
        let generation = Double(slot.generation)
        let fromEditor = sender === editor
        guard fromEditor || sender === slot.bridge else { return denied }
        if let supplied = params["generation"] {
            guard supplied == .number(generation) else { return denied }
        } else if fromEditor && !close { return denied }
        if close {
            slot.window.close()
            return rpcOk()
        }
        guard let body = params["payload"]?.stringValue, body.utf8.count <= 24 * 1024 * 1024,
              editor.isReady, slot.bridge.isReady else { return denied }
        if !fromEditor {
            guard body.utf8.count <= 65536, let type = JSONValue.parse(string: body)?["type"]?.stringValue,
                  ["ready", "dock", "source", "pdf", "near", "state", "tile"].contains(type) else { return denied }
            if type == "ready" { mapReady = true }
        }
        guard mapReady else { return denied }
        let dest = fromEditor ? slot.bridge : editor
        dest.emit(event: "map.message", data: .object(["generation": .number(generation), "payload": .string(body)]))
        return rpcOk()
    }

    func tilePaper() -> JSONValue {
        guard slots.count == 3 else { return .object(["ok":.bool(false), "reason":.string("missing")]) }
        return arrange(slots)
    }

    private func arrange(_ panes: [TeXlineWindowSlot], ratio: CGFloat = 0.52, gather: Bool = false) -> JSONValue {
        func fail(_ reason: String) -> JSONValue { .object(["ok": .bool(false), "reason": .string(reason)]) }
        guard panes.count >= 2, let screen = editorSlot?.window.screen ?? NSScreen.main else { return fail("missing") }
        guard panes.allSatisfy({ !$0.window.styleMask.contains(.fullScreen) &&
            (gather || $0.window.screen == nil || $0.window.screen === screen) }) else { return fail("display") }
        guard let frames = WorkspaceFrames.columns(in:screen.visibleFrame, count:panes.count, ratio:ratio),
              zip(panes, frames).allSatisfy({ $0.0.window.minSize.width <= $0.1.width &&
                                               $0.0.window.minSize.height <= $0.1.height }) else { return fail("space") }
        if zip(panes, frames).allSatisfy({ $0.0.window.frame == $0.1 && !$0.0.window.isMiniaturized }) { return rpcOk() }
        priorFrames = Dictionary(uniqueKeysWithValues: panes.map { ($0.generation, ($0.window.frame,$0.window.isMiniaturized)) })
        for (slot, frame) in zip(panes, frames) {
            let window = slot.window
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.setFrame(frame, display:true, animate:false)
        }
        return rpcOk()
    }

    private func configureFrame(_ slot: TeXlineWindowSlot) {
        #if !TEXLINE_SMOKE
        let key = "TeXline.Workspace." + slot.role
        let window = slot.window
        if settings.bool("rememberWorkspaceLayout", default:true) {
            _ = window.setFrameAutosaveName(key)
            rescueOffscreenWindows()
        } else {
            _ = window.setFrameAutosaveName("")
            NSWindow.removeFrame(usingName:key)
        }
        #endif
    }

    private func constrained(_ proposed: NSRect, for window: NSWindow) -> NSRect {
        let screens = NSScreen.screens
        let best = screens.max { lhs, rhs in
            let a = lhs.visibleFrame.intersection(proposed), b = rhs.visibleFrame.intersection(proposed)
            return a.width * a.height < b.width * b.height
        }
        let target = best.flatMap { $0.visibleFrame.intersects(proposed) ? $0 : nil } ?? window.screen ?? NSScreen.main
        guard let target else { return window.frame }
        let minimum = NSSize(width:max(360,window.minSize.width),height:max(320,window.minSize.height))
        return WorkspaceFrames.fit(proposed, in:target.visibleFrame, minimum:minimum)
    }

    public func closePdfWindow() -> JSONValue {
        pdfSlot?.window.close()
        return rpcOk()
    }

    public func closeWindow(from bridge: TeXlineWebViewBridge) -> JSONValue {
        slot(for: bridge)?.window.close()
        return rpcOk()
    }

    public func minimizeWindow(from bridge: TeXlineWebViewBridge) -> JSONValue {
        slot(for: bridge)?.window.miniaturize(nil)
        return rpcOk()
    }

    public func toggleMaximize(from bridge: TeXlineWebViewBridge) -> JSONValue {
        slot(for: bridge)?.window.zoom(nil)
        return rpcOk()
    }

    public func setFullscreen(from bridge: TeXlineWebViewBridge, params: [String: JSONValue]) -> JSONValue {
        guard let win = slot(for: bridge)?.window else { return .object(["ok": .bool(false)]) }
        let isFull = win.styleMask.contains(.fullScreen)
        let want = params["enabled"]?.boolValue ?? params["fullscreen"]?.boolValue ?? !isFull
        if want != isFull { win.toggleFullScreen(nil) }
        return rpcOk(["fullscreen": .bool(want)])
    }

    public func setTitle(from bridge: TeXlineWebViewBridge, params: [String: JSONValue]) -> JSONValue {
        let title = params.string("title")
        if !title.isEmpty { slot(for: bridge)?.window.title = title }
        return rpcOk()
    }

    public func getBounds(from bridge: TeXlineWebViewBridge, params: [String: JSONValue]) -> JSONValue {
        let targetRole = params.string("target", default: bridge.role)
        let targetSlot = targetRole == "pdf" ? pdfSlot : editorSlot
        guard let win = targetSlot?.window else {
            return .object(["open": .bool(false), "x": .number(0), "y": .number(0), "width": .number(0), "height": .number(0), "maximized": .bool(false)])
        }
        let f = win.frame
        let wf = win.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? f
        return .object([
            "open": .bool(true),
            "x": .number(Double(f.origin.x)),
            "y": .number(Double(f.origin.y)),
            "width": .number(Double(f.size.width)),
            "height": .number(Double(f.size.height)),
            "maximized": .bool(win.isZoomed),
            "workLeft": .number(Double(wf.minX)),
            "workTop": .number(Double(wf.minY)),
            "workWidth": .number(Double(wf.width)),
            "workHeight": .number(Double(wf.height)),
        ])
    }

    public func setBounds(from bridge: TeXlineWebViewBridge, params: [String: JSONValue]) -> JSONValue {
        let targetRole = params.string("target", default: bridge.role)
        guard let win = (targetRole == "pdf" ? pdfSlot : editorSlot)?.window else {
            return .object(["ok": .bool(false)])
        }
        let x = params.double("x", default: Double(win.frame.origin.x))
        let y = params.double("y", default: Double(win.frame.origin.y))
        let w = max(360, params.double("width", default: Double(win.frame.size.width)))
        let h = max(320, params.double("height", default: Double(win.frame.size.height)))
        guard !win.styleMask.contains(.fullScreen), [x,y,w,h].allSatisfy({ $0.isFinite }) else {
            return .object(["ok": .bool(false)])
        }
        win.setFrame(constrained(NSRect(x:x,y:y,width:w,height:h), for:win), display:true, animate:false)
        return rpcOk()
    }

    public func sideBySide(params: [String: JSONValue]) -> JSONValue {
        guard let editorSlot, let pdfSlot else { return .object(["ok": .bool(false)]) }
        let ratio = max(0.25, min(0.75, params.double("ratio", default: 0.5)))
        return arrange([editorSlot, pdfSlot], ratio:CGFloat(ratio), gather:true)
    }

    public func startDrag(from bridge: TeXlineWebViewBridge) -> JSONValue {
        if let win = slot(for: bridge)?.window, let event = NSApp.currentEvent {
            win.performDrag(with: event)
        }
        return rpcOk()
    }

    public func startResize(from bridge: TeXlineWebViewBridge, params: [String: JSONValue]) -> JSONValue {
        // macOS native window border handles edge resizing directly; keep RPC parity no-op.
        _ = (bridge, params)
        return rpcOk()
    }

    public func focusEditor() -> JSONValue {
        editorSlot?.present(focus: true)
        return rpcOk()
    }

    // MARK: - Cross-Window Relays

    public func pdfForwardSync(params: [String: JSONValue]) -> JSONValue {
        if let pdf = pdfSlot, !pdfAwaitingRender || params["page"] == nil {
            pdf.bridge.emit(event: "pdf.highlightSync", data: .object(params))
        } else {
            pendingForwardSync = .object(params)
        }
        return rpcOk()
    }

    public func editorInverseSync(params: [String: JSONValue]) -> JSONValue {
        // Inverse sync intentionally focuses the editor window.
        editorSlot?.present(focus: true)
        editorSlot?.bridge.emit(event: "editor.inverseSync", data: .object(params))
        return rpcOk()
    }

    public func editorPointToCite(params: [String: JSONValue]) -> JSONValue {
        // Invariant: Point-to-Cite MUST NOT steal focus from the PDF window.
        editorSlot?.bridge.emit(event: "editor.pointToCite", data: .object(params))
        return rpcOk()
    }

    public func pdfCiteResult(params: [String: JSONValue]) -> JSONValue {
        pdfSlot?.bridge.emit(event: "pdf.citeResult", data: .object(params))
        return rpcOk()
    }

    public func notifyPdfStale(params: [String: JSONValue]) -> JSONValue {
        pdfDockState.isStale = params.bool("stale", default: true)
        refreshPdfDock()
        pdfSlot?.bridge.emit(event: "pdf.stale", data: .object(params))
        return rpcOk()
    }

    public func pdfReportState(params: [String: JSONValue]) -> JSONValue {
        if let path = params["pdfPath"]?.stringValue, path != activePdfPath { return rpcOk() }
        if params.int("totalPages") > 0, params["pdfPage"] != nil {
            pdfAwaitingRender = false
            if let pending = pendingForwardSync {
                pendingForwardSync = nil
                pdfSlot?.bridge.emit(event: "pdf.highlightSync", data: pending)
            }
        }
        if let p = params["pdfPage"]?.intValue ?? params["page"]?.intValue { pdfDockState.page = p }
        if let t = params["totalPages"]?.intValue { pdfDockState.totalPages = t }
        if let scale = params["pdfScale"]?.doubleValue, (0...100).contains(scale) { pdfDockState.zoomPercent = Int((scale * 100).rounded()) }
        if let z = params["zoomPercent"]?.intValue { pdfDockState.zoomPercent = z }
        if let h = params["hasPreviousBuild"]?.boolValue { pdfDockState.hasPreviousBuild = h }
        if let d = params["diffActive"]?.boolValue { pdfDockState.diffActive = d }
        if let c = params["citeArmed"]?.boolValue { pdfDockState.citeArmed = c }
        refreshPdfDock()
        editorSlot?.bridge.emit(event: "pdf.stateChanged", data: .object(params))
        return rpcOk()
    }

    public func pdfRestoreState(params: [String: JSONValue]) -> JSONValue {
        if let pdf = pdfSlot {
            pdf.bridge.emit(event: "pdf.restoreState", data: .object(params))
        } else {
            pendingPdfRestore = .object(params)
        }
        return rpcOk()
    }

    public func syncPdfMeta(params: [String: JSONValue]) -> JSONValue {
        if let pdf = pdfSlot {
            pdf.bridge.emit(event: "pdf.syncMeta", data: .object(params))
        } else {
            pendingPdfSyncMeta = .object(params)
        }
        return rpcOk()
    }

    public func relayToEditor(event: String, params: [String: JSONValue], focus: Bool = false) -> JSONValue {
        if focus { editorSlot?.present(focus: true) }
        editorSlot?.bridge.emit(event: event, data: .object(params))
        return rpcOk()
    }

    public func emitToEditor(event: String, data: JSONValue) {
        editorSlot?.bridge.emit(event: event, data: data)
    }

    public func emitToPdf(event: String, data: JSONValue) {
        pdfSlot?.bridge.emit(event: event, data: data)
    }

    // MARK: - Shell & Debug

    public func openExternal(params: [String: JSONValue]) -> JSONValue {
        let raw = params.string("url")
        guard let url = URL(string: raw), ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") else {
            return .object(["ok": .bool(false), "error": .string("blocked url scheme")])
        }
        NSWorkspace.shared.open(url)
        return rpcOk()
    }

    public func debugCapturePng(from bridge: TeXlineWebViewBridge, params: [String: JSONValue]) async -> JSONValue {
        let outPath = params.string("path")
        guard let wv = slot(for: bridge)?.webView, !outPath.isEmpty else {
            return .object(["ok": .bool(false)])
        }
        do {
            let img = try await wv.takeSnapshot(configuration: nil)
            guard let tiff = img.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:]) else {
                return .object(["ok": .bool(false)])
            }
            let url = URL(fileURLWithPath: outPath)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try png.write(to: url, options: .atomic)
            return rpcOk(["path": .string(outPath)])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func debugWriteText(params: [String: JSONValue]) -> JSONValue {
        let path = params.string("path")
        let text = params.string("text")
        guard !path.isEmpty else { return .object(["ok": .bool(false)]) }
        do {
            let url = URL(fileURLWithPath: path)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: url, options: .atomic)
            return rpcOk()
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    // MARK: - Internal Utilities

    private func slot(for bridge: TeXlineWebViewBridge) -> TeXlineWindowSlot? {
        if editorSlot?.generation == bridge.generation { return editorSlot }
        if pdfSlot?.generation == bridge.generation { return pdfSlot }
        return bridge === mapSlot?.bridge ? mapSlot : nil
    }

    private func loadSettingsFromDisk() {
        guard let data = try? Data(contentsOf: settingsUrl),
              let parsed = JSONValue.parse(data: data)?.objectValue else { return }
        settings = parsed
    }

    @objc private func displayChanged(_ note: Notification) { rescueOffscreenWindows() }

    private func rescueOffscreenWindows() {
        let screens = NSScreen.screens
        for slot in slots where !slot.window.styleMask.contains(.fullScreen) {
            let window = slot.window, frame = window.frame
            let bar = NSRect(x:frame.minX,y:frame.maxY - 30,width:frame.width,height:30)
            if !screens.contains(where: {
                let part = $0.visibleFrame.intersection(bar)
                return part.width >= 120 && part.height >= 20
            }) {
                window.setFrame(constrained(frame, for:window), display:true, animate:false)
            }
        }
    }

    private func label(_ zh: String, _ en: String) -> String {
        settings.string("language") == "en" ? en : zh
    }

    func updateCurrentSource(_ path: String) {
        if path != sourcePath {
            previewPanel?.close()
            sourcePath = path
            editorSlot?.window.representedURL = path.hasPrefix("/") ? URL(fileURLWithPath:path) : nil
        }
    }

    public func windowWillClose(_ notification: Notification) {
        if let panel = previewPanel, notification.object as? NSWindow === panel { previewPanel = nil }
    }

    private func togglePreview() {
        if let previewPanel { previewPanel.close(); return }
        let pdf = pdfSlot?.window.isKeyWindow == true
        guard let window = (pdf ? pdfSlot : editorSlot)?.window,
              !pdf || !pdfAwaitingRender,
              let url = SavedFilePreview.file(pdf ? activePdfPath : sourcePath, source:!pdf),
              let panel = SavedFilePreview.make(file:url, relativeTo:window,
                                           title:label("磁盘版本", "Saved Version")) else { NSSound.beep(); return }
        previewPanel = panel
        panel.delegate = self
        #if !TEXLINE_SMOKE
        panel.makeKeyAndOrderFront(nil)
        #endif
    }

    private var recentMenu = NSMenu()
    private func refreshRecentMenu() {
        recentMenu.removeAllItems()
        let paths = settings.stringArray("recentFiles").filter { $0.hasPrefix("/") }.prefix(10)
        for path in paths {
            let url = URL(fileURLWithPath:path)
            let item = recentMenu.addItem(withTitle:url.lastPathComponent + "  —  " + url.deletingLastPathComponent().lastPathComponent,
                                          action:#selector(openRecent(_:)), keyEquivalent:"")
            item.toolTip = path
            item.representedObject = path
            item.target = self
        }
        if recentMenu.items.isEmpty {
            recentMenu.addItem(withTitle:label("无最近文稿", "No Recent Documents"), action:nil, keyEquivalent:"")
        }
    }

    @objc private func openRecent(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String, path.hasPrefix("/"),
              settings.stringArray("recentFiles").contains(path) else { return }
        openExternalFile(path:path)
    }

    private func refreshTabMenu() {
        guard let chooser = tabMenuItem else { return }
        chooser.isHidden = tabList.isEmpty
        guard !tabList.isEmpty else { chooser.submenu = nil; return }
        let menu = NSMenu(title:chooser.title)
        for (index, tab) in tabList.enumerated() {
            let item = menu.addItem(withTitle:tab.title + (tab.dirty ? " •" : ""),
                action:#selector(selectSourceTab(_:)), keyEquivalent:index < 9 ? String(index + 1) : "")
            item.keyEquivalentModifierMask = .command
            item.state = tab.active ? .on : .off
            item.representedObject = tab.id
            item.target = self
            if tab.dirty { item.toolTip = label("未保存", "Unsaved") }
        }
        chooser.submenu = menu
    }

    @objc private func selectSourceTab(_ sender: NSMenuItem) {
        guard let editor = editorSlot, sender.menu === tabMenuItem?.submenu,
              let id = sender.representedObject as? String, tabList.contains(where:{ $0.id == id }) else { return }
        editor.present(focus:true)
        editor.webView.callAsyncJavaScript("return window.__texlineSelectTab?.(id)",
            arguments:["id":id], in:nil, in:.page, completionHandler:nil)
    }

    // These affect only AppKit windows. No editor command or JavaScript messages are sent.
    private enum WorkspaceAction: String {
        case quickLook, tileWorkspace, restoreWorkspace, focusSource, focusPDF, focusMap
    }

    private func addWorkspaceAction(_ menu: NSMenu, _ title: String, _ action: WorkspaceAction,
                                    _ key: String, _ modifiers: NSEvent.ModifierFlags = [.command,.option]) {
        let item = menu.addItem(withTitle:title, action:#selector(performWorkspaceAction(_:)), keyEquivalent:key)
        item.target = self
        item.representedObject = action.rawValue
        item.keyEquivalentModifierMask = modifiers
    }

    public func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard menuItem.action == #selector(performWorkspaceAction(_:)),
              let raw = menuItem.representedObject as? String, let command = WorkspaceAction(rawValue:raw) else { return true }
        switch command {
        case .quickLook: return previewPanel != nil || (pdfSlot?.window.isKeyWindow == true
            ? !activePdfPath.isEmpty && !pdfAwaitingRender : !sourcePath.isEmpty)
        case .tileWorkspace: return slots.count >= 2 && !slots.contains { $0.window.styleMask.contains(.fullScreen) }
        case .restoreWorkspace: return !priorFrames.isEmpty && !slots.contains { $0.window.styleMask.contains(.fullScreen) }
        case .focusSource: return editorSlot != nil
        case .focusPDF: return pdfSlot != nil
        case .focusMap: return mapSlot != nil
        }
    }

    @objc private func performWorkspaceAction(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let action = WorkspaceAction(rawValue:raw) else { return }
        switch action {
        case .quickLook: togglePreview()
        case .focusSource: editorSlot?.present(focus:true)
        case .focusPDF: pdfSlot?.present(focus:true)
        case .focusMap: mapSlot?.present(focus:true)
        case .tileWorkspace:
            if arrange(slots, gather:true)["ok"] != .bool(true) { NSSound.beep() }
        case .restoreWorkspace:
            guard !slots.contains(where:{ $0.window.styleMask.contains(.fullScreen) }) else { return }
            for slot in slots {
                guard let saved = priorFrames[slot.generation] else { continue }
                let window = slot.window
                window.setFrame(constrained(saved.frame, for:window), display:true, animate:false)
                if saved.minimized != window.isMiniaturized {
                    if saved.minimized { window.miniaturize(nil) } else { window.deminiaturize(nil) }
                }
            }
            priorFrames.removeAll()
        }
    }

    @objc private func performEditorCommand(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        let currentPDF = pdfSlot?.window.isKeyWindow == true
        if name == "close" {
            if let panel = previewPanel, panel.isKeyWindow { panel.close(); return }
            if mapSlot?.window.isKeyWindow == true { mapSlot?.window.performClose(nil); return }
            if currentPDF { pdfSlot?.window.performClose(nil); return }
            guard let editor = editorSlot else { return }
            editor.webView.evaluateJavaScript("window.__texlineCloseTab?.()") { [weak editor, weak self] value, error in
                guard error == nil, value as? Bool == true, let editor, self?.editorSlot === editor else { return }
                editor.window.performClose(nil)
            }
            return
        }
        if name == "paperMap", let mapSlot {
            if mapSlot.window.isKeyWindow { mapSlot.window.performClose(nil) }
            else { mapSlot.present(focus: true) }
            return
        }
        if name == "switchPane", let pdfSlot {
            let destination = currentPDF ? editorSlot : pdfSlot
            destination?.present(focus: true)
            destination?.webView.evaluateJavaScript("window.__texlineCommand?.('switchPane')", completionHandler: nil)
            return
        }
        let viewer = ["viewMenu", "moreMenu", "prevPage", "nextPage", "fit", "zoomIn", "zoomOut", "actual", "back", "inverse", "cite", "compare"]
        let target: TeXlineWindowSlot?
        if viewer.contains(name) {
            target = pdfSlot ?? editorSlot
        } else if ["sync", "f"].contains(name) && currentPDF {
            target = pdfSlot
        } else {
            target = editorSlot
            if (currentPDF || mapSlot?.window.isKeyWindow == true) && !["compile", "s"].contains(name) {
                target?.present(focus:true)
            }
        }
        target?.webView.evaluateJavaScript("window.__texlineCommand?.(\(JSONValue.string(name).toJSONString()))", completionHandler: nil)
    }

    private func addCommand(_ menu: NSMenu, _ title: String, _ name: String,
                            _ key: String = "", _ flags: NSEvent.ModifierFlags = .command) {
        let item = menu.addItem(withTitle: title, action: #selector(performEditorCommand(_:)), keyEquivalent: key)
        item.target = self
        item.representedObject = name
        item.keyEquivalentModifierMask = flags
    }

    private var appearanceMenu = NSMenu()

    @objc private func refreshAppearanceMenu() {
        for item in appearanceMenu.items {
            item.state = item.representedObject as? String == AppleAppearance.current.rawValue ? .on : .off
        }
    }

    @objc private func chooseAppearance(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        AppleAppearance(rawValue: id)?.select()
    }

    private func installMainMenu() {
        appearanceMenu = NSMenu(title: label("界面外观", "Appearance"))
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "TeXline")
        appMenu.addItem(withTitle: "关于 TeXline", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(withTitle: "隐私政策", action: #selector(showPrivacy), keyEquivalent: "").target = self
        appMenu.addItem(.separator())
        addCommand(appMenu, "设置…", ",", ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 TeXline", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出 TeXline", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        func submenu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            let item = NSMenuItem()
            item.submenu = menu
            mainMenu.addItem(item)
            return menu
        }
        let file = submenu("文件")
        addCommand(file, "新建", "n", "n")
        addCommand(file, "打开…", "o", "o")
        recentMenu = NSMenu(title:label("打开最近使用", "Open Recent"))
        let recentItem = file.addItem(withTitle:recentMenu.title, action:nil, keyEquivalent:"")
        recentItem.submenu = recentMenu
        #if TEXLINE_STORE
        file.addItem(withTitle: "授权项目文件夹…", action: #selector(authorizeProject), keyEquivalent: "").target = self
        file.addItem(withTitle: "移除项目文件夹授权…", action: #selector(clearProjects), keyEquivalent: "").target = self
        #endif
        addCommand(file, "快速打开…", "p", "p")
        addCommand(file, "当前目录中的文件", "projectMenu", "p", [.command, .option])
        addWorkspaceAction(file, label("快速查看磁盘版本", "Quick Look Saved File"), .quickLook, "y", .command)
        file.addItem(.separator())
        addCommand(file, "保存", "s", "s")
        addCommand(file, "另存为…", "saveAs", "s", [.command, .shift])
        file.addItem(.separator())
        addCommand(file, "关闭标签页或窗口", "close", "w")

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenu.addItem(.separator())
        addCommand(editMenu, "查找…", "f", "f")
        addCommand(editMenu, "显示上下文菜单", "context", String(UnicodeScalar(NSF10FunctionKey)!), .shift)
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        let view = submenu("显示")
        let appearanceItem = view.addItem(withTitle: "界面外观", action: nil, keyEquivalent: "")
        appearanceItem.submenu = appearanceMenu
        for mode in AppleAppearance.allCases {
            let item = appearanceMenu.addItem(withTitle: mode.title, action: #selector(chooseAppearance(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = mode.rawValue
        }
        refreshAppearanceMenu()
        addCommand(view, "iOS 联动…", "ipadRemote", "i", [.command, .option])
        addCommand(view, "命令面板…", "k", "k")
        addCommand(view, "编辑器菜单", "mainMenu", "/", [.command, .option])
        addCommand(view, "Paper Map", "paperMap", "g", [.command, .option])
        addCommand(view, "选择章节", "scopeMenu", "s", [.command, .option])
        addCommand(view, "切换侧栏", "sidebar", "o", [.command, .shift])
        addCommand(view, "切换专注模式", "focus", "f", [.command, .shift])
        view.addItem(.separator())
        addCommand(view, "上一个标签页", "prevTab", "[", [.command, .shift])
        addCommand(view, "下一个标签页", "nextTab", "]", [.command, .shift])

        let tex = submenu("排版")
        addCommand(tex, "编译或停止", "compile", "\r")
        addCommand(tex, "选择编译引擎…", "engine", "t", [.command, .option])
        addCommand(tex, "快速修复错误", "quickFix", "e", [.command, .shift])
        tex.addItem(.separator())
        addCommand(tex, "定位到 PDF 或返回源码", "sync", "'")
        addCommand(tex, "定位到预览中心对应的源码", "inverse", "'", [.command, .option])
        addCommand(tex, "切换指向引用", "cite", "r", [.command, .option])

        let pdf = submenu("PDF")
        addCommand(pdf, "打开或隐藏预览", "preview", "p", [.command, .shift])
        addCommand(pdf, "在源码与预览间切换", "switchPane", "\r", [.command, .option])
        addCommand(pdf, "灯箱对比", "compare", "b", [.command, .shift])
        addCommand(pdf, "查看菜单", "viewMenu", "v", [.command, .option])
        addCommand(pdf, "更多操作", "moreMenu", ".", [.command, .option])
        pdf.addItem(.separator())
        addCommand(pdf, "上一页", "prevPage", "[", [.command, .option])
        addCommand(pdf, "下一页", "nextPage", "]", [.command, .option])
        addCommand(pdf, "返回上次阅读位置", "back", String(UnicodeScalar(NSLeftArrowFunctionKey)!), [.command, .option])
        pdf.addItem(.separator())
        addCommand(pdf, "放大", "zoomIn", "=")
        addCommand(pdf, "缩小", "zoomOut", "-")
        addCommand(pdf, "实际大小", "actual", "0")
        addCommand(pdf, "切换适合页宽与实际大小", "fit", "0", [.command, .option])

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: label("窗口", "Window"))
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(.separator())
        let chooser = windowMenu.addItem(withTitle:label("打开的标签页", "Open Tabs"), action:nil, keyEquivalent:"")
        chooser.representedObject = "openTabs"
        tabMenuItem = chooser
        addWorkspaceAction(windowMenu, label("源码", "Source"), .focusSource, "1")
        addWorkspaceAction(windowMenu, "PDF", .focusPDF, "2")
        addWorkspaceAction(windowMenu, "Paper Map", .focusMap, "3")
        windowMenu.addItem(.separator())
        addWorkspaceAction(windowMenu, label("在源码屏幕上平铺", "Tile on Source Display"), .tileWorkspace, "t", [.command,.option,.shift])
        addWorkspaceAction(windowMenu, label("还原平铺前的位置", "Restore Previous Layout"), .restoreWorkspace, "r", [.command,.option,.shift])
        windowMenu.addItem(.separator())
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "W")
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        if settings.string("language") == "en" { WorkspaceMenu.english(mainMenu) }
        refreshTabMenu()
        refreshRecentMenu()
        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = windowMenu
    }
}
