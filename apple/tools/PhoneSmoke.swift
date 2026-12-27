import PDFKit
import SwiftUI

// Inject only into a disposable, separately identified simulator app.
@MainActor enum PhoneSmoke {
    static let dir = URL.documentsDirectory
    static var ran = false
    static func record(_ name: String) {
        try? name.write(to: dir.appending(path: "result"), atomically: true, encoding: .utf8)
    }

    static func wait(_ label: String, _ ready: () -> Bool) async throws {
        for _ in 0..<240 {
            if ready() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw RpcError.runtime(label)
    }

    static func shot(_ name: String) async throws {
        try await Task.sleep(for: .milliseconds(750))
        record(name)
        // This includes the host's simctl startup and PNG capture on a cold simulator.
        for _ in 0..<800 {
            if FileManager.default.fileExists(atPath: dir.appending(path: name).path) { return }
            try await Task.sleep(for: .milliseconds(150))
        }
        throw RpcError.runtime("missing screenshot " + name)
    }

    static func check(_ value: Bool, _ label: String) throws {
        if !value { throw RpcError.runtime(label) }
    }

    static func run(_ library: LocalLibrary, _ feed: PhoneFeed, _ transport: RemoteRpcTransport,
                    _ reading: Binding<PhoneSession?>, _ pairing: Binding<Bool>) async {
        guard !ran else { return }
        ran = true
        do {
            let url = dir.appending(path: "Graph theory.pdf")
            if !library.papers.isEmpty {
                let model = try PhoneDocument(library.papers.first { $0.origin == nil }!)
                try check(model.notes.marks.count == 2 && model.isBookmarked && model.page == 2, "reopen")
                reading.wrappedValue = PhoneSession(model)
                try await shot("Reopened")
                try check(model.view.currentPage == model.document.page(at: 2), "page restored")
                record("PASS restart")
                return
            }
            try await shot("Welcome")
            pairing.wrappedValue = true
            try await shot("Pair")
            pairing.wrappedValue = false
            try await Task.sleep(for: .milliseconds(600))
            let data = try Data(contentsOf: url)
            let paper = try await library.importPaper(url)
            let model = try PhoneDocument(paper)
            reading.wrappedValue = PhoneSession(model)
            try await wait("PDF view") { model.view.window != nil }
            try await Task.sleep(for: .milliseconds(600))
            try check(model.headings.count == 3, "outline \(model.headings.count) root \(model.document.outlineRoot?.numberOfChildren ?? -1)")
            let results = model.document.findString("spectrum", withOptions: .caseInsensitive)
            try check(results.count >= 2, "PDF search")
            model.view.setCurrentSelection(results[0], animate: false)
            guard let mark = model.selectedMark() else { throw RpcError.runtime("no selection") }
            try check(model.save(mark), "highlight")
            var note = model.draft()
            note.note = "检查特征值"
            try check(model.save(note), "note")
            note.note = "核对谱半径"
            try check(model.save(note), "edit")
            try await shot("Reader")
            let exported = try model.export()
            let annotations = PDFDocument(url: exported)!.page(at: 0)!.annotations
            try check(annotations.contains { $0.contents == note.note } && annotations.contains { $0.type == "Highlight" },
                      "export annotations")
            try check(try Data(contentsOf: url) == data && Data(contentsOf: paper.original) == data, "unchanged PDF")
            model.remove(note)
            try check(model.notes.marks.count == 1 && model.save(note), "delete")
            try check(!model.trail.canGoBack, "cold trail")
            model.jump { model.view.go(to: model.headings[2].destination) }
            try await wait("jump") { model.page == 2 }
            try check(model.trail.canGoBack, "missing origin after outline navigation")
            model.travel(forward: false)
            try await wait("return to first page") { model.page == 0 && model.trail.canGoForward }
            model.travel(forward: true)
            try await wait("return to outline destination") { model.page == 2 }
            model.searching = true
            model.query = "spectrum"
            try await wait("search matches") { model.results.count == 2 && !model.finding }
            model.showResult(1)
            try check(model.resultIndex == 1, "next match")
            model.showResult(-1)
            try check(model.resultIndex == 0, "previous match")
            try await shot("Search")
            model.searching = false
            model.query = ""
            try await Task.sleep(for: .milliseconds(500))
            model.go(2)
            try await wait("last page") { model.page == 2 }
            model.bookmark(2)
            try await shot("Bookmark")
            reading.wrappedValue = nil
            try await shot("Shelf")
            let uri = try String(contentsOf: dir.appending(path: "link"), encoding: .utf8)
            guard let profile = CompanionProfile.parsePairingURI(uri) else { throw RpcError.runtime("QR payload") }
            try check(CompanionProfile.parsePairingURI(uri + "&host=invalid") == nil, "reject duplicate host")
            transport.saveAndConnect(profile)
            try await wait("pair") { transport.connectionState == .connected && !feed.path.isEmpty }
            try await shot("Connected")
            let a = try await feed.download(transport, library: library)
            try check(try Data(contentsOf: a.original) == data, "first revision")
            let second = try Data(contentsOf: dir.appending(path: "second.pdf"))
            record("Replace")
            try await wait("PDF file watch") { feed.changed }
            let b = try await feed.download(transport, library: library)
            try check(b.id != a.id && !feed.changed && library.papers.count == 3, "version isolation")
            try check(try Data(contentsOf: b.original) == second, "new revision")
            try check(try PhoneDocument(b).notes.marks.isEmpty, "no stale annotations")
            try check(PhoneFeed.pdfPath(.object(["initialFile": .string("D:\\P\\a.TeX")])) == "D:\\P\\a.pdf", "windows")
            try check(PhoneFeed.pdfPath(.object(["activePdfPath": .string("/a.pdf")])) == "/a.pdf", "direct")
            transport.forgetHost()
            try check(transport.workspaceID == nil && !transport.hasSavedProfile, "forget")
            record("PASS")
        } catch { record("FAIL " + error.localizedDescription) }
    }
}
