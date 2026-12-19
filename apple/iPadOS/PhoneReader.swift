import SwiftUI
import PDFKit

private struct PhonePageView: UIViewRepresentable {
    let model: PhoneDocument
    func makeUIView(context: Context) -> PDFView { model.view }
    func updateUIView(_ view: PDFView, context: Context) {}
}

struct PhoneReader: View {
    @StateObject private var model: PhoneDocument
    @ObservedObject var feed: PhoneFeed
    @ObservedObject var transport: RemoteRpcTransport
    let library: LocalLibrary
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(PadPaper.key) private var paper = PadPaper.white
    @State private var browsing = false
    @State private var editing: PhoneMark?
    @State private var share: ReviewShare?
    @State private var replacement: PhoneDocument?

    init(model: PhoneDocument, feed: PhoneFeed, transport: RemoteRpcTransport, library: LocalLibrary) {
        _model = StateObject(wrappedValue: model)
        self.feed = feed
        self.transport = transport
        self.library = library
    }

    private var current: PhoneDocument { replacement ?? model }
    private var sameProject: Bool {
        transport.connectionState == .connected && !feed.path.isEmpty &&
        current.paper.originalPath == feed.path && current.paper.origin == DesktopTarget(transport)
    }

    var body: some View {
        NavigationStack {
            PhoneSurface(model: current, browsing: $browsing, editing: $editing)
                .id(current.id)
                .navigationBarTitleDisplayMode(.inline)
                .navigationTitle(current.title)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { dismiss() } label: { Label("返回文稿", systemImage: "chevron.left") }
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if sameProject && feed.changed {
                            Button(action: refresh) { Label("查看新版 PDF", systemImage: "arrow.down.circle.fill") }
                                .disabled(feed.loading)
                        }
                        Menu {
                            if sameProject {
                                Button(action: refresh) { Label("查看最新 PDF", systemImage: "arrow.clockwise") }
                                    .disabled(feed.loading)
                            }
                            Button {
                                do { share = ReviewShare(url: try current.export()) }
                                catch { current.message = error.localizedDescription }
                            } label: {
                                Label(current.notes.marks.isEmpty ? "共享 PDF" : "共享批注 PDF", systemImage: "square.and.arrow.up")
                            }
                            Picker("PDF 显示", selection: $paper) {
                                ForEach(PadPaper.allCases, id: \.self) { Text($0.title).tag($0) }
                            }.pickerStyle(.menu)
                            AppearancePicker().pickerStyle(.menu)
                        } label: { Label("更多", systemImage: "ellipsis.circle") }
                    }
                }
        }
        .overlay { if feed.loading { ProgressView().padding().background(.regularMaterial, in: Circle()) } }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: feed.loading)
        .sheet(isPresented: $browsing) {
            PhoneIndex(model: current) { mark in editing = mark }
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $editing) { mark in
            NoteEditor(mark: mark, model: current).presentationDetents([.medium, .large])
        }
        .sheet(item: $share) { $0 }
    }

    private func refresh() {
        let previous = current
        Task {
            do {
                let next = try await feed.download(transport, library: library, page: previous.page + 1)
                guard previous.id == current.id else { return }
                if next.id == previous.paper.id { previous.message = "已是最新版本" }
                else { replacement = try PhoneDocument(next) }
            } catch { previous.message = error.localizedDescription }
        }
    }
}

struct PhoneSurface: View {
    @ObservedObject var model: PhoneDocument
    @Binding var browsing: Bool
    @Binding var editing: PhoneMark?
    @State private var ready = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        PhonePageView(model: model)
            .modifier(PaperDisplay())
            .safeAreaInset(edge: .top, spacing: 0) {
                if model.searching { PhoneSearch(model: model) }
            }
            .onReceive(NotificationCenter.default.publisher(for: .PDFDocumentDidFindMatch, object: model.document)) { event in
                if let selection = event.userInfo?["PDFDocumentFoundSelection"] as? PDFSelection { model.found(selection) }
            }
            .onReceive(NotificationCenter.default.publisher(for: .PDFDocumentDidEndFind, object: model.document)) { _ in
                model.endSearch()
            }
            .task(id: model.query) { await model.search() }
            .onDisappear { model.document.cancelFindString() }
            .task {
                let index = model.page
                await Task.yield()
                model.view.layoutIfNeeded()
                if index > 0 { model.go(index) }
                ready = true
            }
            .onReceive(NotificationCenter.default.publisher(for: .PDFViewPageChanged, object: model.view)) { _ in
                if ready { model.rememberPage() }
            }
            .toolbar {
                ToolbarItemGroup(placement: .bottomBar) {
                    Button { browsing = true } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "list.bullet")
                            Text("\(model.page + 1)/\(model.document.pageCount)").font(.caption.monospacedDigit())
                                .lineLimit(1).minimumScaleFactor(0.6)
                        }
                    }.accessibilityLabel("目录、书签与批注，第 \(model.page + 1) 页，共 \(model.document.pageCount) 页")
                    Spacer()
                    Button {
                        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                            model.searching.toggle()
                            model.query = ""
                        }
                    } label: {
                        Label("搜索", systemImage: "magnifyingglass")
                    }
                    Spacer()
                    Button {
                        if let mark = model.selectedMark() { model.save(mark) }
                        else { model.message = "长按选中文字后，轻点荧光笔即可高亮" }
                    } label: { Label("高亮", systemImage: "highlighter") }
                    Spacer()
                    Button { editing = model.draft() } label: { Label("文字备注", systemImage: "text.bubble") }
                    Spacer()
                    Button { model.bookmark(model.page) } label: {
                        Label(model.isBookmarked ? "移除书签" : "添加书签", systemImage: model.isBookmarked ? "bookmark.fill" : "bookmark")
                    }
                }
            }
            .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: model.searching)
            .alert("阅读", isPresented: Binding(get: { !model.message.isEmpty }, set: { if !$0 { model.message = "" } })) {
                Button("好") {}
            } message: { Text(model.message) }
    }
}

private struct PhoneSearch: View {
    @ObservedObject var model: PhoneDocument
    @FocusState private var focus: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 5) {
                TextField("搜索 PDF", text: $model.query)
                    .focused($focus).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.search).onSubmit { focus = false }
                if model.finding { ProgressView().controlSize(.small) }
                else if !model.query.isEmpty {
                    Text(model.results.isEmpty ? "0" : "\(model.resultIndex + 1)/\(model.results.count)")
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
            }.padding(.horizontal, 10).frame(minHeight: 36).background(.quaternary, in: .rect(cornerRadius: 10))
            Group {
                Button { focus = false; model.showResult(-1) } label: {
                    Image(systemName: "chevron.up").frame(width: 44, height: 44)
                }.accessibilityLabel("上一个结果")
                Button { focus = false; model.showResult(1) } label: {
                    Image(systemName: "chevron.down").frame(width: 44, height: 44)
                }.accessibilityLabel("下一个结果")
            }.disabled(model.results.isEmpty)
            Button {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                    model.query = ""
                    model.searching = false
                }
            } label: {
                Image(systemName: "xmark").frame(width: 44, height: 44)
            }.accessibilityLabel("关闭搜索")
        }
        .padding(.leading, 14).padding(.trailing, 4).padding(.vertical, 4).background(.bar)
        .onAppear { focus = true }
    }
}

private struct NoteEditor: View {
    let mark: PhoneMark
    @ObservedObject var model: PhoneDocument
    @State private var text: String
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss
    init(mark: PhoneMark, model: PhoneDocument) {
        self.mark = mark
        self.model = model
        _text = State(initialValue: mark.note ?? "")
    }
    private var clean: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var body: some View {
        NavigationStack {
            VStack(alignment: .leading) {
                if !mark.quote.isEmpty { Text(mark.quote).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
                TextEditor(text: $text).focused($focused).accessibilityLabel("备注内容")
                if !model.message.isEmpty { Text(model.message).font(.footnote).foregroundStyle(.red) }
            }.padding()
            .navigationTitle("第 \(mark.page + 1) 页 · 备注").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        var update = mark
                        update.note = clean
                        if model.save(update) { dismiss() }
                    }.disabled(clean.isEmpty)
                }
            }
            .onAppear { focused = true }
            .interactiveDismissDisabled(text != mark.note)
        }
    }
}

struct PhoneIndex: View {
    @ObservedObject var model: PhoneDocument
    let edit: (PhoneMark) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var tab = 0

    var body: some View {
        NavigationStack {
            List {
                switch tab {
                case 0:
                    if model.headings.isEmpty {
                        ForEach(0..<model.document.pageCount, id: \.self) { page in
                            pageLink(page)
                        }
                    } else {
                        ForEach(model.headings) { entry in
                            Button {
                                model.view.go(to: entry.destination)
                                dismiss()
                            } label: {
                                HStack {
                                    Text(entry.title).lineLimit(2).padding(.leading, CGFloat(min(entry.depth, 5)) * 10)
                                    Spacer()
                                    Text("\(entry.page + 1)").foregroundStyle(.secondary)
                                }
                            }.foregroundStyle(.primary)
                        }
                    }
                case 1:
                    ForEach(model.notes.bookmarks.sorted(), id: \.self) { page in
                        pageLink(page).swipeActions {
                            Button("移除", role: .destructive) { model.bookmark(page) }
                        }
                    }
                default:
                    ForEach(model.notes.marks) { mark in
                        HStack {
                            Button {
                                if let part = mark.fragments.first, let page = model.document.page(at: mark.page) {
                                    model.view.go(to: part.bounds, on: page)
                                }
                                dismiss()
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Label("第 \(mark.page + 1) 页", systemImage: mark.note == nil ? "highlighter" : "text.bubble")
                                        .font(.caption).foregroundStyle(.secondary)
                                    Text(mark.note ?? mark.quote).lineLimit(3)
                                }.frame(maxWidth: .infinity, alignment: .leading)
                            }.buttonStyle(.plain)
                            if mark.note != nil {
                                Button { dismiss(); edit(mark) } label: { Label("编辑", systemImage: "pencil").labelStyle(.iconOnly) }
                                    .buttonStyle(.borderless)
                            }
                        }.swipeActions {
                            Button("删除", role: .destructive) { model.remove(mark) }
                        }
                    }
                }
            }
            .overlay {
                if tab == 1 && model.notes.bookmarks.isEmpty { ContentUnavailableView("暂无书签", systemImage: "bookmark") }
                if tab == 2 && model.notes.marks.isEmpty { ContentUnavailableView("暂无批注", systemImage: "highlighter") }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("导航", selection: $tab) {
                        Text("目录").tag(0)
                        Text("书签").tag(1)
                        Text("批注").tag(2)
                    }.pickerStyle(.segmented)
                }
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
        }
    }
    private func pageLink(_ page: Int) -> some View {
        Button { model.go(page); dismiss() } label: {
            HStack {
                Text("第 \(page + 1) 页")
                Spacer()
                if model.page == page { Image(systemName: "checkmark") }
            }
        }
    }
}
