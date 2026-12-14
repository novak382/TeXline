import Foundation

/// Script only the socket boundary. Exercise the production Swift transport
/// including continuation lifetimes, loss of a pending write and re-pairing.
private final class TestSocket: CompanionSocket, @unchecked Sendable {
    typealias Message = URLSessionWebSocketTask.Message
    private let incoming = AsyncThrowingStream<Message, Error>.makeStream()
    private let lock = NSLock()
    private var sent: [JSONValue] = []
    var requests: [JSONValue] { lock.withLock { sent } }

    func resume() {}
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        drop()
    }
    func drop() { incoming.continuation.finish(throwing: URLError(.networkConnectionLost)) }
    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { pongReceiveHandler(nil) }
    func send(_ message: Message, completionHandler: @escaping @Sendable (Error?) -> Void) {
        guard case .string(let raw) = message, let request = JSONValue.parse(string: raw) else {
            completionHandler(URLError(.cannotParseResponse))
            return
        }
        lock.withLock { sent.append(request) }
        completionHandler(nil)
    }
    func receive() async throws -> Message {
        for try await message in incoming.stream { return message }
        throw URLError(.networkConnectionLost)
    }
    func deliver(_ data: [String: JSONValue]) {
        incoming.continuation.yield(.string(JSONValue.object(data).toJSONString()))
    }
    func accept(_ root: String) {
        deliver(["id": requests[0]["id"]!, "result": .object([
            "role": .string("editor"), "workspaceRoot": .string(root)
        ])])
    }
}

@MainActor
enum RemoteTests {
    private static func wait(_ label: String, until: () -> Bool) async throws {
        let untilTime = ContinuousClock.now + .seconds(4)
        while !until() {
            guard ContinuousClock.now < untilTime else { throw RpcError.runtime(label + " timed out") }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    static func run() async throws {
        let profile = CompanionProfile(host: "mac.local", port: 17921, useTLS: true, token: "fixture+a")
        let other = CompanionProfile(host: "other.local", token: "other")
        let check = MacServices.check
        var sockets: [TestSocket] = []
        var saved: [CompanionProfile] = []
        var headers: [URLRequest] = []
        var erased = false
        let transport = RemoteRpcTransport(saved: .init(), persist: { saved.append($0); return true },
                                           erase: { erased = true; return true }, handshakeTimeout: .milliseconds(600)) { request in
            headers.append(request)
            let socket = TestSocket()
            sockets.append(socket)
            return socket
        }
        defer { transport.disconnect() }
        func handshake() async throws -> TestSocket {
            let socket = sockets.last!
            try await wait("handshake") { !socket.requests.isEmpty }
            guard socket.requests.first?["method"] == .string("app.init") else { throw RpcError.runtime("wrong handshake") }
            return socket
        }
        func failed() -> Bool { if case .error = transport.connectionState { return true }; return false }
        transport.saveAndConnect(profile)
        let invalid = try await handshake()
        try check(invalid.requests[0]["id"] == .number(1) && headers[0].url == profile.wsURL &&
                  headers[0].value(forHTTPHeaderField: "Authorization") == "Bearer " + profile.token &&
                  saved.isEmpty && transport.workspaceID == nil, "pair only after authentication, bearer in header")
        invalid.deliver(["id": .number(1), "error": .string("unauthorized")])
        try await wait("reject") { failed() }
        try check(saved.isEmpty && transport.workspaceID == nil, "failed authentication leaves credentials untouched")
        transport.connect()
        _ = try await handshake()
        try await wait("handshake timeout") { failed() }
        try check(saved.isEmpty && transport.workspaceID == nil && transport.lastErrorText.contains("超时"), "silent host times out")
        transport.connect()
        let first = try await handshake()
        first.accept("/稿件 + 1")
        try await wait("authenticated") { transport.connectionState == .connected }
        let original = transport.workspaceID
        let payload = try await transport.call(method: "app.init", params: [:])
        try check(original != nil && saved == [profile] && first.requests.count == 1 &&
                  payload["workspaceRoot"] == .string("/稿件 + 1"), "first workspace reuses authenticated app.init")
        var connection: [Bool] = []
        transport.onServerEvent = { event, data in
            if event == "remote.connectionState", let connected = data["connected"]?.boolValue { connection.append(connected) }
        }
        let write = Task { try await transport.call(method: "file.write", params: ["content": .string("draft")]) }
        try await wait("save sent") { first.requests.count == 2 }
        first.drop()
        guard case .failure = await write.result else { throw RpcError.runtime("lost save acknowledged") }
        let offline = Task { try await transport.call(method: "file.write", params: [:]) }
        guard case .failure = await offline.result else { throw RpcError.runtime("offline save acknowledged") }
        try check(transport.workspaceID == original && connection == [false], "disconnect rejects writes and retains editor identity")
        try await wait("automatic reconnect") { sockets.count == 4 }
        let changed = try await handshake()
        changed.accept("/another-root")
        try await wait("reject different workspace") { failed() }
        try check(transport.workspaceID == original && saved == [profile] && changed.requests.count == 1,
                  "reconnect rejects a different project root")
        transport.resumeIfNeeded()
        let resumed = try await handshake()
        resumed.accept("/稿件 + 1")
        try await wait("resume") { transport.connectionState == .connected }
        try check(connection.last == true && resumed.requests.count == 1 && transport.workspaceID == original &&
                  first.requests.count == 2, "resume preserves workspace and never replays saves")
        var closeRequests = 0
        transport.requestWorkspaceClose = { closeRequests += 1 }
        transport.saveAndConnect(other)
        try check(closeRequests == 1 && transport.workspaceID == original && transport.profile == profile &&
                  transport.connectionState == .connected, "unconfirmed switch keeps active editor and connection")
        transport.finishWorkspaceClose()
        let second = try await handshake()
        try check(transport.workspaceID == nil && saved == [profile], "no credentials replaced before new host responds")
        second.accept("/second")
        try await wait("switch") { transport.connectionState == .connected }
        try check(saved == [profile, other] && transport.workspaceID != original && transport.workspaceID != nil,
                  "confirmed switch authenticates a new workspace")
        transport.disconnect()
        transport.resumeIfNeeded()
        try check(transport.connectionState == .disconnected && sockets.count == 6, "manual disconnect suppresses automatic resume")
        transport.forgetHost()
        try check(!erased && transport.workspaceID != nil, "forget waits for editor close confirmation")
        transport.finishWorkspaceClose()
        try check(erased && transport.workspaceID == nil && !transport.hasSavedProfile, "forget clears pairing after confirmation")
        transport.saveAndConnect(other)
        let transient = try await handshake()
        transient.deliver(["id": transient.requests[0]["id"]!, "result": .object([
            "role": .string("editor"), "workspaceRoot": .string("/once"), "rememberPairing": .bool(false)
        ])])
        try await wait("share once") { transport.connectionState == .connected }
        try check(!transport.hasSavedProfile && saved == [profile, other], "share once never persists an iPad credential")
        transport.disconnect()
        try check(CompanionProfile(host: "example.org", token: "fixture").wsURL == nil &&
                  CompanionProfile(host: "192.168.0.5", token: "fixture").wsURL != nil, "reject public cleartext")
    }
}
