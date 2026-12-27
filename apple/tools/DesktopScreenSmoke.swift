import AppKit
import WebKit

// Launch only inside the temporary companion fixture. No visible windows, browser profile or disk cache.
@main @MainActor
struct DesktopScreenSmoke {
    static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let data = try Data(contentsOf: folder.appending(path: "fixture.json"))
        let profile = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let port = profile["port"] as! Int
        let key = profile["token"] as! String
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()
        cfg.preferences.inactiveSchedulingPolicy = .none
        let script = """
            window.requestAnimationFrame = callback => setTimeout(()=>callback(performance.now()), 17);
            window.cancelAnimationFrame = clearTimeout;
            """
        cfg.userContentController.addUserScript(WKUserScript(source:script, injectionTime:.atDocumentStart, forMainFrameOnly:true))
        let bounds = NSRect(x:0,y:0,width:1160,height:920)
        let window = NSWindow(contentRect:bounds,styleMask:.borderless,backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        let web = WKWebView(frame:bounds, configuration:cfg)
        window.contentView = web
        web.load(URLRequest(url:URL(string:"http://127.0.0.1:\(port)/?mode=pdf#key=\(key)")!))
        Task { @MainActor in
            defer { window.close() }
            do {
                for (label, predicate) in [
                    ("displayReady", "!!document.querySelector('#pdf-scroll') && !document.querySelector('#editor-host')"),
                    ("displayLoaded", "!!document.querySelector('#pdf-scroll canvas') && document.querySelector('#pdf-scroll')?.textContent.includes('cycle')"),
                    ("displayUpdated", "document.querySelector('#pdf-scroll')?.textContent.includes('Revised')")
                ] {
                    // Charge the rendering deadline only once the test host initiates
                    // this operation. simctl screenshots on the host can take minutes.
                    if label != "displayReady" {
                        let signal = folder.appending(path: label == "displayLoaded" ? "requestCompile" : "requestUpdate")
                        let until = ContinuousClock.now + .seconds(300)
                        while !FileManager.default.fileExists(atPath: signal.path) {
                            if ContinuousClock.now > until { print("FAIL fixture", label); exit(1) }
                            try await Task.sleep(for: .milliseconds(180))
                        }
                    }
                    let deadline = ContinuousClock.now + .seconds(75)
                    while (try? await web.evaluateJavaScript(predicate)) as? Bool != true {
                        if ContinuousClock.now > deadline { print("FAIL",label); exit(1) }
                        try await Task.sleep(for:.milliseconds(180))
                    }
                    if label == "displayLoaded" {
                        let shot = try await web.takeSnapshot(configuration: nil)
                        if let raw = shot.tiffRepresentation, let image = NSBitmapImageRep(data:raw),
                           let jpg = image.representation(using:.jpeg,properties:[.compressionFactor:0.95]) {
                            try jpg.write(to:folder.appending(path:"Desktop.jpg"))
                        }
                    }
                    try Data("PASS".utf8).write(to:folder.appending(path:label))
                }
                print("PASS desktop browser PDF-only, iPad compile and desktop PDF replacement")
                exit(0)
            } catch { print("FAIL display runner"); exit(1) }
        }
        app.run()
    }
}
