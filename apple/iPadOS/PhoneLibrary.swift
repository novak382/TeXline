import SwiftUI
import UniformTypeIdentifiers

/// The phone only observes the shared file. Never request a desktop window or send editor commands.
@MainActor
final class PhoneFeed: ObservableObject {
    @Published private(set) var path = ""
    @Published private(set) var changed = false
    @Published private(set) var loading = false
    @Published private(set) var problem = ""
    private var generation = UUID()
    private var revisionEvent = UUID()

    static func pdfPath(_ payload: JSONValue) -> String {
        let active = payload["activePdfPath"]?.stringValue ?? ""
        if active.lowercased().hasSuffix(".pdf") { return active }
        let initial = payload["initialFile"]?.stringValue ?? ""
        if initial.lowercased().hasSuffix(".pdf") { return initial }
        guard initial.lowercased().hasSuffix(".tex") else { return "" }
        return String(initial.dropLast(4)) + ".pdf"
    }

    func observe(_ transport: RemoteRpcTransport) async {
        let id = UUID()
        generation = id
        path = ""
        changed = false
        problem = ""
        transport.onServerEvent = nil
        transport.requestWorkspaceClose = { [weak transport] in transport?.finishWorkspaceClose() }
        guard transport.connectionState == .connected else { return }
        do {
            let payload = try await transport.call(method: "app.init", params: [:])
            guard id == generation, !Task.isCancelled else { return }
            let file = Self.pdfPath(payload)
            guard !file.isEmpty else { problem = "请在电脑上打开主文稿并重新共享"; return }
            path = file
            transport.onServerEvent = { [weak self] event, data in
                guard let self, self.generation == id, event == "pdf.externalChanged",
                      data["path"]?.stringValue == file else { return }
                self.changed = true
                self.revisionEvent = UUID()
            }
            // Manual refresh stays available with older Companions.
            _ = try? await transport.call(method: "pdf.watch", params: ["path": .string(file)])
        } catch {
            if id == generation { problem = "无法读取共享信息，请重新连接" }
        }
    }

    func download(_ transport: RemoteRpcTransport, library: LocalLibrary, page: Int = 1) async throws -> LocalPaper {
        guard !loading, !path.isEmpty, let target = DesktopTarget(transport) else {
            throw RpcError.runtime("请先连接电脑并打开主文稿")
        }
        let id = generation, event = revisionEvent, file = path
        loading = true
        defer { loading = false }
        let bytes: Data
        do { bytes = try await transport.fetchPdf(path: file) }
        catch { throw RpcError.runtime("未取得 PDF，请确认电脑已编译成功并仍在共享") }
        guard id == generation, !Task.isCancelled, target == DesktopTarget(transport) else {
            throw RpcError.runtime("连接已更改，请重试")
        }
        let name = file.replacingOccurrences(of: "\\", with: "/").split(separator: "/").last.map(String.init) ?? "文稿.pdf"
        let paper = try library.add(bytes, name: name, origin: target, path: file, page: page)
        if event == revisionEvent { changed = false }
        return paper
    }
}

struct PhoneLibrary: View {
    @ObservedObject var transport: RemoteRpcTransport
    @StateObject private var library = LocalLibrary()
    @StateObject private var feed = PhoneFeed()
    @State private var reading: PhoneSession?
    @State private var pairing = false
    @State private var importing = false
    @State private var removal: LocalPaper?
    @Environment(\.scenePhase) private var phase

    private var connected: Bool { transport.connectionState == .connected }
    private var occupied: Bool { library.busy || feed.loading }
    private var hasShelf: Bool { connected || !library.papers.isEmpty }

    var body: some View {
        NavigationStack {
            Group {
                if hasShelf { shelf } else { welcome }
            }
            .navigationTitle("文稿")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { AppearanceMenu() }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if hasShelf {
                        Button { pairing = true } label: {
                            Label("连接电脑", systemImage: connected ? "link" : "qrcode.viewfinder")
                        }
                        Button { importing = true } label: { Label("导入 PDF", systemImage: "plus") }
                    }
                }
            }
            .disabled(occupied)
            .overlay {
                if occupied { ProgressView().padding(24).background(.regularMaterial, in: .rect(cornerRadius: 18)) }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf]) { result in
            switch result {
            case .success(let url): importFile(url)
            case .failure(let error): library.message = error.localizedDescription
            }
        }
        .sheet(isPresented: $pairing) {
            PairingSheetView(transport: transport, isPresented: $pairing, onConnect: {})
        }
        .fullScreenCover(item: $reading, onDismiss: { library.reload() }) { model in
            PhoneReader(session: model, feed: feed, transport: transport, library: library)
        }
        .alert("文稿", isPresented: Binding(get: { !library.message.isEmpty }, set: { if !$0 { library.message = "" } })) {
            Button("好") {}
        } message: { Text(library.message) }
        .alert("移除本机副本？", isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
               presenting: removal) { paper in
            Button("移除", role: .destructive) { library.remove(paper) }
            Button("取消", role: .cancel) {}
        } message: { paper in Text("将同时移除「\(paper.title)」的书签和批注，原文件不受影响") }
        .onOpenURL { url in
            if url.isFileURL { importFile(url) }
            else if transport.handlePairingURL(url) { reading = nil }
        }
        .onChange(of: reading?.id) { _, value in
            if value == nil && transport.pairingDraft != nil { pairing = true }
        }
        .onChange(of: transport.pairingDraft, initial: true) { _, draft in
            if draft != nil && reading == nil { pairing = true }
        }
        .task(id: transport.connectionState) { await feed.observe(transport) }
        .onChange(of: phase, initial: true) { _, value in
            if value == .active { transport.resumeIfNeeded() }
        }
    }

    private var welcome: some View {
        GeometryReader { proxy in
            ScrollView {
                VStack(spacing: 16) {
                    LibraryArt(computer: false).frame(width: 246, height: 164)
                    Text("阅读与批注").font(.title2.bold())
                    Text("从「文件」导入 PDF，或查看电脑上的最新编译结果")
                        .font(.subheadline).foregroundStyle(.secondary)
                        .multilineTextAlignment(.center).frame(maxWidth: 258)
                    Button { importing = true } label: {
                        Label("打开 PDF", systemImage: "folder").frame(maxWidth: 235, minHeight: 28)
                    }.buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule).padding(.top, 12)
                    Button { pairing = true } label: {
                        Label(transport.profile.isConfigured ? "重新连接电脑" : "扫码连接电脑", systemImage: "qrcode.viewfinder")
                            .frame(minHeight: 44)
                    }
                }
                .padding(.bottom, 36).frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }.scrollBounceBehavior(.basedOnSize)
        }
    }

    private var shelf: some View {
        List {
            if connected {
                Section {
                    Button { fetch() } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "desktopcomputer").font(.title2)
                            VStack(alignment: .leading, spacing: 5) {
                                Text(feed.changed ? "查看新版 PDF" : "查看最新 PDF").font(.headline)
                                Text(feed.problem.isEmpty ? transport.profile.host : feed.problem)
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "arrow.down.circle").font(.title3)
                        }.padding(.vertical, 6).contentShape(Rectangle())
                    }.disabled(feed.path.isEmpty)
                }
            }
            if !library.papers.isEmpty {
                Section("最近阅读") {
                    ForEach(library.papers) { paper in
                        Button { open(paper) } label: {
                            HStack(spacing: 17) {
                                Group {
                                    if let image = UIImage(contentsOfFile: paper.thumbnail.path) {
                                        Image(uiImage: image).resizable().scaledToFit()
                                    } else { Image(systemName: "doc.richtext") }
                                }
                                .frame(width: 52, height: 70)
                                .shadow(color: .black.opacity(0.13), radius: 4, y: 2)
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(paper.title).font(.headline).lineLimit(2).truncationMode(.middle)
                                    HStack {
                                        Text("\(paper.page) / \(paper.pages) 页").monospacedDigit()
                                        if paper.origin != nil { Image(systemName: "desktopcomputer") }
                                        Text(paper.opened, format: .dateTime.month().day().hour().minute())
                                    }.font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 0)
                            }.padding(.vertical, 7).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        .swipeActions(allowsFullSwipe: false) {
                            Button(role: .destructive) { removal = paper } label: { Label("移除", systemImage: "trash") }
                        }
                    }
                }
            }
        }.listStyle(.insetGrouped)
    }

    private func open(_ paper: LocalPaper) {
        do { reading = PhoneSession(try PhoneDocument(paper)) }
        catch { library.message = error.localizedDescription }
    }

    private func fetch() {
        Task {
            do { open(try await feed.download(transport, library: library)) }
            catch { library.message = error.localizedDescription }
        }
    }

    private func importFile(_ url: URL) {
        guard !occupied else { return }
        Task {
            do { open(try await library.importPaper(url)) }
            catch {
                if let reading { reading.document.message = error.localizedDescription }
                else { library.message = error.localizedDescription }
            }
        }
    }
}
