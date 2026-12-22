// Loopback-only test host. The working directory and project are disposable.
import Foundation

@main struct NativeFixture {
    static func main() throws {
        let file = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
        let fixture = URL(fileURLWithPath: "fixture.json")
        let saved = (try? Data(contentsOf: fixture)).flatMap { JSONValue.parse(data: $0) }
        let server = try NativeCompanionServer(host: "127.0.0.1", port: UInt16(saved?["port"]?.intValue ?? 0),
            file: file.path, token: saved?["token"]?.stringValue, remember: true, display: false) { event in
            if event["event"] == .string("error") { exit(1) }
            guard let uri = event["uri"]?.stringValue,
                  let token = URLComponents(string: uri)?.queryItems?.first(where: { $0.name == "token" })?.value else { return }
            let config = JSONValue.object(["host": .string("127.0.0.1"), "port": event["port"]!,
                                           "token": .string(token), "useTLS": .bool(false)])
            try! Data(config.toJSONString().utf8).write(to: fixture, options: .atomic)
        }
        umask(0o077)
        if CommandLine.arguments.dropFirst(2).first == "--control" {
            DispatchQueue.global().async {
                if readLine() == "stop" { server.stop() }
            }
        }
        server.start()
        withExtendedLifetime(server) { dispatchMain() }
    }
}
