import SwiftUI
import UIKit
import WebKit
import UniformTypeIdentifiers
import AVFoundation
import VisionKit

// Keep the iPadOS 17-compatible SwiftUI property wrapper across SDK generations.
private typealias ViewState<Value> = SwiftUI.State<Value>

/// Hosts TeXline's full CodeMirror + PDF.js web app inside a native iPadOS WKWebView,
/// paired with native iPadOS 26 Liquid Glass connection chrome and remote companion RPC forwarding.
public struct iPadWorkspaceView: View {
    @ObservedObject public var transport: RemoteRpcTransport
    @ViewState private var showPairingSheet = false
    @ViewState private var enterAfterPair = false
    @ViewState private var review: PaperReview?
    @StateObject private var library = LocalLibrary()
    @ViewState private var libraryVisible = false
    @ViewState private var openFile = false
    @ViewState private var role: String?
    @ViewState private var focused = false
    @Environment(\.scenePhase) private var phase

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
            PairingSheetView(transport: transport, isPresented: $showPairingSheet, onConnect: { enterAfterPair = true })
        }
        .onChange(of: transport.pairingDraft, initial: true) { _, draft in
            if draft != nil && review == nil { showPairingSheet = true }
        }
        .onChange(of: phase) { _, phase in
            if phase == .active { transport.resumeIfNeeded() }
        }
        .onChange(of: transport.workspaceID) { _, _ in focused = false }
        .onChange(of: transport.connectionState) { _, state in
            if state == .connected && review == nil && transport.workspaceID != nil && !showPairingSheet {
                // Keep the offline library visible on background reconnects.
                if enterAfterPair { libraryVisible = false }
                enterAfterPair = false
            }
            if case .error = state { enterAfterPair = false }
        }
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
            Divider()
            Button { showPairingSheet = true } label: { Label("远程主机", systemImage: "link") }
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
        .accessibilityLabel("远程主机")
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
    override var keyCommands: [UIKeyCommand]? {
        let items = [("1", "源码", "source"), ("2", "并排", "split"), ("3", "阅读", "read"), ("m", "手写批注", "ink")]
        return (super.keyCommands ?? []) + items.compactMap { key, title, action in
            if key == "2", bounds.width < 820 { return nil }
            let command = UIKeyCommand(title: title, action: #selector(runWorkspace(_:)), input: key,
                                       modifierFlags: key == "m" ? [.command, .shift] : [.command, .alternate],
                                       propertyList: action)
            return command
        }
    }

    @objc private func runWorkspace(_ sender: UIKeyCommand) {
        guard let name = sender.propertyList as? String else { return }
        Task { _ = try? await callAsyncJavaScript("window.__texlineCommand?.(name)", arguments: ["name": name], in: nil, contentWorld: .page) }
    }
}

private struct TeXlineiPadWebView: UIViewRepresentable {
    let transport: RemoteRpcTransport
    let workspaceID: UUID
    @Binding var focused: Bool
    @Binding var review: PaperReview?

    func makeCoordinator() -> Coordinator {
        Coordinator(transport: transport, workspaceID: workspaceID)
    }

    func makeUIView(context: Context) -> WKWebView {
        let coord = context.coordinator
        let distDir = Bundle.main.resourceURL?.appendingPathComponent("dist")
        let bridge = TeXlineWebViewBridge(role: "editor", generation: 1) { req, _ in
            try await coord.handleRpc(req)
        }
        coord.bridge = bridge
        coord.presentReview = { review = $0 }
        transport.onServerEvent = { [weak bridge] ev, data in
            bridge?.emit(event: ev, data: data)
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
        wv.scrollView.bounces = false
        wv.isOpaque = false
        wv.backgroundColor = .systemBackground
        bridge.webView = wv
        transport.chooseRole = { [weak wv] action in
            guard let wv else { return }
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
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        NotificationCenter.default.removeObserver(coordinator)
        coordinator.bridge?.menuPresenter.dismiss()
        view.stopLoading()
        view.configuration.userContentController.removeScriptMessageHandler(forName: "texline")
    }

    @MainActor
    final class Coordinator: NSObject, UIPencilInteractionDelegate, UIGestureRecognizerDelegate {
        let transport: RemoteRpcTransport
        let workspaceID: UUID
        weak var bridge: TeXlineWebViewBridge?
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
            let kind = pinch.state == .began ? "begin" : pinch.state == .changed ? "change" : "end"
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
                    var settings = obj["settings"]?.objectValue ?? [:]
                    settings["windowLayoutMode"] = .string("single")
                    obj["settings"] = .object(settings)
                    result = .object(obj)
                }
                return result
            }
        }
    }
}

struct PairingSheetView: View {
    @ObservedObject var transport: RemoteRpcTransport
    @Binding var isPresented: Bool
    var onConnect: () -> Void = {}

    @ViewState private var host: String = ""
    @ViewState private var portText: String = "17921"
    @ViewState private var token: String = ""
    @ViewState private var useTLS: Bool = false
    @ViewState private var advanced = false
    @ViewState private var scanning = false
    @ViewState private var feedback: String = ""

    @ViewState private var confirmForget = false
    private var candidate: CompanionProfile {
        CompanionProfile(host: host, port: Int(portText) ?? 0, useTLS: useTLS, token: token)
    }
    private func fill(_ profile: CompanionProfile) {
        host = profile.host
        portText = String(profile.port)
        token = profile.token
        useTLS = profile.useTLS
        feedback = ""
        advanced = false
    }

    private func connect() {
        let next = CompanionProfile(host: host, port: Int(portText) ?? 0, useTLS: useTLS, token: token)
        guard next.wsURL != nil else { feedback = "请检查主机地址和端口，公网连接须启用 TLS"; return }
        transport.pairingDraft = nil
        isPresented = false
        onConnect()
        transport.saveAndConnect(next)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if candidate.isConfigured {
                        Label("\(host):\(portText)", systemImage: "desktopcomputer")
                            .font(.headline).textSelection(.enabled)
                        if !useTLS {
                            Label("仅连接可信电脑，局域网内的文稿、PDF 和令牌以明文传输", systemImage: "lock.open")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        Button("连接", action: connect)
                            .frame(maxWidth: .infinity).buttonStyle(.borderedProminent).controlSize(.large)
                    } else {
                        Label("连接 Mac 或 Windows", systemImage: "qrcode.viewfinder").font(.headline)
                        Text("在电脑打开文稿，Mac 按 ⌘⌥I，Windows 按 Ctrl+Alt+I，选择「配对并记住」")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                Section {
                    if DataScannerViewController.isSupported {
                        Button {
                            Task { @MainActor in
                                if await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable {
                                    scanning = true
                                } else { feedback = "相机不可用，请粘贴电脑端的配对链接" }
                            }
                        } label: { Label("扫描电脑二维码", systemImage: "qrcode.viewfinder") }
                    }
                    PasteButton(payloadType: String.self) { strings in
                        guard let raw = strings.first, let parsed = CompanionProfile.parsePairingURI(raw) else {
                            feedback = "请粘贴电脑端复制的配对链接"
                            return
                        }
                        fill(parsed)
                    }.buttonBorderShape(.capsule).labelStyle(.titleAndIcon)
                    DisclosureGroup("手动输入", isExpanded: $advanced) {
                        TextField("主机地址", text: $host)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        TextField("端口", text: $portText)
                            .keyboardType(.numberPad)
                        SecureField("访问令牌", text: $token)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Toggle("启用 TLS", isOn: $useTLS)
                    }
                } header: {
                    Text("配对链接")
                }
                .onChange(of: [host, portText, String(useTLS)]) { _, _ in
                    let saved = transport.profile
                    if !saved.token.isEmpty && token == saved.token &&
                        (host != saved.host || portText != String(saved.port) || useTLS != saved.useTLS) {
                        token = ""
                        feedback = "主机已更改，请重新输入令牌"
                    }
                }

                Section {
                    NavigationLink("隐私政策") {
                        ScrollView { Text(ApplePrivacy.notice).frame(maxWidth: 580, alignment: .leading).padding() }
                            .navigationTitle("隐私政策")
                    }
                    if transport.hasSavedProfile {
                        Button("移除配对", role: .destructive) { confirmForget = true }
                    }
                }
                if !feedback.isEmpty || !transport.lastErrorText.isEmpty {
                    Section("状态") {
                        Text(feedback.isEmpty ? transport.lastErrorText : feedback)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .sheet(isPresented: $scanning) {
                NavigationStack {
                    PairScanner { profile in
                        scanning = false
                        if let profile { fill(profile) }
                        else { feedback = "扫描不可用，请粘贴配对链接" }
                    }
                    .navigationTitle("扫描电脑二维码")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("取消") { scanning = false } }
                    }
                }
            }
            .alert("移除已保存的主机和令牌？", isPresented: $confirmForget) {
                Button("取消", role: .cancel) {}
                Button("移除", role: .destructive) { isPresented = false; transport.forgetHost() }
            }
            .navigationTitle("远程主机")
            .onDisappear { transport.pairingDraft = nil }
            .presentationDetents([.large])
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { isPresented = false }
                }
            }
            .onChange(of: transport.pairingDraft, initial: true) { _, draft in
                fill(draft ?? transport.profile)
            }
        }
    }
}
