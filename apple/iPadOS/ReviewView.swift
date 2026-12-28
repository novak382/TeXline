import SwiftUI
import PencilKit
import PDFKit

enum MarkupPixels {
    static func size(page: CGSize, zoom: CGFloat, display: CGFloat) -> CGSize {
        guard page.width > 0, page.height > 0, page.width.isFinite, page.height.isFinite,
              zoom.isFinite, display.isFinite else { return .zero }
        let maxEdge = max(page.width,page.height)
        let target = min(3200, ceil(zoom * max(display,1) * maxEdge / 256) * 256)
        let scale = min(target / maxEdge, sqrt(7_500_000 / (page.width * page.height)))
        guard scale.isFinite, scale > 0 else { return .zero }
        return CGSize(width: max(1,floor(page.width * scale)), height:max(1,floor(page.height * scale)))
    }
}

// Page coordinates remain fixed during a pinch, window resize and rotation.
private final class PaperScroll: UIScrollView, UIScrollViewDelegate, PKCanvasViewDelegate, UIPencilInteractionDelegate {
    let review: PaperReview
    let paper = UIImageView()
    var number = -1
    var selected: InkTool?
    var viewport = CGSize.zero
    private var rendered = CGSize.zero
    private var raster: Task<Void,Never>?
    init(review: PaperReview) {
        self.review = review
        super.init(frame: .zero)
        delegate = self
        contentInsetAdjustmentBehavior = .never
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        paper.isUserInteractionEnabled = true
        paper.backgroundColor = .white
        paper.layer.shadowColor = UIColor.black.cgColor
        paper.layer.shadowOpacity = 0.12
        paper.layer.shadowRadius = 6
        paper.layer.shadowOffset = CGSize(width: 0, height: 1)
        addSubview(paper)
        paper.addSubview(review.canvas)
        review.canvas.delegate = self
        panGestureRecognizer.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        let interaction = UIPencilInteraction()
        interaction.delegate = self
        addInteraction(interaction)
        refresh()
    }
    required init?(coder: NSCoder) { nil }

    func refresh() {
        if selected != review.tool {
            review.canvas.tool = review.tool.tool
            selected = review.tool
        }
        let policy: PKCanvasViewDrawingPolicy = review.finger ? .anyInput : .pencilOnly
        if review.canvas.drawingPolicy != policy {
            review.canvas.drawingPolicy = policy
            panGestureRecognizer.minimumNumberOfTouches = review.finger ? 2 : 1
        }
        guard number != review.index, let page = review.document.page(at: review.index) else { return }
        number = review.index
        let rect = PaperReview.rect(page)
        raster?.cancel()
        paper.image = nil
        rendered = .zero
        guard rect.width > 0 && rect.height > 0 && rect.width.isFinite && rect.height.isFinite else { return }
        minimumZoomScale = 0.01
        maximumZoomScale = 20
        zoomScale = 1
        paper.frame = rect
        review.canvas.frame = rect
        contentSize = rect.size
        viewport = .zero
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = bounds.size
        guard size != viewport, size.width > 32, size.height > 32, paper.bounds.width > 0 else { return }
        let first = viewport == .zero
        let center = CGPoint(x:(contentOffset.x + viewport.width * 0.5) / zoomScale,
                             y:(contentOffset.y + viewport.height * 0.5) / zoomScale)
        let relative = first ? 1 : max(1, zoomScale / minimumZoomScale)
        viewport = size
        let fit = min((size.width - 24) / paper.bounds.width, (size.height - 24) / paper.bounds.height)
        maximumZoomScale = max(fit * 6, 4)
        minimumZoomScale = fit
        zoomScale = min(maximumZoomScale, fit * relative)
        scrollViewDidZoom(self)
        let x = center.x * zoomScale - size.width * 0.5
        let y = center.y * zoomScale - size.height * 0.5
        contentOffset = CGPoint(
            x:max(-contentInset.left,min(x,contentSize.width + contentInset.right - size.width)),
            y:max(-contentInset.top,min(y,contentSize.height + contentInset.bottom - size.height)))
        refreshRaster()
    }

    private func refreshRaster() {
        raster?.cancel()
        let target = MarkupPixels.size(page:paper.bounds.size, zoom:zoomScale,
                                       display:traitCollection.displayScale)
        guard target != rendered, target != .zero else { return }
        let n = number
        let wait = paper.image != nil
        raster = Task { @MainActor [weak self] in
            if wait { try? await Task.sleep(for:.milliseconds(120)) }
            guard !Task.isCancelled, let self, self.number == n, let page = self.review.document.page(at:n) else { return }
            paper.image = autoreleasepool { page.thumbnail(of:target, for:.cropBox) }
            rendered = target
        }
    }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        refreshRaster()
    }
    func detach() {
        raster?.cancel()
        raster = nil
        paper.image = nil
        delegate = nil
        if review.hasCanvas, review.canvas.superview === paper {
            review.detachCanvas()
        }
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { paper }
    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        let x = max(0, (bounds.width - paper.frame.width) * 0.5)
        let y = max(0, (bounds.height - paper.frame.height) * 0.5)
        contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    }
    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) { review.markChanged() }
    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) { review.pencil(UIPencilInteraction.preferredTapAction) }
    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        review.pencil(UIPencilInteraction.preferredTapAction)
    }
    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended { review.pencil(UIPencilInteraction.preferredSqueezeAction) }
    }
}

private struct PaperSurface: UIViewRepresentable {
    @ObservedObject var review: PaperReview
    func makeUIView(context: Context) -> PaperScroll { PaperScroll(review: review) }
    func updateUIView(_ view: PaperScroll, context: Context) { view.refresh() }
    static func dismantleUIView(_ view: PaperScroll, coordinator: ()) { view.detach() }
}

struct ReviewShare: UIViewControllerRepresentable, Identifiable {
    let url: URL
    nonisolated var id: URL { url }
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        vc.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        return vc
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

private struct InkComparison: View {
    @ObservedObject var review: PaperReview
    let plan: InkCopy
    @State private var selected: Int
    @State private var pair: (page: Int, old: UIImage, proposed: UIImage?)?
    @Environment(\.dismiss) private var dismiss

    init(review: PaperReview, plan: InkCopy) {
        self.review = review
        self.plan = plan
        _selected = State(initialValue: plan.suggested)
    }

    private func preview(_ page: PDFPage, _ drawing: PKDrawing) -> UIImage? {
        let rect = PaperReview.rect(page)
        let edge = max(rect.width, rect.height)
        guard rect.width > 0, rect.height > 0, edge.isFinite else { return nil }
        let scale = 800 / edge
        let size = CGSize(width: rect.width * scale, height: rect.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            let bounds = CGRect(origin: .zero, size: size)
            UIColor.white.setFill()
            UIRectFill(bounds)
            page.thumbnail(of: size, for: .cropBox).draw(in: bounds)
            drawing.image(from: rect, scale: scale).draw(in: bounds)
        }
    }

    private func apply() {
        do { try review.acceptInkCopy(plan, from: selected) }
        catch { review.notice = String(localized: "ink.unavailable") }
        dismiss()
    }

    var body: some View {
        NavigationStack {
            VStack {
                HStack {
                    Picker("ink.source", selection: $selected) {
                        ForEach(plan.pages, id: \.self) { page in
                            Text("\(page + 1) / \(plan.original.pageCount)").tag(page)
                        }
                    }
                    Image(systemName: "arrow.right")
                    Text("\(plan.destination + 1) / \(review.document.pageCount)")
                }.monospacedDigit()
                if let pair, pair.page == selected {
                    HStack {
                        Image(uiImage: pair.old).resizable().scaledToFit().accessibilityLabel("ink.source")
                        if let proposed = pair.proposed {
                            Image(uiImage: proposed).resizable().scaledToFit().accessibilityLabel("ink.preview")
                        } else {
                            Text("ink.geometry").frame(maxWidth: .infinity)
                        }
                    }.frame(maxHeight: .infinity)
                } else { ProgressView().frame(maxHeight: .infinity) }
            }
            .padding()
            .background(Color(uiColor: .secondarySystemBackground))
            .navigationTitle("ink.copy")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("paper.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("ink.apply", action: apply)
                        .disabled(pair?.page != selected || pair?.proposed == nil)
                }
            }
            .task(id: selected) {
                let page = selected
                pair = nil
                await Task.yield()
                guard !Task.isCancelled else { return }
                guard let target = review.document.page(at: plan.destination),
                      let old = plan.original.page(at: page), let data = plan.notes[page],
                      let drawing = try? PKDrawing(data: data), !drawing.strokes.isEmpty,
                      let original = preview(old, drawing) else {
                    review.notice = String(localized: "ink.unavailable")
                    dismiss()
                    return
                }
                let proposed = plan.compatible(page, with: target) ? preview(target, drawing) : nil
                guard !Task.isCancelled, page == selected else { return }
                pair = (page, original, proposed)
            }
        }
    }
}

private struct PadOutline: View {
    @ObservedObject var review: PaperReview
    let jump: (Int) -> Void
    @State private var headings = [PDFHeading]()
    @State private var annotations = false
    @State private var ink = [Int]()

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !ink.isEmpty {
                    Picker("reader.outline", selection: $annotations) {
                        Text("reader.outline").tag(false)
                        Text("ink.pages").tag(true)
                    }.pickerStyle(.segmented).padding(.horizontal)
                }
                if annotations {
                    List(ink, id: \.self) { index in
                        Button { jump(index) } label: {
                            HStack {
                                Text("\(index + 1) / \(review.document.pageCount)").monospacedDigit()
                                if let heading = headings.last(where: { $0.page <= index }) {
                                    Text(heading.title).lineLimit(1).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if index == review.index { Image(systemName: "checkmark") }
                            }
                        }
                    }
                } else {
                    ReadingOutline(headings: headings, count: review.document.pageCount, page: review.index) { index, _ in
                        jump(index)
                    }
                }
            }
            .navigationTitle("reader.outline")
            .navigationBarTitleDisplayMode(.inline)
        }
        .frame(idealWidth: 360, idealHeight: 490)
        .task { headings = PDFHeading.read(review.document); ink = review.inkPages }
    }
}

struct ReviewView: View {
    @ObservedObject var review: PaperReview
    @AppStorage(PadPaper.key) private var paper = PadPaper.white
    @ObservedObject var transport: RemoteRpcTransport
    let library: LocalLibrary
    @SwiftUI.State private var reading: PDFDocument?
    @SwiftUI.State private var opened = false
    @SwiftUI.State private var immersive = false
    @SwiftUI.State private var showOutline = false
    @SwiftUI.State private var request: DeliveryRequest?
    @SwiftUI.State private var pairing = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @SwiftUI.State private var share: ReviewShare?
    @SwiftUI.State private var clearPage = false
    @SwiftUI.State private var confirmDiscard = false
    @SwiftUI.State private var deleteOld: URL?
    @SwiftUI.State private var copyPlan: InkCopy?
    @SwiftUI.State private var otherVersions = [LocalPaper]()

    private func compare(_ source: InkSource) {
        guard review.flush() else { return }
        do { copyPlan = try review.planInkCopy(source) }
        catch { review.notice = String(localized: "ink.unavailable") }
    }

    @ViewBuilder private var localCopies: some View {
        if reading == nil, !otherVersions.isEmpty {
            Menu("ink.copy") {
                ForEach(otherVersions) { old in
                    Button("\(old.opened.formatted()) · \(String(old.revision.prefix(6)))") {
                        compare(InkSource(local: old))
                    }
                }
            }.disabled(review.sending)
        }
    }

    private func read() {
        do {
            reading = try review.readerDocument()
            immersive = false
        } catch { review.notice = error.localizedDescription }
    }

    private func annotate() {
        guard review.document.allowsCommenting else { review.notice = "此 PDF 不允许批注"; return }
        immersive = false
        reading = nil
    }

    private func send() {
        guard review.flush() else { return }
        if let item = review.local {
            if let value = DeliveryRequest(transport, items: [item]) { request = value }
            else { pairing = true }
        } else { Task { await review.send(transport) } }
    }

    private func shareCopy(_ old: URL? = nil) {
        do {
            let dir = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appending(path: "Review.pdf")
            try (old == nil && !review.hasInk ? review.file.bytes : review.export(history: old)).write(to: url, options: [.atomic, .completeFileProtection])
            share = ReviewShare(url: url)
        } catch { review.notice = error.localizedDescription }
    }

    private func finish() {
        guard review.flush() else {
            confirmDiscard = review.conflictingInk
            return
        }
        review.file.onReturn(review.index + 1)
        dismiss()
    }

    private var tools: some View {
        HStack(spacing: 0) {
            ForEach(InkTool.allCases, id: \.self) { item in
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.14)) { review.choose(item) }
                } label: {
                    Image(systemName: item.icon).frame(width: 44, height: 44)
                        .foregroundStyle(item == .pen ? Color.red : item == .marker ? Color.orange : Color.primary)
                        .background(review.tool == item ? Color.accentColor.opacity(0.13) : .clear, in: Circle())
                }.accessibilityLabel(item.rawValue).accessibilityAddTraits(review.tool == item ? .isSelected : [])
            }
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.14)) { review.finger.toggle() }
            } label: {
                Image(systemName: "hand.draw").frame(width: 44, height: 44)
                    .foregroundStyle(review.finger ? Color.accentColor : .primary)
                    .background(review.finger ? Color.accentColor.opacity(0.13) : .clear, in: Circle())
            }.accessibilityLabel("手指书写").accessibilityAddTraits(review.finger ? .isSelected : [])
            Divider().frame(height: 22).padding(.horizontal, 6)
            Button { review.canvas.undoManager?.undo() } label: {
                Image(systemName: "arrow.uturn.backward").frame(width: 44, height: 44)
            }.accessibilityLabel("撤销").keyboardShortcut("z")
            Button { review.canvas.undoManager?.redo() } label: {
                Image(systemName: "arrow.uturn.forward").frame(width: 44, height: 44)
            }.accessibilityLabel("重做").keyboardShortcut("z", modifiers: [.command, .shift])
        }.font(.system(size: 20)).buttonStyle(.plain).padding(4)
            .background(.regularMaterial, in: Capsule())
    }

    private var pages: some View {
        HStack(spacing: 0) {
            Button { review.turn(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                .disabled(review.index == 0).accessibilityLabel("上一页").keyboardShortcut(.leftArrow, modifiers: [])
            Button { showOutline = true } label: {
                Text("\(review.index + 1) / \(review.document.pageCount)")
                    .monospacedDigit().font(.subheadline).frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityHint("reader.outline")
            .popover(isPresented: $showOutline) {
                PadOutline(review: review) { index in
                    review.jump(to: index)
                    showOutline = false
                }
            }
            Button { review.turn(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                .disabled(review.index + 1 >= review.document.pageCount).accessibilityLabel("下一页").keyboardShortcut(.rightArrow, modifiers: [])
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Group {
                    if !opened && review.local != nil && !review.startWithInk {
                        Color.clear
                    } else if let reading {
                        LocalReader(document: reading, review:review, page: review.index, onPage: { review.seek($0) }, onMarkup: annotate,
                                    onTap: { withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { immersive.toggle() } }).id(ObjectIdentifier(reading))
                    } else { PaperSurface(review: review).disabled(review.sending) }
                }.modifier(PaperDisplay())
                if !review.notice.isEmpty {
                    Text(review.notice).font(.footnote).padding(.horizontal).textSelection(.enabled)
                }
                if reading != nil {
                    if !immersive { pages }
                } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 24) { tools; pages }.fixedSize()
                    VStack(spacing: 0) { tools; pages }
                }.padding(.vertical, 8).disabled(review.sending)
                }
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .navigationTitle(review.sending ? "正在同步" : reading != nil ? review.file.path : review.finger ? "手指书写" : "手写批注")
            .toolbar(immersive ? .hidden : .visible, for: .navigationBar)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: immersive)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(review.local == nil ? "完成" : "文稿") {
                        if immersive {
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { immersive = false }
                        } else { finish() }
                    }.keyboardShortcut(.escape, modifiers: []).disabled(review.sending)
                }
                ToolbarItemGroup(placement: .primaryAction) {
                    if review.local != nil {
                        Button { if reading == nil { read() } else { annotate() } } label: {
                            Label(reading == nil ? "阅读" : "手写批注", systemImage: reading == nil ? "book" : "pencil.tip.crop.circle")
                        }.keyboardShortcut("m", modifiers: [.command, .shift]).disabled(review.sending)
                    }
                    Button(action: send) {
                        Label("发送副本到电脑", systemImage: "desktopcomputer.and.arrow.down")
                    }.disabled(!review.hasInk || review.sending).keyboardShortcut(.return, modifiers: [.command])
                    Menu {
                        if review.trail.canGoBack || review.trail.canGoForward {
                            ReadingActions(trail: review.trail, move: review.travel)
                                .disabled(review.sending)
                            Divider()
                        }
                        Picker("PDF 显示", selection: $paper) {
                            ForEach(PadPaper.allCases, id: \.self) { Text($0.title).tag($0) }
                        }.pickerStyle(.menu)
                        AppearancePicker().pickerStyle(.menu)
                        Divider()
                        if review.local == nil {
                            Button {
                                do { try library.keep(review, transport: transport); review.notice = "已存入本机文稿" }
                                catch { review.notice = error.localizedDescription }
                            } label: { Label("存入本机文稿", systemImage: "arrow.down.doc") }
                        }
                        Button { shareCopy() } label: { Label(review.hasInk ? "共享批注 PDF" : "共享 PDF", systemImage: "square.and.arrow.up") }
                        localCopies
                        if !review.older.isEmpty {
                            Menu("早期版本") {
                                ForEach(review.older, id: \.self) { url in
                                    Menu(PaperReview.date(url).formatted()) {
                                        if review.document.allowsCommenting {
                                            Button("ink.copy") { compare(InkSource(history: url)) }.disabled(review.sending)
                                        }
                                        Button("共享旧稿") { shareCopy(url) }
                                        Button("删除旧稿", role: .destructive) { deleteOld = url }
                                    }
                                }
                            }
                        }
                        if reading == nil { Button("清空本页批注", role: .destructive) { clearPage = true } }
                    } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel("更多")
                }
            }
        }
        .onAppear {
            if !opened && review.local != nil && !review.startWithInk { read() }
            opened = true
        }
        .task(id: review.id) {
            otherVersions = []
            if let item = review.local, review.document.allowsCommenting {
                otherVersions = library.papers.filter {
                    $0.id != item.id && $0.revision != item.revision && $0.title == item.title &&
                    $0.origin == item.origin && $0.originalPath == item.originalPath && $0.hasInk
                }
            }
        }
        .sheet(isPresented: $pairing) { PairingSheetView(transport: transport, isPresented: $pairing) }
        .onChange(of: transport.pairingDraft) { _, draft in if draft != nil { pairing = true } }
        .alert("同步 PDF 副本到电脑", isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }), presenting: request) { value in
            Button("同步") {
                Task {
                    do { try await review.syncCopy(transport, to: value.target, workspace: value.workspace) }
                    catch { review.notice = error.localizedDescription }
                }
            }
            Button("取消", role: .cancel) {}
        } message: { value in Text(value.description) }
        .sheet(item: $share) { $0 }
        .sheet(item: $copyPlan) { plan in InkComparison(review: review, plan: plan) }
        .interactiveDismissDisabled()
        .onChange(of: phase) { _, value in if value != .active { review.flush() } }
        .onDisappear { review.flush() }
        .alert("ink.conflict", isPresented:$confirmDiscard) {
            Button("ink.discard", role:.destructive) {
                review.discardConflictingInk()
                dismiss()
            }
            Button("paper.cancel", role:.cancel) {}
        }
        .confirmationDialog("清空本页批注", isPresented: $clearPage) {
            Button("清空", role: .destructive) { review.canvas.drawing = PKDrawing(); review.markChanged(); review.flush() }
        }
        .alert("删除本机旧稿", isPresented: Binding(get: { deleteOld != nil }, set: { if !$0 { deleteOld = nil } })) {
            Button("删除", role: .destructive) { if let url = deleteOld { review.removeHistory(url) } }
            Button("取消", role: .cancel) {}
        }
    }
}
