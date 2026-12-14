import SwiftUI

@main
public struct TeXlineiPadApp: App {
    @AppStorage(AppleAppearance.key) private var appearance = AppleAppearance.system
    @StateObject private var transport = RemoteRpcTransport()

    public init() {}

    public var body: some Scene {
        WindowGroup {
            iPadWorkspaceView(transport: transport)
                .preferredColorScheme(appearance.scheme)
        }
    }
}
