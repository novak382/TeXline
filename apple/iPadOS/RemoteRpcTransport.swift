import Foundation
import Network
import CryptoKit
import Combine
import Security

private final class NoRemoteRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public struct CompanionProfile: Codable, Equatable, Sendable {
    public var host: String
    public var port: Int
    public var useTLS: Bool
    public var token: String

    public init(host: String = "", port: Int = 17921, useTLS: Bool = false, token: String = "") {
        self.host = host.trimmingCharacters(in: .whitespacesAndNewlines)
        self.port = port
        self.useTLS = useTLS
        self.token = token
    }

    // Cleartext pairing is restricted to loopback, local names and private IPv4.
    var permitsTransport: Bool {
        if useTLS || host.lowercased() == "localhost" || host.lowercased().hasSuffix(".local") { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let ip = parts.compactMap { UInt8($0) }
        guard ip.count == 4, ip.map({ String($0) }).joined(separator: ".") == host else { return false }
        return ip[0] == 127 || ip[0] == 10 || (ip[0] == 172 && (16...31).contains(ip[1]))
            || (ip[0] == 192 && ip[1] == 168) || (ip[0] == 169 && ip[1] == 254)
    }

    private var validHost: Bool {
        if IPv6Address(host) != nil && !host.contains("%") { return useTLS }
        return host.utf8.count <= 253 && host.split(separator: ".", omittingEmptySubsequences: false).allSatisfy {
            (1...63).contains($0.utf8.count) && $0.first != "-" && $0.last != "-" &&
                $0.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        }
    }

    public var isConfigured: Bool {
        validHost && permitsTransport && !host.isEmpty && host.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
            && host.rangeOfCharacter(from: CharacterSet(charactersIn: "/?#@")) == nil
            && (1...65535).contains(port) && !token.isEmpty && token.utf8.allSatisfy { (33...126).contains($0) }
    }

    public var wsURL: URL? {
        guard isConfigured else { return nil }
        var comps = URLComponents()
        comps.scheme = useTLS ? "wss" : "ws"
        comps.host = host.trimmingCharacters(in: .whitespacesAndNewlines)
        comps.port = port
        comps.path = "/ws"
        return comps.url
    }

    public func pdfURL(path: String) -> URL? {
        guard isConfigured else { return nil }
        var comps = URLComponents()
        comps.scheme = useTLS ? "https" : "http"
        comps.host = host.trimmingCharacters(in: .whitespacesAndNewlines)
        comps.port = port
        comps.path = "/api/pdf"
        comps.queryItems = [URLQueryItem(name: "path", value: path)]
        comps.percentEncodedQuery = comps.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return comps.url
    }

    public static func parsePairingURI(_ raw: String) -> CompanionProfile? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let comps = URLComponents(string: trimmed),
              comps.scheme?.lowercased() == "texline",
              comps.host?.lowercased() == "pair", comps.user == nil, comps.password == nil,
              comps.port == nil, comps.fragment == nil, comps.path.isEmpty else {
            return nil
        }
        let items = comps.queryItems ?? []
        guard items.allSatisfy({ $0.value != nil }) else { return nil }
        let host = items.first(where: { $0.name == "host" })?.value ?? ""
        guard let port = Int(items.first(where: { $0.name == "port" })?.value ?? "17921") else { return nil }
        let token = items.first(where: { $0.name == "token" })?.value ?? ""
        let tlsFlag = items.first(where: { $0.name == "tls" })?.value ?? "0"
        guard tlsFlag == "0" || tlsFlag == "1",
              ["host", "token", "port", "tls"].allSatisfy({ key in
                  items.filter { $0.name == key }.count <= 1
              }) else { return nil }
        let tls = tlsFlag == "1"
        let profile = CompanionProfile(host: host, port: port, useTLS: tls, token: token)
        return profile.wsURL == nil ? nil : profile
    }
}

// A narrow transport boundary lets the state machine run without a LAN or a real Keychain.
protocol CompanionSocket: AnyObject, Sendable {
    func resume()
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?)
    func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping @Sendable (Error?) -> Void)
    func receive() async throws -> URLSessionWebSocketTask.Message
    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void)
}

extension URLSessionWebSocketTask: CompanionSocket {}

public enum RemoteConnectionState: Equatable {
    case disconnected
    case connecting
    case connected
    case error(String)
}

/// Manages authenticated WebSocket RPC + HTTP PDF streaming between iPadOS and the desktop Companion daemon.
@MainActor
public final class RemoteRpcTransport: ObservableObject {
    @Published public private(set) var profile: CompanionProfile
    @Published public private(set) var workspaceID: UUID?
    @Published public var pairingDraft: CompanionProfile?
    var chooseRole: ((String) -> Void)?
    public var requestWorkspaceClose: (() -> Void)?
    private var nextProfile: CompanionProfile?
    private let erase: () -> Bool
    var hasSavedProfile: Bool { savedProfile.isConfigured }
    private let persist: (CompanionProfile) -> Bool
    private var handshakeDeadline: Task<Void, Never>?
    private var handshake: Task<Void, Never>?
    private var initialPayload: JSONValue?
    private(set) var workspaceRoot: String?
    private var savedProfile: CompanionProfile
    private var reconnectDelay = 2
    @Published public private(set) var connectionState: RemoteConnectionState = .disconnected
    @Published public var lastErrorText: String = ""

    public var onServerEvent: ((String, JSONValue) -> Void)?

    private let session: URLSession
    private let makeSocket: (URLRequest) -> any CompanionSocket
    private let handshakeTimeout: Duration
    private var socketTask: (any CompanionSocket)?
    private var receiveTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var nextId: Int = 1
    private var pending: [Int: CheckedContinuation<JSONValue, Error>] = [:]
    private var manualDisconnect = false

    private static let hostKey = "dev.texline.ipad.companion.host"
    private static let portKey = "dev.texline.ipad.companion.port"
    private static let tlsKey = "dev.texline.ipad.companion.tls"
    private static let tokenService = "dev.texline.ipad.companion.token"

    public convenience init() {
        self.init(saved: Self.loadSavedProfile(), persist: Self.persistProfile, erase: Self.eraseProfile)
    }

    init(saved: CompanionProfile, persist: @escaping (CompanionProfile) -> Bool,
         erase: @escaping () -> Bool = { false }, handshakeTimeout: Duration = .seconds(15),
         socketFactory: ((URLRequest) -> any CompanionSocket)? = nil) {
        self.handshakeTimeout = handshakeTimeout
        self.persist = persist
        self.erase = erase
        let cfg = URLSessionConfiguration.ephemeral
        cfg.waitsForConnectivity = true
        cfg.timeoutIntervalForRequest = 30
        let session = URLSession(configuration: cfg, delegate: NoRemoteRedirect(), delegateQueue: nil)
        self.session = session
        self.makeSocket = socketFactory ?? { request in
            let task = session.webSocketTask(with: request)
            task.maximumMessageSize = 32 * 1024 * 1024
            return task
        }
        self.profile = saved
        self.savedProfile = saved
    }

    public func saveAndConnect(_ newProfile: CompanionProfile) {
        guard newProfile.wsURL != nil else { return }
        if workspaceID != nil && newProfile != profile {
            nextProfile = newProfile
            requestWorkspaceClose?()
            return
        }
        activate(newProfile)
    }

    public func forgetHost() {
        if workspaceID == nil { clearPairing(); return }
        nextProfile = CompanionProfile()
        requestWorkspaceClose?()
    }

    private func clearPairing() {
        guard erase() else { lastErrorText = "无法移除钥匙串中的配对信息"; return }
        disconnect()
        profile = CompanionProfile()
        savedProfile = profile
        pairingDraft = nil
        lastErrorText = ""
        resetWorkspace()
    }

    private func resetWorkspace() {
        nextProfile = nil
        initialPayload = nil
        workspaceID = nil
        workspaceRoot = nil
        onServerEvent = nil
        requestWorkspaceClose = nil
    }

    public func finishWorkspaceClose() {
        guard let nextProfile else { return }
        if !nextProfile.isConfigured { clearPairing(); return }
        resetWorkspace()
        activate(nextProfile)
    }

    private func activate(_ newProfile: CompanionProfile) {
        nextProfile = nil
        profile = newProfile
        reconnectDelay = 2
        connect()
    }

    @discardableResult
    public func handlePairingURL(_ url: URL) -> Bool {
        guard let parsed = CompanionProfile.parsePairingURI(url.absoluteString) else { return false }
        pairingDraft = parsed
        return true
    }

    public func resumeIfNeeded() {
        guard !manualDisconnect, profile.isConfigured else { return }
        if connectionState == .connected, let task = socketTask {
            task.sendPing { [weak self, weak task] error in
                guard let error, let task else { return }
                Task { @MainActor in self?.connectionFailed(error, task: task) }
            }
        } else if connectionState != .connecting {
            connect()
        }
    }

    public func connect() {
        disconnect(manual: false)
        guard profile.isConfigured, let wsURL = profile.wsURL else {
            connectionState = .disconnected
            return
        }
        manualDisconnect = false
        connectionState = .connecting
        lastErrorText = ""

        var req = URLRequest(url: wsURL)
        req.setValue("Bearer \(profile.token)", forHTTPHeaderField: "Authorization")
        let task = makeSocket(req)
        socketTask = task
        task.resume()

        receiveTask = Task { [weak self] in
            await self?.receiveLoop(task: task)
        }
        // Require a valid TeXline response before replacing credentials or creating a web view.
        handshakeDeadline = Task { [weak self, handshakeTimeout] in
            do { try await Task.sleep(for: handshakeTimeout) } catch { return }
            self?.connectionFailed(RpcError.runtime("主机响应超时，请检查地址、网络与访问令牌"), task: task)
        }
        handshake = Task { [weak self] in
            guard let self else { return }
            do {
                let payload = try await self.send("app.init", params: [:], task: task)
                guard self.socketTask === task else { return }
                guard payload["role"] == .string("editor"), let root = payload["workspaceRoot"]?.stringValue,
                      !root.isEmpty else { throw RpcError.runtime("主机未返回有效工作区") }
                if let current = self.workspaceRoot, current != root {
                    throw RpcError.runtime("主机工作区已更改，请恢复原工作区后重新连接")
                }
                self.handshakeDeadline?.cancel()
                self.handshakeDeadline = nil
                self.workspaceRoot = root
                self.reconnectDelay = 2
                if payload["rememberPairing"] != .bool(false), self.profile != self.savedProfile {
                    if self.persist(self.profile) { self.savedProfile = self.profile }
                    else { self.lastErrorText = "本次已连接，但未能将配对信息保存到钥匙串" }
                }
                self.connectionState = .connected
                if self.workspaceID == nil {
                    self.initialPayload = payload
                    self.workspaceID = UUID()
                } else {
                    self.onServerEvent?("remote.connectionState", .object(["connected": .bool(true)]))
                }
                self.pingTask = Task { [weak self] in await self?.pingLoop(task: task) }
            } catch { self.connectionFailed(error, task: task) }
        }
    }

    public func disconnect(manual: Bool = true) {
        manualDisconnect = manual
        reconnectTask?.cancel()
        reconnectTask = nil
        handshakeDeadline?.cancel()
        handshakeDeadline = nil
        handshake?.cancel()
        handshake = nil
        pingTask?.cancel()
        pingTask = nil
        receiveTask?.cancel()
        receiveTask = nil
        socketTask?.cancel(with: .normalClosure, reason: nil)
        socketTask = nil

        let waiters = pending
        pending.removeAll()
        for (_, cont) in waiters {
            cont.resume(throwing: RpcError.runtime("remote disconnected"))
        }
        if manual {
            connectionState = .disconnected
        }
    }

    public func call(method: String, params: [String: JSONValue]) async throws -> JSONValue {
        guard connectionState == .connected, let task = socketTask else {
            throw RpcError.runtime("companion not connected")
        }
        if method == "app.init", let payload = initialPayload {
            initialPayload = nil
            return payload
        }
        return try await send(method, params: params, task: task)
    }

    private func send(_ method: String, params: [String: JSONValue], task: any CompanionSocket) async throws -> JSONValue {
        guard !Task.isCancelled, socketTask === task else { throw CancellationError() }
        let id = nextId
        nextId += 1
        let payload = JSONValue.object([
            "id": .number(Double(id)),
            "method": .string(method),
            "params": .object(params),
        ]).toJSONString()

        return try await withCheckedThrowingContinuation { cont in
            pending[id] = cont
            task.send(.string(payload)) { [weak self] err in
                if let err {
                    Task { @MainActor [weak self] in
                        if let c = self?.pending.removeValue(forKey: id) {
                            c.resume(throwing: err)
                        }
                    }
                }
            }
        }
    }

    public func fetchPdf(path: String) async throws -> Data {
        guard connectionState == .connected, let task = socketTask else { throw URLError(.notConnectedToInternet) }
        guard let url = profile.pdfURL(path: path) else {
            throw URLError(.badURL)
        }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(profile.token)", forHTTPHeaderField: "Authorization")
        let (data, resp) = try await session.data(for: req)
        guard socketTask === task, !Task.isCancelled else { throw URLError(.cancelled) }
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200,
              http.mimeType == "application/pdf" else {
            throw URLError(.badServerResponse)
        }
        return data
    }

    func sendReview(path: String, revision: String, data: Data, workspace: UUID, inboxName: String? = nil) async throws -> String {
        guard workspace == workspaceID, connectionState == .connected, let task = socketTask,
              let pdf = profile.pdfURL(path: path),
              var parts = URLComponents(url: pdf, resolvingAgainstBaseURL: false) else {
            throw RpcError.runtime("请重新连接原电脑")
        }
        guard data.count <= 64 * 1024 * 1024 else { throw RpcError.runtime("超过 64 MB，请使用共享") }
        let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        if let inboxName {
            parts.path = "/api/review/inbox"
            var items = [URLQueryItem(name: "name", value: String(inboxName.prefix(64)))]
            if !path.isEmpty { items.append(URLQueryItem(name: "path", value: path)) }
            parts.queryItems = items
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        } else { parts.path = "/api/review" }
        guard let url = parts.url else { throw URLError(.badURL) }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(profile.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/pdf", forHTTPHeaderField: "Content-Type")
        req.setValue(hash, forHTTPHeaderField: "X-TeXline-Content")
        req.setValue(revision, forHTTPHeaderField: "X-TeXline-Source")
        let (reply, response) = try await session.upload(for: req, from: data)
        guard socketTask === task, workspace == workspaceID else { throw URLError(.cancelled) }
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 409 { throw RpcError.runtime("电脑上的文稿已更改，已保留本机批注，可用共享导出") }
        guard status == 201 || (inboxName != nil && status == 200), let result = try? JSONDecoder().decode([String: String].self, from: reply),
              let name = result["name"], result["sha256"] == hash
        else { throw RpcError.runtime("未确认送达，请检查电脑上的 Companion 版本与文件") }
        return name
    }

    // MARK: - Loops

    private func receiveLoop(task: any CompanionSocket) async {
        while !Task.isCancelled && socketTask === task {
            do {
                let message = try await task.receive()
                guard socketTask === task, !Task.isCancelled else { return }
                let text: String
                switch message {
                case .string(let s): text = s
                case .data(let d): text = String(data: d, encoding: .utf8) ?? ""
                @unknown default: continue
                }
                guard let parsed = JSONValue.parse(string: text)?.objectValue else { continue }
                if let id = parsed["id"]?.intValue, let cont = pending.removeValue(forKey: id) {
                    if let errStr = parsed["error"]?.stringValue, !errStr.isEmpty {
                        cont.resume(throwing: RpcError.runtime(errStr))
                    } else {
                        cont.resume(returning: parsed["result"] ?? .null)
                    }
                } else if connectionState == .connected, let ev = parsed["event"]?.stringValue {
                    onServerEvent?(ev, parsed["data"] ?? .null)
                }
            } catch {
                connectionFailed(error, task: task)
                break
            }
        }
    }

    private func connectionFailed(_ error: Error, task: any CompanionSocket) {
        guard socketTask === task, !manualDisconnect else { return }
        disconnect(manual: false)
        lastErrorText = (error as? RpcError)?.localizedDescription ?? "无法连接主机，请检查网络、端口和访问令牌"
        connectionState = .error(lastErrorText)
        onServerEvent?("remote.connectionState", .object(["connected": .bool(false)]))
        if workspaceID != nil || profile == savedProfile { scheduleReconnect() }
    }

    private func pingLoop(task: any CompanionSocket) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(15))
            if Task.isCancelled { break }
            task.sendPing { [weak self, weak task] error in
                guard let error, let task else { return }
                Task { @MainActor in self?.connectionFailed(error, task: task) }
            }
        }
    }

    private func scheduleReconnect() {
        reconnectTask?.cancel()
        let delay = reconnectDelay
        reconnectDelay = min(30, delay * 2)
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self, !self.manualDisconnect, self.profile.isConfigured else { return }
            self.connect()
        }
    }

    // MARK: - Persistence (Keychain for Token)

    private static func loadSavedProfile() -> CompanionProfile {
        let ud = UserDefaults.standard
        let host = ud.string(forKey: hostKey) ?? ""
        let port = ud.integer(forKey: portKey)
        let tls = ud.bool(forKey: tlsKey)
        guard let value = loadTokenFromKeychain() else { return CompanionProfile() }
        if value.hasPrefix("v2:") {
            guard let data = Data(base64Encoded: String(value.dropFirst(3))),
                  let profile = try? JSONDecoder().decode(CompanionProfile.self, from: data),
                  profile.wsURL != nil else { return CompanionProfile() }
            return profile
        }
        let token = value  // Legacy profiles have separate host preferences
        return CompanionProfile(host: host, port: port > 0 ? port : 17921, useTLS: tls, token: token)
    }

    private static func eraseProfile() -> Bool {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: tokenService, kSecAttrAccount as String: "default"]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { return false }
        for key in [hostKey, portKey, tlsKey] { UserDefaults.standard.removeObject(forKey: key) }
        return true
    }

    private static func persistProfile(_ p: CompanionProfile) -> Bool {
        // Update endpoint and bearer atomically, including transport security.
        guard let data = try? JSONEncoder().encode(p) else { return false }
        return saveTokenToKeychain("v2:" + data.base64EncodedString())
    }

    private static func saveTokenToKeychain(_ token: String) -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: "default",
        ]
        guard !token.isEmpty else { return false }
        let attrs: [String: Any] = [
            kSecValueData as String: Data(token.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
        if status != errSecItemNotFound { return status == errSecSuccess }
        return SecItemAdd(query.merging(attrs) { _, new in new } as CFDictionary, nil) == errSecSuccess
    }

    private static func loadTokenFromKeychain() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: tokenService,
            kSecAttrAccount as String: "default",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
