import SwiftUI

@main
public struct TeXlineiPadApp: App {
    @StateObject private var transport = RemoteRpcTransport()

    public init() {}

    public var body: some Scene {
        WindowGroup {
            iPadWorkspaceView(transport: transport)
        }
    }
}
