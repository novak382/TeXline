import AppKit
import SwiftUI
import WebKit

/// Only compiled into the isolated, non-activating test bundle by test_mac.py.
@main @MainActor
struct MacSmoke {
    #if TEXLINE_STORE
    static let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    #else
    static let root = Bundle.main.bundleURL.deletingLastPathComponent()
    #endif
    static let log = root.appendingPathComponent("smoke.log")
    static let sample = root.appendingPathComponent("TeXline 测试 + 1")
    static var messages = ""
    static func record(_ text: String) {
        #if TEXLINE_STORE
        FileHandle.standardOutput.write(Data((text + "\n").utf8))
        #endif
        messages += text + "\n"
        try? Data(messages.utf8).write(to: log, options: .atomic)
    }
    static func prepare(_ cfg: WKWebViewConfiguration) {
        cfg.websiteDataStore = .nonPersistent()
        cfg.preferences.inactiveSchedulingPolicy = .none
        let errors = """
        window.testErrors = [];
        // Ordered-out NSWindows receive no display frames. Only the smoke runner supplies a clock.
        if (document.hidden) {
          window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 17);
          window.cancelAnimationFrame = clearTimeout;
        }
        window.testEvents = [];
        let receive;
        Object.defineProperty(window,'__texlineNativeReceive',{ get:()=>receive,set:fn=>{
            receive=payload=>{ if(payload.event) testEvents.push(payload.event); fn(payload); };
        } });
        window.addEventListener('error', e => testErrors.push(String(e.message || e.target.src || e.target.href)), true);
        window.addEventListener('unhandledrejection', e => testErrors.push(String(e.reason) + ' ' + e.reason?.stack));
        """
        cfg.userContentController.addUserScript(WKUserScript(source: errors, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    static func main() {
        #if TEXLINE_STORE
        try! FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try! FileManager.default.copyItem(at: Bundle.main.resourceURL!.appendingPathComponent("Sample"), to: sample)
        #endif
        record("Starting isolated AppKit test")
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let host = TeXlineMacController(fileService: FileAndWatchService(supportDirectory: root.appendingPathComponent("profile")))
        host.openExternalFile(path: sample.appendingPathComponent("main.tex").path)
        host.start()
        Task { @MainActor in
            do {
                #if TEXLINE_PAPER_TEST
                try await nativePaper(host, output: ProcessInfo.processInfo.environment["TEXLINE_SHOTS"]!)
                #else
                try await run(host)
                try await splitPreview(host)
                #endif
                record("PASS Mac AppKit + WKWebView")
                #if TEXLINE_STORE
                try? FileManager.default.removeItem(at: root)
                #endif
                exit(0)
            } catch {
                record("FAIL \(error.localizedDescription)")
                for slot in [host.editorSlot,host.pdfSlot].compactMap({$0}) {
                    let state = try? await slot.webView.evaluateJavaScript("JSON.stringify([location.href, document.readyState,window.testErrors,window.testEvents?.slice(-10),document.body?.innerText?.slice(0,600)])")
                    record("\(slot.role) ready=\(slot.bridge.isReady) \(state ?? "no JS")")
                }
                #if TEXLINE_STORE
                try? FileManager.default.removeItem(at: root)
                #endif
                exit(1)
            }
        }
        app.run()
    }
    static func expect(_ label: String, _ test: @MainActor () async throws -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(18)
        while ContinuousClock.now < end {
            if try await test() { record("PASS " + label); return }
            try await Task.sleep(for: .milliseconds(150))
        }
        throw RpcError.runtime(label + " timed out")
    }
    static func capture(_ web: WKWebView, _ name: String) async throws {
        // Both hidden build variants need the same WebKit paint boundary
        // before checking the foreground/background or taking a screenshot.
        #if TEXLINE_DIRECT
        let output = ProcessInfo.processInfo.environment["TEXLINE_SHOTS"]
        #else
        let output: String? = nil
        #endif
        guard output != nil || name.hasPrefix("Editor-") else { return }
        try await Task.sleep(for: .milliseconds(600))
        // Hidden windows do not advance the CSS animation timeline.
        _ = try await web.evaluateJavaScript("""
            document.getAnimations().forEach(a => {
              if (Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish();
              else { a.pause(); a.currentTime = 2400; }
            })
            """)
        try await Task.sleep(for: .milliseconds(150))
        let shot = try await web.takeSnapshot(configuration: nil)
        guard let output else { return }
        guard let data = shot.tiffRepresentation, let image = NSBitmapImageRep(data: data),
              let png = image.representation(using: .png, properties: [:]) else { throw RpcError.runtime(name) }
        try png.write(to: URL(fileURLWithPath: output).appendingPathComponent(name + ".png"))
    }

    static func run(_ host: TeXlineMacController) async throws {
        guard let editor = host.editorSlot else { throw RpcError.runtime("editor missing") }
        let w = editor.webView
        try await expect("app.init and CodeMirror open") {
            guard editor.bridge.isReady else { return false }
            return try await w.evaluateJavaScript("document.querySelector('.cm-content')?.innerText.includes('A small calculation')") as? Bool == true
        }
        func invokeMenu(_ command: String) throws {
            for menu in NSApp.mainMenu?.items.compactMap({ $0.submenu }) ?? [] {
                if let item = menu.items.first(where: { $0.representedObject as? String == command }) {
                    guard !item.keyEquivalent.isEmpty else { throw RpcError.runtime("no shortcut for " + command) }
                    menu.performActionForItem(at: menu.index(of: item))
                    return
                }
            }
            throw RpcError.runtime("missing command " + command)
        }
        #if TEXLINE_DIRECT
        if ProcessInfo.processInfo.environment["TEXLINE_CONTROL_TEST"] == "1" {
            let home = FileManager.default.homeDirectoryForCurrentUser
            guard home.resolvingSymlinksInPath() == root.appendingPathComponent("home", isDirectory: true).resolvingSymlinksInPath(),
                  host.localAgent.status()["port"] == .number(0),
                  host.localAgent.status()["enabled"] == .bool(false) else { throw RpcError.runtime("unsafe test profile or enabled by default") }
            record("PASS local agent off")
            try invokeMenu(",")
            try await expect("settings") {
                try await w.evaluateJavaScript("!!document.querySelector('.settings-rail-btn')") as? Bool == true
            }
            _ = try await w.evaluateJavaScript("[...document.querySelectorAll('.settings-rail-btn')].find(b=>b.textContent.includes('AI')).click()")
            try await expect("AI linkage loaded") {
                try await w.evaluateJavaScript("!!document.querySelector('[data-la-client=codex]:enabled')") as? Bool == true
            }
            try await capture(w, "AI-Linkage")
            for client in ["codex","cursor"] {
                for install in [true,false] {
                    _ = try await w.evaluateJavaScript("document.querySelector('[data-la-client=\(client)]').click()")
                    try await expect("config \(client) install=\(install)") {
                        try await w.evaluateJavaScript("document.querySelector('[data-la-client=\(client)]:enabled')?.classList.contains('is-remove')===\(install)") as? Bool == true
                    }
                    let path = home.appendingPathComponent(client == "codex" ? ".codex/config.toml" : ".cursor/mcp.json")
                    try FileManager.default.copyItem(at: path, to: root.appendingPathComponent("\(client)-\(install)"))
                    try FileManager.default.copyItem(at: path.appendingPathExtension("bak"), to: root.appendingPathComponent("\(client)-\(install).bak"))
                }
            }
            _ = try await w.evaluateJavaScript("document.querySelector('.la-row input').click();document.querySelector('#settings-done').click()")
            try await expect("local control running") { host.localAgent.status()["running"] == .bool(true) }
            for _ in 0..<900 {
                if FileManager.default.fileExists(atPath: root.appendingPathComponent("finish").path) {
                    host.localAgent.stop()
                    exit(0)
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw RpcError.runtime("control timeout")
        }
        #endif
        let reviewDir = root.appendingPathComponent("Review")
        try FileManager.default.createDirectory(at: reviewDir, withIntermediateDirectories: true)
        let ledger: [String: JSONValue] = [
            "docDir": .string(reviewDir.path), "relPath": .string("suggestions.json"),
            "expectedSha256": .string("__ABSENT__"), "content": .string(#"{"v":1,"suggestions":[]}"#)
        ]
        let service = host.agentService
        #if TEXLINE_DIRECT
        let tool = reviewDir.appendingPathComponent("codex")
        let fixture = #"""
        #!/bin/sh
        [ "$1" = exec ] || exit 1
        /usr/bin/grep -q "A small calculation" || exit 2
        echo diagnostic >&2
        printf '%s\n' '```texline-edits' '{"edits":[{"old":"A small calculation","replacement":"A compact calculation"},{"old":"is synthetic","replacement":"is modified"}]}' '```'
        """#
        try fixture.write(to: tool, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: tool.path)
        _ = host.texService.setBinDir(params: ["binDir": .string(reviewDir.path)])
        guard host.texService.resolveExecutable("codex") == tool.path else { throw RpcError.runtime("unisolated CLI") }
        try #"\documentclass{article}\begin{document}Sample\end{document}"#.write(
            to: reviewDir.appendingPathComponent("custom.tex"), atomically: true, encoding: .utf8)
        let custom = await service.runCustomCommand(params: ["executable": .string("pdflatex"),
            "args": .array([.string("-no-shell-escape"), .string("-interaction=batchmode"), .string("custom.tex")]),
            "workDir": .string(reviewDir.path)])
        guard custom["ok"] == .bool(true), custom["stdoutUtf8Valid"] == .bool(true),
              FileManager.default.fileExists(atPath: reviewDir.appendingPathComponent("custom.pdf").path) else {
            throw RpcError.runtime("custom build failed")
        }
        record("PASS custom command in isolated workDir")
        let invalid = await host.texService.remoteTest(params: ["host": .string("localhost"), "port": .number(0)])
        guard FileManager.default.isExecutableFile(atPath: "/usr/bin/ssh"),
              invalid["ok"] == .bool(false) else { throw RpcError.runtime("SSH path or validation") }
        record("PASS SSH executable and invalid port rejection without a connection")
        #endif
        let bytes = Data([0, 255, 13, 10, 42])
        var media: [String: JSONValue] = [
            "docDir": .string(reviewDir.path), "relPath": .string("图 1/a.png"),
            "bytesBase64": .string(bytes.base64EncodedString()), "expectedSha256": .string("__ABSENT__")
        ]
        let written = service.collabWriteFileBase64(params: media)
        guard written["ok"] == .bool(true) else { throw RpcError.runtime("Project asset write: \(written)") }
        let read = service.collabReadFileBase64(params: media)
        guard read["bytesBase64"] == media["bytesBase64"] else { throw RpcError.runtime("Project asset read: \(read)") }
        let listed = service.collabListProjectFiles(params: media)
        guard listed["files"]?.arrayValue?.contains(where: { $0["relPath"] == media["relPath"] }) == true
        else { throw RpcError.runtime("Project asset enumeration: \(listed)") }
        media["bytesBase64"] = .string("YQ==")
        guard service.collabWriteFileBase64(params: media)["conflict"] == .bool(true),
              service.collabReadFileBase64(params: media)["bytesBase64"] == .string(bytes.base64EncodedString())
        else { throw RpcError.runtime("Overwrote a concurrent figure") }
        try FileManager.default.createSymbolicLink(at: reviewDir.appendingPathComponent("outside"), withDestinationURL: root)
        for invalid in ["../main.tex", "outside/main.tex", "/file", "图 1//a.png"] {
            media["relPath"] = .string(invalid)
            guard service.collabReadFileBase64(params: media)["ok"] == .bool(false),
                  service.collabWriteFileBase64(params: media)["ok"] == .bool(false) else {
                throw RpcError.runtime("Invalid project path")
            }
        }
        let saved = service.collabWriteJson(params: ledger)
        let loaded = service.collabReadJson(params: ledger)
        guard saved["ok"] == .bool(true), saved["sha256"] != nil, saved["sha256"] == loaded["sha256"],
              loaded["content"] == ledger["content"],
              service.collabWriteJson(params: ledger)["conflict"] == .bool(true) else {
            throw RpcError.runtime("Review ledger round trip")
        }
        var revision = ledger
        revision["expectedSha256"] = loaded["sha256"]
        revision["content"] = .string(#"{"v":1,"suggestions":[{"id":"sample"}]}"#)
        guard service.collabWriteJson(params: revision)["ok"] == .bool(true),
              service.collabWriteJson(params: revision)["conflict"] == .bool(true) else {
            throw RpcError.runtime("Review ledger revision")
        }
        revision["relPath"] = .string("../outside.json")
        guard service.collabWriteJson(params: revision)["ok"] == .bool(false) else {
            throw RpcError.runtime("Unexpected review path")
        }
        record("PASS review ledger read, create, update and conflict protection")
        try invokeMenu("k")
        try await expect("command palette") {
            try await w.evaluateJavaScript("document.querySelector('#palette-backdrop.visible') !== null") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("""
            (()=>{const input=document.querySelector('#palette-input'); input.value='onboarding';
            input.dispatchEvent(new Event('input')); input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));})()
            """)
        try await expect("Mac guide opens") {
            try await w.evaluateJavaScript("document.querySelectorAll('.ob-tab-btn').length === 7") as? Bool == true
        }
        for language in ["en", "zh"] {
            _ = try await w.evaluateJavaScript("document.querySelector('.ob-lang-btn[data-lang=\(language)]').click()")
            for (i, topic) in ["workspace", "ai", "sync", "tables", "beamer", "focus"].enumerated() {
                _ = try await w.evaluateJavaScript("document.querySelectorAll('.ob-tab-btn')[\(i)].click()")
                try await expect("Mac SVG \(topic) \(language)") {
                    try await w.evaluateJavaScript("""
                        (()=>{const svg=document.querySelector('.ob-media-layer.active svg.ob-scene-\(topic)');
                        const box=svg?.getBoundingClientRect(), title=document.querySelector('#ob-title').textContent;
                        return !!box && box.width>0 && box.height>0 && !document.querySelector('video') &&
                            document.querySelector('.ob-lang-btn.active').dataset.lang==='\(language)' &&
                            /[一-龥]/.test(title)===('\(language)'==='zh') &&
                            ('\(topic)' !== 'focus' || title.includes('⇧⌘F'));})()
                        """) as? Bool == true
                }
                if i == 0 { try await capture(w, "Welcome-" + language) }
            }
        }
        _ = try await w.evaluateJavaScript("document.querySelector('#ob-close').click()")
        try await expect("Mac guide closes") {
            try await w.evaluateJavaScript("document.querySelector('#onboarding-backdrop') === null") as? Bool == true
        }

        // Native loopback listener with in-memory pairing in all smoke variants.
        do {
            try invokeMenu("ipadRemote")
            try await expect("Mac iPad command opens sharing panel") {
                try await w.evaluateJavaScript("document.querySelector('#ipr-start')?.disabled === false") as? Bool == true
            }
            _ = try await w.evaluateJavaScript("document.querySelector('#ipr-start').click()")
            try await expect("local companion shows QR after explicit start") {
                if let code = host.ipadSharing.control(["op": .string("status")])["error"]?.stringValue {
                    throw RpcError.runtime("companion error: " + code)
                }
                return try await w.evaluateJavaScript("document.querySelector('#ipr-code img')?.naturalWidth > 0") as? Bool == true
            }
            let query: [String: JSONValue] = ["op": .string("status"), "file": .string(sample.appendingPathComponent("main.tex").path), "host": .string("127.0.0.1")]
            let uri = host.ipadSharing.control(["op": .string("pair")])["uri"]?.stringValue ?? ""
            guard host.ipadSharing.control(query)["saved"] == .bool(false),
                  let token = URLComponents(string: uri)?.queryItems?.first(where: { $0.name == "token" })?.value else {
                throw RpcError.runtime("premature save or missing pairing")
            }
            var request = URLRequest(url: URL(string: "ws://127.0.0.1:17921/ws")!)
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            let peer = URLSession.shared.webSocketTask(with: request)
            peer.resume()
            try await peer.send(.string(#"{"id":1,"method":"app.init","params":{}}"#))
            guard case let .string(reply) = try await peer.receive(), JSONValue.parse(string: reply)?["result"]?["role"] == .string("editor") else {
                throw RpcError.runtime("bad handshake")
            }
            try await expect("paired session dismisses QR and remembers after authentication") {
                guard host.ipadSharing.control(query)["saved"] == .bool(true) else { return false }
                return try await w.evaluateJavaScript("!document.querySelector('#ipad-remote')") as? Bool == true
            }
            let params: [String: JSONValue] = ["filePath": .string(sample.appendingPathComponent("cycle.tex").path),
                "engine": .string("pdflatex"), "includeSynctex": .bool(true), "writeBack": .bool(true)]
            let requestBody = JSONValue.object(["id": .number(2), "method": .string("tex.compile"), "params": .object(params)])
            try await peer.send(.string(requestBody.toJSONString()))
            while case let .string(message) = try await peer.receive() {
                guard let response = JSONValue.parse(string: message), response["id"] == .number(2) else { continue }
                guard response["result"]?["ok"] == .bool(true) else { throw RpcError.runtime("remote typeset failed") }
                break
            }
            try await expect("managed compile opens the native Mac PDF viewer") {
                guard host.presentedPDF.hasSuffix("/cycle.pdf"), let pdf = host.pdfSlot, pdf.bridge.isReady else { return false }
                return try await pdf.webView.evaluateJavaScript("document.querySelector('.pdf-page-wrap canvas')?.width > 0") as? Bool == true
            }
            _ = host.closePdfWindow()
            _ = host.ipadSharing.control(["op": .string("stop")])
            peer.cancel(with: .goingAway, reason: nil)
            try await Task.sleep(for: .milliseconds(400))
            try invokeMenu("ipadRemote")
            try await expect("quick reconnect reuses only the accepted credential") {
                host.ipadSharing.control(["op": .string("pair")])["uri"] == .string(uri)
            }
            _ = try await w.evaluateJavaScript("document.querySelector('#ipr-stop').click()")
            try await expect("stop returns to idle") {
                try await w.evaluateJavaScript("document.querySelector('#ipr-start')?.disabled === false") as? Bool == true
            }
            _ = try await w.evaluateJavaScript("document.querySelector('#ipr-forget').click()")
            try await expect("forget clears local pairing") {
                host.ipadSharing.control(query)["hasPair"] == .bool(false)
            }
            _ = try await w.evaluateJavaScript("document.querySelector('.ipad-remote-dialog [data-close]').click()")
            try await Task.sleep(for: .milliseconds(300))
        }
        try invokeMenu("engine")
        let menus = editor.bridge.menuPresenter
        try await expect("keyboard opens native engine menu with checked state") {
            guard let menu = menus.menu, menu.item(withTitle: "pdfLaTeX") != nil,
                  menu.items.contains(where: { $0.state == .on }) else { return false }
            return try await w.evaluateJavaScript("getComputedStyle(document.getElementById('popover-engine')).visibility==='hidden'") as? Bool == true
        }
        guard let menu = menus.menu, let item = menu.item(withTitle: "pdfLaTeX") else { throw RpcError.runtime("menu") }
        menu.performActionForItem(at: menu.index(of: item))
        try await expect("AppKit menu action selects pdfLaTeX in WebKit") {
            try await w.evaluateJavaScript("!document.querySelector('.popover.visible') && document.body.innerText.includes('pdfLaTeX')") as? Bool == true
        }
        try invokeMenu("projectMenu")
        try await expect("project menu uses native file commands") {
            menus.menu?.items.contains(where: { $0.keyEquivalent == "o" }) == true
        }
        menus.finish(0)
        try invokeMenu("paperMap")
        try await expect("native Paper Map menu opens the current document") {
            try await w.evaluateJavaScript("!!document.querySelector('.paper-map-open [data-pm-node]')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.querySelector('[data-pm-depth=relations]').click()")
        try await expect("Paper Map relations") {
            try await w.evaluateJavaScript("!!document.querySelector('.paper-map[data-level=relations] [data-pm-node]')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.querySelector('[data-pm-action=detach]').click()")
        try await expect("independent Paper Map receives graph") {
            guard let map = host.mapSlot else { return false }
            return try await map.webView.evaluateJavaScript("!!document.querySelector('.pm-window [data-pm-node]')") as? Bool == true
        }
        guard let detached = host.mapSlot else { throw RpcError.runtime("missing map window") }
        try await capture(detached.webView, "Paper-Map")
        let auxiliary = NSRect(x:-1800,y:-920,width:1800,height:920)
        guard let columns = WorkspaceFrames.columns(in:auxiliary, count:3),
              columns[0].minX == auxiliary.minX, columns[2].maxX == auxiliary.maxX,
              columns[1].minX - columns[0].maxX == 8, columns[2].minX - columns[1].maxX == 8,
              WorkspaceFrames.columns(in:NSRect(x:0,y:0,width:900,height:700), count:3) == nil,
              WorkspaceFrames.fit(NSRect(x:4500,y:900,width:2200,height:1300),
                                  in:auxiliary, minimum:.zero) == auxiliary
        else { throw RpcError.runtime("workspace screen geometry") }
        let menuItems = NSApp.mainMenu?.items.flatMap { $0.submenu?.items ?? [] } ?? []
        for command in ["quickLook", "focusSource", "focusPDF", "focusMap", "tileWorkspace", "restoreWorkspace"] {
            guard let item = menuItems.first(where:{ $0.representedObject as? String == command }),
                  !item.keyEquivalent.isEmpty, item.target === host,
                  host.validateMenuItem(item) == (command == "focusPDF" ? host.pdfSlot != nil : command != "restoreWorkspace")
            else { throw RpcError.runtime("native workspace menu " + command) }
        }
        let savedFile = sample.appendingPathComponent("main.tex")
        guard let source = SavedFilePreview.file(savedFile.path, source:true),
              source.path == savedFile.standardizedFileURL.path, SavedFilePreview.file(savedFile.path, source:false) == nil,
              SavedFilePreview.file(sample.path, source:true) == nil, SavedFilePreview.file("main.tex", source:true) == nil
        else { throw RpcError.runtime("Quick Look source validation") }
        #if TEXLINE_DIRECT
        guard let panel = SavedFilePreview.make(file:source, relativeTo:editor.window, title:"Saved Version"),
              !panel.isVisible, panel.title.hasSuffix("main.tex") else { throw RpcError.runtime("Quick Look panel") }
        panel.close()
        try invokeMenu("quickLook")
        guard let quickLook = host.previewPanel,
              !quickLook.isVisible, quickLook.title.hasSuffix("main.tex")
        else { throw RpcError.runtime("Quick Look saved source action") }
        quickLook.cancelOperation(nil)
        guard host.previewPanel == nil else { throw RpcError.runtime("Quick Look Escape") }
        try invokeMenu("quickLook")
        guard let secondPreview = host.previewPanel, secondPreview !== quickLook, !secondPreview.isVisible
        else { throw RpcError.runtime("Quick Look did not reopen") }
        try invokeMenu("quickLook")
        guard host.previewPanel == nil else { throw RpcError.runtime("Quick Look toggle") }
        #endif
        record("PASS native workspace commands, external display bounds and saved file preview validation")
        let mapDispatcher = RpcDispatcher(controller: host)
        do {
            _ = try await mapDispatcher.dispatch(RpcRequest(id: 77, method: "file.write", params: [:]), from: detached.bridge)
            throw RpcError.runtime("map has write access")
        } catch RpcError.unsupported(_) {}
        let obsolete: [String: JSONValue] = ["generation": .number(Double(detached.generation + 1)), "payload": .string("{}")]
        guard host.routeMap(obsolete, from: editor.bridge, close: true)["ok"] == .bool(false) else {
            throw RpcError.runtime("stale map close")
        }
        _ = try await detached.webView.evaluateJavaScript("document.querySelector('[data-pm-action=dock]').click()")
        try await expect("dock and dispose third window") {
            guard host.mapSlot == nil else { return false }
            return try await w.evaluateJavaScript("!!document.querySelector('.paper-map-open [data-pm-node]')") as? Bool == true
        }
        try invokeMenu("paperMap")
        try await expect("Paper Map returns to source") {
            try await w.evaluateJavaScript("!document.querySelector('.paper-map-open') && !document.querySelector('.cm-content').closest('[inert]')") as? Bool == true
        }
        let reopened = host.openMap(focus: false)
        guard let replacement = host.mapSlot, reopened["ok"] == .bool(true),
              replacement.generation != detached.generation,
              host.routeMap([:], from: detached.bridge, close: true)["ok"] == .bool(false)
        else { throw RpcError.runtime("map generation reused") }
        // Place the source wholly inside this display, then close a tiled sibling.
        // Restore must keep the source snapshot and retire only the closed generation.
        let paneCount = host.pdfSlot == nil ? 2 : 3
        if let area = (editor.window.screen ?? NSScreen.main)?.visibleFrame,
           let expected = WorkspaceFrames.columns(in:area, count:paneCount),
           let restore = menuItems.first(where:{ $0.representedObject as? String == "restoreWorkspace" }) {
            let previous = editor.window.frame
            editor.window.setFrame(area.insetBy(dx:65,dy:50), display:false)
            let before = editor.window.frame
            try invokeMenu("tileWorkspace")
            guard host.validateMenuItem(restore), abs(editor.window.frame.width - expected[0].width) <= 1
            else { throw RpcError.runtime("Window menu did not tile") }
            replacement.window.close()
            guard host.validateMenuItem(restore) else { throw RpcError.runtime("lost surviving frame snapshot") }
            try invokeMenu("restoreWorkspace")
            guard editor.window.frame == before, !host.validateMenuItem(restore)
            else { throw RpcError.runtime("workspace restore after map close") }
            editor.window.setFrame(previous, display:false)
            record("PASS native tile and restore after closing map")
        } else {
            replacement.window.close()
            record("SKIP native tile and restore on undersized display")
        }
        guard host.mapSlot == nil, detached.webView.window == nil, replacement.webView.window == nil
        else { throw RpcError.runtime("closed map still attached to a window") }
        try invokeMenu("scopeMenu")
        try await expect("section menu reflects full document selection") {
            let checked = menus.menu?.items.filter { $0.state == .on } ?? []
            return checked.count == 1 && ["Full", "全文"].contains(checked[0].title)
        }
        menus.finish(0)
        try invokeMenu("mainMenu")
        try await expect("native main menu includes nested file commands") {
            menus.menu?.items.contains(where: { section in
                section.submenu?.items.contains(where: { $0.keyEquivalent == "s" && $0.keyEquivalentModifierMask == .command }) == true
            }) == true
        }
        guard let edit = menus.menu?.items.compactMap({ $0.submenu }).first(where: {
            $0.items.contains { $0.keyEquivalent == "a" && $0.keyEquivalentModifierMask == .command }
        }), let selectAll = edit.items.first(where: { $0.keyEquivalent == "a" && $0.keyEquivalentModifierMask == .command }) else {
            throw RpcError.runtime("missing nested command")
        }
        edit.performActionForItem(at: edit.index(of: selectAll))
        try await expect("nested command runs against CodeMirror") {
            try await w.evaluateJavaScript("!document.querySelector('.popover.visible') && !window.getSelection().isCollapsed") as? Bool == true
        }
        try invokeMenu("context")
        try await expect("keyboard opens native editor context menu") {
            menus.menu?.items.contains(where: { $0.keyEquivalent == "a" && $0.keyEquivalentModifierMask == .command }) == true
        }
        menus.finish(0)
        try await expect("dismissing context menu restores editor focus") {
            try await w.evaluateJavaScript("document.activeElement.matches('.cm-content') && !document.querySelector('.popover.visible')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("""
            (()=>{const target=document.querySelector('.cm-content'), line=target.querySelectorAll('.cm-line')[2];
            target.focus(); const sel=window.getSelection();sel.collapse(line,line.childNodes.length);
            document.dispatchEvent(new Event('selectionchange'));})()

            """)
        try await expect("editor cursor leaves select-all") {
            try await w.evaluateJavaScript("window.getSelection().isCollapsed && !document.body.innerText.includes('已选择')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.execCommand('insertText',false,' % TeXline smoke')")
        try await Task.sleep(for: .milliseconds(400))
        try invokeMenu("s")
        try await expect("editor save to isolated project") {
            try String(contentsOf: sample.appendingPathComponent("main.tex"), encoding: .utf8).contains("% TeXline smoke")
        }
        try invokeMenu("compile")
        try await expect("MacTeX and second window") { host.pdfSlot?.bridge.isReady == true }
        guard let pdf = host.pdfSlot?.webView else { throw RpcError.runtime("PDF missing") }
        try await expect("PDF.js canvas and text layer") {
            try await pdf.evaluateJavaScript("document.querySelector('.pdf-page-wrap canvas')?.width > 0 && document.querySelectorAll('.pdf-text-layer span').length > 0") as? Bool == true
        }
        try await expect("local main PDF rendered before navigation") {
            try await pdf.evaluateJavaScript("document.body.innerText.includes('small calculation')") as? Bool == true
        }
        let modeMenu = NSApp.mainMenu?.items.compactMap(\.submenu)
            .first(where: { $0.title == "显示" })?.item(withTitle: "界面外观")?.submenu
        guard let modeMenu else { throw RpcError.runtime("appearance menu missing") }
        func choose(_ name: String) throws {
            guard let item = modeMenu.item(withTitle: name) else { throw RpcError.runtime(name) }
            modeMenu.performActionForItem(at: modeMenu.index(of: item))
            guard item.state == .on else { throw RpcError.runtime("selection " + name) }
        }
        func colors(_ label: String, _ dark: Bool, _ night: Bool) async throws {
            try await expect(label) {
                let match = "document.documentElement.classList.contains('theme-dark')===\(dark)"
                guard try await w.evaluateJavaScript(match) as? Bool == true else { return false }
                return try await pdf.evaluateJavaScript("""
                    \(match) && document.querySelector('.pdf-shell').classList.contains('pdf-night-mode')===\(dark) &&
                    getComputedStyle(document.querySelector('.pdf-page-wrap canvas')).filter.includes('invert')===\(night)
                    """) as? Bool == true
            }
        }
        func verifyInk(_ dark: Bool) async throws {
            let js = """
            (() => {
              const line = document.querySelector('#editor-host .cm-content .cm-line');
              const pane = document.querySelector('#editor-pane');
              if (!line || !pane) return false;
              const luminance = color => {
                const channels = color.match(/[0-9.]+/g).slice(0,3).map(s=>Number(s)/255);
                return channels.reduce((sum, c, i) => sum + [0.2126,0.7152,0.0722][i] *
                  (c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4),0);
              };
              for (const a of pane.getAnimations()) if (a.transitionProperty==='background-color') a.finish();
              const bg = luminance(getComputedStyle(pane).backgroundColor);
              const fg = luminance(getComputedStyle(line).color);
              return (fg>bg)===\(dark) && (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05)>=4.5;
            })()
            """
            let ink = try await w.evaluateJavaScript("""
                [getComputedStyle(document.querySelector('#editor-host .cm-content .cm-line')).color,
                 getComputedStyle(document.querySelector('#editor-pane')).backgroundColor].join(' on ')
                """)
            record("Editor colors: \(ink ?? "unavailable")")
            try await expect("editor prose contrast, dark=\(dark)") {
                try await w.evaluateJavaScript(js) as? Bool == true
            }
        }
        try choose("跟随系统")
        for slot in [editor, host.pdfSlot].compactMap({$0}) { slot.window.appearance = NSAppearance(named: .darkAqua) }
        try await colors("system dark on both windows leaves page white", true, false)
        _ = host.saveSettings(params: ["pdfPaperColor": .string("night")])
        try await colors("explicit inversion in dark UI", true, true)
        for slot in [editor, host.pdfSlot].compactMap({$0}) { slot.window.appearance = NSAppearance(named: .aqua) }
        try await colors("system light keeps night PDF", false, true)
        for slot in [editor, host.pdfSlot].compactMap({$0}) { slot.window.appearance = nil }
        try choose("深色")
        try await colors("manual dark menu applies live", true, true)
        _ = host.saveSettings(params: ["pdfPaperColor": .string("white")])
        try await colors("white paper stays white in manual dark", true, false)
        try await capture(w, "Editor-Dark")
        try await capture(pdf, "PDF-Dark")
        try await verifyInk(true)
        try choose("浅色")
        try await colors("manual light restores both windows", false, false)
        try await capture(w, "Editor-Light")
        try await capture(pdf, "PDF-Light")
        try await verifyInk(false)
        try choose("跟随系统")
        _ = try await w.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:\"'\",metaKey:true,cancelable:true}))")
        try await expect("forward SyncTeX highlight") {
            try await pdf.evaluateJavaScript("!!document.querySelector('.pdf-synctex-highlight')") as? Bool == true
        }
        _ = try await pdf.evaluateJavaScript("""
            (()=>{const span=[...document.querySelectorAll('.pdf-text-layer span')].find(s=>s.textContent.includes('j =')) ||
            document.querySelector('.pdf-synctex-highlight'); const r=span.getBoundingClientRect();
            span.closest('.pdf-page-wrap').dispatchEvent(new MouseEvent('click',{metaKey:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true}));})()
            """)
        try await expect("inverse SyncTeX returned to editor") {
            try await w.evaluateJavaScript("testEvents.includes('editor.inverseSync')") as? Bool == true
        }
        try await Task.sleep(for: .milliseconds(850))
        _ = try await pdf.evaluateJavaScript("""
            (()=>{const el=document.querySelector('.pdf-text-layer span'),r=el.getBoundingClientRect();
            el.dispatchEvent(new MouseEvent('dblclick',{clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true,cancelable:true}))})()
            """)
        try await expect("double click PDF body returns to editor") {
            try await w.evaluateJavaScript("testEvents.filter(x=>x==='editor.inverseSync').length>=2") as? Bool == true
        }
        _ = try await pdf.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'r',metaKey:true,altKey:true}))")
        try await expect("standalone PDF point to cite armed") {
            try await pdf.evaluateJavaScript("!!document.querySelector('.is-cite .pdf-lt-action')") as? Bool == true
        }
        _ = try await pdf.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))")
        for slot in [editor,host.pdfSlot].compactMap({$0}) {
            _ = await host.debugCapturePng(from: slot.bridge, params: ["path": .string(root.appendingPathComponent(slot.role + ".png").path)])
        }
        if AnyView.supportsNativeAppleLiquidGlass {
            try await expect("native glass dock replaces web dock") {
                guard pdf.subviews.contains(where: { $0 is NSHostingView<NativePdfLiquidGlassDock> }) else { return false }
                return try await pdf.evaluateJavaScript("getComputedStyle(document.querySelector('#pdf-float-dock')).display === 'none'") as? Bool == true
            }
        }
        try invokeMenu("moreMenu")
        try await expect("native PDF actions include Find") {
            host.pdfSlot?.bridge.menuPresenter.menu?.items.contains { $0.keyEquivalent == "f" } == true
        }
        host.pdfSlot?.bridge.menuPresenter.finish(0)
        try invokeMenu("viewMenu")
        try await expect("native PDF view menu shows current fit mode") {
            host.pdfSlot?.bridge.menuPresenter.menu?.items.contains(where: { $0.state == .on }) == true
        }
        host.pdfSlot?.bridge.menuPresenter.finish(0)
        try await expect("dismissed menu releases PDF hit testing") {
            try await pdf.evaluateJavaScript("""
                (()=>{const pane=document.getElementById('pdf-scroll'),r=pane.getBoundingClientRect();
                return !document.querySelector('.popover.visible') &&
                  pane.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()
                """) as? Bool == true
        }
        // A hidden window schedules no smooth scroll frames.
        _ = try await pdf.evaluateJavaScript("document.documentElement.classList.add('reduce-motion');document.head.appendChild(document.createElement('style')).textContent=':root.reduce-motion #pdf-scroll * { transition: none !important }'")
        let stroke = """
            (()=>{const pane=document.getElementById('pdf-scroll');
              for(let n=0;n<8;n++) pane.dispatchEvent(new WheelEvent('wheel',
                {bubbles:true,deltaX:45,deltaY:1,deltaMode:0}))})()
            """
        let page = "document.getElementById('pdf-page-input').value"
        try await expect("fit width allows horizontal navigation") {
            try await pdf.evaluateJavaScript("document.getElementById('pdf-scroll').scrollWidth <= document.getElementById('pdf-scroll').clientWidth + 2") as? Bool == true
        }
        _ = try await pdf.evaluateJavaScript(stroke)
        try await Task.sleep(for: .milliseconds(300))
        try await expect("one horizontal stroke advances just one page") {
            try await pdf.evaluateJavaScript(page) as? String == "2"
        }
        _ = try await pdf.evaluateJavaScript("window.__texlineCommand('prevPage')")
        try await expect("keyboard returns to preceding PDF page") {
            try await pdf.evaluateJavaScript(page) as? String == "1"
        }
        _ = try await pdf.evaluateJavaScript("""
            (()=>{window.beforeZoom=document.getElementById('pdf-zoom-label').textContent;
            const r=document.getElementById('pdf-scroll').getBoundingClientRect();
            for(const [mode,scale] of [['begin',1],['change',1.15],['end',1.15]])
                window.__texlineGesture(mode,r.x+r.width/2,r.y+r.height/2,scale)})()
            """)
        try await expect("zoom gesture reaches PDF.js") {
            try await pdf.evaluateJavaScript("beforeZoom !== document.getElementById('pdf-zoom-label').textContent") as? Bool == true
        }
        try await expect("zoomed PDF can pan across both edges") {
            try await pdf.evaluateJavaScript("""
                (()=>{const s=document.getElementById('pdf-scroll'); s.scrollLeft=0;
                const r=s.querySelector('.pdf-page-wrap').getBoundingClientRect();
                return s.scrollWidth>s.clientWidth+2 && r.left>=s.getBoundingClientRect().left})()
                """) as? Bool == true
        }
        try await Task.sleep(for: .milliseconds(450))
        _ = try await pdf.evaluateJavaScript(stroke)
        try await Task.sleep(for: .milliseconds(450))
        guard try await pdf.evaluateJavaScript(page) as? String == "1" else { throw RpcError.runtime("swipe stole pan") }
        record("PASS zoomed horizontal movement leaves page unchanged")
        _ = try await pdf.evaluateJavaScript("""
            (()=>{const r=document.getElementById('pdf-scroll').getBoundingClientRect();
             window.__texlineGesture('fit',r.x+60,r.y+100,1)})()
            """)
        try await expect("smart zoom returns to fit width") {
            try await pdf.evaluateJavaScript("beforeZoom === document.getElementById('pdf-zoom-label').textContent") as? Bool == true
        }
        if ProcessInfo.processInfo.environment["TEXLINE_SHOTS"] != nil {
            try invokeMenu("viewMenu")
            try await expect("native fit content action") {
                host.pdfSlot?.bridge.menuPresenter.menu?.items.contains { ["适合内容", "Fit Content"].contains($0.title) } == true
            }
            guard let views = host.pdfSlot?.bridge.menuPresenter.menu,
                  let fit = views.items.firstIndex(where: { ["适合内容", "Fit Content"].contains($0.title) }) else {
                throw RpcError.runtime("missing native fit content action")
            }
            views.performActionForItem(at: fit)
            try await expect("fit content") {
                try await pdf.evaluateJavaScript("!!document.querySelector('.pdf-fit-content')") as? Bool == true
            }
            try await capture(pdf, "Fit-Content")
        }
        try invokeMenu("focus")
        try await expect("focus hides native and web controls") {
            guard editor.window.standardWindowButton(.closeButton)?.isHidden == true else { return false }
            return try await w.evaluateJavaScript("document.getElementById('shell').classList.contains('focus-mode') && !document.querySelector('#chrome-top').getClientRects().length") as? Bool == true
        }
        try invokeMenu("focus")
        try await expect("restore native controls") {
            editor.window.standardWindowButton(.closeButton)?.isHidden == false
        }
        #if TEXLINE_DIRECT
        _ = try await w.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',code:'KeyA',metaKey:true,shiftKey:true,bubbles:true,cancelable:true}))")
        try await expect("assistant drawer") {
            try await w.evaluateJavaScript("!!document.querySelector('#ag-prompt-in')") as? Bool == true
        }
        try await capture(w, "Assistant")
        _ = try await w.evaluateJavaScript("""
            (()=>{let t=document.querySelector('#ag-prompt-in');t.value='Review this example';
            t.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#ag-send').click()})()
            """)
        try await expect("local CLI fixture returned verified edits") {
            try await w.evaluateJavaScript("!!document.querySelector('[data-apply-entry]')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.querySelector('[data-apply-entry]').click()")
        // Small batches start in the inline review bar. Its Details action
        // opens the list, where individual proposals have independent controls.
        try await expect("two inline AI suggestions") {
            try await w.evaluateJavaScript("""
                document.querySelectorAll('.cm-tc-ins.source-agent').length===2 &&
                document.querySelector('.review-comparison')?.parentElement.textContent.includes('1 / 2')
                """) as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.querySelector('.review-comparison').parentElement.lastElementChild.click()")
        try await expect("two pending AI suggestions") {
            try await w.evaluateJavaScript("document.querySelectorAll('[data-cact=accept]').length===2") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.querySelector('[data-cact=reject]').click()")
        try await expect("reject AI suggestion preserves text") {
            try await w.evaluateJavaScript("document.querySelectorAll('[data-cact=accept]').length===1 && document.querySelector('.cm-content').innerText.includes('small calculation') && document.querySelector('.cm-content').innerText.includes('is synthetic')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("document.querySelector('[data-cact=accept]').click()")
        try await expect("accept AI suggestion applies exactly one edit") {
            try await w.evaluateJavaScript("!document.querySelector('[data-cact=accept]') && /compact calculation/.test(document.querySelector('.cm-content').innerText)!==/is modified/.test(document.querySelector('.cm-content').innerText)") as? Bool == true
        }
        try invokeMenu("s")
        try await expect("disk contains one accepted edit, no rejected edit") {
            let text = try String(contentsOf: sample.appendingPathComponent("main.tex"), encoding: .utf8)
            let first = text.contains("A compact calculation") && text.contains("is synthetic")
            let second = text.contains("A small calculation") && text.contains("is modified")
            return first != second && text.contains("% TeXline smoke")
        }
        try invokeMenu("compile")
        try await expect("updated main PDF after accepting revision") {
            try await pdf.evaluateJavaScript("/compact calculation|is modified/.test(document.body.innerText)") as? Bool == true
        }
        try await Task.sleep(for: .milliseconds(800))
        try invokeMenu("compile")
        try await Task.sleep(for: .seconds(3))
        try await expect("light table compares actual builds") {
            try await pdf.evaluateJavaScript("(()=>{if(!document.querySelector('.pdf-lt-seg'))window.dispatchEvent(new KeyboardEvent('keydown',{key:'B',shiftKey:true}));return !!document.querySelector('.pdf-lt-seg')})()") as? Bool == true
        }
        _ = try await pdf.evaluateJavaScript("document.querySelector('.pdf-lt-exit').click()")
        _ = try await pdf.evaluateJavaScript("""
            (()=>{const el=[...document.querySelectorAll('.pdf-text-layer span')].find(s=>s.textContent.includes('(1)')) || [...document.querySelectorAll('.pdf-text-layer span')].find(s=>s.textContent.trim()==='j');
            const r=el.getBoundingClientRect();
            el.dispatchEvent(new MouseEvent('click',{metaKey:true,shiftKey:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true,cancelable:true}))})()
            """)
        try await expect("point to cite resolves equation in source") {
            try await pdf.evaluateJavaScript("(()=>{document.querySelector('.pdf-cite-picker-item')?.click();return !!document.querySelector('.pdf-cite-toast-code')})()") as? Bool == true
        }
        try invokeMenu("s")
        #endif
        host.emitToEditor(event: "app.openFile", data: .object(["path": .string(sample.appendingPathComponent("part.tex").path)]))
        try await expect("open second source tab") {
            try await w.evaluateJavaScript("document.getElementById('file-name').innerText.includes('part.tex')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("window.__texlineCommand('prevTab')")
        try await expect("previous tab without pointer") {
            try await w.evaluateJavaScript("document.getElementById('file-name').innerText.includes('main.tex')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("window.__texlineCommand('nextTab')")
        try await expect("next tab without pointer") {
            try await w.evaluateJavaScript("document.getElementById('file-name').innerText.includes('part.tex')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("""
            (()=>{const target=document.querySelector('.cm-content'),line=target.querySelector('.cm-line');
            target.focus(); window.getSelection().collapse(line,line.childNodes.length);
            document.execCommand('insertText',false,' % unsaved');})()
            """)
        try await Task.sleep(for: .milliseconds(350))
        func nativeTab(_ name: String) -> NSMenuItem? {
            let chooser = NSApp.windowsMenu?.items.first(where:{ $0.representedObject as? String == "openTabs" })
            return chooser?.submenu?.items.first(where:{ $0.title.contains(name) })
        }
        func chooseTab(_ name: String) throws {
            guard let item = nativeTab(name), let menu = item.menu, item.target === host,
                  item.keyEquivalentModifierMask == .command,
                  item.keyEquivalent == String(menu.index(of:item) + 1)
            else { throw RpcError.runtime("native tab shortcut " + name) }
            menu.performActionForItem(at:menu.index(of:item))
        }
        try await expect("dirty buffer mirrored by AppKit") {
            nativeTab("part.tex")?.state == .on && nativeTab("part.tex")?.title.hasSuffix("•") == true
                && editor.window.isDocumentEdited
        }
        try chooseTab("main.tex")
        try await expect("Window menu selects source and keeps unsaved sibling") {
            guard nativeTab("main.tex")?.state == .on, nativeTab("part.tex")?.title.hasSuffix("•") == true else { return false }
            return try await w.evaluateJavaScript("document.getElementById('file-name').innerText.includes('main.tex')") as? Bool == true
        }
        try chooseTab("part.tex")
        try await expect("native tab round trip retains buffer and one editor") {
            guard nativeTab("part.tex")?.state == .on, host.editorSlot?.webView === w, editor.window.isDocumentEdited else { return false }
            return try await w.evaluateJavaScript("!window.__texlineSelectTab('missing-buffer') && document.querySelector('.cm-content').innerText.includes('% unsaved')") as? Bool == true
        }
        _ = host.requestEditorClose()
        try await expect("dirty tab prompts before quit") {
            try await w.evaluateJavaScript("!!document.querySelector('#uc-cancel')") as? Bool == true
        }
        try chooseTab("main.tex")
        try await expect("close prompt defaults to Save") {
            try await w.evaluateJavaScript("document.activeElement.id==='uc-save' && document.getElementById('file-name').innerText.includes('part.tex')") as? Bool == true
        }
        _ = try await w.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',cancelable:true}))")
        try await Task.sleep(for: .milliseconds(350))
        try await expect("cancel preserves dirty text and window") {
            guard host.editorSlot != nil else { return false }
            return try await w.evaluateJavaScript("document.querySelector('.cm-content').innerText.includes('% unsaved') && !document.querySelector('#uc-save')") as? Bool == true
        }
        guard !editor.window.isVisible, host.pdfSlot?.window.isVisible == false else { throw RpcError.runtime("unexpected visible window") }
        _ = host.requestEditorClose()
        try await expect("second close request") {
            try await w.evaluateJavaScript("!!document.querySelector('#uc-save')") as? Bool == true
        }
        try invokeMenu("s")
        try await expect("save before closing both windows") {
            guard host.editorSlot == nil, host.pdfSlot == nil else { return false }
            return try String(contentsOf: sample.appendingPathComponent("part.tex"), encoding: .utf8).contains("% unsaved")
        }
        guard nativeTab("part.tex") == nil, w.window == nil
        else { throw RpcError.runtime("closed editor still attached to menu or window") }
    }

    // Exercise the shared iPad web layout on macOS, without claiming UIKit coverage.
    static func splitPreview(_ host: TeXlineMacController) async throws {
        let rpc = RpcDispatcher(controller: host)
        let bridge = TeXlineWebViewBridge(role: "editor", generation: 4) { request, source in
            if request.method == "app.init" {
                var data = host.appInit(from: source).objectValue!
                data["workspaceRoot"] = .string(sample.path)
                data["settings"] = .object(["windowLayoutMode": .string("single"),
                                            "singleWindowPdfVisible": .bool(true)])
                return .object(data)
            }
            return try await rpc.dispatch(request, from: source)
        }
        let config = TeXlineWebViewBridge.makeConfiguration(platform: "ipados", nativeGlass: false,
            distDirectory: Bundle.main.resourceURL?.appendingPathComponent("dist"),
            remotePdfFetcher: { path in
                guard path == sample.appendingPathComponent("main.pdf").path else { throw URLError(.badURL) }
                return try Data(contentsOf: URL(fileURLWithPath: path))
            }, bridge: bridge)
        prepare(config)
        let rect = NSRect(x: 0, y: 0, width: 1194, height: 834)
        let window = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let web = WKWebView(frame: rect, configuration: config)
        window.contentView = web
        bridge.webView = web
        defer {
            web.stopLoading()
            config.userContentController.removeScriptMessageHandler(forName: "texline")
            window.close()
        }
        web.load(URLRequest(url: URL(string: "texline-app://app/index.html")!))
        try await expect("iPad web layout opens split preview with controls") {
            guard bridge.isReady else { return false }
            return try await web.evaluateJavaScript("""
                !!document.querySelector('#emb-pdf-scroll canvas') && document.getElementById('emb-pdf-dock').getClientRects().length>0
                """) as? Bool == true
        }
        _ = try await web.evaluateJavaScript("window.__texlineCommand('switchPane')")
        try await expect("keyboard moves focus to split preview") {
            try await web.evaluateJavaScript("document.activeElement.id==='emb-pdf-scroll'") as? Bool == true
        }
        _ = try await web.evaluateJavaScript("window.__texlineCommand('viewMenu')")
        try await expect("split preview presents native checked View menu") {
            bridge.menuPresenter.menu?.items.contains { $0.state == .on } == true
        }
        bridge.menuPresenter.finish(0)
        _ = try await web.evaluateJavaScript("window.__texlinePencil('tools')")
        try await expect("Pencil command opens split preview actions") { bridge.menuPresenter.menu != nil }
        bridge.menuPresenter.finish(0)
        _ = try await web.evaluateJavaScript("window.__texlineCommand('switchPane')")
        try await expect("keyboard returns to editor from split preview") {
            try await web.evaluateJavaScript("document.activeElement.matches('.cm-content')") as? Bool == true
        }
        _ = try await web.evaluateJavaScript("window.__texlineCommand('split')")
        window.setContentSize(NSSize(width: 375, height: 760))
        try await expect("narrow tablet switches from split to reading without clipped commands") {
            try await web.evaluateJavaScript("""
                (()=>{const el=id=>document.getElementById(id);
                return innerWidth===375 && el('editor-pane').offsetWidth===0 &&
                    el('embedded-pdf-pane').offsetWidth>=360 &&
                    !document.querySelector('[data-pad=split]').offsetWidth &&
                    el('btn-main-menu').getBoundingClientRect().right <= innerWidth-50})()
                """) as? Bool == true
        }
        window.setContentSize(rect.size)
        try await expect("wide tablet restores requested split layout") {
            try await web.evaluateJavaScript("""
                document.getElementById('editor-pane').offsetWidth>380 && document.getElementById('embedded-pdf-pane').offsetWidth>380
                """) as? Bool == true
        }
        _ = try await web.evaluateJavaScript("window.__texlineCommand('source');document.documentElement.classList.add('pad-typing');document.querySelector('.cm-content').focus()")
        try await expect("software keyboard reveals LaTeX input strip") {
            try await web.evaluateJavaScript("document.getElementById('pad-keys').offsetHeight>=44") as? Bool == true
        }
        _ = try await web.evaluateJavaScript("document.querySelector('#pad-keys button:nth-child(4)').click()")
        try await expect("LaTeX input inserts paired dollar signs") {
            try await web.evaluateJavaScript("document.querySelector('.cm-content').textContent.includes('$$')") as? Bool == true
        }
    }
}
