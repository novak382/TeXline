import WebKit
import SwiftUI

@MainActor enum Probe {
    #if os(macOS)
    static let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
    #else
    static let folder = URL.documentsDirectory
    #endif
    static func mark(_ name: String, _ text: String = "OK") throws {
        try text.write(to: folder.appending(path: name), atomically: true, encoding: .utf8)
    }
    static func step(_ name: String, _ web: WKWebView) async throws {
        try await Task.sleep(for: .milliseconds(750))
        let result = try await web.takeSnapshot(configuration: nil)
        #if os(macOS)
        let data = result.tiffRepresentation.flatMap { NSBitmapImageRep(data: $0) }?.representation(using: .png, properties: [:])
        #else
        let data = result.pngData()
        #endif
        try data?.write(to: folder.appending(path: name + "-web.png"))
        try mark("state", name)
        for _ in 0..<900 {
            if FileManager.default.fileExists(atPath: folder.appending(path: name).path) { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw CocoaError(.fileReadUnknown)
    }
    static func run(_ web: WKWebView) async {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            web.loadHTMLString("""
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <style>body{background:#fff;color:#17202d;font:18px monospace}main{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:560px;height:310px;line-height:35px;background:repeating-linear-gradient(90deg,transparent 0 18px, #34343466 18px 21px),linear-gradient(90deg,#fd6a5c 0 50%,#448bff 50%);}</style>
            <main id="under"></main>
            <script>under.innerText=Array(9).fill('137_  A  ←  TeXline    x + y = z      中文').join('\\n')</script>
            """, baseURL: nil)
            for _ in 0..<200 {
                if (try? await web.evaluateJavaScript("!!document.getElementById('under')")) as? Bool == true { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            let point = CGPoint(x: web.bounds.midX, y: web.bounds.midY)
            let rect = CGRect(x: point.x-188, y: point.y-58, width: 376, height: 116)
            #if os(macOS)
            try mark("display", "macOS reduce transparency \(NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency)")
            try mark("window", String(web.window!.windowNumber))
            #else
            try mark("display", "iPad reduce transparency \(UIAccessibility.isReduceTransparencyEnabled)")
            #endif
            try mark("backend", AnyView.supportsNativeAppleLiquidGlass ? "glassEffect" : "material")
            try await step("control", web)
            #if os(macOS)
            let underneath = web.hitTest(web.convert(point, to:web.superview))
            #else
            let underneath = web.superview?.hitTest(web.convert(point,to:web.superview),with:nil)
            #endif
            var layer: PaperSurfaceHost? = PaperSurfaceHost(web)
            weak var released = layer?.model
            layer?.model.show(rect, anchor: point)
            try await step("red", web)
            #if os(macOS)
            let hit = web.hitTest(web.convert(point, to: web.superview))
            #else
            let hit = web.superview?.hitTest(web.convert(point,to:web.superview),with:nil)
            #endif
            guard let hit, hit === underneath, hit === web || hit.isDescendant(of: web) else { throw CocoaError(.fileReadCorruptFile) }
            _ = try await web.evaluateJavaScript("document.getElementById('under').style.transform='translate(-50%,-50%) rotate(180deg)';true")
            try await step("blue", web)
            for i in 0..<5 {
                let wide = i%2 == 0
                layer?.model.show(rect.insetBy(dx: wide ? -58 : 101, dy: wide ? -21 : 22).offsetBy(dx: wide ? 25 : -60,dy: 0), anchor: point)
                try await Task.sleep(for: .milliseconds(380))
            }
            layer?.model.retract(to: point)
            try await Task.sleep(for: .milliseconds(300))
            layer?.detach()
            layer = nil
            try await step("closed", web)
            try mark("state", released == nil ? "PASS" : "FAIL retained model")
        } catch { try? mark("state", "FAIL \(error)") }
    }
}

#if os(macOS)
@main @MainActor enum MacProbe {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let rect = NSRect(x: 0,y: 0,width: 790,height: 530)
        let window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
        let web = WKWebView(frame: rect)
        window.contentView = web
        window.center()
        window.orderFrontRegardless()
        Task { @MainActor in await Probe.run(web); app.terminate(nil) }
        withExtendedLifetime(window) { app.run() }
    }
}
#else
@main @MainActor final class TabletProbe: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let win = UIWindow(frame: UIScreen.main.bounds)
        let vc = UIViewController()
        win.rootViewController = vc
        let web = WKWebView(frame: vc.view.bounds)
        web.autoresizingMask = [.flexibleHeight,.flexibleWidth]
        vc.view.addSubview(web)
        window = win
        win.makeKeyAndVisible()
        Task { @MainActor in await Probe.run(web) }
        return true
    }
}
#endif
