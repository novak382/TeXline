import SwiftUI
import PDFKit
import PencilKit
import UIKit
import UniformTypeIdentifiers

struct DeliveryRequest: Identifiable {
    let id = UUID()
    let target: DesktopTarget
    let workspace: UUID
    let papers: [LocalPaper]
    @MainActor init?(_ transport: RemoteRpcTransport, items: [LocalPaper]) {
        guard transport.connectionState == .connected, let target = DesktopTarget(transport),
              let workspace = transport.workspaceID, !items.isEmpty else { return nil }
        self.target = target
        self.workspace = workspace
        self.papers = items
    }
    var description: String {
        let names = papers.prefix(4).map(\.title).joined(separator: "、")
        return "\(names)\(papers.count > 4 ? " 等" : "")\n\(target.label)\nTeXline Reviews" +
               (target.tls ? "" : "\n未加密连接，仅限可信局域网")
    }
}

struct LibraryView: View {
    @ObservedObject var library: LocalLibrary
    @ObservedObject var transport: RemoteRpcTransport
    @Binding var openFile: Bool
    @Binding var pairing: Bool
    @Binding var review: PaperReview?
    let enter: (String) -> Void
    @SwiftUI.State private var remove: LocalPaper?
    @SwiftUI.State private var request: DeliveryRequest?
    @SwiftUI.State private var pendingOnly = false
    @SwiftUI.State private var filter = ""
    @SwiftUI.State private var progress = ""

    private var shown: [LocalPaper] {
        (pendingOnly ? library.pending : library.papers).filter { filter.isEmpty || $0.title.localizedCaseInsensitiveContains(filter) }
    }

    private func send(_ items: [LocalPaper]) {
        if let next = DeliveryRequest(transport, items: items) {
            request = next
        } else { pairing = true }
    }

    private func confirm(_ value: DeliveryRequest) async {
        library.busy = true
        defer { library.reload(); library.busy = false; progress = "" }
        var count = 0
        var failures: [String] = []
        for paper in value.papers {
            progress = "正在同步 " + paper.title
            do {
                let model = try PaperReview(file: LocalPaper.read(paper.folder).open())
                try await model.syncCopy(transport, to: value.target, workspace: value.workspace)
                count += 1
            } catch { failures.append(paper.title + " · " + error.localizedDescription) }
        }
        library.message = failures.isEmpty ? "已同步 \(count) 份至电脑的 TeXline Reviews" :
            "已同步 \(count) 份，\(failures.count) 份仍待同步\n" + failures.prefix(3).joined(separator: "\n")
        if failures.isEmpty { pendingOnly = false }
    }

    var body: some View {
        Group {
            if library.papers.isEmpty && transport.workspaceID == nil {
                welcome
            } else {
                collection
            }
        }
        .tint(.accentColor)
        .disabled(library.busy)
        .overlay {
            if library.busy {
                ProgressView(progress.isEmpty ? "正在导入" : progress)
                    .padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20))
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: pendingOnly)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: library.busy)
        .alert("移除本机文稿", isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), presenting: remove) { item in
            Button("移除", role: .destructive) { library.remove(item); if library.pending.isEmpty { pendingOnly = false } }
            Button("取消", role: .cancel) {}
        } message: { value in Text(value.title + (value.pending ? " 的待同步批注也将移除" : " 及本机批注将被移除")) }
        .alert("同步 PDF 副本到电脑", isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }), presenting: request) { value in
            Button("同步 \(value.papers.count) 份") { Task { await confirm(value) } }
            Button("取消", role: .cancel) {}
        } message: { value in Text(value.description) }
    }

    @Environment(\.colorScheme) private var appearance
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var wordmark: some View {
        HStack(alignment: .lastTextBaseline, spacing: 2) {
            Text("TeXline").font(.system(size: 36, weight: .bold)).tracking(-1.2)
            Rectangle().fill(Color.accentColor).frame(width: 18, height: 4).accessibilityHidden(true)
        }
    }

    private var welcome: some View {
        GeometryReader { geo in
            let wide = geo.size.width >= 720 && !typeSize.isAccessibilitySize
            ScrollView {
                VStack(alignment: .leading, spacing: wide ? 32 : 22) {
                    HStack { wordmark; Spacer(); AppearanceMenu() }
                    let layout = wide ? AnyLayout(HStackLayout(spacing: 22)) : AnyLayout(VStackLayout(spacing: 16))
                    layout {
                        startButton(true, wide: wide, small: geo.size.width < 430)
                        startButton(false, wide: wide, small: geo.size.width < 430)
                    }
                }
                .frame(maxWidth: wide ? 880 : 460)
                .padding(.horizontal, wide ? 44 : 20)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity, minHeight: geo.size.height, alignment: .center)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }

    private var connecting: Bool { transport.connectionState == .connecting }
    private var connectTitle: String {
        if connecting { return "正在连接" }
        if case .error = transport.connectionState { return "重新连接" }
        return "连接电脑"
    }
    private var connectHint: String {
        if case .error = transport.connectionState { return "未连接，轻点检查配对" }
        return transport.profile.isConfigured ? transport.profile.host : "扫码联动 Mac 或 Windows"
    }

    private func startButton(_ computer: Bool, wide: Bool, small: Bool) -> some View {
        let dark = appearance == .dark
        let wash = computer ? Color(red: 0.89, green: 0.93, blue: 1) : Color(red: 0.954, green: 0.952, blue: 0.94)
        let night = computer ? Color(red: 0.08, green: 0.13, blue: 0.23) : Color(white: 0.115)
        let layout = wide ? AnyLayout(VStackLayout(alignment: .leading, spacing: 18)) :
                            AnyLayout(HStackLayout(spacing: 12))
        return Button {
            if computer { pairing = true } else { openFile = true }
        } label: {
            layout {
                if !typeSize.isAccessibilitySize {
                    LibraryArt(computer: computer)
                        .aspectRatio(1.52, contentMode: .fit)
                        .frame(maxWidth: wide ? .infinity : (small ? 85 : 108), maxHeight: wide ? 236 : 92)
                }
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 7) {
                        Text(computer ? connectTitle : "打开 PDF").font(wide ? .title.bold() : .title3.bold())
                        Text(computer ? (small && !transport.profile.isConfigured ? "扫码配对" : connectHint) : (small ? "阅读和批注" : "在 iPad 上阅读和批注"))
                            .font(wide ? .body : .subheadline)
                            .foregroundStyle(.secondary).lineLimit(2).truncationMode(.middle)
                    }
                    Spacer(minLength: 0)
                    if computer && connecting { ProgressView() }
                    else if wide {
                        Image(systemName: "arrow.up.right").font(.title3.weight(.medium)).foregroundStyle(.secondary)
                    } else {
                        Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(.secondary)
                    }
                }
            }
            .padding(wide ? 32 : 18)
            .frame(maxWidth: .infinity, minHeight: wide ? 0 : 150)
            .background(dark ? night : wash, in: RoundedRectangle(cornerRadius: wide ? 32 : 24))
            .contentShape(.hoverEffect, RoundedRectangle(cornerRadius: wide ? 32 : 24))
        }
        .buttonStyle(.plain).hoverEffect(.highlight)
        .keyboardShortcut(computer ? "i" : "o", modifiers: computer ? [.command, .option] : .command)
        .accessibilityIdentifier(computer ? "start.pair" : "start.pdf")
    }

    private var collection: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if transport.workspaceID != nil {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 14) { roles }.fixedSize()
                            VStack(alignment: .leading) { roles }
                        }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
                    }
                    HStack(spacing: 12) {
                        Text("文稿").font(.title2.bold())
                        Spacer()
                        Button { openFile = true } label: { Label("打开 PDF", systemImage: "plus") }
                            .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
                            .keyboardShortcut("o")
                    }
                    if !library.pending.isEmpty {
                        HStack {
                            Button { pendingOnly.toggle() } label: {
                                Label(pendingOnly ? "全部文稿" : "\(library.pending.count) 份待同步",
                                      systemImage: pendingOnly ? "line.3.horizontal.decrease.circle.fill" : "clock.arrow.circlepath")
                            }
                            Spacer()
                            if transport.connectionState == .connected {
                                Button("同步到电脑") { send(shown.filter(\.pending)) }
                                    .disabled(!shown.contains(where: \.pending))
                            }
                        }.font(.callout.weight(.medium))
                    }
                    if library.papers.isEmpty {
                        ContentUnavailableView("还没有本机文稿", systemImage: "doc.richtext", description: Text("打开或拖入 PDF 就能开始批注"))
                    } else if shown.isEmpty {
                        ContentUnavailableView.search(text: filter)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 218, maximum: 330), spacing: 22)], alignment: .leading, spacing: 30) {
                            ForEach(shown) { paper in card(paper) }
                        }
                    }
                }.frame(maxWidth: 1030).padding(.horizontal, 24).padding(.vertical, 20).frame(maxWidth: .infinity)
            }
            .navigationTitle("TeXline")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { AppearanceMenu() }
                ToolbarItem(placement: .topBarLeading) {
                    Button { pairing = true } label: {
                        if transport.connectionState == .connected {
                            Image(systemName: "link.circle.fill").foregroundStyle(.green).accessibilityLabel("管理配对")
                        } else { Label(connectTitle, systemImage: "qrcode.viewfinder").labelStyle(.titleAndIcon) }
                    }.keyboardShortcut("i", modifiers: [.command, .option])
                }
            }
            .searchable(text: $filter, prompt: "搜索本机文稿")
        }
    }

    @ViewBuilder private var roles: some View {
        Button { enter("read") } label: { Label("阅读 PDF", systemImage: "doc.richtext") }
        Button { enter("source") } label: { Label("编辑源码", systemImage: "chevron.left.forwardslash.chevron.right") }
        Button { enter("split") } label: { Label("并排", systemImage: "rectangle.split.2x1") }
    }

    private func card(_ paper: LocalPaper) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                do { review = try library.open(paper) } catch { library.message = error.localizedDescription }
            } label: {
                VStack(alignment: .leading, spacing: 12) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 14).fill(Color(uiColor: .secondarySystemGroupedBackground))
                        if let preview = UIImage(contentsOfFile: paper.thumbnail.path) {
                            Image(uiImage: preview).resizable().scaledToFit().padding(14).shadow(color: .black.opacity(0.14), radius: 4, y: 2)
                        }
                    }.frame(height: 215)
                    Text(paper.title).font(.headline).lineLimit(1).truncationMode(.middle)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)
            HStack {
                Text("\(paper.page) / \(paper.pages)").monospacedDigit()
                Text(paper.pending ? "待同步" : paper.receipt != nil ? "已同步" : "本机").foregroundStyle(paper.pending ? Color.orange : .secondary)
                Spacer()
                Button {
                    do {
                        let model = try library.open(paper)
                        model.startWithInk = model.document.allowsCommenting
                        review = model
                    } catch { library.message = error.localizedDescription }
                } label: {
                    Image(systemName: "pencil.tip.crop.circle").font(.title3).frame(width: 40, height: 44)
                }.accessibilityLabel("直接批注")
                Menu {
                    if paper.pending { Button("同步到电脑") { send([paper]) } }
                    if let name = paper.delivered { Text("已发送 " + name) }
                    Button("移除本机文稿", role: .destructive) { remove = paper }
                } label: { Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 40) }.accessibilityLabel("文稿操作")
            }.font(.subheadline).foregroundStyle(.secondary)
        }
    }
}

// PDFKit controls the overlay life cycle. No entire exported PDF or per-page bitmap
// cache is needed for an ordinary local manuscript.
@MainActor final class ReaderInk: UIView {
    private let region: CGRect
    private let size: CGSize
    private let image = UIImageView()
    private let data: Data
    var loaded: Bool { image.image != nil }

    init?(page: PDFPage, data: Data) {
        let rect = PaperReview.rect(page)
        guard let drawing = try? PKDrawing(data:data) else { return nil }
        let region = drawing.bounds.insetBy(dx:-2,dy:-2).intersection(rect)
        guard rect.width > 0, rect.height > 0, rect.width.isFinite, rect.height.isFinite,
              !region.isNull, !region.isEmpty else { return nil }
        self.region = region
        size = rect.size
        self.data = data
        super.init(frame:rect)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        overrideUserInterfaceStyle = .light
        addSubview(image)
        display(drawing)
    }
    required init?(coder: NSCoder) { nil }
    override func layoutSubviews() {
        super.layoutSubviews()
        image.frame = region.applying(.init(scaleX:bounds.width/size.width, y:bounds.height/size.height))
    }
    func display(_ drawing: PKDrawing? = nil) {
        guard !loaded, let ink = drawing ?? (try? PKDrawing(data:data)) else { return }
        let scale = min(4, 1800 / max(region.width,region.height), sqrt(2_000_000 / (region.width * region.height)))
        image.image = ink.image(from:region, scale:scale)
    }
    func releaseImage() { image.image = nil }
}

struct LocalReader: UIViewRepresentable {
    let document: PDFDocument
    let review: PaperReview
    let page: Int
    let onPage: (Int) -> Void
    let onMarkup: () -> Void
    let onTap: () -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.backgroundColor = .systemGroupedBackground
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        if document === review.document && review.hasInk {
            view.pageOverlayViewProvider = context.coordinator
        }
        view.document = document
        view.autoScales = true
        if let target = document.page(at: page) { view.go(to: target) }
        let c = context.coordinator
        let pencil = UIPencilInteraction()
        pencil.delegate = c
        view.addInteraction(pencil)
        let tap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.toggle))
        tap.cancelsTouchesInView = false
        tap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        let pen = UITapGestureRecognizer(target: c, action: #selector(Coordinator.write(_:)))
        pen.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        view.addGestureRecognizer(tap)
        view.addGestureRecognizer(pen)
        NotificationCenter.default.addObserver(c, selector: #selector(Coordinator.moved(_:)), name: .PDFViewPageChanged, object: view)
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {
        if context.coordinator.shown != page, let dest = document.page(at: page) {
            context.coordinator.shown = page
            view.go(to: dest)
        }
    }
    static func dismantleUIView(_ view: PDFView, coordinator: Coordinator) {
        coordinator.closed = true
        NotificationCenter.default.removeObserver(coordinator)
        view.document = nil
        view.pageOverlayViewProvider = nil
    }

    @MainActor final class Coordinator: NSObject, UIPencilInteractionDelegate, @preconcurrency PDFPageOverlayViewProvider {
        let owner: LocalReader
        var shown: Int
        var closed = false
        init(_ owner: LocalReader) { self.owner = owner; shown = owner.page }
        func pdfView(_ view: PDFView, overlayViewFor page: PDFPage) -> UIView? {
            guard !closed, owner.document === owner.review.document, page.document === owner.document,
                  let data = owner.review.savedInk(on:owner.document.index(for:page)) else { return nil }
            return ReaderInk(page:page, data:data)
        }
        func pdfView(_ view: PDFView, willDisplayOverlayView overlay: UIView, for page: PDFPage) {
            (overlay as? ReaderInk)?.display()
        }
        func pdfView(_ view: PDFView, willEndDisplayingOverlayView overlay: UIView, for page: PDFPage) {
            (overlay as? ReaderInk)?.releaseImage()
        }
        @objc func moved(_ note: Notification) {
            guard let view = note.object as? PDFView, let current = view.currentPage else { return }
            let n = owner.document.index(for: current)
            guard n != shown && n < owner.document.pageCount else { return }
            shown = n
            Task { @MainActor [weak self] in if self?.closed == false, self?.shown == n { self?.owner.onPage(n) } }
        }
        @objc func toggle() { owner.onTap() }
        @objc func write(_ tap: UITapGestureRecognizer) {
            if let view = tap.view as? PDFView,
               let page = view.page(for: tap.location(in:view), nearest:false) {
                let index = owner.document.index(for:page)
                guard index >= 0, index < owner.document.pageCount else { return }
                shown = index
                owner.onPage(index)
                guard owner.review.index == index else { return }
                owner.onMarkup()
            }
        }
        func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
            if UIPencilInteraction.preferredTapAction != .ignore { owner.onMarkup() }
        }
        @available(iOS 17.5, *)
        func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
            let action = UIPencilInteraction.preferredSqueezeAction
            if squeeze.phase == .ended, action != .ignore, action != .runSystemShortcut { owner.onMarkup() }
        }
    }
}
