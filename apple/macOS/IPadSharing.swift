import AppKit
import Security

// Keep one pairing, scoped to the exact document and interface. Never put the
// credential in preferences, process arguments, state events or diagnostic logs.
private struct DesktopPair: Codable {
    let file: String
    let host: String
    let token: String

    #if TEXLINE_SMOKE
    @MainActor static var memory: Self?
    @MainActor static func read() -> Self? { memory }
    @MainActor static func store(_ value: Self?) -> Bool { memory = value; return true }
    #else
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.texline.macos.ipad",
         kSecAttrAccount as String: "last-pair"]
    }
    static func read() -> Self? {
        var q = query
        q[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }
    static func store(_ value: Self?) -> Bool {
        guard let value else {
            let result = SecItemDelete(query as CFDictionary)
            return result == errSecSuccess || result == errSecItemNotFound
        }
        guard let data = try? JSONEncoder().encode(value) else { return false }
        let change = [kSecValueData as String: data]
        let result = SecItemUpdate(query as CFDictionary, change as CFDictionary)
        if result == errSecItemNotFound {
            return SecItemAdd(query.merging(change) { _, new in new } as CFDictionary, nil) == errSecSuccess
        }
        return result == errSecSuccess
    }
    #endif
}

@MainActor
final class IPadSharing {
    typealias Fields = [String: JSONValue]
    private weak var owner: TeXlineMacController?
    private var process: Process?
    private var writer: FileHandle?
    private var state: Fields = [:]
    private var uri = ""
    private var session = UUID()
    private var tucked = false

    init(_ owner: TeXlineMacController) { self.owner = owner }

    private static func addresses() -> [String] {
        var ips: [String] = []
        #if !TEXLINE_SMOKE
        var list: UnsafeMutablePointer<ifaddrs>?
        if getifaddrs(&list) == 0 {
            defer { freeifaddrs(list) }
            var it = list
            while let entry = it?.pointee {
                it = entry.ifa_next
                guard let addr = entry.ifa_addr, addr.pointee.sa_family == AF_INET,
                      entry.ifa_flags & UInt32(IFF_UP) != 0 else { continue }
                var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &buf, socklen_t(buf.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
                let ip = String(decoding: buf.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
                let parts = ip.split(separator: ".").compactMap { Int($0) }
                guard parts.count == 4, !ips.contains(ip),
                      parts[0] == 10 || ip.hasPrefix("192.168.") || ip.hasPrefix("169.254.") ||
                      (parts[0] == 172 && (16...31).contains(parts[1])) else { continue }
                if String(cString: entry.ifa_name).hasPrefix("en") { ips.insert(ip, at: 0) }
                else { ips.append(ip) }
            }
        }
        #endif
        return ips + ["127.0.0.1"]
    }

    private func emit() { owner?.emitToEditor(event: "ipad.state", data: .object(state)) }

    func control(_ p: Fields) -> JSONValue {
        let op = p.string("op")
        if op == "pair" { return .object(["uri": .string(uri)]) }
        if op == "stop" || op == "forget" {
            stop()
            emit()
            if op == "forget", !DesktopPair.store(nil) { state["error"] = .string("forget") }
        }
        if op == "only", state.int("clients") > 0, !state.string("pdf").isEmpty,
           let owner, owner.presentedPDF == state.string("pdf"), let pdf = owner.pdfSlot {
            pdf.present(focus: true)
            owner.editorSlot?.window.miniaturize(nil)
            tucked = true
        }
        if process != nil { return .object(state) }
        let file = p.string("file"), host = p.string("host")
        let hosts = Self.addresses()
        let previous = DesktopPair.read()
        let same = previous?.file == file && previous?.host == host
        if op == "start" {
            let resume = p.bool("resume")
            if resume && !same { return failure("expired") }
            guard hosts.contains(host) else { return failure("network") }
            guard file.hasPrefix("/"), ["tex", "pdf"].contains(URL(fileURLWithPath: file).pathExtension.lowercased()) else { return failure("file") }
            let folder = URL(fileURLWithPath: file).deletingLastPathComponent()
            guard folder.pathComponents.count >= 4,
                  folder.path != FileManager.default.homeDirectoryForCurrentUser.path else { return failure("folder") }
            #if TEXLINE_STORE
            guard owner?.projectAccess.ensureFolder(for: file) == true else { return failure("access") }
            #endif
            guard process == nil else { return .object(state) }
            state = ["phase": .string("starting"), "host": .string(host), "file": .string(file),
                     "saved": .bool(resume), "remember": .bool(p.bool("remember")),
                     "display": .bool(file.lowercased().hasSuffix(".tex"))]
            return start(token: resume ? previous?.token : nil)
        }
        var reply = state
        reply["hosts"] = .array(hosts.map(JSONValue.string))
        reply["saved"] = .bool(same)
        reply["hasPair"] = .bool(previous != nil)
        return .object(reply)
    }

    private func start(token: String?) -> JSONValue {
        let fm = FileManager.default
        guard let script = Bundle.main.resourceURL?.appendingPathComponent("companion/windows.mjs"),
              fm.fileExists(atPath: script.path) else { return failure("missing") }
        #if TEXLINE_DIRECT
        let node = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/TeXlineRuntime").path
        guard fm.isExecutableFile(atPath: node) else { return failure("missing") }
        #else
        guard let node = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].first(where: fm.isExecutableFile) else {
            return failure("node")
        }
        #endif
        let proc = Process(), input = Pipe(), output = Pipe()
        proc.executableURL = URL(fileURLWithPath: node)
        proc.arguments = ["--jitless", script.path]
        proc.currentDirectoryURL = script.deletingLastPathComponent()
        proc.environment = ["PATH": "/Library/TeX/texbin:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
                            "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8"]
        proc.standardInput = input
        proc.standardOutput = output
        proc.standardError = FileHandle.nullDevice
        let id = UUID()
        session = id
        do { try proc.run() } catch { return failure("node") }
        process = proc
        writer = input.fileHandleForWriting
        let reader = output.fileHandleForReading
        Task { [weak self] in
            do {
                for try await line in reader.bytes.lines {
                    guard let self, self.session == id else { return }
                    if let msg = JSONValue.parse(string: line)?.objectValue { self.receive(msg) }
                }
            } catch {}
            if let self, self.session == id { _ = self.failure("failed"); self.emit() }
        }
        var command = state
        command["op"] = .string("start")
        if let token { command["token"] = .string(token) }
        if !send(command) { return failure("failed") }
        return .object(state)
    }

    private func send(_ values: Fields) -> Bool {
        guard let writer, process?.isRunning == true else { return false }
        do {
            try writer.write(contentsOf: Data((JSONValue.object(values).toJSONString() + "\n").utf8))
            return true
        } catch { return false }
    }

    private func failure(_ code: String) -> JSONValue {
        stop()
        state["error"] = .string(code)
        return .object(state)
    }

    private func receive(_ msg: Fields) {
        switch msg.string("event") {
        case "ready":
            uri = msg.string("uri")
            state["phase"] = .string("ready")
        case "clients":
            state["clients"] = msg["count"]
            if msg.int("count") > 0 && state.bool("remember") && !state.bool("saved"),
               let token = URLComponents(string: uri)?.queryItems?.first(where: { $0.name == "token" })?.value {
                let saved = DesktopPair.store(.init(file: state.string("file"), host: state.string("host"), token: token))
                state["saved"] = .bool(saved)
                state["saveFailed"] = .bool(!saved)
            }
        case "pdf.load":
            let file = msg.string("pdfPath")
            let root = URL(fileURLWithPath: state.string("file")).deletingLastPathComponent().path
            guard file.lowercased().hasSuffix(".pdf"), FileAndWatchService.isPathInsideRoot(file, root: root) else { return }
            state["pdf"] = .string(file)
            _ = owner?.openPdfWindow(params: ["pdfPath": .string(file), "title": .string(msg.string("title")), "syncMeta": .null])
        case "pdf.highlightSync":
            guard owner?.presentedPDF == state.string("pdf") else { return }
            _ = owner?.pdfForwardSync(params: msg)
            return
        case "compile.state", "compile.phase":
            guard !state.string("pdf").isEmpty, owner?.presentedPDF == state.string("pdf") else { return }
            owner?.emitToPdf(event: msg.string("event"), data: .object(msg))
            return
        case "miss":
            owner?.emitToPdf(event: "ipad.miss", data: .object([:]))
            return
        case "review":
            owner?.emitToEditor(event: "ipad.review", data: .object(msg))
            return
        case "error": _ = failure(msg.string("code"))
        default: return
        }
        emit()
    }

    func inverse(_ p: Fields) -> Bool {
        guard state.int("clients") > 0, let pdf = state["pdf"]?.stringValue,
              pdf == p.string("pdfPath"), pdf == owner?.presentedPDF else { return false }
        var command = p
        command["op"] = .string("inverse")
        return send(command)
    }

    func pdfClosed() {
        if tucked { owner?.editorSlot?.window.deminiaturize(nil); tucked = false }
        if state.removeValue(forKey: "pdf") != nil { emit() }
    }

    func stop() {
        session = UUID()
        try? writer?.close()
        writer = nil
        if let child = process {
            Task {
                try? await Task.sleep(for: .seconds(2))
                if child.isRunning { child.terminate() }
            }
        }
        process = nil
        uri = ""
        state = [:]
        pdfClosed()
    }
}
