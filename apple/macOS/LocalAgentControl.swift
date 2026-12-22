import Foundation
import Darwin
@preconcurrency import Network
import Security

private typealias Fields = [String: JSONValue]
private let maxBody = 2 * 1024 * 1024
private let offline = "TeXline is not running or Local Agent Control is disabled. Open TeXline and enable Settings -> AI Linkage."

private func failure(_ error: String) -> JSONValue {
    .object(["ok": .bool(false), "error": .string(error)])
}

private func extendedWait(_ name: String, _ args: Fields) -> Bool {
    name == "compile" || (name == "propose_edit" && args["apply_and_diff"] == .bool(true))
}

private enum LocalFiles {
    static var home: URL { FileManager.default.homeDirectoryForCurrentUser }
    static var exe: URL {
        (Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0])).resolvingSymlinksInPath()
    }
    static var discovery: URL {
        if let file = ProcessInfo.processInfo.environment["TEXLINE_LOCAL_AGENT_FILE"], !file.isEmpty {
            return URL(fileURLWithPath: file)
        }
        return home.appendingPathComponent("Library/Application Support/TeXline/local-agent.json")
    }
    static var shim: URL { home.appendingPathComponent(".local/bin/texline") }
    static var linked: Bool {
        (try? FileManager.default.destinationOfSymbolicLink(atPath: shim.path)) == exe.path
    }

    static func read(_ file: URL, limit: Int) -> Data? {
        let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              info.st_size <= Int64(limit) else { return nil }
        do {
            let bytes = try handle.read(upToCount: limit + 1) ?? Data()
            return bytes.count <= limit ? bytes : nil
        } catch { return nil }
    }

    static func save(_ bytes: Data, to file: URL, discovery: Bool = false, exclusive: Bool = false) throws {
        let parent = file.deletingLastPathComponent()
        let fm = FileManager.default
        try fm.createDirectory(at: parent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var info = stat()
        guard lstat(parent.path, &info) == 0, info.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR),
              info.st_uid == geteuid() else { throw CocoaError(.fileWriteNoPermission) }
        if discovery && info.st_mode & 0o777 != 0o700 {
            // Avoid changing permissions on an unrelated shared parent.
            if !ProcessInfo.processInfo.environment["TEXLINE_LOCAL_AGENT_FILE", default: ""].isEmpty,
               !(try fm.contentsOfDirectory(atPath: parent.path)).isEmpty {
                throw CocoaError(.fileWriteNoPermission)
            }
            guard chmod(parent.path, 0o700) == 0 else { throw CocoaError(.fileWriteNoPermission) }
        }
        let temp = parent.appendingPathComponent(".texline-\(UUID().uuidString)")
        let fd = open(temp.path, O_CREAT | O_WRONLY | O_EXCL | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close(); unlink(temp.path) }
        try handle.write(contentsOf: bytes)
        try handle.synchronize()
        if exclusive {
            guard link(temp.path, file.path) == 0 else { throw CocoaError(.fileWriteFileExists) }
        } else if rename(temp.path, file.path) != 0 { throw CocoaError(.fileWriteUnknown) }
    }

    private static func canonical(_ path: String) -> String? {
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(validatingCString: resolved)
    }
    static func paths(_ file: String, in workspace: String) -> (root: String, target: String)? {
        if workspace.isEmpty { return file.isEmpty ? ("", "") : nil }
        var directory = stat()
        guard workspace.hasPrefix("/"), !workspace.utf8.contains(0), !file.utf8.contains(0),
              file == file.trimmingCharacters(in: .whitespacesAndNewlines),
              !file.split(whereSeparator: { $0 == "/" || $0 == "\\" }).contains(".."),
              let root = canonical(workspace), stat(root, &directory) == 0,
              directory.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR) else { return nil }
        if file.isEmpty { return (root, "") }
        // The editor accepts both separators, even on macOS.
        let normalized = file.replacingOccurrences(of: "\\", with: "/")
        let path = normalized.hasPrefix("/") ? normalized : workspace + "/" + normalized
        let resolved: String
        if let target = canonical(path) {
            resolved = target
        } else {
            var info = stat()
            let url = URL(fileURLWithPath: path)
            guard lstat(path, &info) != 0, errno == ENOENT, !url.lastPathComponent.isEmpty,
                  let parent = canonical(url.deletingLastPathComponent().path) else { return nil }
            resolved = (parent == "/" ? "/" : parent + "/") + url.lastPathComponent
        }
        let prefix = root == "/" ? "/" : root + "/"
        return resolved.utf8.starts(with: prefix.utf8) && resolved.utf8.count > prefix.utf8.count ? (root, resolved) : nil
    }
}

@MainActor
final class LocalAgentControl {
    private weak var owner: TeXlineMacController?
    private var listener: NWListener?
    private var starting: [CheckedContinuation<Void, Never>] = []
    private var peers: [String: Peer] = [:]
    private var workspaceGen: UInt64 = 0
    private var workspace = "", active = "", error = ""
    private var token = Data()
    private var enabled = false, allow = false
    private var port: UInt16 = 0
    private var published: URL?

    private final class Peer {
        let connection: NWConnection
        var data = Data()
        var length: Int?
        var waiting = false
        var sending = false
        init(_ connection: NWConnection) { self.connection = connection }
    }

    init(_ owner: TeXlineMacController) { self.owner = owner }

    func status() -> JSONValue {
        .object(["enabled": .bool(enabled), "allowAutoWrite": .bool(allow), "running": .bool(port != 0),
                 "port": .number(Double(port)), "exePath": .string(LocalFiles.exe.path),
                 "discoveryPath": .string(LocalFiles.discovery.path), "cliPathEnabled": .bool(LocalFiles.linked),
                 "cliShimPath": .string(LocalFiles.shim.path), "platform": .string("macos"),
                 "workspaceDir": .string(workspace), "error": .string(error)])
    }
    func setWorkspace(_ p: [String: JSONValue]) -> JSONValue {
        let dir = p.string("workspaceDir"), file = p.string("activeFile")
        if !dir.utf8.elementsEqual(workspace.utf8) || !file.utf8.elementsEqual(active.utf8) { workspaceGen += 1 }
        workspace = dir
        active = file
        return rpcOk(["workspaceGen": .number(Double(workspaceGen))])
    }
    func setEnabled(_ p: [String: JSONValue]) async -> JSONValue {
        enabled = p.bool("enabled", default: enabled)
        allow = p.bool("allowAutoWrite", default: allow)
        error = ""
        if !enabled { stop() }
        else if port == 0 {
            await withCheckedContinuation { continuation in
                starting.append(continuation)
                if listener == nil { start() }
            }
        }
        return status()
    }
    private func finishStart() {
        let pending = starting
        starting.removeAll()
        for waiter in pending { waiter.resume() }
    }
    private func start() {
        do {
            var bytes = Data(count: 32)
            defer { bytes.resetBytes(in: 0..<32) }
            let rc = bytes.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) in
                SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
            }
            guard rc == errSecSuccess else {
                throw CocoaError(.fileWriteUnknown)
            }
            let digits = Array("0123456789abcdef".utf8)
            for b in bytes { token.append(digits[Int(b >> 4)]); token.append(digits[Int(b & 15)]) }
            let params = NWParameters.tcp
            params.requiredLocalEndpoint = .hostPort(host: .ipv4(IPv4Address.loopback), port: .any)
            let server = try NWListener(using: params)
            listener = server
            server.stateUpdateHandler = { [weak self, weak server] state in
                Task { @MainActor in
                    guard let self, let server, self.listener === server else { return }
                    switch state {
                    case .ready:
                        guard let port = server.port?.rawValue, port > 0 else { self.failed(); return }
                        self.publish(port)
                    case .failed, .waiting: self.failed()
                    default: break
                    }
                }
            }
            server.newConnectionHandler = { [weak self, weak server] connection in
                Task { @MainActor in
                    guard let self, let server, self.listener === server, self.port != 0, self.peers.count < 12 else {
                        connection.cancel()
                        return
                    }
                    self.accept(connection)
                }
            }
            server.start(queue: .main)
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak server] in
                guard let self, let server, self.listener === server, self.port == 0 else { return }
                self.failed()
            }
        } catch { failed() }
    }
    private func publish(_ assigned: UInt16) {
        let path = LocalFiles.discovery
        let info = JSONValue.object(["version": .number(1), "pid": .number(Double(getpid())),
                                     "port": .number(Double(assigned)), "exePath": .string(LocalFiles.exe.path),
                                     "token": .string(String(decoding: token, as: UTF8.self)),
                                     "startedAt": .number(floor(Date().timeIntervalSince1970 * 1000))])
        do {
            try LocalFiles.save(Data(info.toJSONString().utf8), to: path, discovery: true)
            published = path
            port = assigned
            finishStart()
        } catch { failed() }
    }
    private func failed() {
        error = "Cannot start the local control server or secure its discovery file"
        stop()
    }
    func stop() {
        listener?.cancel()
        listener = nil
        for peer in peers.values { peer.connection.cancel() }
        peers.removeAll()
        if let published, let bytes = LocalFiles.read(published, limit: 65536),
           JSONValue.parse(data: bytes)?["token"]?.stringValue == String(decoding: token, as: UTF8.self) {
            unlink(published.path)
        }
        published = nil
        token.resetBytes(in: 0..<token.count)
        token.removeAll()
        port = 0
        finishStart()
    }
    private func accept(_ connection: NWConnection) {
        let id = UUID().uuidString
        peers[id] = Peer(connection)
        connection.stateUpdateHandler = { [weak self] state in
            Task { @MainActor in
                switch state {
                case .failed, .cancelled: self?.remove(id)
                default: break
                }
            }
        }
        connection.start(queue: .main)
        receive(id)
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self, let peer = self.peers[id], !peer.waiting, !peer.sending else { return }
            self.send(id, 408, failure("Read timeout"))
        }
    }
    private func remove(_ id: String) {
        peers.removeValue(forKey: id)?.connection.cancel()
    }
    private func receive(_ id: String) {
        peers[id]?.connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, done, err in
            Task { @MainActor in
                guard let self, let peer = self.peers[id], !peer.sending else { return }
                guard let data, !data.isEmpty, err == nil else { self.remove(id); return }
                peer.data.append(data)
                if self.consume(id, peer) { return }
                if done { self.remove(id) } else { self.receive(id) }
            }
        }
    }
    private func authorized(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        guard bytes.count == 71, bytes.starts(with: "Bearer ".utf8), token.count == 64 else { return false }
        var diff: UInt8 = 0
        for i in token.indices { diff |= bytes[i + 7] ^ token[i] }
        return diff == 0
    }
    private func consume(_ id: String, _ peer: Peer) -> Bool {
        func reject(_ code: Int, _ message: String) -> Bool { send(id, code, failure(message)); return true }
        if peer.length == nil {
            guard let end = peer.data.range(of: Data("\r\n\r\n".utf8)) else {
                return peer.data.count > 16384 ? reject(400, "Invalid headers") : false
            }
            guard end.lowerBound <= 16384, let head = String(data: peer.data[..<end.lowerBound], encoding: .ascii) else {
                return reject(400, "Invalid headers")
            }
            peer.data = Data(peer.data[end.upperBound...])
            let lines = head.components(separatedBy: "\r\n")
            let first = lines[0]
            if first.hasPrefix("OPTIONS ") { return reject(403, "Forbidden") }
            var headers: [String: String] = [:]
            for line in lines.dropFirst() {
                guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return reject(400, "Invalid header") }
                let name = line[..<colon].lowercased()
                guard name.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }) else {
                    return reject(400, "Invalid header")
                }
                if ["origin", "referer", "sec-fetch-site"].contains(name) { return reject(403, "Forbidden") }
                if name == "transfer-encoding" { return reject(400, "Invalid encoding") }
                if headers[name] != nil { return reject(name == "host" ? 403 : name == "authorization" ? 401 : 400, "Duplicate header") }
                headers[name] = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            }
            let host = headers["host"]?.lowercased()
            guard host == "127.0.0.1:\(port)" || host == "localhost:\(port)" else { return reject(403, "Forbidden") }
            guard authorized(headers["authorization"] ?? "") else { return reject(401, "Unauthorized") }
            let health = ["GET /health HTTP/1.1", "GET /health HTTP/1.0"].contains(first)
            guard health || ["POST /rpc HTTP/1.1", "POST /rpc HTTP/1.0"].contains(first) else { return reject(404, "Not Found") }
            let raw = headers["content-length"] ?? (health ? "0" : "")
            guard raw.utf8.allSatisfy({ (48...57).contains($0) }), let size = Int(raw) else { return reject(400, "Invalid length") }
            guard size <= maxBody else { return reject(413, "Payload too large") }
            if health {
                guard size == 0 else { return reject(400, "Invalid length") }
                send(id, 200, rpcOk(["pid": .number(Double(getpid())), "port": .number(Double(port)),
                                     "allowAutoWrite": .bool(allow), "workspaceDir": .string(workspace),
                                     "activeFile": .string(active)]))
                return true
            }
            peer.length = size
        }
        guard let size = peer.length, peer.data.count >= size else { return false }
        guard peer.data.count == size, let body = JSONValue.parse(data: peer.data)?.objectValue,
              let args = (body["args"] ?? .object([:])).objectValue else { return reject(400, "Invalid request") }
        let tool = body.string("tool")
        guard let schema = ProtocolBridge.schema(tool) else { return reject(400, "Unknown tool") }
        if tool == "compile", let engine = args["engine"],
           schema["properties"]?["engine"]?["enum"]?.arrayValue?.contains(engine) != true {
            return reject(400, "Invalid engine")
        }
        guard let file = (args["file"] ?? .string("")).stringValue,
              let paths = LocalFiles.paths(file, in: workspace) else {
            return reject(403, "Path outside open workspace")
        }
        if tool == "propose_edit", let field = args["apply_and_diff"] {
            guard let apply = field.boolValue else { return reject(400, "Invalid apply_and_diff") }
            if apply && !allow { return reject(403, "Auto-write is disabled in TeXline settings") }
        }
        peer.waiting = true
        peer.data.removeAll()
        owner?.emitToEditor(event: "localAgent.request", data: .object(["reqId": .string(id), "tool": .string(tool), "args": .object(args),
            "workspaceDir": .string(paths.root), "targetFile": .string(paths.target), "workspaceGen": .number(Double(workspaceGen))]))
        DispatchQueue.main.asyncAfter(deadline: .now() + (extendedWait(tool, args) ? 90 : 20)) { [weak self] in
            guard let self, self.peers[id]?.waiting == true else { return }
            self.send(id, 504, failure("Editor timed out"))
        }
        return true
    }
    func reply(_ p: [String: JSONValue]) -> JSONValue {
        let id = p.string("reqId"), ok = p.bool("ok"), code = p.int("code")
        if peers[id]?.waiting == true {
            send(id, ok ? 200 : (400...599).contains(code) ? code : 500,
                 .object(["ok": .bool(ok), "result": p["result"] ?? .null, "error": .string(p.string("error"))]))
        }
        return rpcOk()
    }
    private func send(_ id: String, _ code: Int, _ value: JSONValue) {
        guard let peer = peers[id], !peer.sending else { return }
        peer.waiting = false
        peer.sending = true
        let body = Data(value.toJSONString().utf8)
        let status = [200:"OK", 400:"Bad Request", 401:"Unauthorized", 403:"Forbidden", 404:"Not Found",
                      408:"Request Timeout", 413:"Payload Too Large", 504:"Gateway Timeout"][code] ?? "Error"
        var data = Data("HTTP/1.1 \(code) \(status)\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\n\r\n".utf8)
        data.append(body)
        peer.connection.send(content: data, isComplete: true, completion: .contentProcessed { [weak self] _ in
            Task { @MainActor in self?.remove(id) }
        })
        DispatchQueue.main.asyncAfter(deadline: .now() + 65) { [weak self] in self?.remove(id) }
    }

    private static let clients: [(id: String, path: String, binary: String)] = [
        ("codex", ".codex/config.toml", "codex"),
        ("claudeCode", ".claude.json", "claude"),
        ("claudeDesktop", "Library/Application Support/Claude/claude_desktop_config.json", "Claude"),
        ("cursor", ".cursor/mcp.json", "cursor"),
        ("antigravity", ".gemini/config/mcp_config.json", "agy")
    ]
    private static let configLock = NSLock()
    private struct Config {
        var status = "read_error", sha = "", text = ""
        var bytes = Data()
        init(_ url: URL) {
            var info = stat()
            guard lstat(url.path, &info) == 0 else {
                if errno == ENOENT { status = "absent" }
                return
            }
            guard info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG) else { return }
            guard info.st_size <= 512 * 1024 else { status = "too_large"; return }
            guard let raw = LocalFiles.read(url, limit: 512 * 1024), raw.count == Int(info.st_size) else { return }
            guard let decoded = String(data: raw, encoding: .utf8) else { status = "invalid_encoding"; return }
            status = "loaded"
            sha = FileAndWatchService.sha256Hex(raw)
            bytes = raw
            text = decoded
        }
    }

    static func detectClients() -> JSONValue {
        configLock.lock()
        defer { configLock.unlock() }
        let fm = FileManager.default
        let list: [JSONValue] = clients.map { c in
            let url = LocalFiles.home.appendingPathComponent(c.path)
            let folder = c.id == "claudeCode" ? LocalFiles.home.appendingPathComponent(".claude") : url.deletingLastPathComponent()
            let config = Config(url)
            let exists = config.status != "absent"
            let application = c.id == "cursor" ? "Cursor" : (c.id == "antigravity" ? "Antigravity" : c.binary)
            let extraFolder = c.id == "antigravity" ? LocalFiles.home.appendingPathComponent(".gemini/antigravity").path : ""
            let paths = ["/opt/homebrew/bin", "/usr/local/bin", LocalFiles.home.path + "/.local/bin"] +
                ProcessInfo.processInfo.environment["PATH", default: ""].split(separator: ":").map(String.init)
            let installed = exists || fm.fileExists(atPath: folder.path) ||
                (!extraFolder.isEmpty && fm.fileExists(atPath: extraFolder)) ||
                fm.fileExists(atPath: "/Applications/\(application).app") ||
                fm.fileExists(atPath: LocalFiles.home.path + "/Applications/\(application).app") ||
                paths.contains(where: { fm.isExecutableFile(atPath: $0 + "/" + c.binary) })
            return .object(["id": .string(c.id), "format": .string(c.id == "codex" ? "toml" : "json"),
                            "configPath": .string(url.path), "installed": .bool(installed), "configExists": .bool(exists),
                            "status": .string(config.status), "sha256": .string(config.sha),
                            "content": .string(config.text)])
        }
        return .object(["clients": .array(list), "exePath": .string(LocalFiles.exe.path)])
    }
    static func writeClientConfig(_ p: [String: JSONValue]) -> JSONValue {
        configLock.lock()
        defer { configLock.unlock() }
        var path = "", backup = "", message = "", sha = ""
        do {
            guard let c = clients.first(where: { $0.id == p.string("clientId") }),
                  let text = p["content"]?.stringValue, text.utf8.count <= 512 * 1024 else {
                throw RpcError.invalidParams("Invalid client or configuration")
            }
            let file = LocalFiles.home.appendingPathComponent(c.path)
            path = file.path
            let absent = p["expectAbsent"] == .bool(true)
            let expected = p.string("expectedSha256").lowercased()
            let validHash = expected.utf8.count == 64 && expected.utf8.allSatisfy {
                (48...57).contains($0) || (97...102).contains($0)
            }
            guard p["expectAbsent"] == nil || p["expectAbsent"]?.boolValue != nil,
                  (absent ? p["expectedSha256"] == nil : validHash) else {
                throw RpcError.invalidParams("Expected a SHA-256 or expectAbsent")
            }
            let current = Config(file)
            guard (absent ? current.status == "absent" : current.status == "loaded" && current.sha == expected) else {
                throw RpcError.runtime("Configuration changed or unreadable")
            }
            if !absent {
                let dest = file.appendingPathExtension("bak")
                try LocalFiles.save(current.bytes, to: dest)
                backup = dest.path
            }
            let bytes = Data(text.utf8)
            try LocalFiles.save(bytes, to: file, exclusive: absent)
            sha = FileAndWatchService.sha256Hex(bytes)
        } catch { message = error.localizedDescription }
        return .object(["ok": .bool(message.isEmpty), "path": .string(path), "backupPath": .string(backup), "sha256": .string(sha), "error": .string(message)])
    }
    static func setCliPath(_ on: Bool) -> JSONValue {
        let file = LocalFiles.shim, fm = FileManager.default
        var message = ""
        do {
            var info = stat()
            let present = lstat(file.path, &info) == 0
            if present {
                guard let dest = try? fm.destinationOfSymbolicLink(atPath: file.path),
                      dest == LocalFiles.exe.path || URL(fileURLWithPath: dest).lastPathComponent.lowercased().hasPrefix("texline") else {
                    throw RpcError.runtime("Existing CLI path belongs to another application")
                }
            } else if errno != ENOENT { throw RpcError.runtime("Cannot inspect CLI path") }
            if on && !LocalFiles.linked {
                let folder = file.deletingLastPathComponent()
                try fm.createDirectory(at: folder, withIntermediateDirectories: true)
                if present {
                    let temp = folder.appendingPathComponent(".texline-" + UUID().uuidString)
                    try fm.createSymbolicLink(at: temp, withDestinationURL: LocalFiles.exe)
                    defer { unlink(temp.path) }
                    guard rename(temp.path, file.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
                } else {
                    try fm.createSymbolicLink(at: file, withDestinationURL: LocalFiles.exe)
                }
            } else if !on && present {
                guard unlink(file.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
            }
        } catch { message = error.localizedDescription }
        return .object(["ok": .bool(message.isEmpty), "cliPathEnabled": .bool(LocalFiles.linked),
                        "cliShimPath": .string(file.path), "error": .string(message)])
    }

    nonisolated static func testMcp() -> JSONValue {
        let start = DispatchTime.now()
        let child = Process(), input = Pipe(), output = Pipe()
        child.executableURL = LocalFiles.exe
        child.arguments = ["--mcp"]
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        let messages = """
        {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"texline","version":"\(TeXlineVersion.current)"}}}
        {"jsonrpc":"2.0","method":"notifications/initialized"}
        {"jsonrpc":"2.0","id":2,"method":"tools/list"}
        {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_workspace_state","arguments":{}}}
        """
        var version = "", count = 0, ok = false, connected = false, message = ""
        do {
            try child.run()
            let deadline = start + .seconds(5)
            let watchdog = DispatchWorkItem {
                if child.isRunning { kill(child.processIdentifier, SIGKILL) }
            }
            DispatchQueue.global().asyncAfter(deadline: deadline, execute: watchdog)
            defer {
                watchdog.cancel()
                if child.isRunning { kill(child.processIdentifier, SIGKILL) }
                child.waitUntilExit()
            }
            try input.fileHandleForWriting.write(contentsOf: Data((messages + "\n").utf8))
            try input.fileHandleForWriting.close()
            var data = Data()
            while let chunk = try output.fileHandleForReading.read(upToCount: 16384), !chunk.isEmpty {
                guard data.count + chunk.count <= 4 * 1024 * 1024 else { throw RpcError.runtime("Response too large") }
                data.append(chunk)
            }
            child.waitUntilExit()
            let replies = data.split(separator: 10).compactMap { JSONValue.parse(data: Data($0)) }
            guard child.terminationStatus == 0, replies.count == 3,
                  replies.enumerated().allSatisfy({ $0.element["id"]?.intValue == $0.offset + 1 && $0.element["jsonrpc"] == .string("2.0") }),
                  let failed = replies[2]["result"]?["isError"]?.boolValue else { throw RpcError.runtime("MCP self-test failed") }
            version = replies[0]["result"]?["serverInfo"]?["version"]?.stringValue ?? ""
            count = replies[1]["result"]?["tools"]?.arrayValue?.count ?? 0
            ok = !version.isEmpty && count == 8
            connected = ok && !failed
            if !connected { message = replies[2]["result"]?["content"]?.arrayValue?.first?["text"]?.stringValue ?? "MCP self-test failed" }
        } catch { message = error.localizedDescription }
        let elapsed = (DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000
        return .object(["ok": .bool(ok), "connected": .bool(connected), "serverVersion": .string(version),
                        "toolCount": .number(Double(count)), "latencyMs": .number(Double(elapsed)), "error": .string(message)])
    }

    static func headless(_ args: [String]) -> Int32? {
        guard args.count >= 2, args[1] == "--mcp" || args[1] == "ctl" else { return nil }
        signal(SIGPIPE, SIG_IGN)
        #if TEXLINE_STORE
        let result = failure("Local Agent Control is unavailable in the App Store edition")
        #else
        if args[1] == "--mcp" { return ProtocolBridge.serve() }
        let result = ProtocolBridge.cli(Array(args.dropFirst(2)))
        #endif
        do { try FileHandle.standardOutput.write(contentsOf: Data((result.toJSONString() + "\n").utf8)) }
        catch { return 1 }
        return result["ok"] == .bool(true) ? 0 : 1
    }
}

private enum ProtocolBridge {
    static let tools = JSONValue.parse(string: #"""
    [
    {"name":"get_workspace_state","description":"Read the open workspace, active file and build state.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
    {"name":"get_structure","description":"Read the current document outline.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
    {"name":"compile","description":"Compile the open TeX project.","inputSchema":{"type":"object","properties":{"engine":{"type":"string","enum":["auto","pdflatex","xelatex","lualatex","latexmk"]}},"additionalProperties":false}},
    {"name":"run_preflight","description":"Check the project for typesetting and reference issues.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
    {"name":"inspect_pdf_region","description":"Render a PNG around a source line using SyncTeX.","inputSchema":{"type":"object","properties":{"file":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":500000},"dpi":{"type":"integer","minimum":72,"maximum":288,"default":168},"context_px":{"type":"integer","minimum":60,"maximum":900,"default":220}},"required":["line"],"additionalProperties":false}},
    {"name":"render_pdf_page","description":"Render one PDF page as a PNG.","inputSchema":{"type":"object","properties":{"page":{"type":"integer","minimum":1},"dpi":{"type":"integer","minimum":72,"maximum":240,"default":144}},"required":["page"],"additionalProperties":false}},
    {"name":"propose_edit","description":"Queue exact source replacements for Track Changes review. Auto-write requires explicit authorization.","inputSchema":{"type":"object","properties":{"file":{"type":"string"},"summary":{"type":"string"},"apply_and_diff":{"type":"boolean","default":false},"hunks":{"type":"array","minItems":1,"items":{"type":"object","properties":{"old_text":{"type":"string","minLength":1},"new_text":{"type":"string"},"line_hint":{"type":"integer","minimum":1},"note":{"type":"string"}},"required":["old_text","new_text"],"additionalProperties":false}}},"required":["hunks"],"additionalProperties":false}},
    {"name":"navigate","description":"Jump to a source line and optionally synchronize the PDF.","inputSchema":{"type":"object","properties":{"file":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":500000},"sync_pdf":{"type":"boolean","default":true}},"required":["line"],"additionalProperties":false}}
    ]
    """#)?.arrayValue ?? []
    static func schema(_ name: String) -> JSONValue? {
        tools.first { $0["name"] == .string(name) }?["inputSchema"]
    }

    // Use the numeric IPv4 address directly, without URL redirects, proxies,
    // cookies or a browser session. Only the port comes from discovery.
    static func call(_ name: String, _ args: Fields) -> JSONValue {
        guard schema(name) != nil else { return failure("Unknown tool") }
        guard let bytes = LocalFiles.read(LocalFiles.discovery, limit: 65536),
              let info = JSONValue.parse(data: bytes)?.objectValue,
              let port = UInt16(exactly: info.int("port")), port != 0,
              let token = info["token"]?.stringValue, token.utf8.count == 64,
              token.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return failure(offline) }
        let payload = Data(JSONValue.object(["tool": .string(name), "args": .object(args)]).toJSONString().utf8)
        guard payload.count <= maxBody else { return failure("Request too large") }
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return failure(offline) }
        defer { close(fd) }
        var timeout = timeval(tv_sec: 10, tv_usec: 0)
        let len = socklen_t(MemoryLayout<timeval>.size)
        guard setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, len) == 0 else { return failure(offline) }
        timeout.tv_sec = extendedWait(name, args) ? 96 : 26
        guard setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, len) == 0 else { return failure(offline) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let addressSize = socklen_t(addr.sin_len)
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, addressSize) }
        }
        guard rc == 0 else { return failure(offline) }
        var message = Data("POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nAuthorization: Bearer \(token)\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: \(payload.count)\r\n\r\n".utf8)
        message.append(payload)
        let sent = message.withUnsafeBytes { (ptr: UnsafeRawBufferPointer) -> Bool in
            var offset = 0
            while offset < ptr.count {
                let n = Darwin.send(fd, ptr.baseAddress!.advanced(by: offset), ptr.count - offset, 0)
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { return false }
                offset += n
            }
            return true
        }
        guard sent else { return failure(offline) }
        var response = Data(), buf = [UInt8](repeating: 0, count: 16384)
        while true {
            let n = Darwin.recv(fd, &buf, buf.count, 0)
            if n < 0 && errno == EINTR { continue }
            guard n >= 0, response.count + n <= 64 * 1024 * 1024 else { return failure("Cannot read local response") }
            if n == 0 { break }
            response.append(contentsOf: buf.prefix(n))
        }
        guard let end = response.range(of: Data("\r\n\r\n".utf8)),
              let value = JSONValue.parse(data: Data(response[end.upperBound...])), value["ok"]?.boolValue != nil else {
            return failure("Invalid local response")
        }
        return value
    }

    static func toolResult(_ p: Fields) -> JSONValue {
        let name = p.string("name")
        let response: JSONValue
        if let args = (p["arguments"] ?? .object([:])).objectValue { response = call(name, args) }
        else { response = failure("Invalid arguments") }
        let ok = response["ok"] == .bool(true)
        var result = response["result"] ?? .null
        var blocks: [JSONValue] = []
        if ok, ["inspect_pdf_region", "render_pdf_page"].contains(name), var object = result.objectValue,
           let png = object.removeValue(forKey: "pngBase64")?.stringValue, !png.isEmpty {
            result = .object(object)
            blocks.append(.object(["type": .string("image"), "data": .string(png), "mimeType": .string("image/png")]))
        }
        let text = ok ? result.toJSONString() : (response["error"]?.stringValue ?? result.toJSONString())
        blocks.insert(.object(["type": .string("text"), "text": .string(text)]), at: 0)
        return .object(["content": .array(blocks), "isError": .bool(!ok)])
    }

    static func reply(_ data: Data) -> JSONValue? {
        let value = JSONValue.parse(data: data)
        let request = value?.objectValue ?? [:]
        let method = request.string("method"), params = request.object("params") ?? [:]
        var out: Fields = ["jsonrpc": .string("2.0"), "id": request["id"] ?? .null]
        func error(_ code: Double, _ message: String) -> JSONValue {
            out["error"] = .object(["code": .number(code), "message": .string(message)])
            return .object(out)
        }
        guard value != nil else { return error(-32700, "Parse error") }
        guard request.string("jsonrpc") == "2.0", !method.isEmpty else { return error(-32600, "Invalid Request") }
        guard request["id"] != nil else { return nil }
        switch method {
        case "notifications/initialized", "notifications/cancelled": return nil
        case "initialize":
            out["result"] = .object([
                "protocolVersion": .string(params.string("protocolVersion", default: "2025-03-26")),
                "capabilities": .object(["tools": .object([:])]),
                "serverInfo": .object(["name": .string("texline"), "version": .string(TeXlineVersion.current)]),
                "instructions": .string("Inspect the workspace and document structure, compile and run preflight, then inspect rendered PDF region PNGs for layout defects. Propose edits to the Track Changes review queue. Never silently overwrite .tex files. Navigate source and PDF together and verify the revised output.")])
        case "ping": out["result"] = .object([:])
        case "tools/list": out["result"] = .object(["tools": .array(tools)])
        case "tools/call": out["result"] = toolResult(params)
        default: return error(-32601, "Method not found")
        }
        return .object(out)
    }

    static func serve() -> Int32 {
        let output = FileHandle.standardOutput
        var buffer = Data()
        let limit = maxBody + 4096
        func more() throws -> Bool {
            // FileHandle.read(upToCount:) can wait for a full buffer or EOF on
            // a pipe. MCP clients keep stdin open while awaiting each reply.
            var bytes = [UInt8](repeating: 0, count: 8192)
            while true {
                let count = Darwin.read(STDIN_FILENO, &bytes, 8192)
                if count < 0 && errno == EINTR { continue }
                guard count >= 0 else { throw POSIXError(.EIO) }
                buffer.append(contentsOf: bytes.prefix(count))
                return count > 0
            }
        }
        func line() throws -> Data? {
            while buffer.firstIndex(of: 10) == nil {
                guard buffer.count <= limit else { throw CocoaError(.fileReadTooLarge) }
                if !(try more()) {
                    if buffer.isEmpty { return nil }
                    throw CocoaError(.fileReadCorruptFile)
                }
            }
            guard let end = buffer.firstIndex(of: 10), end - buffer.startIndex <= limit else {
                throw CocoaError(.fileReadTooLarge)
            }
            var bytes = Data(buffer[..<end])
            buffer.removeSubrange(...end)
            if bytes.last == 13 { bytes.removeLast() }
            return bytes
        }
        do {
            while var message = try line() {
                if message.isEmpty { continue }
                let framed = String(decoding: message.prefix(15), as: UTF8.self).lowercased() == "content-length:"
                if framed {
                    let raw = String(decoding: message.dropFirst(15), as: UTF8.self).trimmingCharacters(in: .whitespaces)
                    guard let size = Int(raw), (0...limit).contains(size) else { return 1 }
                    while true {
                        guard let header = try line() else { return 1 }
                        if header.isEmpty { break }
                    }
                    while buffer.count < size { guard try more() else { return 1 } }
                    message = Data(buffer.prefix(size))
                    buffer.removeFirst(size)
                }
                guard let value = reply(message) else { continue }
                let body = Data(value.toJSONString().utf8)
                if framed { try output.write(contentsOf: Data("Content-Length: \(body.count)\r\n\r\n".utf8)) }
                try output.write(contentsOf: body)
                if !framed { try output.write(contentsOf: Data([10])) }
            }
            return 0
        } catch { return 1 }
    }

    static func cli(_ argv: [String]) -> JSONValue {
        let command = argv.first ?? "help"
        if command == "help" || command == "--help" {
            return rpcOk(["usage": .string("texline ctl state | outline | compile [--engine auto|pdflatex|xelatex|lualatex|latexmk] | preflight | inspect --line N [--file rel] [--context px] [--dpi D] [--out png] | page --page P [--dpi D] [--out png] | propose [--file rel] [--summary text] [--apply-and-diff] (--json path | --stdin) | jump --line N [--file rel] [--no-sync] | help | --help")])
        }
        let commands = ["state", "outline", "compile", "preflight", "inspect", "page", "propose", "jump"]
        guard let idx = commands.firstIndex(of: command), tools.indices.contains(idx),
              let name = tools[idx]["name"]?.stringValue, let schema = schema(name),
              let properties = schema["properties"]?.objectValue else { return failure("Unknown subcommand") }
        var args = Fields(), useStdin = false
        var source: String?, output: String?
        var i = 1
        while i < argv.count {
            let option = argv[i]
            i += 1
            if command == "jump" && option == "--no-sync" { args["sync_pdf"] = .bool(false) }
            else if command == "propose" && option == "--apply-and-diff" { args["apply_and_diff"] = .bool(true) }
            else if command == "propose" && option == "--stdin" { useStdin = true }
            else {
                guard option.hasPrefix("--"), i < argv.count else { return failure("Invalid option or missing value") }
                let key = option == "--context" ? "context_px" : String(option.dropFirst(2))
                let value = argv[i]
                i += 1
                if key == "out", ["inspect", "page"].contains(command), !value.isEmpty { output = value }
                else if command == "propose" && key == "json" { source = value }
                else if let property = properties[key], property["type"] == .string("integer") {
                    guard let n = Int32(value), n >= (key == "context_px" ? 0 : 1) else { return failure("Invalid number") }
                    args[key] = .number(Double(n))
                } else if properties[key]?["type"] == .string("string") {
                    if let values = properties[key]?["enum"]?.arrayValue, !values.contains(.string(value)) {
                        return failure("Invalid engine")
                    }
                    args[key] = .string(value)
                } else { return failure("Unsupported option") }
            }
        }
        if command == "propose" {
            guard useStdin == (source == nil) else { return failure("Use --stdin or --json path") }
            let bytes: Data
            if let source {
                guard let data = LocalFiles.read(URL(fileURLWithPath: source), limit: maxBody) else { return failure("Cannot read proposal") }
                bytes = data
            } else {
                var data = Data()
                do {
                    while let chunk = try FileHandle.standardInput.read(upToCount: 8192), !chunk.isEmpty {
                        guard data.count + chunk.count <= maxBody else { return failure("Input too large") }
                        data.append(chunk)
                    }
                } catch { return failure("Cannot read proposal") }
                bytes = data
            }
            guard let proposal = JSONValue.parse(data: bytes) else { return failure("Invalid proposal JSON") }
            if let fields = proposal.objectValue { args.merge(fields) { current, _ in current } }
            else { args["hunks"] = proposal }
            guard let hunks = args["hunks"]?.arrayValue, !hunks.isEmpty else { return failure("Expected hunks") }
        }
        for key in schema["required"]?.arrayValue?.compactMap(\.stringValue) ?? [] where args[key] == nil {
            return failure("Missing --" + key)
        }
        if let output {
            guard output.lowercased().hasSuffix(".png") else { return failure("--out must end in .png") }
            var info = stat()
            if lstat(output, &info) == 0 { return failure("Output file already exists") }
        }
        let response = call(name, args)
        if let output, response["ok"] == .bool(true) {
            guard var object = response.objectValue, var result = object.object("result"),
                  let image = result.removeValue(forKey: "pngBase64")?.stringValue,
                  let bytes = Data(base64Encoded: image), bytes.starts(with: [137,80,78,71,13,10,26,10]) else {
                return failure("Cannot decode PNG")
            }
            let fd = open(output, O_CREAT | O_WRONLY | O_EXCL | O_CLOEXEC, 0o600)
            guard fd >= 0 else { return failure(errno == EEXIST ? "Output file already exists" : "Cannot save PNG") }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            do {
                try handle.write(contentsOf: bytes)
                try handle.synchronize()
                try handle.close()
            } catch {
                unlink(output)
                return failure("Cannot save PNG")
            }
            object["result"] = .object(result)
            return .object(object)
        }
        return response
    }
}
