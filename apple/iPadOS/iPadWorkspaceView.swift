import SwiftUI
import UIKit
import WebKit
import UniformTypeIdentifiers

// Keep the iPadOS 17-compatible SwiftUI property wrapper across SDK generations.
private typealias ViewState<Value> = SwiftUI.State<Value>

/// Hosts TeXline's full CodeMirror + PDF.js web app inside a native iPadOS WKWebView,
/// paired with native iPadOS 26 Liquid Glass connection chrome and remote companion RPC forwarding.
public struct iPadWorkspaceView: View {
    @ObservedObject public var transport: RemoteRpcTransport
    @ViewState private var showPairingSheet = false
    @ViewState private var review: PaperReview?
    @StateObject private var library = LocalLibrary()
    @ViewState private var libraryVisible = false
    @ViewState private var openFile = false
    @ViewState private var role: String?
    @ViewState private var focused = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(transport: RemoteRpcTransport) {
        self.transport = transport
    }

    public var body: some View {
        ZStack(alignment: .topTrailing) {
            if let id = transport.workspaceID {
                TeXlineiPadWebView(transport: transport, workspaceID: id, focused: $focused, review: $review)
                .id(id)
                .ignoresSafeArea(.container, edges: .bottom)
                .opacity(libraryVisible ? 0 : 1)
                .allowsHitTesting(!libraryVisible)
                .accessibilityHidden(libraryVisible)
                .onChange(of: role) { _, next in
                    if let next { transport.chooseRole?(next); role = nil }
                }
            }
            if transport.workspaceID == nil || libraryVisible {
                LibraryView(library: library, transport: transport, openFile: $openFile, pairing: $showPairingSheet,
                            review: $review) { choice in role = choice; libraryVisible = false }
            } else if !focused {
                topStatusPill.padding(.top, 4).padding(.trailing, 8)
            }
        }
        .fullScreenCover(item: $review, onDismiss: { library.reload() }) { review in
            ReviewView(review: review, transport: transport, library: library)
        }
        .fileImporter(isPresented: $openFile, allowedContentTypes: [.pdf]) { result in
            do { importPDF(try result.get()) } catch { library.message = error.localizedDescription }
        }
        .onOpenURL { url in
            if url.isFileURL { importPDF(url) } else { _ = transport.handlePairingURL(url) }
        }
        .onDrop(of: [UTType.pdf], isTargeted: nil) { providers in
            guard review == nil, !library.busy, let provider = providers.first else { return false }
            let title = provider.suggestedName ?? "Document.pdf"
            provider.loadDataRepresentation(forTypeIdentifier: UTType.pdf.identifier) { data, _ in
                Task { @MainActor in
                    guard review == nil, let data else { library.message = "无法导入 PDF"; return }
                    do {
                        libraryVisible = true
                        review = try library.open(library.add(data, name: title))
                    } catch { library.message = error.localizedDescription }
                }
            }
            return true
        }
        .alert("本机文稿", isPresented: Binding(get: { !library.message.isEmpty }, set: { if !$0 { library.message = "" } })) {
            Button("好") {}
        } message: { Text(library.message) }
        .sheet(isPresented: $showPairingSheet) {
            PairingSheetView(transport: transport, isPresented: $showPairingSheet, onConnect: { libraryVisible = false })
        }
        .onChange(of: transport.pairingDraft, initial: true) { _, draft in
            if draft != nil && review == nil { showPairingSheet = true }
        }
        .onChange(of: phase) { _, phase in
            if phase == .active { transport.resumeIfNeeded() }
        }
        .onChange(of: transport.workspaceID) { _, _ in focused = false }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: focused)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: libraryVisible)
        .onAppear {
            if !library.papers.isEmpty { libraryVisible = true }
            if transport.profile.isConfigured && transport.connectionState == .disconnected {
                transport.connect()
            }
        }
    }

    private func importPDF(_ url: URL) {
        guard review?.flush() != false else { return }
        libraryVisible = true
        Task {
            do {
                let next = try await library.importURL(url)
                guard review?.flush() != false else { return }
                review = next
            } catch {
                if let review { review.notice = error.localizedDescription }
                else { library.message = error.localizedDescription }
            }
        }
    }

    private var topStatusPill: some View {
        Menu {
            Button { libraryVisible = true; library.reload(); transport.chooseRole?("blur") } label: {
                Label(library.pending.isEmpty ? "本机文稿" : "本机文稿 · \(library.pending.count) 份待同步", systemImage: "books.vertical")
            }
            Button { openFile = true } label: { Label("打开本地 PDF", systemImage: "folder") }
            Divider()
            Button { transport.chooseRole?("read") } label: { Label("iPad 显示 PDF", systemImage: "doc.richtext") }
            Button { transport.chooseRole?("source") } label: { Label("iPad 编辑源码", systemImage: "chevron.left.forwardslash.chevron.right") }
            Button { transport.chooseRole?("circle") } label: { Label("paper.circle", systemImage: "lasso") }
            Divider()
            AppearancePicker().pickerStyle(.menu)
            Button { showPairingSheet = true } label: { Label("连接电脑", systemImage: "link") }
        } label: {
            Image(systemName: transport.connectionState == .connected ? "link" : "wifi.exclamationmark")
                .font(.system(size: 16, weight: .medium))
                .frame(width: 36, height: 36)
                .overlay(alignment: .bottomTrailing) {
                    Circle().fill(statusColor).frame(width: 8, height: 8)
                        .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 1.5))
                        .padding(2)
                }
                .texlineLiquidGlass(in: Circle())
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("连接电脑")
        .accessibilityValue(statusTitle)
        .help(statusTitle)
    }

    private var statusColor: Color {
        switch transport.connectionState {
        case .connected: return .green
        case .connecting: return .orange
        case .error: return .red
        case .disconnected: return .secondary
        }
    }

    private var statusTitle: String {
        switch transport.connectionState {
        case .connected:
            return transport.profile.host
        case .connecting:
            return "正在连接"
        case .error:
            return "连接异常"
        case .disconnected:
            return "未配对"
        }
    }
}

// Surface the workspace commands in the iPad hardware keyboard shortcut HUD.
private final class PadWebView: WKWebView {
    weak var inspector: CircleInspector?

    func inspect() {
        guard let stage = superview, inspector == nil else { return }
        let overlay = CircleInspector(frame: frame)
        inspector = overlay
        overlay.select = { [weak self, weak overlay] point in
            guard let self, let overlay, self.window != nil, overlay.frame == self.frame else { return }
            CircleInspector.inspect(point, in:self)
        }
        stage.addSubview(overlay)
        overlay.becomeFirstResponder()
    }
    override var keyCommands: [UIKeyCommand]? {
        let items: [(String, String, String, UIKeyModifierFlags)] = [
            ("1", "源码", "source", [.command, .alternate]),
            ("2", "并排", "split", [.command, .alternate]),
            ("3", "阅读", "read", [.command, .alternate]),
            ("m", "手写批注", "ink", [.command, .shift]),
            ("g", "Paper Map", "paperMap", [.command, .alternate]),
            ("r", "指向引用", "cite", [.command, .alternate]),
            ("b", "灯箱对比", "compare", [.command, .shift]),
            ("e", "快速修复错误", "quickFix", [.command, .shift]),
        ]
        return (super.keyCommands ?? []) + items.compactMap { key, title, action, modifiers in
            if key == "2", bounds.width < 820 { return nil }
            let command = UIKeyCommand(title: title, action: #selector(runWorkspace(_:)), input: key,
                                       modifierFlags: modifiers,
                                       propertyList: action)
            return command
        }
    }

    @objc private func runWorkspace(_ sender: UIKeyCommand) {
        guard let name = sender.propertyList as? String else { return }
        Task { _ = try? await callAsyncJavaScript("window.__texlineCommand?.(name)", arguments: ["name": name], in: nil, contentWorld: .page) }
    }
}

// Only installed while the user explicitly circles a target. No recognizer
// competes with WKWebView selection, PDF scrolling or the annotation canvas.
final class CircleInspector: UIView {
    static func inspect(_ point: CGPoint, in web: WKWebView) {
        let bounds = web.bounds
        guard bounds.width > 0, bounds.height > 0,
              CGRect(origin:.zero,size:bounds.size).contains(point) else { return }
        web.callAsyncJavaScript("""
            window.dispatchEvent(new CustomEvent('texline-pencil-inspect', {
                detail: {x: x * innerWidth, y: y * innerHeight}
            }))
            """, arguments: ["x": point.x / bounds.width, "y": point.y / bounds.height],
            in: nil, in: .page, completionHandler: nil)
    }
    var select: ((CGPoint) -> Void)?
    private var samples = [CGPoint]()
    private let trace = CAShapeLayer()
    private let path = UIBezierPath()
    private let cancel = UIButton(type: .system)
    private let pageSize: CGSize
    override var canBecomeFirstResponder: Bool { true }
    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(close))]
    }
    override init(frame: CGRect) {
        pageSize = frame.size
        super.init(frame: frame)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        trace.strokeColor = UIColor.systemBlue.cgColor
        trace.lineWidth = 1.6
        trace.fillColor = nil
        layer.addSublayer(trace)
        cancel.configuration = .tinted()
        cancel.configuration?.title = String(localized: "paper.circle")
        cancel.configuration?.image = UIImage(systemName: "xmark")
        cancel.configuration?.imagePadding = 8
        cancel.configuration?.cornerStyle = .capsule
        cancel.accessibilityLabel = String(localized: "paper.cancel")
        cancel.sizeToFit()
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        addSubview(cancel)
        NotificationCenter.default.addObserver(self, selector: #selector(resigned(_:)), name: UIApplication.willResignActiveNotification, object: nil)
    }
    required init?(coder: NSCoder) { nil }
    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size == pageSize else { close(); return }
        cancel.center = CGPoint(x: bounds.midX, y: safeAreaInsets.top + 32)
    }
    @objc private func resigned(_ note: Notification) { close() }
    @objc func close() {
        NotificationCenter.default.removeObserver(self)
        select = nil
        removeFromSuperview()
    }
    override func accessibilityPerformEscape() -> Bool { close(); return true }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first, touch.type == .pencil else { close(); return }
        samples = [touch.location(in: self)]
        path.move(to: samples[0])
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first, let last = samples.last else { return }
        guard samples.count < 512 else { close(); return }
        let p = touch.location(in: self)
        if hypot(p.x - last.x, p.y - last.y) < 1.5 { return }
        samples.append(p)
        path.addLine(to: p)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        trace.path = path.cgPath
        CATransaction.commit()
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { close() }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        defer { close() }
        guard let touch = touches.first, touch.type == .pencil else { return }
        let end = touch.location(in:self)
        guard let center = Self.center(of: samples + [end]) else { return }
        select?(center)
    }
    static func center(of points: [CGPoint]) -> CGPoint? {
        guard (9...513).contains(points.count), points.allSatisfy({ $0.x.isFinite && $0.y.isFinite }),
              let first = points.first, let last = points.last else { return nil }
        let loop = UIBezierPath()
        loop.move(to: first)
        for p in points.dropFirst() { loop.addLine(to: p) }
        loop.close()
        let box = loop.bounds
        let center = CGPoint(x: box.midX, y: box.midY)
        guard min(box.width, box.height) >= 12, loop.contains(center),
              hypot(first.x - last.x, first.y - last.y) <= max(10, min(box.width, box.height) * 0.5)
        else { return nil }
        return center
    }
}

private struct TeXlineiPadWebView: UIViewRepresentable {
    @AppStorage(PadPaper.key) private var paper = PadPaper.white
    let transport: RemoteRpcTransport
    let workspaceID: UUID
    @Binding var focused: Bool
    @Binding var review: PaperReview?

    func makeCoordinator() -> Coordinator {
        Coordinator(transport: transport, workspaceID: workspaceID)
    }

    func makeUIView(context: Context) -> UIView {
        let coord = context.coordinator
        let distDir = Bundle.main.resourceURL?.appendingPathComponent("dist")
        let bridge = TeXlineWebViewBridge(role: "editor", generation: 1) { req, _ in
            try await coord.handleRpc(req)
        }
        coord.bridge = bridge
        coord.presentReview = { review = $0 }
        transport.onServerEvent = { [weak bridge] ev, data in
            if ev == "settings.updated", let patch = data.objectValue {
                bridge?.emit(event: ev, data: .object(PadAppearance.localSettings(patch)))
            } else { bridge?.emit(event: ev, data: data) }
        }
        transport.requestWorkspaceClose = { [weak bridge] in
            bridge?.emit(event: "app.beforeClose", data: .object([:]))
        }
        bridge.onChrome = { [weak coord] state in
            guard coord?.isCurrent == true else { return }
            focused = state.bool("focus")
        }

        let cfg = TeXlineWebViewBridge.makeConfiguration(
            platform: "ipados",
            // Only a standalone Mac PDF window has a native replacement for
            // the PDF dock. Preserve split-view controls, including View and More.
            nativeGlass: false,
            distDirectory: distDir,
            remotePdfFetcher: { path in
                guard coord.isCurrent else { throw URLError(.cancelled) }
                let data = try await transport.fetchPdf(path: path)
                guard coord.isCurrent, !Task.isCancelled else { throw URLError(.cancelled) }
                coord.latestPdf = (path, data)
                return data
            },
            bridge: bridge
        )
        cfg.allowsInlineMediaPlayback = true

        let wv = PadWebView(frame: .zero, configuration: cfg)
        // The outer SwiftUI stage handles the safe area. A second UIKit
        // inset would give CSS and the native pane different origins.
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.bounces = false
        wv.isOpaque = false
        wv.backgroundColor = .systemBackground
        bridge.webView = wv
        transport.chooseRole = { [weak wv] action in
            guard let wv else { return }
            if action == "circle" { wv.inspect(); return }
            wv.inspector?.close()
            if action == "blur" { wv.endEditing(true); return }
            wv.callAsyncJavaScript("window.__texlineCommand?.(action)", arguments: ["action": action], in: nil, in: .page, completionHandler: nil)
        }
        NotificationCenter.default.addObserver(coord, selector: #selector(Coordinator.keyboard(_:)),
                                               name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        let pencil = UIPencilInteraction()
        pencil.delegate = coord
        wv.addInteraction(pencil)
        let pinch = UIPinchGestureRecognizer(target: coord, action: #selector(Coordinator.zoom(_:)))
        pinch.cancelsTouchesInView = false
        pinch.delegate = coord
        wv.addGestureRecognizer(pinch)
        wv.scrollView.pinchGestureRecognizer?.isEnabled = false

        if let url = URL(string: "texline-app://app/index.html") {
            wv.load(URLRequest(url: url))
        }
        // WKWebView.takeSnapshot on iPadOS includes native descendants.
        // The single compositor view therefore has to be a sibling.
        let stage = UIView(frame:.zero)
        stage.clipsToBounds = true
        wv.frame = stage.bounds
        wv.autoresizingMask = [.flexibleWidth,.flexibleHeight]
        stage.addSubview(wv)
        return stage
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        let coord = context.coordinator
        guard coord.isCurrent, paper != coord.lastPaper else { return }
        coord.lastPaper = paper
        coord.bridge?.emit(event: "settings.updated", data: .object(["pdfPaperColor": .string(paper.rawValue)]))
    }

    static func dismantleUIView(_ stage: UIView, coordinator: Coordinator) {
        NotificationCenter.default.removeObserver(coordinator)
        coordinator.bridge?.releasePaperSurface()
        coordinator.bridge?.menuPresenter.dismiss()
        coordinator.bridge?.webView?.stopLoading()
        coordinator.bridge?.webView?.configuration.userContentController.removeScriptMessageHandler(forName: "texline")
    }

    @MainActor
    final class Coordinator: NSObject, UIPencilInteractionDelegate, UIGestureRecognizerDelegate {
        let transport: RemoteRpcTransport
        let workspaceID: UUID
        weak var bridge: TeXlineWebViewBridge?
        var lastPaper = PadPaper.current
        var latestPdf: (path: String, data: Data)?
        var presentReview: ((PaperReview) -> Void)?
        var isCurrent: Bool { transport.workspaceID == workspaceID }

        init(transport: RemoteRpcTransport, workspaceID: UUID) {
            self.transport = transport
            self.workspaceID = workspaceID
        }

        @objc func keyboard(_ note: Notification) {
            guard isCurrent, let view = bridge?.webView, let window = view.window,
                  let rect = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            let frame = window.convert(rect, from: window.screen.coordinateSpace)
            let typing = frame.intersection(window.bounds).height > 110
            view.evaluateJavaScript("document.documentElement.classList.toggle('pad-typing', \(typing))", completionHandler: nil)
        }

        @objc func zoom(_ pinch: UIPinchGestureRecognizer) {
            guard let view = bridge?.webView, isCurrent else { return }
            let kind: String
            switch pinch.state {
            case .began: kind = "begin"
            case .changed: kind = "change"
            case .ended: kind = "end"
            default: kind = "cancel"
            }
            AppleInteractions.gesture(view, kind: kind, point: pinch.location(in: view), scale: pinch.scale)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer
        }

        private func pencilAction(_ action: UIPencilPreferredAction, tools: Bool) {
            guard isCurrent, action != .ignore else { return }
            if #available(iOS 17.5, *), action == .runSystemShortcut { return }
            let command = tools ? "tools" : "cite"
            bridge?.webView?.evaluateJavaScript("window.__texlinePencil?.('\(command)')", completionHandler: nil)
        }

        func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
            pencilAction(UIPencilInteraction.preferredTapAction, tools: false)
        }

        @available(iOS 17.5, *)
        func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
            pencilAction(UIPencilInteraction.preferredTapAction, tools: false)
        }

        @available(iOS 17.5, *)
        func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
            if squeeze.phase == .ended { pencilAction(UIPencilInteraction.preferredSqueezeAction, tools: true) }
        }

        func handleRpc(_ req: RpcRequest) async throws -> JSONValue {
            guard isCurrent else { throw URLError(.cancelled) }
            // Single-window local handling on iPadOS; all TeX / file / SyncTeX RPCs proxy to the desktop Companion.
            switch req.method {
            case "settings.save":
                var patch = req.params.object("__patch") ?? req.params.object("patch")
                    ?? req.params.object("settings") ?? req.params
                PadAppearance.consume(&patch)
                if patch.isEmpty { return rpcOk() }
                return try await transport.call(method: req.method, params: ["__patch": .object(patch)])
            case "ipad.markup":
                guard let path = req.params["path"]?.stringValue else { throw URLError(.badURL) }
                let data: Data
                if let latestPdf, latestPdf.path == path { data = latestPdf.data }
                else { data = try await transport.fetchPdf(path: path) }
                guard isCurrent, let presentReview else { throw URLError(.cancelled) }
                let file = ReviewFile(path: path, bytes: data, page: req.params.int("page", default: 1),
                                      workspace: workspaceID, host: transport.profile.host + ":" + String(transport.profile.port)) { [weak self] page in
                    guard let self, self.isCurrent, self.latestPdf?.path == path else { return }
                    self.bridge?.webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('pad-review-return',{detail:\(page)}))", completionHandler: nil)
                }
                bridge?.webView?.endEditing(true)
                presentReview(try PaperReview(file: file))
                return rpcOk()
            case "window.close":
                transport.finishWorkspaceClose()
                return rpcOk()
            case "window.closePdf", "window.minimize", "window.toggleMaximize",
                 "window.setFullscreen", "window.setTitle", "window.sideBySide",
                 "window.startDrag", "window.startResize", "window.focusEditor",
                 "window.setBounds":
                return rpcOk()
            case "window.getBounds":
                return .object(["open": .bool(true), "x": .number(0), "y": .number(0), "width": .number(1024), "height": .number(768), "maximized": .bool(true)])
            case "window.pdfForwardSync":
                bridge?.emit(event: "pdf.highlightSync", data: .object(req.params))
                return rpcOk()
            case "window.editorInverseSync":
                bridge?.emit(event: "editor.inverseSync", data: .object(req.params))
                return rpcOk()
            case "window.editorPointToCite":
                bridge?.emit(event: "editor.pointToCite", data: .object(req.params))
                return rpcOk()
            case "window.pdfCiteResult":
                bridge?.emit(event: "pdf.citeResult", data: .object(req.params))
                return rpcOk()
            case "shell.openExternal":
                if let s = req.params["url"]?.stringValue, let url = URL(string: s),
                   ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") {
                    await UIApplication.shared.open(url)
                }
                return rpcOk()
            default:
                var result = try await transport.call(method: req.method, params: req.params)
                if req.method == "app.init", var obj = result.objectValue {
                    // Keep all three modes in a single workspace on iPadOS.
                    obj["settings"] = .object(PadAppearance.localSettings(obj["settings"]?.objectValue ?? [:]))
                    result = .object(obj)
                }
                return result
            }
        }
    }
}
