import SwiftUI
import VisionKit
import AVFoundation

private enum Desktop: String, CaseIterable {
    case mac = "Mac", windows = "Windows"
    var path: String { self == .mac ? "「显示」→「iOS 联动」" : "右上角「…」→「查看」→「iOS 联动」" }
    var shortcut: String { self == .mac ? "⌥⌘I" : "Ctrl + Alt + I" }
}

/// A small, non-interactive replica of the desktop menu, never a sample pairing QR.
private struct MenuPreview: View {
    let computer: Desktop
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 16) {
                if computer == .mac {
                    Image(systemName: "apple.logo")
                    Text("TeXline").bold()
                    Text("文件")
                    Text("编辑")
                    Text("显示").fontWeight(.semibold).padding(.horizontal, 10).padding(.vertical, 6)
                        .background(.primary.opacity(0.09), in: RoundedRectangle(cornerRadius: 6))
                    Spacer(minLength: 0)
                } else {
                    Text("TeXline").bold()
                    Spacer(minLength: 0)
                    Image(systemName: "play")
                    Image(systemName: "rectangle.split.2x1")
                    Image(systemName: "ellipsis").padding(10)
                        .background(.primary.opacity(0.09), in: RoundedRectangle(cornerRadius: 6))
                    Text("−    □    ×").padding(.trailing, 12)
                }
            }.foregroundStyle(.primary.opacity(0.82)).padding(.leading, 17)
            .frame(height: 40).background(.background)
            HStack {
                Spacer(minLength: 8)
                if computer == .windows {
                    Text("查看  ›").padding(.vertical, 7).padding(.horizontal, 10)
                        .background(.background, in: RoundedRectangle(cornerRadius: 6))
                }
                HStack(spacing: 20) {
                    Text("iOS 联动…").fontWeight(.medium)
                    Text(computer.shortcut)
                }
                .padding(.horizontal, 14).padding(.vertical, 7)
                .foregroundStyle(.white).background(Color.blue, in: RoundedRectangle(cornerRadius: 6))
                .padding(5).background(.background, in: RoundedRectangle(cornerRadius: 10))
                .shadow(color: .black.opacity(0.15), radius: 8, y: 4)
                .overlay(alignment: .bottom) {
                    Image(systemName: "cursorarrow").font(.system(size: 23, weight: .bold))
                        .foregroundStyle(.black).shadow(color: .white, radius: 1).offset(x: 1, y: 12)
                }
                Spacer(minLength: 8).frame(maxWidth: computer == .mac ? 82 : 20)
            }
            Spacer(minLength: 14)
        }
        .font(.system(size: 14)).lineLimit(1).minimumScaleFactor(0.75)
        .background(Color.blue.opacity(scheme == .dark ? 0.23 : 0.095))
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(.primary.opacity(0.08)))
        .accessibilityHidden(true).allowsHitTesting(false)
    }
}

struct PairingSheetView: View {
    @ObservedObject var transport: RemoteRpcTransport
    @Binding var isPresented: Bool
    var onConnect: () -> Void = {}

    private enum Page { case guide, confirm, manual, alternatives, help, privacy }
    @State private var page: Page = .guide
    @State private var computer: Desktop = .mac
    @State private var selected = CompanionProfile()
    @State private var host = ""
    @State private var port = "17921"
    @State private var token = ""
    @State private var tls = false
    @State private var scanning = false
    @State private var wrongCode = false
    @State private var cameraNotice = ""
    @Environment(\.openURL) private var openURL
    @State private var requesting = false
    @State private var waiting = false
    @State private var feedback = ""
    @State private var confirmForget = false
    @Environment(\.dynamicTypeSize) private var typeSize

    private var title: String {
        switch page {
        case .guide: "连接电脑"
        case .confirm: active ? "已连接" : "确认电脑"
        case .manual: "手动输入"
        case .alternatives: "其他连接方式"
        case .help: "找不到二维码？"
        case .privacy: "隐私政策"
        }
    }
    private var active: Bool { selected == transport.profile && transport.connectionState == .connected }
    private var previous: Page {
        switch page {
        case .manual, .privacy: .alternatives
        default: .guide
        }
    }
    private func show(_ target: Page) { feedback = ""; page = target }
    private func confirm(_ profile: CompanionProfile) {
        selected = profile
        token = ""
        show(.confirm)
    }

    private func connect() {
        guard selected.wsURL != nil else { show(.guide); return }
        if active { isPresented = false; return }
        if transport.workspaceID != nil && selected != transport.profile {
            // Let the editor present its existing unsaved-document dialog.
            isPresented = false
            onConnect()
        } else { waiting = true }
        feedback = ""
        transport.saveAndConnect(selected)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    switch page {
                    case .guide: guide
                    case .confirm: confirmation
                    case .manual: manual
                    case .alternatives: alternatives
                    case .help: help
                    case .privacy: Text(ApplePrivacy.notice)
                    }
                    if !feedback.isEmpty {
                        Label(feedback, systemImage: "exclamationmark.circle")
                            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: 460, alignment: .leading)
                .padding(.horizontal, 24).padding(.vertical, 16)
                .frame(maxWidth: .infinity)
                .id(page)
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.basedOnSize)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if page == .guide || page == .confirm {
                    footer.frame(maxWidth: 460).padding(.horizontal, 24).padding(.vertical, 10)
                        .frame(maxWidth: .infinity).background(.bar)
                }
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if page != .guide && !waiting {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { show(previous) } label: { Label("返回", systemImage: "chevron.left") }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        if waiting && transport.workspaceID == nil { transport.disconnect() }
                        isPresented = false
                    } label: { Label(waiting ? "取消连接" : "关闭", systemImage: "xmark") }
                }
            }
        }
        .interactiveDismissDisabled(waiting)
        .sheet(isPresented: $scanning) { camera }
        .alert("移除已保存的电脑和令牌？", isPresented: $confirmForget) {
            Button("取消", role: .cancel) {}
            Button("移除", role: .destructive) { isPresented = false; transport.forgetHost() }
        }
        .onDisappear { transport.pairingDraft = nil }
        .onChange(of: page) { old, next in
            if old == .manual { token = "" }
            if next == .guide { cameraNotice = "" }
        }
        .onChange(of: transport.pairingDraft, initial: true) { _, draft in
            if let draft {
                scanning = false
                waiting = false
                confirm(draft)
            } else if transport.profile.isConfigured {
                confirm(transport.profile)
                if case .error = transport.connectionState { feedback = retryHint }
            }
        }
        .onChange(of: transport.connectionState) { _, state in
            guard selected == transport.profile else { return }
            if state == .connected { feedback = "" }
            guard waiting else { return }
            switch state {
            case .connected:
                waiting = false
                isPresented = false
                onConnect()
            case .error:
                waiting = false
                feedback = retryHint
            default: break
            }
        }
    }

    private var retryHint: String {
        "未能连接，请确认两台设备在同一网络，电脑仍在共享，并允许 TeXline 访问本地网络"
    }

    private var guide: some View {
        VStack(alignment: .leading, spacing: 21) {
            Picker("电脑系统", selection: $computer) {
                ForEach(Desktop.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented)
            step(1, "在电脑上打开 TeXline", "两台设备连同一 Wi-Fi，打开已保存的文稿")
            step(2, computer.path, "或在电脑上按 " + (computer == .mac ? "Option + Command + I" : computer.shortcut))
            if !typeSize.isAccessibilitySize { MenuPreview(computer: computer).frame(height: 108) }
            step(3, "点「配对并记住」", "轻点下方扫描按钮，用后置相机对准电脑上的二维码")
            Button { show(.help) } label: { Text("找不到二维码？").frame(minHeight: 44).contentShape(Rectangle()) }
        }
    }

    private func step(_ index: Int, _ heading: String, _ note: String) -> some View {
        HStack(alignment: .top, spacing: 13) {
            Text(String(index)).font(.subheadline.bold()).foregroundStyle(Color.accentColor)
                .frame(width: 26, height: 26).background(Color.accentColor.opacity(0.1), in: Circle())
            VStack(alignment: .leading, spacing: 5) {
                Text(heading).font(.headline)
                Text(note).foregroundStyle(.secondary).font(.subheadline)
            }.fixedSize(horizontal: false, vertical: true)
        }.accessibilityElement(children: .combine)
    }

    @ViewBuilder private var footer: some View {
        VStack(spacing: 4) {
            if page == .guide {
                Button(action: startCamera) {
                    Label("扫描电脑二维码", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity, minHeight: 28)
                }
                .buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule)
                .disabled(requesting).accessibilityIdentifier("pair.scan")
                secondaryAction("粘贴链接或手动连接") { show(.alternatives) }
            } else {
                Button(action: { if !waiting { connect() } }) {
                    HStack(spacing: 10) {
                        if waiting { ProgressView().tint(.white) }
                        Text(waiting ? "正在连接" : active ? "返回" : feedback.isEmpty ? "连接" : "重试")
                    }.frame(maxWidth: .infinity, minHeight: 28)
                }
                .buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule)
                .allowsHitTesting(!waiting)
                .accessibilityIdentifier(waiting ? "pair.progress" : "pair.confirm")
                secondaryAction(active ? "连接其他电脑" : "重新扫码") { show(.guide) }
                    .disabled(waiting).opacity(waiting ? 0 : 1).accessibilityHidden(waiting)
            }
        }
    }

    private func secondaryAction(_ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
    }

    private var confirmation: some View {
        VStack(spacing: 24) {
            Image(systemName: active ? "checkmark.circle.fill" : "desktopcomputer")
                .font(.system(size: 54, weight: .light)).foregroundStyle(active ? Color.green : Color.accentColor)
            VStack(spacing: 9) {
                Text(selected.host).font(.title2.bold()).textSelection(.enabled)
                Text("端口 " + String(selected.port)).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
            }
            if !active {
                Text(selected.useTLS ? "请确认这是你的电脑" : "请核对电脑地址，仅在可信网络中连接\n文稿、PDF 和令牌将以明文传输")
                    .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            if !waiting && transport.hasSavedProfile && transport.pairingDraft == nil && selected == transport.profile {
                Button("移除配对", role: .destructive) { confirmForget = true }.frame(minHeight: 44)
            }
        }.frame(maxWidth: .infinity).padding(.top, 28)
    }

    private var manual: some View {
        VStack(spacing: 16) {
            TextField("主机地址", text: $host).keyboardType(.URL)
            TextField("端口", text: $port).keyboardType(.numberPad)
            SecureField("访问令牌", text: $token)
            Toggle("启用 TLS", isOn: $tls)
            Button("下一步") {
                let value = CompanionProfile(host: host, port: Int(port) ?? 0, useTLS: tls, token: token)
                guard value.wsURL != nil else {
                    feedback = "请检查地址、端口和令牌，公网连接须启用 TLS"
                    return
                }
                confirm(value)
            }.buttonStyle(.borderedProminent).controlSize(.large)
        }
        .autocorrectionDisabled().textInputAutocapitalization(.never).textFieldStyle(.roundedBorder)
        .onChange(of: [host, port, String(tls)]) { _, _ in
            if !token.isEmpty { token = ""; feedback = "地址已更改，请重新输入令牌" }
        }
    }

    private var alternatives: some View {
        VStack(alignment: .leading, spacing: 18) {
            if !cameraNotice.isEmpty {
                Text(cameraNotice).font(.callout).foregroundStyle(.secondary)
                if AVCaptureDevice.authorizationStatus(for: .video) == .denied,
                   let settings = URL(string: UIApplication.openSettingsURLString) {
                    Button("打开设置") { openURL(settings) }.frame(minHeight: 44)
                }
                Divider()
            }
            Text("在电脑点「复制配对链接」，把链接复制到此设备后粘贴")
                .fixedSize(horizontal: false, vertical: true)
            PasteButton(payloadType: String.self) { strings in
                guard let raw = strings.first, let parsed = CompanionProfile.parsePairingURI(raw) else {
                    feedback = "链接无效，请从电脑的「iOS 联动」重新复制"
                    return
                }
                confirm(parsed)
            }.buttonBorderShape(.capsule).labelStyle(.titleAndIcon).controlSize(.large)
            Divider()
            Button("手动输入") { show(.manual) }.frame(minHeight: 44)
            Button("隐私政策") { show(.privacy) }.frame(minHeight: 44)
            if transport.hasSavedProfile {
                Button("移除配对", role: .destructive) { confirmForget = true }.frame(minHeight: 44)
            }
        }
    }

    private var help: some View {
        VStack(alignment: .leading, spacing: 22) {
            step(1, "没有「iOS 联动」",
                 computer == .mac ? "请使用 Mac 构建 4 或更新版本，在编辑器顶部的「显示」菜单中查找" :
                 "请使用支持联动的 Windows 版，在编辑器菜单的「查看」中查找")
            step(2, "只有「重新连接」", "在电脑上重新连接，再点「重新扫码」显示二维码")
            step(3, "没有出现二维码", "如果显示「选择文件」，先选择文稿，Mac 直发版和 Windows 安装版已内置运行时，旧版或沙盒版提示缺少 Node.js 时请安装 24 或更新版本")
            Button("改用配对链接") { show(.alternatives) }.frame(minHeight: 44)
        }
    }

    private func startCamera() {
        cameraNotice = ""
        guard DataScannerViewController.isSupported else {
            page = .alternatives
            cameraNotice = "这台设备不支持应用内扫码，可用系统相机扫描或粘贴链接"
            return
        }
        requesting = true
        Task { @MainActor in
            defer { requesting = false }
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard isPresented, page == .guide else { return }
            guard allowed, DataScannerViewController.isAvailable else {
                page = .alternatives
                cameraNotice = allowed ? "相机暂时不可用，请粘贴配对链接" : "未获得相机权限，可在系统设置中允许使用相机"
                return
            }
            feedback = ""
            wrongCode = false
            scanning = true
        }
    }

    private var camera: some View {
        NavigationStack {
            PairScanner(finish: { value in
                scanning = false
                if let value { confirm(value) }
                else { page = .alternatives; cameraNotice = "相机不可用，请粘贴配对链接" }
            }, unrecognized: { wrongCode = true })
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 12) {
                    Text(wrongCode ? "请扫描 TeXline「iOS 联动」中的二维码" : "将电脑上的二维码完整放入画面")
                        .font(.headline).multilineTextAlignment(.center)
                    Button("找不到二维码？") { scanning = false; show(.help) }
                        .frame(minHeight: 44)
                }.padding().frame(maxWidth: .infinity).background(.regularMaterial)
            }
            .navigationTitle("扫描电脑二维码").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { scanning = false } } }
        }
    }
}
