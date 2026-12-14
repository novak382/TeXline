import SwiftUI

@main
public struct TeXlineiPadApp: App {
    @AppStorage(AppleAppearance.key) private var appearance = AppleAppearance.system
    @StateObject private var transport = RemoteRpcTransport()

    public init() {}

    public var body: some Scene {
        WindowGroup {
            Group {
                if UIDevice.current.userInterfaceIdiom == .phone {
                    PhoneLibrary(transport: transport)
                } else {
                    iPadWorkspaceView(transport: transport)
                }
            }
            .preferredColorScheme(appearance.scheme)
        }
    }
}
