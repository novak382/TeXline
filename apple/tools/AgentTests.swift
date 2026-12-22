import Foundation
@main struct AgentTests {
    static func main() async throws {
        var p: [String: JSONValue] = ["model": .string("fixture"), "systemPrompt": .string("test"),
            "userPrompt": .string("example"), "baseUrl": .string("https://example.org/v1")]
        for id in Array(AgentHTTP.roots.keys) + ["openai_compat"] {
            p["provider"] = .string(id)
            p["profileId"] = .string(id)
            let base = try AgentHTTP.base(id, custom: p.string("baseUrl"))
            let req = try AgentHTTP(p, credential: .object(["base": .string(base), "secret": .string("test-only")])).request
            precondition(req.url!.absoluteString.hasPrefix(base + "/") && req.httpMethod == "POST")
            precondition(!req.url!.absoluteString.contains("test-only"))
            let mismatch = try? AgentHTTP(p, credential: .object(["base": .string(base + "x"), "secret": .string("stub")]))
            precondition(mismatch == nil)
            print("PASS", id, "request and credential binding")
        }
        for line in [#"data: {"choices":[{"delta":{"content":"字"}}]}"#, #"data: {"delta":{"text":"字"}}"#,
                     #"data: {"candidates":[{"content":{"parts":[{"text":"字"}]}}]}"#, #"{"message":{"content":"字"}}"#] {
            let text = try AgentHTTP.delta(line)
            precondition(text == "字")
        }
        print("PASS stream decoders")
        p["provider"] = .string("ollama")
        p["profileId"] = .string("ollama")
        p["baseUrl"] = .string("http://127.0.0.1:" + CommandLine.arguments[1])
        let agent = try AgentHTTP(p, credential: nil)
        try await agent.stream { chunk in precondition(chunk == "OK") }
        print("PASS loopback stream")
        p["model"] = .string("cancel")
        let slow = try AgentHTTP(p, credential: nil)
        let task = Task { try await slow.stream { _ in } }
        try await Task.sleep(for: .milliseconds(200))
        task.cancel()
        guard case .failure = await task.result else { fatalError("cancellation lost") }
        print("PASS stream cancellation")
    }
}
