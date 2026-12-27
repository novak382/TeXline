import AppKit
import Foundation
import Security

/// Handles macOS Keychain credentials, streaming HTTP/CLI AI jobs, bibliography HTTP fetch,
/// safe Git execution (`core.hooksPath=/dev/null`, `core.fsmonitor=false`), `texlab` stdio LSP,
/// collaboration file/JSON utilities, and custom commands.
public final class KeychainAndAgentService: @unchecked Sendable {
    private let lock = NSLock()
    private var activeHttpTasks: [String: Task<Void, Never>] = [:]
    private var activeCliProcs: [String: Process] = [:]
    private let texService: TexEngineService
    private let fileService: FileAndWatchService
    private let lspClient: TexlabLspClient

    public init(texService: TexEngineService, fileService: FileAndWatchService) {
        self.texService = texService
        self.fileService = fileService
        self.lspClient = TexlabLspClient(texService: texService)
    }

    // MARK: - macOS Keychain Credentials (DPAPI parity)

    private func keychainService(provider: String) -> String {
        let safe = provider.replacingOccurrences(of: "[^a-zA-Z0-9._-]", with: "_", options: .regularExpression)
        return "dev.texline.credential.\(safe)"
    }

    private func profileQuery(_ id: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: keychainService(provider: id),
         kSecAttrAccount as String: "profile-v2"]
    }

    public func credSet(params: [String: JSONValue]) -> JSONValue {
        let id = params.string("profileId")
        let key = params.string("secret")
        let origin = params.string("origin")
        guard id != "ollama", !key.isEmpty, key.utf8.allSatisfy({ (33...126).contains($0) }),
              let base = try? AgentHTTP.base(id, custom: origin),
              AgentHTTP.roots[id] == nil || origin == base else {
            return .object(["ok": .bool(false), "error": .string("请检查密钥和接口地址")])
        }
        var data = Data(JSONValue.object(["secret": .string(key), "base": .string(base)]).toJSONString().utf8)
        defer { data.resetBytes(in: 0..<data.count) }
        let query = profileQuery(id)
        let attrs: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(attrs) { _, new in new } as CFDictionary, nil) }
        return .object(["ok": .bool(status == errSecSuccess)])
    }

    public func credDelete(params: [String: JSONValue]) -> JSONValue {
        let id = params.string("profileId")
        guard AgentHTTP.roots[id] != nil || id == "openai_compat" else { return .object(["ok": .bool(false)]) }
        let status = SecItemDelete(profileQuery(id) as CFDictionary)
        return .object(["ok": .bool(status == errSecSuccess || status == errSecItemNotFound)])
    }

    public func credStatus(params: [String: JSONValue]) -> JSONValue {
        var statuses: [String: JSONValue] = [:]
        for id in params.stringArray("profileIds") where AgentHTTP.roots[id] != nil || id == "openai_compat" {
            statuses[id] = .bool(SecItemCopyMatching(profileQuery(id) as CFDictionary, nil) == errSecSuccess)
        }
        return rpcOk(["statuses": .object(statuses)])
    }

    public func dpapiSelfTest() -> JSONValue {
        // The Windows probe must never write test credentials into a personal Keychain.
        .object(["ok": .bool(false), "backend": .string("macos-keychain")])
    }

    private func readKeychainSecret(provider: String, domain: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService(provider: provider),
            kSecAttrAccount as String: domain,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        guard status == errSecSuccess, var data = out as? Data else { return nil }
        defer { data.resetBytes(in: 0..<data.count) }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - AI HTTP, Bib HTTP & CLI Agents

    public func cancelAgent(params: [String: JSONValue]) -> JSONValue {
        let jobId = params.string("jobId")
        lock.lock()
        let task = jobId.isEmpty ? nil : activeHttpTasks.removeValue(forKey: jobId)
        let proc = jobId.isEmpty ? nil : activeCliProcs.removeValue(forKey: jobId)
        let allTasks = jobId.isEmpty ? Array(activeHttpTasks.values) : []
        let allProcs = jobId.isEmpty ? Array(activeCliProcs.values) : []
        if jobId.isEmpty {
            activeHttpTasks.removeAll()
            activeCliProcs.removeAll()
        }
        lock.unlock()

        task?.cancel()
        if let proc, proc.isRunning { proc.terminate() }
        for t in allTasks { t.cancel() }
        for p in allProcs where p.isRunning { p.terminate() }
        return rpcOk()
    }

    @MainActor
    public func runHttp(params: [String: JSONValue], emit: @escaping @Sendable (String, JSONValue) -> Void) -> JSONValue {
        let jobId = params.string("jobId"), id = params.string("profileId")
        guard !jobId.isEmpty, AgentHTTP.roots[id] != nil || ["openai_compat", "ollama"].contains(id) else {
            return .object(["ok": .bool(false), "error": .string("模型服务无效")])
        }
        do {
            let credential = id == "ollama" ? nil : readKeychainSecret(provider: id, domain: "profile-v2").flatMap(JSONValue.parse(string:))
            let stream = try AgentHTTP(params, credential: credential)
            let alert = NSAlert()
            alert.messageText = "发送文稿上下文至 " + (stream.request.url?.host ?? id) + "？"
            alert.informativeText = "请求包含提示词、文件名、相关源码和诊断信息"
            alert.addButton(withTitle: "取消")
            alert.addButton(withTitle: "发送")
            guard alert.runModal() == .alertSecondButtonReturn else { throw RpcError.runtime("已取消发送") }
            @Sendable func event(_ kind: String, text: String = "") {
                emit("agent.event", .object(["jobId": .string(jobId), "kind": .string(kind),
                    kind == "error" ? "error" : "text": .string(text)]))
            }
            let task = Task { @MainActor [weak self] in
                defer { self?.lock.withLock { self?.activeHttpTasks[jobId] = nil } }
                event("started")
                do {
                    try await stream.stream { event("delta", text: $0) }
                    event("done")
                } catch {
                    if Task.isCancelled { event("cancelled") }
                    else { event("error", text: error.localizedDescription) }
                }
            }
            lock.withLock { activeHttpTasks[jobId] = task }
            return rpcOk(["jobId": .string(jobId)])
        } catch { return .object(["ok": .bool(false), "error": .string(error.localizedDescription)]) }
    }

    public func bibHttp(params: [String: JSONValue]) async -> JSONValue {
        let urlStr = params.string("url")
        guard let url = URL(string: urlStr) else {
            return .object(["ok": .bool(false), "error": .string("invalid url")])
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 20
        if let headers = params.object("headers") {
            for (k, v) in headers {
                if let sv = v.stringValue { req.setValue(sv, forHTTPHeaderField: k) }
            }
        }
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let body = String(data: data, encoding: .utf8) ?? ""
            return .object([
                "ok": .bool(status >= 200 && status < 300),
                "status": .number(Double(status)),
                "body": .string(body),
            ])
        } catch {
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    public func discoverClis() -> JSONValue {
        let ids = ["codex", "claude", "gemini"]
        var list: [JSONValue] = []
        for id in ids {
            let exe = texService.resolveExecutable(id) ?? ""
            let installed = !exe.isEmpty
            let version = installed ? probeVersion(exe: exe) : ""
            list.append(.object([
                "id": .string(id),
                "installed": .bool(installed),
                "executable": .bool(installed),
                "executablePath": .string(exe),
                "version": .string(version),
                "authState": .string(installed ? "unknown" : "missing"),
                "detail": .string(installed ? exe : "not found in PATH"),
            ]))
        }
        return rpcOk(["clis": .array(list)])
    }

    public func runCli(
        params: [String: JSONValue],
        emit: @escaping @Sendable (String, JSONValue) -> Void
    ) -> JSONValue {
        let jobId = params.string("jobId").isEmpty ? UUID().uuidString : params.string("jobId")
        let cliId = params.string("cliId", default: params.string("cli"))
        let prompt = params.string("prompt")
        let model = params.string("model")
        guard !prompt.isEmpty, !model.hasPrefix("-"), !model.contains("\0"),
              let exe = texService.resolveExecutable(cliId), ["codex","claude","gemini"].contains(cliId) else {
            return .object(["ok": .bool(false), "error": .string("无法启动命令行助手")])
        }
        var args: [String]
        switch cliId {
        case "codex":
            args = ["exec", "--ignore-user-config", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check"]
            let effort = params.string("reasoningEffort")
            if ["minimal","low","medium","high","xhigh"].contains(effort) {
                args += ["-c", "model_reasoning_effort=\"\(effort)\""]
            }
            if params.string("serviceTier") == "fast" { args += ["-c", "service_tier=\"fast\""] }
        case "claude":
            args = ["-p", "--tools", "", "--strict-mcp-config", "--no-session-persistence"]
        default:
            args = ["--approval-mode", "plan", "-p", "Follow the TeXline instructions on stdin without using tools."]
        }
        if !model.isEmpty { args += ["--model", model] }
        if cliId == "codex" { args.append("-") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let proc = Process(), pipe = Pipe()
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            // No document text in process arguments, no full stdin pipe blocking the UI.
            let input = dir.appendingPathComponent("input")
            try Data(prompt.utf8).write(to: input)
            let handle = try FileHandle(forReadingFrom: input)
            defer { try? handle.close() }
            try FileManager.default.removeItem(at: input)
            proc.standardInput = handle
            proc.standardOutput = pipe
            proc.standardError = FileHandle.nullDevice
            proc.executableURL = URL(fileURLWithPath: exe)
            proc.arguments = args
            proc.currentDirectoryURL = dir
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = texService.searchPaths().joined(separator: ":")
            proc.environment = env
            try proc.run()
        } catch {
            try? FileManager.default.removeItem(at: dir)
            return .object(["ok": .bool(false), "error": .string(error.localizedDescription)])
        }
        lock.withLock { activeCliProcs[jobId] = proc }
        emit("agent.event", .object(["jobId": .string(jobId), "kind": .string("started")]))
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            defer {
                try? FileManager.default.removeItem(at: dir)
                _ = self?.lock.withLock { self?.activeCliProcs.removeValue(forKey: jobId) }
            }
            // Drain stdout before emitting done, including split UTF-8 characters.
            var pending = Data()
            while true {
                let chunk = pipe.fileHandleForReading.availableData
                pending.append(chunk)
                if !pending.isEmpty, chunk.isEmpty || pending.count > 65536 || String(data: pending, encoding: .utf8) != nil {
                    emit("agent.event", .object(["jobId": .string(jobId), "kind": .string("delta"),
                                                 "text": .string(String(decoding: pending, as: UTF8.self))]))
                    pending.removeAll()
                }
                if chunk.isEmpty { break }
            }
            proc.waitUntilExit()
            if proc.terminationStatus == 0 {
                emit("agent.event", .object(["jobId": .string(jobId), "kind": .string("done")]))
            } else {
                emit("agent.event", .object(["jobId": .string(jobId), "kind": .string("error"), "error": .string("exit code \(proc.terminationStatus)")]))
            }
        }
        return rpcOk(["jobId": .string(jobId)])
    }

    @MainActor
    public func openCliLogin(params: [String: JSONValue]) -> JSONValue {
        let cliId = params.string("cliId", default: params.string("cli"))
        let cmd: String
        switch cliId {
        case "codex": cmd = "codex login"
        case "claude": cmd = "claude login"
        case "gemini": cmd = "gemini"
        default: return .object(["ok": .bool(false), "error": .string("不支持此命令行工具")])
        }
        let script = "tell application \"Terminal\" to do script \"\(cmd)\""
        if let appleScript = NSAppleScript(source: script) {
            var err: NSDictionary?
            appleScript.executeAndReturnError(&err)
            return .object(["ok": .bool(err == nil)])
        }
        return .object(["ok": .bool(false)])
    }

    // MARK: - Safe Git Runner

    public func gitRun(params: [String: JSONValue]) async -> JSONValue {
        let cwd = params.string("workDir", default: params.string("cwd", default: NSHomeDirectory()))
        let userArgs = params.stringArray("args")
        guard let gitExe = texService.resolveExecutable("git") else {
            return .object(["ok": .bool(false), "error": .string("git not found")])
        }
        // Invariant: disable repo hooks and fsmonitor on every git invocation.
        let safeArgs = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"] + userArgs
        return await runSimpleProcess(exe: gitExe, args: safeArgs, cwd: cwd, stdinText: params.string("stdin"))
    }

    public func gitClone(params: [String: JSONValue]) async -> JSONValue {
        let url = params.string("url")
        let targetDir = params.string("targetDir").isEmpty ? params.string("dir") : params.string("targetDir")
        guard !url.isEmpty, !targetDir.isEmpty else {
            return .object(["ok": .bool(false), "error": .string("missing url or targetDir")])
        }
        return await gitRun(params: [
            "cwd": .string(URL(fileURLWithPath: targetDir).deletingLastPathComponent().path),
            "args": .array([.string("clone"), .string(url), .string(targetDir)]),
        ])
    }

    // MARK: - LSP (texlab)

    public func lspEnsureStarted(params: [String: JSONValue], emit: @escaping @Sendable (String, JSONValue) -> Void) -> JSONValue {
        lspClient.ensureStarted(rootDir: params.string("rootDir"), emit: emit)
    }

    public func lspRequest(params: [String: JSONValue]) async -> JSONValue {
        await lspClient.request(method: params.string("method"), payload: params["params"] ?? .object([:]))
    }

    public func lspNotify(params: [String: JSONValue]) -> JSONValue {
        lspClient.notify(method: params.string("method"), payload: params["params"] ?? .object([:]))
    }

    public func lspStatus() -> JSONValue {
        lspClient.status()
    }

    public func lspShutdown() -> JSONValue {
        lspClient.shutdown()
    }

    // MARK: - Collaboration Utilities (6 RPCs)

    // Only walk explicit descendants. A dangling link also counts as a link.
    private func projectFile(_ root: String, _ relative: String) -> URL? {
        guard root.hasPrefix("/"), root != "/", !root.contains("\0"),
              !relative.isEmpty, !relative.contains("\0"), !relative.contains("\\"),
              relative.utf8.count <= 4096 else { return nil }
        var url = URL(fileURLWithPath: root, isDirectory: true).standardizedFileURL
        let fm = FileManager.default
        guard url.path != "/", (try? fm.destinationOfSymbolicLink(atPath: url.path)) == nil,
              (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { return nil }
        url = url.resolvingSymlinksInPath()
        for part in relative.components(separatedBy: "/") {
            guard !part.isEmpty, part != ".", part != "..", ![".git", ".texline-collab"].contains(part) else { return nil }
            url.appendPathComponent(part)
            if (try? fm.destinationOfSymbolicLink(atPath: url.path)) != nil { return nil }
        }
        return url
    }

    private func assetBytes(_ file: URL, limit: Int) -> Data? {
        guard let info = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              info.isRegularFile == true, let size = info.fileSize, size <= limit else { return nil }
        let fd = Darwin.open(file.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { return nil }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        guard let bytes = try? handle.read(upToCount: limit + 1) ?? Data(), bytes.count == size else { return nil }
        return bytes
    }

    public func collabListProjectFiles(params: [String: JSONValue]) -> JSONValue {
        let directory = params.string("docDir")
        let fm = FileManager.default
        let root = URL(fileURLWithPath: directory, isDirectory: true).standardizedFileURL
        guard directory.hasPrefix("/"), root.path != "/", !directory.contains("\0"),
              (try? fm.destinationOfSymbolicLink(atPath: root.path)) == nil,
              let walker = fm.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
                                         options: [.skipsHiddenFiles]) else {
            return .object(["ok": .bool(false), "error": .string("Cannot list project")])
        }
        let allowed = Set(["tex","bib","cls","sty","bst","png","jpg","jpeg","svg","webp","dat","csv","txt","pdf"])
        var files: [JSONValue] = []
        var skipped = 0
        for case let url as URL in walker {
            if files.count >= 300 { skipped += 1; break }
            guard let info = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]),
                  info.isSymbolicLink != true else { walker.skipDescendants(); skipped += 1; continue }
            if info.isDirectory == true {
                if walker.level > 4 || ["out", "node_modules"].contains(url.lastPathComponent) { walker.skipDescendants() }
                continue
            }
            let ext = url.pathExtension.lowercased()
            if !allowed.contains(ext) || (ext == "pdf" && fm.fileExists(atPath: url.deletingPathExtension().appendingPathExtension("tex").path)) { continue }
            let relative = url.pathComponents.dropFirst(root.pathComponents.count).joined(separator: "/")
            guard let file = projectFile(directory, relative),
                  let data = assetBytes(file, limit: 6 * 1024 * 1024) else { skipped += 1; continue }
            files.append(.object(["relPath": .string(relative), "size": .number(Double(data.count)),
                                  "sha256": .string(FileAndWatchService.sha256Hex(data))]))
        }
        return rpcOk(["files": .array(files), "skippedCount": .number(Double(skipped))])
    }

    public func collabReadFileBase64(params: [String: JSONValue]) -> JSONValue {
        guard let file = projectFile(params.string("docDir"), params.string("relPath")),
              let data = assetBytes(file, limit: 8 * 1024 * 1024) else {
            return .object(["ok": .bool(false), "error": .string("Cannot read project file")])
        }
        return rpcOk(["bytesBase64": .string(data.base64EncodedString()),
                      "sha256": .string(FileAndWatchService.sha256Hex(data)), "size": .number(Double(data.count))])
    }

    public func collabWriteFileBase64(params: [String: JSONValue]) -> JSONValue {
        let expected = params.string("expectedSha256")
        guard let file = projectFile(params.string("docDir"), params.string("relPath")),
              expected == "__ABSENT__" || expected.wholeMatch(of: /[0-9a-f]{64}/) != nil,
              let encoded = params["bytesBase64"]?.stringValue, encoded.utf8.count <= 11_184_812,
              let data = Data(base64Encoded: encoded), data.count <= 8 * 1024 * 1024 else {
            return .object(["ok": .bool(false), "error": .string("Invalid project write")])
        }
        return fileService.writeBytes(data, to: file, expectedSha: expected)
    }

    // ReviewStore addresses UTF-8 ledgers relative to the document directory.
    // Resolve every ancestor separately, including when the ledger is still absent.
    private func reviewFile(_ params: [String: JSONValue]) -> URL? {
        let directory = params.string("docDir"), name = params.string("relPath")
        guard directory.hasPrefix("/"),
              ["comments.json", "suggestions.json", "snapshots.json"].contains(name) ||
              name.wholeMatch(of: /objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.b64/) != nil else { return nil }
        var url = URL(fileURLWithPath: directory, isDirectory: true).resolvingSymlinksInPath()
        for component in [".texline-collab"] + name.components(separatedBy: "/") {
            url.appendPathComponent(component)
            if (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) != nil { return nil }
        }
        return url
    }

    public func collabReadJson(params: [String: JSONValue]) -> JSONValue {
        guard let url = reviewFile(params) else { return .object(["ok": .bool(false)]) }
        guard FileManager.default.fileExists(atPath: url.path) else { return rpcOk(["exists": .bool(false)]) }
        guard let data = try? Data(contentsOf: url), let content = String(data: data, encoding: .utf8) else {
            return .object(["ok": .bool(false), "exists": .bool(true)])
        }
        return rpcOk(["exists": .bool(true), "content": .string(content),
                      "sha256": .string(FileAndWatchService.sha256Hex(data))])
    }

    public func collabWriteJson(params: [String: JSONValue]) -> JSONValue {
        guard let url = reviewFile(params), let content = params["content"]?.stringValue else {
            return .object(["ok": .bool(false), "error": .string("Invalid review file")])
        }
        var expected = params.string("expectedSha256")
        if url.pathExtension == "json" {
            guard !expected.isEmpty, JSONValue.parse(data: Data(content.utf8)) != nil else {
                return .object(["ok": .bool(false), "error": .string("Invalid review data")])
            }
        } else {
            guard let bytes = Data(base64Encoded: content),
                  FileAndWatchService.sha256Hex(bytes) == url.deletingPathExtension().lastPathComponent else {
                return .object(["ok": .bool(false), "error": .string("Invalid snapshot")])
            }
            if expected.isEmpty { expected = "__ABSENT__" }
        }
        return fileService.write(params: ["path": .string(url.path), "content": .string(content),
                                          "expectedSha256": .string(expected)])
    }

    public func collabSnapshotLatexdiff(params: [String: JSONValue]) async -> JSONValue {
        await texService.runLatexDiff(params: params)
    }

    // MARK: - Custom Tool Command

    public func runCustomCommand(params: [String: JSONValue]) async -> JSONValue {
        let exeRaw = params.string("executable")
        let args = params.stringArray("args")
        let cwd = params.string("workDir", default: params.string("cwd", default: NSHomeDirectory()))
        guard !exeRaw.isEmpty, let exe = texService.resolveExecutable(exeRaw) else {
            return .object(["ok": .bool(false), "error": .string("executable not found: \(exeRaw)")])
        }
        return await runSimpleProcess(exe: exe, args: args, cwd: cwd, stdinText: params.string("stdin"))
    }

    // MARK: - Helpers

    private func probeVersion(exe: String) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = ["--version"]
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        do {
            try p.run()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            return (String(data: data, encoding: .utf8) ?? "").split(separator: "\n").first.map(String.init) ?? ""
        } catch {
            return ""
        }
    }

    private func runSimpleProcess(exe: String, args: [String], cwd: String, stdinText: String = "") async -> JSONValue {
        await withCheckedContinuation { cont in
            DispatchQueue.global(qos: .utility).async { [self] in
                // Separate files avoid blocking the child on a full stdout or stderr pipe.
                let fm = FileManager.default
                let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                do {
                    try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                    defer { try? fm.removeItem(at: dir) }
                    let input = dir.appendingPathComponent("stdin")
                    let output = dir.appendingPathComponent("stdout")
                    let errors = dir.appendingPathComponent("stderr")
                    try Data(stdinText.utf8).write(to: input)
                    try Data().write(to: output)
                    try Data().write(to: errors)
                    let proc = Process()
                    proc.executableURL = URL(fileURLWithPath: exe)
                    proc.arguments = args
                    proc.currentDirectoryURL = URL(fileURLWithPath: cwd)
                    var env = ProcessInfo.processInfo.environment
                    env["PATH"] = texService.searchPaths().joined(separator: ":")
                    proc.environment = env
                    proc.standardInput = try FileHandle(forReadingFrom: input)
                    proc.standardOutput = try FileHandle(forWritingTo: output)
                    proc.standardError = try FileHandle(forWritingTo: errors)
                    try proc.run()
                    proc.waitUntilExit()
                    let out = try Data(contentsOf: output)
                    let err = try Data(contentsOf: errors)
                    cont.resume(returning: .object([
                        "ok": .bool(proc.terminationStatus == 0),
                        "exitCode": .number(Double(proc.terminationStatus)),
                        "stdoutUtf8Valid": .bool(String(data: out, encoding: .utf8) != nil),
                        "stdout": .string(String(decoding: out, as: UTF8.self)),
                        "stderr": .string(String(decoding: err, as: UTF8.self)),
                    ]))
                } catch {
                    cont.resume(returning: .object(["ok": .bool(false), "error": .string(error.localizedDescription)]))
                }
            }
        }
    }
}

/// Framed JSON-RPC 2.0 stdio client for `texlab`.
private final class TexlabLspClient: @unchecked Sendable {
    private let lock = NSLock()
    private let texService: TexEngineService
    private var proc: Process?
    private var inPipe: Pipe?
    private var outPipe: Pipe?
    private var nextId: Int = 1
    private var pending: [Int: CheckedContinuation<JSONValue, Never>] = [:]
    private var readBuffer = Data()
    private var emitEvent: (@Sendable (String, JSONValue) -> Void)?

    init(texService: TexEngineService) {
        self.texService = texService
    }

    func ensureStarted(rootDir: String, emit: @escaping @Sendable (String, JSONValue) -> Void) -> JSONValue {
        lock.lock()
        self.emitEvent = emit
        if let p = proc, p.isRunning {
            lock.unlock()
            return rpcOk(["running": .bool(true)])
        }
        lock.unlock()

        guard let exe = texService.resolveExecutable("texlab") else {
            return .object(["ok": .bool(false), "running": .bool(false), "error": .string("texlab not installed")])
        }

        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        if !rootDir.isEmpty { p.currentDirectoryURL = URL(fileURLWithPath: rootDir) }
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = texService.searchPaths().joined(separator: ":")
        p.environment = env

        let inP = Pipe()
        let outP = Pipe()
        p.standardInput = inP
        p.standardOutput = outP
        p.standardError = FileHandle.nullDevice

        outP.fileHandleForReading.readabilityHandler = { [weak self] h in
            let chunk = h.availableData
            guard !chunk.isEmpty else { return }
            self?.consumeStdout(chunk)
        }
        p.terminationHandler = { [weak self] _ in
            self?.handleTerminated()
        }

        do {
            try p.run()
            lock.lock()
            self.proc = p
            self.inPipe = inP
            self.outPipe = outP
            lock.unlock()
            return rpcOk(["running": .bool(true), "executable": .string(exe)])
        } catch {
            return .object(["ok": .bool(false), "running": .bool(false), "error": .string(error.localizedDescription)])
        }
    }

    func request(method: String, payload: JSONValue) async -> JSONValue {
        await withCheckedContinuation { cont in
            lock.lock()
            guard let p = proc, p.isRunning, let writer = inPipe?.fileHandleForWriting else {
                lock.unlock()
                cont.resume(returning: .object(["ok": .bool(false), "error": .string("lsp not running")]))
                return
            }
            let id = nextId
            nextId += 1
            pending[id] = cont
            lock.unlock()

            let msg: JSONValue = .object([
                "jsonrpc": .string("2.0"),
                "id": .number(Double(id)),
                "method": .string(method),
                "params": payload,
            ])
            writeFramed(msg, to: writer)
        }
    }

    func notify(method: String, payload: JSONValue) -> JSONValue {
        lock.lock()
        guard let p = proc, p.isRunning, let writer = inPipe?.fileHandleForWriting else {
            lock.unlock()
            return .object(["ok": .bool(false)])
        }
        lock.unlock()
        let msg: JSONValue = .object([
            "jsonrpc": .string("2.0"),
            "method": .string(method),
            "params": payload,
        ])
        writeFramed(msg, to: writer)
        return rpcOk()
    }

    func status() -> JSONValue {
        lock.lock()
        let running = proc?.isRunning ?? false
        lock.unlock()
        let installed = texService.resolveExecutable("texlab") != nil
        return rpcOk(["running": .bool(running), "installed": .bool(installed)])
    }

    func shutdown() -> JSONValue {
        lock.lock()
        let p = proc
        proc = nil
        inPipe = nil
        outPipe?.fileHandleForReading.readabilityHandler = nil
        outPipe = nil
        let waiters = pending
        pending.removeAll()
        lock.unlock()
        p?.terminate()
        for (_, cont) in waiters {
            cont.resume(returning: .object(["ok": .bool(false), "error": .string("lsp shutdown")]))
        }
        return rpcOk()
    }

    private func writeFramed(_ msg: JSONValue, to handle: FileHandle) {
        let body = Data(msg.toJSONString().utf8)
        let header = Data("Content-Length: \(body.count)\r\n\r\n".utf8)
        handle.write(header)
        handle.write(body)
    }

    private func consumeStdout(_ chunk: Data) {
        lock.lock()
        readBuffer.append(chunk)
        let sep = Data("\r\n\r\n".utf8)
        while let headerRange = readBuffer.range(of: sep) {
            let headerData = readBuffer.subdata(in: 0..<headerRange.lowerBound)
            let headerStr = String(data: headerData, encoding: .ascii) ?? ""
            var contentLength = 0
            for line in headerStr.split(separator: "\r\n") {
                if line.lowercased().hasPrefix("content-length:") {
                    contentLength = Int(line.dropFirst(15).trimmingCharacters(in: .whitespaces)) ?? 0
                }
            }
            let bodyStart = headerRange.upperBound
            let bodyEnd = bodyStart + contentLength
            if readBuffer.count < bodyEnd { break }
            let bodyData = readBuffer.subdata(in: bodyStart..<bodyEnd)
            readBuffer.removeSubrange(0..<bodyEnd)
            if let parsed = JSONValue.parse(data: bodyData) {
                dispatchIncomingLocked(parsed)
            }
        }
        lock.unlock()
    }

    private func dispatchIncomingLocked(_ msg: JSONValue) {
        if let id = msg["id"]?.intValue, let cont = pending.removeValue(forKey: id) {
            let result = msg["result"] ?? .null
            let err = msg["error"]
            let out: JSONValue = err != nil
                ? .object(["ok": .bool(false), "error": err!])
                : .object(["ok": .bool(true), "result": result])
            cont.resume(returning: out)
            return
        }
        if let method = msg["method"]?.stringValue, let emit = emitEvent {
            emit("lsp.event", .object(["method": .string(method), "params": msg["params"] ?? .null]))
        }
    }

    private func handleTerminated() {
        lock.lock()
        let waiters = pending
        pending.removeAll()
        proc = nil
        lock.unlock()
        for (_, cont) in waiters {
            cont.resume(returning: .object(["ok": .bool(false), "error": .string("texlab exited")]))
        }
    }
}
