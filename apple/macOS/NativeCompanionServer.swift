import Foundation
@preconcurrency import Network
import CryptoKit
import Security

// All mutable connection and routing state lives on queue. TeX work runs
// off-queue and delivers both its events and its final response back in order.
final class NativeCompanionServer: @unchecked Sendable {
    typealias Fields = [String: JSONValue]
    typealias Sink = @Sendable (Fields) -> Void
    enum Failure: String, Error { case network, port, file, folder, failed }
    private let queue = DispatchQueue(label: "dev.texline.companion")
    private let listener: NWListener
    private let sink: Sink
    private let token: String
    private let host: String
    private let initial: URL
    private let root: URL
    private let remember: Bool
    private let desktop: Bool
    private let files: FileAndWatchService
    private let tex: TexEngineService
    private let preview = TexPreviewCoordinator()
    private var peers: [UUID: Peer] = [:]
    private var activeEditor: UUID?
    private var displayed = ""
    private var compiler: UUID?
    private var compileTask: Task<Void, Never>?
    private var previewOwner: UUID?
    private var stopped = false
    private var settings: Fields = ["singleWindowPdfVisible": .bool(true)]
    private static let maxReview = 64 * 1024 * 1024
    private static let maxMessage = 16 * 1024 * 1024

    private final class Peer: @unchecked Sendable {
        let id = UUID()
        let connection: NWConnection
        var input = Data()
        var request: Request?
        var chunkLength: Int?
        var decoded = Data()
        var chunkCount = 0
        var web = false
        var responding = false
        var display = false
        var ended = false
        var opcode: UInt8 = 0
        var fragments = 0
        var message = Data()
        var watches: [String: [DirectoryFileWatcher]] = [:]
        var signatures: [String: String] = [:]
        var subscriptions: [String: UUID] = [:]
        var compileResult: Fields = [:]
        var outstanding = 0
        init(_ connection: NWConnection) { self.connection = connection }

        func write(_ data: Data, final: Bool = false) {
            guard !ended else { return }
            if final { ended = true }
            outstanding += data.count
            if outstanding > 64 * 1024 * 1024 { connection.cancel(); return }
            let count = data.count
            connection.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                self.outstanding -= count
                if final || error != nil { self.connection.cancel() }
            })
        }

        func frame(_ code: UInt8, _ data: Data) {
            var header = Data([0x80 | code])
            let size = data.count
            if size < 126 { header.append(UInt8(size)) }
            else {
                header.append(size <= 65535 ? 126 : 127)
                for shift in stride(from: size <= 65535 ? 8 : 56, through: 0, by: -8) {
                    header.append(UInt8(truncatingIfNeeded: size >> shift))
                }
            }
            header.append(data)
            write(header, final: code == 8)
        }
        func close(_ code: Int) { frame(8, Data([UInt8(code >> 8), UInt8(truncatingIfNeeded: code)])) }
        func send(_ fields: Fields) {
            if web && !ended { frame(1, Data(JSONValue.object(fields).toJSONString().utf8)) }
        }
        func emit(_ name: String, _ data: JSONValue) { send(["event": .string(name), "data": data]) }
        func respond(_ id: JSONValue, _ result: JSONValue) { send(["id": id, "result": result]) }
        func reject(_ id: JSONValue, _ reason: String) { send(["id": id, "error": .string(reason)]) }

        func unwatch(_ name: String) {
            subscriptions.removeValue(forKey: name)
            signatures.removeValue(forKey: name)
            for item in watches.removeValue(forKey: name) ?? [] { item.stop() }
        }
    }

    init(host: String, port: UInt16, file: String, token saved: String?, remember: Bool,
         display: Bool, sink: @escaping Sink) throws {
        let parts = host.split(separator: ".").compactMap { UInt8($0) }
        guard IPv4Address(host) != nil, parts.count == 4,
              host == "127.0.0.1" || parts[0] == 10 || host.hasPrefix("192.168.") ||
              host.hasPrefix("169.254.") || (parts[0] == 172 && (16...31).contains(parts[1])) else { throw Failure.network }
        let entry = URL(fileURLWithPath: Self.systemPath(file))
        guard file.hasPrefix("/"), !file.utf8.contains(0), ["tex", "pdf"].contains(entry.pathExtension.lowercased()),
              Self.regular(entry) else { throw Failure.file }
        let folder = entry.deletingLastPathComponent()
        guard folder.path != "/", folder.resolvingSymlinksInPath().path == folder.path else { throw Failure.folder }
        root = folder
        initial = entry
        self.host = host
        self.remember = remember
        desktop = display
        self.sink = sink
        if let saved {
            guard saved.utf8.count == 32, saved.utf8.allSatisfy({ Self.tokenBytes.contains($0) }) else { throw Failure.failed }
            token = saved
        } else {
            var bytes = [UInt8](repeating: 0, count: 24)
            guard SecRandomCopyBytes(kSecRandomDefault, 24, &bytes) == errSecSuccess else { throw Failure.failed }
            token = Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        }
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        guard let number = NWEndpoint.Port(rawValue: port) else { throw Failure.port }
        params.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(host), port: number)
        listener = try NWListener(using: params)
        let service = FileAndWatchService(supportDirectory: folder)
        files = service
        tex = TexEngineService(fileService: service, companionRoot: folder.path)
        if let url = try? path(".texline-companion/settings.json"), Self.regular(url),
           let data = try? Data(contentsOf: url), let saved = JSONValue.parse(data: data)?.objectValue {
            settings.merge(saved) { _, next in next }
        }
        settings["windowLayoutMode"] = .string("single")
    }

    func start() {
        listener.stateUpdateHandler = { [weak self] state in
            guard let self, !self.stopped else { return }
            switch state {
            case .ready:
                guard let port = self.listener.port?.rawValue else { return }
                let uri = "texline://pair?host=\(self.host)&port=\(port)&token=\(self.token)&tls=0"
                self.sink(["event": .string("ready"), "port": .number(Double(port)), "uri": .string(uri)])
            case .failed(let error), .waiting(let error):
                let code: String
                if case .posix(.EADDRINUSE) = error { code = "port" } else { code = "network" }
                self.sink(["event": .string("error"), "code": .string(code)])
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self, !self.stopped, self.peers.count < 64 else { connection.cancel(); return }
            let peer = Peer(connection)
            self.peers[peer.id] = peer
            connection.stateUpdateHandler = { [weak self, weak peer] state in
                guard let self, let peer else { return }
                switch state {
                case .ready: self.receive(peer)
                case .failed, .cancelled: self.remove(peer)
                default: break
                }
            }
            connection.start(queue: self.queue)
            self.queue.asyncAfter(deadline: .now() + 30) { [weak peer] in
                if let peer, !peer.web && !peer.responding { peer.connection.cancel() }
            }
        }
        listener.start(queue: queue)
    }

    func pdfClosed() {
        queue.async { [self] in
            displayed = ""
            activeEditor = nil
        }
    }

    func stop() {
        queue.async { [self] in
            stopped = true
            listener.cancel()
            compileTask?.cancel()
            _ = tex.stop()
            Task { [preview] in _ = await preview.cancel(release: true) }
            for peer in Array(peers.values) { remove(peer) }
        }
    }

    private func countChanged() {
        let count = peers.values.filter { $0.web && !$0.ended }.count
        sink(["event": .string("clients"), "count": .number(Double(count))])
    }

    private func remove(_ peer: Peer) {
        guard peers.removeValue(forKey: peer.id) != nil else { return }
        peer.ended = true
        peer.connection.cancel()
        for name in Array(peer.watches.keys) { peer.unwatch(name) }
        if activeEditor == peer.id { activeEditor = nil }
        if compiler == peer.id { compileTask?.cancel(); _ = tex.stop() }
        if previewOwner == peer.id {
            previewOwner = nil
            Task { [preview] in _ = await preview.cancel(release: true) }
        }
        if peer.web && !stopped { countChanged() }
    }

    private func receive(_ peer: Peer) {
        peer.connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self, weak peer] data, _, complete, error in
            guard let self, let peer, !self.stopped, !peer.ended else { return }
            if let data { peer.input.append(data) }
            if !peer.web && !self.http(peer) { return }
            if peer.web { self.frames(peer) }
            if peer.ended { return }
            if error != nil || complete { self.remove(peer) }
            else { self.receive(peer) }
        }
    }

    private func frames(_ peer: Peer) {
        while !peer.ended && peer.input.count >= 2 {
            let start = peer.input.startIndex
            let a = peer.input[start], b = peer.input[start + 1]
            let fin = a & 128 != 0, op = a & 15, length = Int(b & 127)
            guard a & 112 == 0, b & 128 != 0, [0, 1, 2, 8, 9, 10].contains(op),
                  op < 8 || (fin && length <= 125), op >= 8 || ((op == 0) == (peer.opcode != 0)) else {
                return peer.close(1002)
            }
            let extra = length == 126 ? 2 : length == 127 ? 8 : 0
            guard peer.input.count >= 2 + extra else { return }
            var count = UInt64(length)
            if extra != 0 {
                count = 0
                for idx in 0..<extra { count = count << 8 | UInt64(peer.input[start + 2 + idx]) }
                guard count >= 126, extra != 8 || (count > 65535 && count <= UInt64(Int.max)) else { return peer.close(1002) }
            }
            if op < 8 && (count > UInt64(Self.maxMessage - peer.message.count) || peer.fragments >= 4096) {
                return peer.close(1009)
            }
            let total = 6 + extra + Int(count)
            guard peer.input.count >= total else { return }
            let mask = start + 2 + extra
            var payload = Data(capacity: Int(count))
            for i in 0..<Int(count) { payload.append(peer.input[mask + 4 + i] ^ peer.input[mask + i % 4]) }
            peer.input.removeFirst(total)
            if op == 8 {
                if count == 1 { return peer.close(1002) }
                if count >= 2 {
                    let code = Int(payload[0]) * 256 + Int(payload[1])
                    guard ((1000...1014).contains(code) && ![1004, 1005, 1006].contains(code)) ||
                            (3000...4999).contains(code) else { return peer.close(1002) }
                    guard String(data: payload.dropFirst(2), encoding: .utf8) != nil else { return peer.close(1007) }
                }
                return peer.frame(8, payload)
            }
            if op == 9 { peer.frame(10, payload); continue }
            if op == 10 { continue }
            if op != 0 { peer.opcode = op }
            peer.fragments += 1
            peer.message.append(payload)
            if fin {
                if peer.opcode == 1 {
                    guard String(data: peer.message, encoding: .utf8) != nil else { return peer.close(1007) }
                    if let request = JSONValue.parse(data: peer.message)?.objectValue { dispatch(peer, request) }
                }
                peer.opcode = 0
                peer.fragments = 0
                peer.message = Data()
            }
        }
    }

    private static let tokenBytes = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-".utf8)
    private struct Request {
        let method: String
        let route: String
        var headers = [String: String]()
        var query = [String: String]()

        init?(_ data: Data) {
            guard let text = String(data: data, encoding: .utf8), !text.utf8.contains(0) else { return nil }
            var lines = text.components(separatedBy: "\r\n")
            let parts = lines.removeFirst().split(separator: " ")
            guard parts.count == 3, parts[2] == "HTTP/1.1", parts[1].hasPrefix("/") else { return nil }
            method = String(parts[0])
            let url = parts[1].split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
            guard let decoded = String(url[0]).removingPercentEncoding else { return nil }
            route = decoded
            if url.count == 2 {
                for pair in url[1].split(separator: "&") {
                    let fields = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                    guard let key = String(fields[0]).removingPercentEncoding,
                          let value = (fields.count == 2 ? String(fields[1]) : "").replacingOccurrences(of: "+", with: " ").removingPercentEncoding
                    else { return nil }
                    if query[key] == nil { query[key] = value }
                }
            }
            for line in lines {
                guard let colon = line.firstIndex(of: ":") else { return nil }
                let name = line[..<colon].lowercased()
                guard !name.isEmpty, !name.contains(where: { $0.isWhitespace }), headers[name] == nil else { return nil }
                headers[name] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            guard headers["host"]?.isEmpty == false else { return nil }
            if let encoding = headers["transfer-encoding"] {
                guard encoding.lowercased() == "chunked", headers["content-length"] == nil,
                      headers["upgrade"] == nil, route == "/api/review" || route == "/api/review/inbox" else { return nil }
            }
        }

        func authorized(_ token: String) -> Bool {
            var supplied = query["token"] ?? ""
            if supplied.isEmpty, let auth = headers["authorization"], auth.lowercased().hasPrefix("bearer ") {
                supplied = auth.dropFirst(7).trimmingCharacters(in: .whitespaces)
            }
            guard supplied.utf8.count == token.utf8.count else { return false }
            var diff: UInt8 = 0
            for (a, b) in zip(supplied.utf8, token.utf8) { diff |= a ^ b }
            return diff == 0
        }
    }

    private static let reasons = [101: "Switching Protocols", 200: "OK", 201: "Created", 204: "No Content",
        206: "Partial Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
        405: "Method Not Allowed", 409: "Conflict", 413: "Payload Too Large", 415: "Unsupported Media Type",
        416: "Range Not Satisfiable", 500: "Internal Server Error"]
    private static let types = ["html": "text/html; charset=utf-8", "js": "application/javascript; charset=utf-8",
        "mjs": "application/javascript; charset=utf-8", "css": "text/css; charset=utf-8", "json": "application/json; charset=utf-8",
        "svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp",
        "woff2": "font/woff2", "woff": "font/woff", "ttf": "font/ttf", "pdf": "application/pdf"]

    private func header(_ code: Int, _ size: Int, _ type: String, _ extra: String) -> Data {
        let status = Self.reasons[code] ?? "Error"
        let text = "HTTP/1.1 \(code) \(status)\r\nConnection: close\r\nReferrer-Policy: no-referrer\r\n" +
            "X-Content-Type-Options: nosniff\r\nAccess-Control-Allow-Headers: Authorization, Content-Type, Range\r\n" +
            "Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n" +
            "Content-Type: \(type)\r\nContent-Length: \(size)\r\n" + extra + "\r\n"
        return Data(text.utf8)
    }

    @discardableResult
    private func reply(_ peer: Peer, _ code: Int, _ result: JSONValue? = nil, _ extra: String = "") -> Bool {
        let data = Data((result?.toJSONString() ?? "").utf8)
        peer.write(header(code, data.count, "application/json", extra) + data, final: true)
        return false
    }

    // true means another receive is needed, including immediately after upgrade.
    private func http(_ peer: Peer) -> Bool {
        if peer.request == nil {
            guard let end = peer.input.range(of: Data("\r\n\r\n".utf8)) else {
                return peer.input.count <= 32768 || reply(peer, 400)
            }
            let head = peer.input[..<end.lowerBound]
            guard head.count <= 32768, let request = Request(head) else { return reply(peer, 400) }
            peer.request = request
            peer.input.removeSubrange(..<end.upperBound)
        }
        guard let r = peer.request else { return reply(peer, 400) }
        let h = r.headers
        if r.method == "OPTIONS" { return reply(peer, 204) }
        if h["upgrade"] != nil || r.route == "/ws" {
            let authority = h["host"] ?? ""
            if let origin = h["origin"], origin != "http://" + authority && origin != "https://" + authority { return reply(peer, 403) }
            guard r.route == "/ws" else { return reply(peer, 404) }
            guard r.authorized(token) else { return reply(peer, 401) }
            let tokens = h["connection", default: ""].split(separator: ",")
            guard r.method == "GET", h["upgrade"]?.lowercased() == "websocket",
                  tokens.contains(where: { $0.trimmingCharacters(in: .whitespaces).lowercased() == "upgrade" }),
                  h["sec-websocket-version"] == "13", let key = h["sec-websocket-key"], key.utf8.count == 24,
                  let decoded = Data(base64Encoded: key), decoded.count == 16,
                  decoded.base64EncodedString() == key else { return reply(peer, 400) }
            let magic = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
            let accept = Data(Insecure.SHA1.hash(data: Data(magic.utf8))).base64EncodedString()
            peer.write(Data("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n".utf8))
            peer.request = nil
            peer.web = true
            countChanged()
            return true
        }
        if r.route == "/api/health" {
            return reply(peer, 200, rpcOk(["version": .string(TeXlineVersion.current), "platform": .string("darwin")]))
        }
        if r.route == "/api/review" || r.route == "/api/review/inbox" { return review(peer, r) }
        let pdf = r.route == "/api/pdf"
        let file: URL
        if pdf {
            guard r.authorized(token) else { return reply(peer, 401, .object(["error": .string("unauthorized")])) }
            guard let url = try? path(r.query["path"] ?? "") else { return reply(peer, 403) }
            guard url.pathExtension.lowercased() == "pdf" else { return reply(peer, 404) }
            file = url
        } else {
            guard let dist = Bundle.main.resourceURL?.appendingPathComponent("dist", isDirectory: true) else { return reply(peer, 404) }
            let rel = r.route == "/" ? "index.html" : String(r.route.dropFirst())
            guard let url = try? Self.checked(rel, root: dist.standardizedFileURL, edit: false) else { return reply(peer, 403) }
            file = url
        }
        guard Self.regular(file), let handle = try? FileHandle(forReadingFrom: file),
              let length = try? handle.seekToEnd(), let size = Int(exactly: length) else { return reply(peer, 404) }
        var start = 0, limit = size, code = 200
        var extra = pdf ? "Accept-Ranges: bytes\r\nCache-Control: no-store\r\n" : ""
        if pdf, let range = h["range"], range.range(of: "^bytes=[0-9]*-[0-9]*$", options: .regularExpression) != nil {
            let parts = range.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
            if parts[0].isEmpty { start = size - min(size, Int(parts[1]) ?? (parts[1].isEmpty ? 0 : Int.max)) }
            else {
                start = Int(parts[0]) ?? Int.max
                if let end = Int(parts[1]) { limit = min(size - 1, end) + 1 }
            }
            guard start < limit else { return reply(peer, 416, nil, "Content-Range: bytes */\(size)\r\n") }
            code = 206
            extra += "Content-Range: bytes \(start)-\(limit - 1)/\(size)\r\n"
        }
        do { try handle.seek(toOffset: UInt64(start)) } catch { return reply(peer, 500) }
        let type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        peer.responding = true
        peer.write(header(code, limit - start, type, extra))
        stream(peer, handle, limit - start)
        return false
    }

    private func stream(_ peer: Peer, _ file: FileHandle, _ remaining: Int) {
        guard remaining > 0, let chunk = try? file.read(upToCount: min(remaining, 65536)), !chunk.isEmpty else {
            peer.write(Data(), final: true)
            return
        }
        peer.connection.send(content: chunk, completion: .contentProcessed { [weak self, weak peer] error in
            guard let self, let peer, !peer.ended else { return }
            if error != nil || remaining == chunk.count { self.remove(peer) }
            else { self.stream(peer, file, remaining - chunk.count) }
        })
    }

    private static func kind(_ url: URL) -> FileAttributeType? {
        (try? FileManager.default.attributesOfItem(atPath: url.path))?[.type] as? FileAttributeType
    }
    private static func regular(_ url: URL) -> Bool { kind(url) == .typeRegular }

    // Foundation strips /private on existing system paths, but not on new files.
    private static func systemPath(_ path: String) -> String {
        if path.hasPrefix("/private/var/") || path.hasPrefix("/private/tmp/") {
            return String(path.dropFirst(8))
        }
        return path
    }

    private static func checked(_ raw: String, root: URL, edit: Bool) throws -> URL {
        let denied = RpcError.runtime("path outside workspace root")
        guard !raw.isEmpty, !raw.utf8.contains(0), kind(root) == .typeDirectory,
              root.resolvingSymlinksInPath().path == root.path else { throw denied }
        let candidate = URL(fileURLWithPath: systemPath(raw), relativeTo: root).absoluteURL.standardizedFileURL
        guard candidate.path == root.path || candidate.path.hasPrefix(root.path + "/"),
              !edit || candidate.path != root.path,
              FileAndWatchService.isPathInsideRoot(candidate.path, root: root.path) else { throw denied }
        var ancestor = candidate
        while ancestor.path != root.path {
            if kind(ancestor) == .typeSymbolicLink { throw denied }
            if kind(ancestor) != nil && ancestor.resolvingSymlinksInPath().path != ancestor.path { throw denied }
            let parent = ancestor.deletingLastPathComponent()
            guard parent.path != ancestor.path else { throw denied }
            ancestor = parent
        }
        return candidate
    }

    private func path(_ raw: String, edit: Bool = false) throws -> URL {
        try Self.checked(raw, root: root, edit: edit)
    }

    private func install(_ bytes: Data, at url: URL) throws {
        let fm = FileManager.default
        let folder = url.deletingLastPathComponent()
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        let tmp = folder.appendingPathComponent(".texline-tmp-" + UUID().uuidString)
        try bytes.write(to: tmp, options: .withoutOverwriting)
        defer { try? fm.removeItem(at: tmp) }
        _ = try path(url.path, edit: true)
        try fm.linkItem(at: tmp, to: url)
    }

    private func review(_ peer: Peer, _ r: Request) -> Bool {
        let inbox = r.route.hasSuffix("/inbox"), h = r.headers
        func digest(_ hash: String?) -> Bool {
            guard let hash, hash.utf8.count == 64 else { return false }
            return hash.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
        }
        guard r.method == "POST" else { return reply(peer, 405) }
        guard r.authorized(token) else { return reply(peer, 401) }
        guard h["content-type"] == "application/pdf" else { return reply(peer, 415) }
        let chunked = h["transfer-encoding"] != nil
        let length = Int(h["content-length"] ?? "") ?? 0
        guard chunked || (1...Self.maxReview).contains(length) else { return reply(peer, 413) }
        guard digest(h["x-texline-source"]) else { return reply(peer, 400) }
        var source: URL?
        if !inbox || r.query["path"] != nil {
            guard let url = try? path(r.query["path"] ?? "", edit: true), url.pathExtension.lowercased() == "pdf" else { return reply(peer, 403) }
            source = url
        }
        let label = r.query["name"] ?? ""
        if inbox && (!digest(h["x-texline-content"]) || label.isEmpty || label.utf16.count > 160 ||
            label.unicodeScalars.contains(where: { $0.value < 32 || $0 == "/" || $0 == "\\" })) { return reply(peer, 400) }
        if h["expect"]?.lowercased() == "100-continue" && (chunked || peer.input.count < length) {
            peer.write(Data("HTTP/1.1 100 Continue\r\n\r\n".utf8))
            peer.request?.headers.removeValue(forKey: "expect")
        }
        let body: Data
        if chunked {
            // Decode incrementally. Reject ambiguous framing, trailers and excess bytes.
            let crlf = Data([13, 10])
            while true {
                if peer.chunkLength == nil {
                    guard let end = peer.input.range(of: crlf) else { return peer.input.count <= 128 || reply(peer, 400) }
                    let line = peer.input[..<end.lowerBound]
                    let digits = line.prefix { $0 != 59 }
                    guard line.count <= 128, !digits.isEmpty, digits.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) }),
                          let n = Int(String(decoding: digits, as: UTF8.self), radix: 16) else { return reply(peer, 400) }
                    peer.chunkCount += 1
                    guard n <= Self.maxReview - peer.decoded.count, peer.chunkCount <= 131072 else { return reply(peer, 413) }
                    peer.chunkLength = n
                    peer.input.removeFirst(end.upperBound - peer.input.startIndex)
                }
                guard let n = peer.chunkLength, peer.input.count >= n + 2 else { return true }
                guard peer.input.dropFirst(n).starts(with: crlf) else { return reply(peer, 400) }
                if n == 0 {
                    guard peer.input.count == 2 else { return reply(peer, 400) }
                    break
                }
                peer.decoded.append(peer.input.prefix(n))
                peer.input.removeFirst(n + 2)
                peer.chunkLength = nil
            }
            body = peer.decoded
        } else {
            if peer.input.count < length { return true }
            guard peer.input.count == length else { return reply(peer, 400) }
            body = peer.input
        }
        guard body.starts(with: "%PDF-".utf8), body.suffix(1024).range(of: Data("%%EOF".utf8)) != nil else {
            return reply(peer, 400)
        }
        let hash = FileAndWatchService.sha256Hex(body)
        if let sent = h["x-texline-content"], sent != hash { return reply(peer, 400) }
        if let source {
            guard Self.regular(source), let size = try? source.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                  size <= Self.maxReview, let data = try? Data(contentsOf: source),
                  FileAndWatchService.sha256Hex(data) == h["x-texline-source"] else { return reply(peer, 409) }
        }
        let name: String, folder: URL
        if inbox {
            guard let dir = try? path("TeXline Reviews", edit: true),
                  Self.kind(dir) == nil || Self.kind(dir) == .typeDirectory else { return reply(peer, 403) }
            folder = dir
            let base = label.lowercased().hasSuffix(".pdf") ? String(label.dropLast(4)) : label
            var stem = ""
            for scalar in base.unicodeScalars.prefix(44) {
                switch scalar.properties.generalCategory {
                case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                     .decimalNumber, .letterNumber, .otherNumber: stem.unicodeScalars.append(scalar)
                default: stem += " _-".unicodeScalars.contains(scalar) ? String(scalar) : "_"
                }
            }
            stem = stem.trimmingCharacters(in: .whitespaces)
            name = (stem.isEmpty ? "PDF" : stem) + "-review-" + String(hash.prefix(20)) + ".pdf"
        } else if let source {
            let dir = source.deletingLastPathComponent()
            folder = dir.lastPathComponent == ".texline-cache" ? dir.deletingLastPathComponent() : dir
            name = source.deletingPathExtension().lastPathComponent + "-review-" + String(UUID().uuidString.lowercased().prefix(8)) + ".pdf"
        } else { return reply(peer, 403) }
        let file = folder.appendingPathComponent(name)
        let existing = Self.kind(file) != nil
        if existing {
            guard inbox, Self.regular(file), let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                  size == length, let data = try? Data(contentsOf: file), FileAndWatchService.sha256Hex(data) == hash else { return reply(peer, 409) }
        } else {
            guard let target = try? path(file.path, edit: true) else { return reply(peer, 403) }
            do { try install(body, at: target) }
            catch { return reply(peer, Self.kind(file) == nil ? 500 : 409) }
            sink(["event": .string("review"), "name": .string(name), "inbox": .bool(inbox)])
        }
        return reply(peer, existing ? 200 : 201, .object(["name": .string(name), "sha256": .string(hash)]), "Cache-Control: no-store\r\n")
    }

    private func project(_ method: String, _ p: Fields) throws -> JSONValue {
        let dir = try path(p.firstString("docDir", "rootDir", "dir") ?? root.path)
        if method == "project.readLocalSnippets" {
            _ = try path(dir.appendingPathComponent(".texline-snippets.json").path)
            return files.readLocalSnippets(params: ["docDir": .string(dir.path)])
        }
        let figures = method == "project.listFigures"
        let limit = figures ? 250 : 500, depthLimit = figures ? 5 : min(6, max(1, p.int("maxDepth", default: 4)))
        var ignored: Set<String> = [".git", ".texline-cache", ".texline-companion"]
        if !figures { ignored.formUnion(["node_modules", ".DS_Store"]) }
        var list = [JSONValue]()
        func walk(_ folder: URL, _ prefix: String, _ depth: Int) throws {
            let entries = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            for url in entries.sorted(by: { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }) {
                if list.count >= limit { break }
                let name = url.lastPathComponent
                guard !ignored.contains(name), let kind = Self.kind(url), kind != .typeSymbolicLink else { continue }
                let relative = prefix + name, directory = kind == .typeDirectory
                if !figures {
                    list.append(.object(["name": .string(name), "relPath": .string(relative), "fullPath": .string(url.path),
                                         "isDir": .bool(directory), "depth": .number(Double(depth))]))
                } else if !directory && ["png","jpg","jpeg","pdf","eps","svg","webp"].contains(url.pathExtension.lowercased()) {
                    list.append(.string(relative))
                }
                if directory && depth < depthLimit { try walk(try path(url.path), relative + "/", depth + 1) }
            }
        }
        try walk(dir, "", 0)
        return figures ? rpcOk(["files": .array(list)]) : .array(list)
    }

    private func save(_ url: URL, content: String, expected: String = "", bom: Bool = false) throws -> JSONValue {
        let result = files.write(params: ["path": .string(url.path), "content": .string(content),
            "expectedSha256": .string(expected), "preserveBom": .bool(bom)])
        if let error = result["error"]?.stringValue { throw RpcError.runtime(error) }
        var fields = result.objectValue ?? [:]
        if fields.bool("ok") { fields["exists"] = .bool(true) }
        return .object(fields)
    }

    private func fileRPC(_ peer: Peer, _ method: String, _ p: Fields) throws -> JSONValue {
        let fm = FileManager.default
        switch method {
        case "app.init":
            peer.display = p.bool("display")
            let direct = initial.pathExtension.lowercased() == "pdf"
            let fallback = direct ? initial : initial.deletingPathExtension().appendingPathExtension("pdf")
            let candidate = try path(peer.display && !displayed.isEmpty ? displayed : fallback.path)
            let ready = (direct || peer.display) && Self.regular(candidate)
            return .object([
                "version": .string(TeXlineVersion.current), "role": .string(peer.display ? "pdf" : "editor"),
                "workspaceRoot": .string(root.path), "initialFile": .string(direct ? "" : initial.path),
                "activePdfPath": .string(ready ? candidate.path : ""), "activePdfTitle": .string(ready ? candidate.lastPathComponent : "PDF"),
                "rememberPairing": .bool(remember), "maximized": .bool(true), "fullscreen": .bool(false),
                "dpiScale": .number(2), "allowCapture": .bool(false), "verifyDir": .string(""),
                "texTools": tex.detectTools(), "settings": .object(settings)
            ])
        case "settings.save":
            let patch = p.object("__patch") ?? p.object("patch") ?? p.object("settings") ?? p
            var next = settings.merging(patch) { _, new in new }
            next["windowLayoutMode"] = .string("single")
            _ = try save(path(".texline-companion/settings.json", edit: true), content: JSONValue.object(next).toJSONString())
            settings = next
            for client in peers.values { client.emit("settings.updated", .object(next)) }
            return rpcOk()
        case "file.read":
            let url = try path(p.string("path"))
            guard Self.regular(url) else { throw RpcError.runtime("cannot read file") }
            let result = files.read(params: ["path": .string(url.path)])
            guard var fields = result.objectValue, fields.bool("ok") else { throw RpcError.runtime(result["error"]?.stringValue ?? "cannot read file") }
            if let pdf = try? path(fields.string("existingPdf")), Self.regular(pdf) { return result }
            fields["existingPdf"] = .string("")
            return .object(fields)
        case "file.write", "file.create":
            let url = try path(p.string("path"), edit: true)
            if method == "file.create" {
                if Self.kind(url) != nil { return .object(["ok": .bool(false), "error": .string("already exists")]) }
                if p.bool("isDir") {
                    try fm.createDirectory(at: url, withIntermediateDirectories: true)
                    return rpcOk(["path": .string(url.path)])
                }
                return try save(url, content: p.string("content"), expected: "__ABSENT__")
            }
            guard let content = p["content"]?.stringValue else { throw RpcError.runtime("missing content") }
            return try save(url, content: content, expected: p.string("expectedSha256"), bom: p.bool("preserveBom", default: p.bool("hasBom")))
        case "file.stat": return files.stat(path: try path(p.string("path")).path)
        case "file.statMany":
            let values = p["paths"]?.arrayValue ?? []
            guard values.count <= 96 else { throw RpcError.runtime("invalid file metadata request") }
            return .array(values.map { value in
                guard let url = try? path(value.stringValue ?? "") else { return .object(["exists": .bool(false)]) }
                return files.stat(path: url.path)
            })
        case "file.copy", "file.renameMove", "file.delete":
            let copy = method == "file.copy", trash = method == "file.delete"
            let source = copy ? p.firstString("srcPath","src","from") : trash ? p["path"]?.stringValue : p.firstString("from","oldPath")
            let from = try path(source ?? "", edit: true)
            if (trash || copy) && !Self.regular(from) {
                return .object(["ok": .bool(false), "error": .string("only individual files can be removed")])
            }
            let target = copy ? p.firstString("dstPath","dst","to") : p.firstString("to","newPath")
            let archive = ".texline-companion/trash/" + UUID().uuidString + "/" + from.lastPathComponent
            let to = try path(trash ? archive : target ?? "", edit: true)
            if Self.kind(to) != nil { return .object(["ok": .bool(false), "error": .string("destination exists")]) }
            try fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
            if copy { try fm.copyItem(at: from, to: to) }
            else { try fm.moveItem(at: from, to: to) }
            return trash ? rpcOk(["trashed": .bool(true), "archivedPath": .string(to.path)]) : rpcOk(["path": .string(to.path)])
        case "file.isDropboxPath": return .object(["isDropbox": .bool(false), "isSync": .bool(false), "provider": .string(""), "rootDir": .string("")])
        case "file.listConflictCopies": return rpcOk(["files": .array([])])
        case "file.watch", "pdf.watch":
            peer.unwatch(method)
            if let raw = p.firstString("path") { try watch(peer, method, path(raw, edit: true)) }
            return rpcOk()
        case "project.listFiles", "project.listFigures", "project.readLocalSnippets": return try project(method, p)
        case "store.readJson", "store.writeJson":
            let key = p.string("key")
            let rel = p.string("relPath", default: key.isEmpty ? "" : key + ".json")
            guard rel.range(of: "^(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\\.json$", options: .regularExpression) != nil,
                  !rel.split(separator: "/").contains(where: { $0.allSatisfy { $0 == "." } }) else { throw RpcError.runtime("invalid store path") }
            let file = try path(".texline-companion/store/" + rel, edit: true)
            if method == "store.readJson" {
                guard Self.kind(file) != nil else { return rpcOk(["exists": .bool(false), "status": .string("missing"), "data": .null]) }
                guard Self.regular(file) else { throw RpcError.runtime("invalid store path") }
                let data = try Data(contentsOf: file)
                guard let value = JSONValue.parse(data: data) else {
                    return .object(["ok": .bool(false), "exists": .bool(true), "status": .string("parse_error"), "data": .null])
                }
                return rpcOk(["exists": .bool(true), "status": .string("ok"), "sha256": .string(FileAndWatchService.sha256Hex(data)), "data": value])
            }
            let value = [p["data"], p["value"]].compactMap { $0 }.first { $0 != .null } ?? .object([:])
            let result = try save(file, content: value.toJSONString(), expected: p.string("expectedSha256"))
            if result["conflict"] == .bool(true) { throw RpcError.runtime("store revision conflict") }
            return result
        default: throw RpcError.unsupported("Unsupported companion RPC: " + method)
        }
    }

    private func aux(_ p: Fields) throws -> JSONValue {
        var args = Fields()
        for key in ["rootPath", "pdfPath", "docDir"] {
            if let name = p.firstString(key) { args[key] = .string(try path(name).path) }
        }
        return tex.readAuxLabels(params: args)
    }

    private func auxEvent(_ p: Fields, to peer: Peer, watch: String? = nil) {
        guard !peer.display, let value = try? aux(p), var data = value.objectValue, data.bool("ok") else { return }
        if let watch {
            let signature = data["auxTexts"]?.toJSONString() ?? ""
            if peer.signatures[watch] == signature { return }
            peer.signatures[watch] = signature
        }
        data["rootPath"] = .string(p.string("rootPath"))
        data["pdfPath"] = .string(p.string("pdfPath"))
        peer.emit("tex.auxUpdated", .object(data))
    }

    private func watch(_ peer: Peer, _ method: String, _ file: URL) throws {
        let id = UUID(), pdf = method == "pdf.watch"
        let dir = file.deletingLastPathComponent()
        let auxFile = file.deletingPathExtension().appendingPathExtension("aux")
        let cache = dir.appendingPathComponent(".texline-cache", isDirectory: true)
        let cached = cache.appendingPathComponent(auxFile.lastPathComponent)
        let args: Fields = [(pdf ? "pdfPath" : "rootPath"): .string(file.path), "docDir": .string(dir.path)]
        peer.subscriptions[method] = id
        peer.signatures[method] = try aux(args)["auxTexts"]?.toJSONString()
        var items = [DirectoryFileWatcher]()
        for url in [file, auxFile, cache, cached] {
            guard let target = try? path(url.path) else { continue }
            let item = DirectoryFileWatcher(targetPath: target.path) { [weak self, weak peer] changed in
                guard let server = self, let client = peer else { return }
                server.queue.async {
                    guard !client.ended, client.subscriptions[method] == id else { return }
                    if changed == file.path {
                        client.emit(pdf ? "pdf.externalChanged" : "file.externalChanged", .object(["path": .string(file.path)]))
                    }
                    if changed != file.path || pdf { server.auxEvent(args, to: client, watch: method) }
                    if changed == cache.path {
                        // Re-arm the parent subscription if TeX created or replaced the cache.
                        client.unwatch(method)
                        try? server.watch(client, method, file)
                    }
                }
            }
            items.append(item)
        }
        peer.watches[method] = items
    }

    @discardableResult
    private func displays(_ event: String, _ data: JSONValue, from peer: Peer) -> Int {
        var count = 0
        for client in peers.values where client.web && client.display && client !== peer {
            client.emit(event, data)
            count += 1
        }
        if desktop {
            var fields = data.objectValue ?? [:]
            fields["event"] = .string(event)
            sink(fields)
            count += 1
        }
        return count
    }

    private func present(_ name: String, from peer: Peer, force: Bool) throws {
        let pdf = try path(name, edit: true)
        guard pdf.pathExtension.lowercased() == "pdf", Self.regular(pdf) else { throw RpcError.runtime("missing PDF") }
        if !force && displayed == pdf.path && activeEditor == peer.id { return }
        displayed = pdf.path
        activeEditor = peer.id
        displays("pdf.load", .object(["pdfPath": .string(pdf.path), "title": .string(pdf.lastPathComponent)]), from: peer)
    }

    private func texParams(_ p: Fields) throws -> Fields {
        let url = try path(p.firstString("filePath", "rootPath", "path") ?? "", edit: true)
        guard url.pathExtension.lowercased() == "tex", !url.lastPathComponent.hasPrefix("-"), Self.regular(url) else {
            throw RpcError.runtime("invalid TeX file")
        }
        if let project = p.firstString("projectDir") {
            guard FileAndWatchService.isPathInsideRoot(url.path, root: try path(project).path) else {
                throw RpcError.runtime("profile root escapes project directory")
            }
        }
        let engine = p.firstString("engine") ?? "auto"
        guard ["auto","pdflatex","xelatex","lualatex","latexmk"].contains(engine) else { throw RpcError.runtime("unsupported TeX engine") }
        let cache = try path(tex.cacheDir(for: url.path, isSync: false).path, edit: true)
        if let entries = FileManager.default.enumerator(at: cache, includingPropertiesForKeys: [.isSymbolicLinkKey]) {
            for case let item as URL in entries where Self.kind(item) == .typeSymbolicLink { throw Failure.folder }
        }
        for ext in ["pdf", "synctex.gz"] { _ = try path(url.deletingPathExtension().appendingPathExtension(ext).path, edit: true) }
        var args = p
        args["engine"] = .string(engine)
        args["filePath"] = .string(url.path)
        args["projectDir"] = .string(root.path)
        args["writeBack"] = .bool(p.bool("writeBack", default: !p.bool("isolateCache")))
        args["isolateCache"] = .bool(false)
        args["includeSynctex"] = .bool(p.bool("includeSynctex", default: true))
        return args
    }

    private func compile(_ peer: Peer, _ id: JSONValue, _ p: Fields) throws {
        guard compiler == nil else { return peer.respond(id, .object(["started": .bool(false)])) }
        let args = try texParams(p)
        compiler = peer.id
        previewOwner = nil
        peer.compileResult = [:]
        compileTask = Task { [self] in
            _ = await preview.cancel(release: true)
            guard queue.sync(execute: { !stopped && !peer.ended }) else {
                queue.async { self.compiler = nil; self.compileTask = nil }
                return
            }
            let status = await tex.compile(params: args) { [self] name, data in
                queue.async { [self] in
                    guard !stopped, !peer.ended else { return }
                    if name == "compile.done" {
                        let done = data.objectValue ?? [:]
                        peer.compileResult = done
                        if done.bool("ok") {
                            try? present(done.string("pdfPath"), from: peer, force: true)
                            for editor in peers.values where editor.web && !editor.display { auxEvent(done, to: editor) }
                        }
                    }
                    peer.emit(name, data)
                    if name == "compile.state" || name == "compile.phase" { displays(name, data, from: peer) }
                }
            }
            queue.async { [self] in
                compiler = nil
                compileTask = nil
                let result = peer.compileResult.merging(status.objectValue ?? [:]) { _, new in new }
                peer.respond(id, .object(result))
                peer.compileResult = [:]
            }
        }
    }

    private func previewRPC(_ peer: Peer, _ id: JSONValue, _ method: String, _ p: Fields) throws {
        let prepare = method == "tex.preview.prepare"
        let request = method == "tex.preview.request"
        if prepare || request {
            guard p["generation"]?.intValue != nil, prepare || p["revision"]?.intValue != nil,
                  compiler == nil, !peer.display, previewOwner == peer.id || (prepare && previewOwner == nil) else {
                return peer.respond(id, .object(["ok": .bool(false)]))
            }
        } else if previewOwner != peer.id { return peer.respond(id, rpcOk()) }
        let args: Fields
        if prepare { args = try texParams(p) } else { args = p }
        if prepare { previewOwner = peer.id }
        if method == "tex.preview.release" { previewOwner = nil }
        Task { [self] in
            let emit: TexPreviewCoordinator.Emit = { [self] name, data in
                queue.async { if self.previewOwner == peer.id { peer.emit(name, data) } }
            }
            let result: JSONValue
            if prepare { result = await preview.prepare(args, tex: tex, emit: emit) }
            else if request { result = await preview.request(args, tex: tex, emit: emit) }
            else { result = await preview.cancel(release: method == "tex.preview.release") }
            queue.async { [self] in
                if prepare, result["ok"] != .bool(true), previewOwner == peer.id { previewOwner = nil }
                peer.respond(id, result)
            }
        }
    }

    private func syncParams(_ p: Fields, forward: Bool) throws -> Fields {
        let pdf = try path(p.string("pdfPath"), edit: true)
        guard pdf.pathExtension.lowercased() == "pdf" else { throw Failure.file }
        var args = p
        args["pdfPath"] = .string(pdf.path)
        if forward { args["texPath"] = .string(try path(p.firstString("texPath","file") ?? "", edit: true).path) }
        var dir = pdf.deletingLastPathComponent()
        if dir.lastPathComponent == ".texline-cache" && dir.path != root.path { dir = dir.deletingLastPathComponent() }
        args["fallbackDocDir"] = .string(try path(p.firstString("fallbackDocDir") ?? dir.path).path)
        return args
    }

    private func syncRPC(_ peer: Peer, _ id: JSONValue?, _ p: Fields, forward: Bool) throws {
        let args = try syncParams(p, forward: forward)
        Task { [self] in
            let result: JSONValue
            if forward { result = await tex.synctexForward(params: args) }
            else { result = await tex.synctexInverse(params: args) }
            queue.async { [self] in
                guard !stopped else { return }
                let valid = forward || result["ok"] != .bool(true) || (try? path(result["file"]?.stringValue ?? "")) != nil
                if let id {
                    if valid { peer.respond(id, result) }
                    else { peer.reject(id, "path outside workspace root") }
                } else if valid, result["ok"] == .bool(true), peer.id == activeEditor, !peer.ended, displayed == args.string("pdfPath") {
                    peer.emit("editor.inverseSync", result)
                } else { sink(["event": .string("miss")]) }
            }
        }
    }

    func inverse(_ p: Fields) {
        queue.async { [self] in
            guard !stopped else { return }
            if desktop, let owner = activeEditor, let peer = peers[owner], displayed == p.string("pdfPath") {
                do { try syncRPC(peer, nil, p, forward: false); return } catch {}
            }
            sink(["event": .string("miss")])
        }
    }

    private func dispatch(_ peer: Peer, _ request: Fields) {
        guard let id = request["id"], id.doubleValue != nil, let method = request["method"]?.stringValue else { return }
        let p = request.object("params") ?? [:]
        do {
            let result: JSONValue
            switch method {
            case "tex.compile": return try compile(peer, id, p)
            case "tex.stop":
                guard compiler == peer.id else { return peer.respond(id, .object(["ok": .bool(false)])) }
                compileTask?.cancel()
                result = tex.stop()
            case "tex.preview.prepare", "tex.preview.request", "tex.preview.cancel", "tex.preview.release":
                return try previewRPC(peer, id, method, p)
            case "tex.readAuxLabels": result = try aux(p)
            case "tex.diagnoseEnv":
                let tools = tex.diagnoseEnv()["tools"]?.arrayValue ?? []
                result = rpcOk(["platform": .string("darwin"), "workspaceRoot": .string(root.path),
                                "texTools": tex.detectTools(), "tools": .array(Array(tools.prefix(7)))])
            case "tex.cleanCache":
                guard compiler == nil else { return peer.respond(id, .object(["ok": .bool(false), "error": .string("compile in progress")])) }
                let dir: URL
                if let doc = p.firstString("docDir") { dir = try path(doc) }
                else { dir = try path(p.firstString("rootPath","path") ?? "", edit: true).deletingLastPathComponent() }
                _ = try path(dir.appendingPathComponent(".texline-cache").path, edit: true)
                result = tex.cleanCache(params: ["docDir": .string(dir.path)])
            case "synctex.forward", "synctex.inverse": return try syncRPC(peer, id, p, forward: method == "synctex.forward")
            case "git.run": result = .object(["ok": .bool(false), "exitCode": .number(1), "stdout": .string(""), "stderr": .string("Remote Git is disabled")])
            case "display.present", "display.forward":
                try present(p.string("path"), from: peer, force: method == "display.present")
                if method == "display.present" {
                    let count = peers.values.filter { $0.display }.count + (desktop ? 1 : 0)
                    result = rpcOk(["displays": .number(Double(count))])
                } else {
                    guard p.int("page") > 0, p["x"]?.doubleValue != nil, p["y"]?.doubleValue != nil else { throw RpcError.runtime("invalid position") }
                    let box = p.filter { ["page","x","y","w","h"].contains($0.key) }
                    let count = displays("pdf.highlightSync", .object(box), from: peer)
                    result = .object(["delivered": .number(Double(count))])
                }
            default:
                if method.hasPrefix("window.") {
                    let events = ["window.pdfForwardSync": "pdf.highlightSync", "window.editorInverseSync": "editor.inverseSync",
                                  "window.editorPointToCite": "editor.pointToCite", "window.pdfCiteResult": "pdf.citeResult",
                                  "window.notifyPdfStale": "pdf.stale", "window.pdfReportState": "pdf.stateChanged"]
                    var target = peer
                    if method == "window.editorInverseSync", peer.display, let owner = activeEditor, let editor = peers[owner] {
                        if let file = p.firstString("file") { _ = try path(file) }
                        target = editor
                    }
                    if let event = events[method] { target.emit(event, .object(p)) }
                    result = rpcOk()
                } else { result = try fileRPC(peer, method, p) }
            }
            peer.respond(id, result)
        } catch { peer.reject(id, error.localizedDescription) }
    }
}

private extension Dictionary where Key == String, Value == JSONValue {
    func firstString(_ keys: String...) -> String? {
        for key in keys where !string(key).isEmpty { return string(key) }
        return nil
    }
}
