import SwiftUI
import PDFKit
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
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    desktop
                    HStack(spacing: 12) {
                        Text("本机文稿").font(.title2.bold())
                        Spacer()
                        Button { openFile = true } label: { Label("打开 PDF", systemImage: "folder") }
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
                        ContentUnavailableView("在 iPad 上阅读和批注", systemImage: "doc.richtext",
                                               description: Text("打开或拖入 PDF，原文件保持不变"))
                            .frame(minHeight: 290)
                    } else if shown.isEmpty {
                        ContentUnavailableView.search(text: filter)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 202, maximum: 330), spacing: 22)], alignment: .leading, spacing: 30) {
                            ForEach(shown) { paper in card(paper) }
                        }
                    }
                }.frame(maxWidth: 1030).padding(.horizontal, 24).padding(.vertical, 20).frame(maxWidth: .infinity)
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .navigationTitle("TeXline")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $filter, prompt: "搜索本机文稿")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { pairing = true } label: { Image(systemName: "link") }.accessibilityLabel("远程主机")
                }
            }
            .disabled(library.busy)
            .overlay { if library.busy { ProgressView(progress.isEmpty ? "正在导入" : progress).padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20)) } }
        }
        .alert("移除本机文稿", isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), presenting: remove) { item in
            Button("移除", role: .destructive) { library.remove(item); if library.pending.isEmpty { pendingOnly = false } }
            Button("取消", role: .cancel) {}
        } message: { value in Text(value.title + (value.pending ? " 的待同步批注也将移除" : " 及本机批注将被移除")) }
        .alert("同步 PDF 副本到电脑", isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }), presenting: request) { value in
            Button("同步 \(value.papers.count) 份") { Task { await confirm(value) } }
            Button("取消", role: .cancel) {}
        } message: { value in Text(value.description) }
    }

    private var desktop: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                Image(systemName: "desktopcomputer").font(.title2)
                VStack(alignment: .leading, spacing: 3) {
                    Text(transport.connectionState == .connected ? transport.profile.host : "电脑工作区").font(.headline)
                    Text(transport.connectionState == .connected ? (transport.workspaceRoot ?? "已连接") :
                            transport.connectionState == .connecting ? "正在连接" : "未连接").lineLimit(1).truncationMode(.middle).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                if transport.connectionState != .connected {
                    if transport.connectionState == .connecting { ProgressView() }
                    else if transport.profile.isConfigured {
                        Button("重新连接") { transport.connect() }.buttonStyle(.bordered)
                        Button { pairing = true } label: { Image(systemName: "qrcode") }.accessibilityLabel("换一台电脑")
                    } else { Button("连接电脑") { pairing = true }.buttonStyle(.bordered) }
                } else { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
            }
            if transport.workspaceID != nil {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { roles }.fixedSize()
                    VStack(alignment: .leading) { roles }
                }
            }
        }.padding(20).background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
    }

    @ViewBuilder private var roles: some View {
        Button { enter("read") } label: { Label("iPad 显示 PDF", systemImage: "doc.richtext") }.buttonStyle(.bordered)
        Button { enter("source") } label: { Label("iPad 编辑源码", systemImage: "chevron.left.forwardslash.chevron.right") }.buttonStyle(.bordered)
        Button { enter("split") } label: { Label("并排", systemImage: "rectangle.split.2x1") }.buttonStyle(.bordered)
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

// PDFKit owns scrolling, text selection and pinch zoom. Only the annotated viewing copy
// is passed to this view. PencilKit continues to edit the original per-page drawings.
struct LocalReader: UIViewRepresentable {
    let document: PDFDocument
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
        let pen = UITapGestureRecognizer(target: c, action: #selector(Coordinator.write))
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
    static func dismantleUIView(_ view: PDFView, coordinator: Coordinator) { NotificationCenter.default.removeObserver(coordinator) }

    @MainActor final class Coordinator: NSObject, UIPencilInteractionDelegate {
        let owner: LocalReader
        var shown: Int
        init(_ owner: LocalReader) { self.owner = owner; shown = owner.page }
        @objc func moved(_ note: Notification) {
            guard let view = note.object as? PDFView, let current = view.currentPage else { return }
            let n = owner.document.index(for: current)
            guard n != shown && n < owner.document.pageCount else { return }
            shown = n
            Task { @MainActor [weak self] in if self?.shown == n { self?.owner.onPage(n) } }
        }
        @objc func toggle() { owner.onTap() }
        @objc func write() { owner.onMarkup() }
        func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
            if UIPencilInteraction.preferredTapAction != .ignore { write() }
        }
        @available(iOS 17.5, *)
        func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
            let action = UIPencilInteraction.preferredSqueezeAction
            if squeeze.phase == .ended, action != .ignore, action != .runSystemShortcut { write() }
        }
    }
}
