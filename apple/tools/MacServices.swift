import Foundation
import CoreGraphics

private final class Events: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(String, JSONValue)] = []
    func add(_ name: String, _ data: JSONValue) { lock.withLock { entries.append((name, data)) } }
    var all: [(String, JSONValue)] { lock.withLock { entries } }
}

@main
struct MacServices {
    static func check(_ condition: Bool, _ name: String) throws {
        guard condition else { throw RpcError.runtime(name) }
        print("PASS", name)
    }

    static func main() async {
        do { try await test() }
        catch { print("FAIL", error.localizedDescription); exit(1) }
    }

    static func test() async throws {
        let uri = "texline://pair?host=127.0.0.1&port=17921&token=fixture%2B1&tls=1"
        let serve = "texline://pair?host=writer.example.ts.net&port=443&tls=1&token=fixture"
        let secure = CompanionProfile.parsePairingURI(serve)
        try check(secure?.wsURL?.absoluteString == "wss://writer.example.ts.net:443/ws" &&
                  secure?.pdfURL(path: "paper.pdf")?.scheme == "https", "HTTPS/WSS Serve vector")
        for bad in ["100.64.0.1", "100.127.255.254", "writer.example.ts.net", "bad%3A443.local",
                    "bad%5Cname.local", "10.0.0.7&tls", "10.0.0.7&port"] {
            try check(CompanionProfile.parsePairingURI("texline://pair?host=" + bad + "&token=fixture") == nil,
                      "reject malformed or nonlocal plaintext address")
        }
        let paired = CompanionProfile.parsePairingURI(uri)
        try check(paired?.wsURL?.absoluteString == "wss://127.0.0.1:17921/ws" && paired?.token == "fixture+1", "Remote pair URI and TLS")
        let pdfURI = paired?.pdfURL(path: "/测试 + 1/a+b.pdf")
        try check(pdfURI?.absoluteString.contains("%2B") == true && pdfURI?.absoluteString.contains("fixture") == false, "Remote plus paths and token-free PDF URLs")
        for bad in ["texline://pair?host=local&port=0&token=test","texline://pair?host=host%2Fdir&token=t", "texline://pair?host=host"] {
            try check(CompanionProfile.parsePairingURI(bad) == nil, "reject invalid pairing")
        }
        try await RemoteTests.run()
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("TeXline 测试 + 1-\(UUID())")
        try fm.copyItem(at: URL(fileURLWithPath: CommandLine.arguments[1]), to: root)
        defer { try? fm.removeItem(at: root) }
        let files = FileAndWatchService(supportDirectory: root.appendingPathComponent(".profile"))
        let tex = TexEngineService(fileService: files)
        let doc = root.appendingPathComponent("main.tex")
        let part = root.appendingPathComponent("part.tex")
        let pdf = root.appendingPathComponent("main.pdf")
        let sync = root.appendingPathComponent("main.synctex.gz")
        let path = JSONValue.string(doc.path)
        let content = try String(contentsOf: doc, encoding: .utf8)
        try Data(("\u{feff}" + content).utf8).write(to: doc)
        let read = files.read(params: ["path": path])
        try check(read["hasBom"] == .bool(true) && read["content"] == .string(content), "read BOM and Unicode + path")
        let ticket = UUID().uuidString
        let snapshot: [String: JSONValue] = ["filePath": path, "engine": .string("pdflatex"),
            "texSource": .string(content), "ticket": .string(ticket)]
        let historical = await tex.historyPreview(snapshot)
        let oldPath = historical["pdfPath"]?.stringValue ?? ""
        try check(historical["ok"] == .bool(true) && historical["unresolved"] == .bool(true)
            && fm.fileExists(atPath: oldPath) && !fm.fileExists(atPath: pdf.path), "isolated history PDF with current part and unresolved bibliography")
        tex.cancelHistory(UUID().uuidString)
        try check(fm.fileExists(atPath: oldPath), "stale cancel cannot release another ticket")
        tex.cancelHistory(ticket)
        try check(!fm.fileExists(atPath: oldPath) && (try Data(contentsOf: doc)) == Data(("\u{feff}" + content).utf8),
                  "releasing history drops output without changing project")
        let edited = content + "% edit\n"
        let write = files.write(params: ["path": path, "expectedSha256": read["sha256"]!, "content": .string(edited), "preserveBom": .bool(true)])
        try check(write["ok"] == .bool(true) && (try Data(contentsOf: doc)) == Data(("\u{feff}" + edited).utf8), "SHA-256 guarded save preserves BOM")
        for expected in [read["sha256"]!, .string("__ABSENT__"), .string("")] {
            let denied = files.write(params: ["path": path, "expectedSha256": expected, "content": .string("bad")])
            try check(denied["conflict"] == .bool(true), "reject stale or exclusive overwrite")
        }

        let watch = root.appendingPathComponent("watch.tex")
        let wp = JSONValue.string(watch.path)
        let created = files.write(params: ["path": wp, "content": .string("first"), "expectedSha256": .string("__ABSENT__")])
        let events = Events()
        files.watchFile(path: watch.path) { events.add($0, .null) }
        for step in 1...4 {
            switch step {
            case 1: try Data("in place".utf8).write(to: watch)
            case 2: try Data("replacement".utf8).write(to: watch, options: .atomic)
            case 3: try fm.removeItem(at: watch)
            default:
                let r = files.write(params: ["path": wp, "content": .string("oops"), "expectedSha256": created["sha256"]!])
                try check(r["conflict"] == .bool(true) && !fm.fileExists(atPath: watch.path), "reject recreation after deletion")
                try Data("back".utf8).write(to: watch)
            }
            for _ in 0..<40 where events.all.count < step { try await Task.sleep(for: .milliseconds(50)) }
            try check(events.all.count == step && events.all.last?.0 == watch.path, "file notification \(step)")
        }
        files.watchFile(path: "") { _ in }
        let changed = Events()
        files.watchFile(path: doc.path, dependencyRoot: root.path, dependencies: [watch.path, watch.path]) {
            changed.add($0, .null)
        }
        try await Task.sleep(for: .milliseconds(300))
        try Data("updated".utf8).write(to: watch, options: .atomic)
        for _ in 0..<40 where changed.all.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        try check(changed.all.count == 1 && changed.all.first?.0 == watch.path, "Paper Map detects atomic chapter replacements")
        files.watchFile(path: "") { _ in }
        try Data("closed".utf8).write(to: watch, options: .atomic)
        try await Task.sleep(for: .milliseconds(300))
        try check(changed.all.count == 1, "Paper Map releases chapter watches")
        let initial = files.read(params: ["path": wp])["sha256"]!
        let results = Events()
        DispatchQueue.concurrentPerform(iterations: 12) { i in
            results.add("save", files.write(params: ["path": wp, "expectedSha256": initial, "content": .string("change \(i)")]))
        }
        try check(results.all.filter { $0.1["ok"] == .bool(true) }.count == 1, "concurrent saves have one winner")
        let params: [String:JSONValue] = ["filePath": path, "projectDir": .string(root.path), "engine": .string("pdflatex"), "writeBack": .bool(true), "includeSynctex": .bool(true)]
        func build(_ options: [String:JSONValue]) async throws -> JSONValue {
            let events = Events()
            let start = await tex.compile(params: options, emit: events.add)
            let trace = events.all
            try check(start["started"] == .bool(true) && trace.first?.1["compiling"] == .bool(true) && trace.contains { $0.0 == "compile.log" } &&
                      trace.dropLast().last?.1["compiling"] == .bool(false) && trace.last?.0 == "compile.done", "state, log, completion order")
            return trace.last!.1
        }
        let done = try await build(params)
        if done["ok"] != .bool(true) { print(done["log"]?.stringValue ?? "") }
        try check(done["ok"] == .bool(true) && done["wroteBack"] == .bool(true) && done["bibTool"] == .string("bibtex") && done["passes"] == .number(3), "pdfLaTeX + BibTeX + two reruns")
        let docPDF = CGPDFDocument(pdf as CFURL)
        try check(docPDF?.numberOfPages == 1 && docPDF?.page(at: 1) != nil, "Core Graphics opens one-page PDF")
        let log = String(decoding: try Data(contentsOf: root.appendingPathComponent(".texline-cache/main.log")), as: UTF8.self)
        try check(!log.contains("undefined") && done["diagnostics"]?.arrayValue?.isEmpty == true, "no stale reference warnings")
        let labels = tex.readAuxLabels(params: ["texPath":path])
        try check(labels.toJSONString().contains("eq:demo"), "aux labels")
        func locate(_ url: URL) async throws {
            let fwd = await tex.synctexForward(params: ["texPath": .string(part.path), "pdfPath": .string(url.path), "line": .number(2)])
            try check(fwd["page"] == .number(1) && (fwd["w"]?.doubleValue ?? 0) > 0, "SyncTeX part.tex to page 1")
            let inv = await tex.synctexInverse(params: ["pdfPath": .string(url.path), "page": .number(1),
                "x": .number(fwd["x"]!.doubleValue! + fwd["w"]!.doubleValue! / 2), "y": fwd["y"]!, "fallbackDocDir": .string(root.path)])
            print("SyncTeX", inv.toJSONString())
            try check(inv["file"] == .string(part.path) && (1...3).contains(inv["line"]?.intValue ?? 0) && (inv["col"]?.intValue ?? -1) >= 0, "SyncTeX page 1 to equation")
        }
        try await locate(pdf)
        let published = try [pdf, sync].map { try Data(contentsOf: $0) }
        var local = params
        local["isolateCache"] = .bool(true)
        local["writeBack"] = .bool(false)
        let isolated = try await build(local)
        if isolated["ok"] != .bool(true) { print(isolated["log"]?.stringValue ?? "") }
        try check(isolated["ok"] == .bool(true) && isolated["wroteBack"] == .bool(false), "isolated BibTeX and cache-only build")
        try await locate(URL(fileURLWithPath: isolated["localPdfPath"]!.stringValue!))
        try Data("\\documentclass{article}\n\\begin{document}\\InvalidFixture\\end{document}".utf8).write(to: doc)
        let failure = try await build(params)
        try check(failure["ok"] == .bool(false) && failure["diagnostics"]?.arrayValue?.first?["line"] == .number(2), "failed compile reports error line")
        try Data("\\documentclass{article}\n\\begin{document}\\loop\\iftrue\\repeat\\end{document}".utf8).write(to: doc)
        let cancelled = Events()
        _ = await tex.compile(params: params) { event, data in
            cancelled.add(event, data)
            if event == "compile.log" { _ = tex.stop() }
        }
        try check(cancelled.all.last?.1["cancelled"] == .bool(true), "stop active compilation")
        try check(try [pdf, sync].map { try Data(contentsOf: $0) } == published, "preserve published PDF and SyncTeX on isolated, failed and cancelled builds")
    }
}
