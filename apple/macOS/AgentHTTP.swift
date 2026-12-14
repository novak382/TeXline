import Foundation

final class AgentRedirectPolicy: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

struct AgentHTTP: Sendable {
    static let roots = [
        "openai": "https://api.openai.com/v1",
        "anthropic": "https://api.anthropic.com",
        "gemini_api": "https://generativelanguage.googleapis.com",
        "deepseek": "https://api.deepseek.com/v1",
        "qwen": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "kimi": "https://api.moonshot.cn/v1",
        "glm": "https://open.bigmodel.cn/api/paas/v4"
    ]

    static func base(_ id: String, custom: String) throws -> String {
        var raw = roots[id] ?? custom.trimmingCharacters(in: .whitespacesAndNewlines)
        while raw.hasSuffix("/") { raw.removeLast() }
        guard roots[id] != nil || id == "openai_compat" || id == "ollama",
              let url = URL(string: raw), let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.scheme == "https" || (id == "ollama" && url.scheme == "http" && ["127.0.0.1","localhost","[::1]"].contains(host))
        else { throw RpcError.invalidParams("请使用有效的 HTTPS 接口地址") }
        return url.absoluteString
    }

    let request: URLRequest
    init(_ p: [String: JSONValue], credential: JSONValue?) throws {
        let id = p.string("profileId")
        let model = p.string("model")
        guard id == p.string("provider"), !model.isEmpty, !p.string("userPrompt").isEmpty else {
            throw RpcError.invalidParams("请检查模型和提示词")
        }
        let base = try Self.base(id, custom: p.string("baseUrl"))
        var secret = ""
        if id != "ollama" {
            guard let key = credential?["secret"]?.stringValue, !key.isEmpty,
                  credential?["base"]?.stringValue == base else { throw RpcError.invalidParams("请为当前接口重新保存密钥") }
            secret = key
        }
        let system = p.string("systemPrompt"), prompt = p.string("userPrompt")
        let messages = [["role":"system","content":system],["role":"user","content":prompt]]
        var body: [String: Any] = ["model": model, "stream": true, "messages": messages]
        var path = "/chat/completions"
        switch id {
        case "anthropic":
            path = "/v1/messages"
            body["system"] = system
            body["messages"] = [messages[1]]
            body["max_tokens"] = max(1, min(16384, p.int("maxTokens", default: 4096)))
        case "gemini_api":
            guard model.range(of: #"^[a-zA-Z0-9._-]+$"#, options: .regularExpression) != nil else {
                throw RpcError.invalidParams("模型名称不正确")
            }
            path = "/v1beta/models/\(model):streamGenerateContent?alt=sse"
            body = ["system_instruction":["parts":[["text":system]]], "contents":[["role":"user","parts":[["text":prompt]]]]]
        case "ollama": path = "/api/chat"
        default: break
        }
        guard let url = URL(string: base + path) else { throw URLError(.badURL) }
        var req = URLRequest(url: url, timeoutInterval: 180)
        req.httpMethod = "POST"
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        switch id {
        case "anthropic":
            req.setValue(secret, forHTTPHeaderField: "x-api-key")
            req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case "gemini_api": req.setValue(secret, forHTTPHeaderField: "x-goog-api-key")
        case "ollama": break
        default: req.setValue("Bearer " + secret, forHTTPHeaderField: "Authorization")
        }
        request = req
    }

    static func delta(_ line: String) throws -> String {
        let payload = line.hasPrefix("data:") ? String(line.dropFirst(5)) : line
        guard let obj = JSONValue.parse(string: payload) else { return "" }
        if obj["error"] != nil { throw RpcError.runtime("模型服务返回错误") }
        if let first = obj["choices"]?.arrayValue?.first {
            return first["delta"]?["content"]?.stringValue ?? first["message"]?["content"]?.stringValue ?? ""
        }
        if let parts = obj["candidates"]?.arrayValue?.first?["content"]?["parts"]?.arrayValue {
            return parts.compactMap { $0["text"]?.stringValue }.joined()
        }
        return obj["delta"]?["text"]?.stringValue ?? obj["message"]?["content"]?.stringValue ?? ""
    }

    func stream(_ emit: @Sendable (String) -> Void) async throws {
        let session = URLSession(configuration: .ephemeral, delegate: AgentRedirectPolicy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw RpcError.runtime("模型请求失败 HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)")
        }
        var received = false
        for try await line in bytes.lines {
            try Task.checkCancellation()
            if line == "data: [DONE]" { break }
            let chunk = try Self.delta(line)
            if !chunk.isEmpty { received = true; emit(chunk) }
        }
        try Task.checkCancellation()
        if !received { throw RpcError.runtime("模型未返回文本") }
    }
}
