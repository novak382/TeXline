import WebKit
import AppKit

@preconcurrency import ScreenCaptureKit
import AVFoundation

// Compiled only in the synthetic MacSmoke bundle. Capture this process's
// own editor window, never a display or an unrelated application.
@available(macOS 15.0, *)
private final class PaperMovie: NSObject, SCRecordingOutputDelegate, @unchecked Sendable {
    private let completed = AsyncStream<Void>.makeStream()
    private let stream: SCStream
    private var output: SCRecordingOutput?
    init(window: SCWindow) {
        let filter = SCContentFilter(desktopIndependentWindow:window)
        let cfg = SCStreamConfiguration()
        cfg.showsCursor = false
        cfg.ignoreShadowsSingleWindow = true
        cfg.capturesAudio = false
        cfg.minimumFrameInterval = CMTime(value:1,timescale:60)
        cfg.width = Int(window.frame.width) & ~1
        cfg.height = Int(window.frame.height) & ~1
        stream = SCStream(filter:filter, configuration:cfg, delegate:nil)
        super.init()
    }
    @MainActor static func begin(_ win:NSWindow, _ url:URL) async throws -> PaperMovie {
        let catalog = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly:true)
        guard let entry = catalog.windows.first(where: {
            Int($0.windowID) == win.windowNumber && $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier
        }) else { throw RpcError.runtime("test window unavailable") }
        let movie = PaperMovie(window:entry)
        let config = SCRecordingOutputConfiguration()
        config.outputURL = url
        config.outputFileType = .mp4
        config.videoCodecType = .h264
        let output = SCRecordingOutput(configuration:config,delegate:movie)
        movie.output = output
        try movie.stream.addRecordingOutput(output)
        try await movie.stream.startCapture()
        return movie
    }
    func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        completed.continuation.finish()
    }
    func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: any Error) {
        print("Recording failed",error)
        completed.continuation.finish()
    }
    @MainActor func end() async throws {
        try await stream.stopCapture()
        for await _ in completed.stream {}
        output = nil
    }
}

// Only ever linked into a disposable GitHub-hosted runner's test app.
extension MacSmoke {
    static func nativePaper(_ host: TeXlineMacController, output: String) async throws {
        guard let slot = host.editorSlot else { throw RpcError.runtime("editor missing") }
        let matrix = ProcessInfo.processInfo.environment["TEXLINE_PROBE_MATRIX"] == "1"
        let prefix = matrix ? "137-" : ""
        record("macOS reduce transparency \(NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency), reduce motion \(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)")
        let w = slot.webView
        let win = slot.window
        win.setContentSize(NSSize(width:1080,height:740))
        win.center()
        win.orderFrontRegardless()
        defer { win.orderOut(nil) }
        if ProcessInfo.processInfo.environment["TEXLINE_TREE"] == "1" {
            try await footprintScenario(host,w)
            return
        }
        func check(_ name:String,_ js:String) async throws {
            try await expect(name) { try await w.evaluateJavaScript(js) as? Bool == true }
        }
        func captureWindow(_ name:String) async throws {
            try await Task.sleep(for:.milliseconds(520))
            let process = Process()
            process.executableURL = URL(fileURLWithPath:"/usr/sbin/screencapture")
            process.arguments = ["-x","-o","-l",String(win.windowNumber), output + "/" + prefix + name + ".png"]
            try process.run()
            process.waitUntilExit()
            if process.terminationStatus != 0 { throw RpcError.runtime("window capture") }
        }
        func step(_ value:CGFloat) async throws {
            let js = """
            (()=>{const el=document.querySelector('[data-paper-ink=live]');
            const r=el.getBoundingClientRect(); return [r.left+r.width/2,r.top+r.height/2]})()
            """
            guard let center = try await w.evaluateJavaScript(js) as? [Double], center.count == 2 else { throw RpcError.runtime("point") }
            let point = CGPoint(x:center[0],y:center[1])
            AppleInteractions.gesture(w,kind:"begin",point:point)
            AppleInteractions.gesture(w,kind:"change",point:point,scale:value)
            AppleInteractions.gesture(w,kind:"end",point:point)
        }
        if matrix {
            // CodeMirror may restore line 137 before the test starts. The
            // title at line 12 is then outside the virtualized DOM.
            try await check("matrix fixture", """
              (() => {
                const scroller = document.querySelector('#editor-host .cm-scroller');
                if (!scroller) return false;
                if (scroller.scrollTop > 0) scroller.scrollTop = 0;
                return scroller.querySelector('.cm-content')?.innerText.includes('The spectrum of a cycle') === true;
              })()
              """)
        } else {
            try await check("cycle fixture", "document.querySelector('.cm-content')?.innerText.includes('(Pf)')")
        }
        _ = try await w.evaluateJavaScript("""
          window.paperLog = [];
          for (const kind of ['texline-ink','texline-ink-fallback']) window.addEventListener(kind, e => {
            window.paperLog.push([kind, e.detail, Math.round(performance.now())]);
            if (window.paperLog.length > 60) window.paperLog.shift();
          });
          true
          """)
        var finishMovie: (@MainActor () async throws -> Void)?
        defer {
            if let finishMovie { Task { @MainActor in try? await finishMovie() } }
        }
        let count = w.subviews.count
        recordPaperFootprint("before opening")
        do {
            _ = try await w.evaluateJavaScript("window.__texlineCommand('paperMap')")
            let single = "document.querySelectorAll('[data-paper-ink=live]').length===1"
            let eq = single+" && !!document.querySelector('.pm-focus[data-kind=equation][data-paper-ink=live]') && !!document.querySelector('.pm-connections[data-paper-wires=live]')"
            try await check("visible formula branch","!!document.querySelector('.pm-node[data-kind=equation]')")
            // A compile may invalidate the graph between two JS round trips.
            // Resolve and click once, in the same live scene.
            try await check("pick live branch", """
            (() => {
              const equation = document.querySelector('.pm-node[data-kind=equation]');
              if (!equation || !equation.getClientRects().length) return false;
              const target = equation.classList.contains('pm-focus')
                ? document.querySelector('[data-pm-depth=relations]') : equation;
              if (!target) return false;
              target.click();
              return true;
            })()
            """)
            try await check("picked equation",eq+" && !!document.querySelector('.paper-map[data-level=relations]')")
            _ = try await w.evaluateJavaScript("document.querySelector('[data-pm-depth=overview]').click()")
            try await check("native overview",eq+" && !!document.querySelector('.paper-map[data-level=overview]')")
            try await captureWindow("Paper-Overview")
            if #available(macOS 15.0, *), ProcessInfo.processInfo.environment["TEXLINE_MOVIE"] == "1" {
                let file = URL(fileURLWithPath:output).appendingPathComponent(prefix + "Paper.mp4")
                do {
                    let movie = try await PaperMovie.begin(win,file)
                    finishMovie = { try await movie.end() }
                    try await Task.sleep(for:.milliseconds(1050))
                } catch {
                    record("Window recording unavailable " + String(describing:error))
                }
            }
            try await step(1.25)
            try await check("native relations",eq+" && !!document.querySelector('.paper-map[data-level=relations]')")
            if matrix {
                try await check("137 underline", "document.querySelector('.pm-focus .pm-number').textContent==='137' && document.querySelector('path[data-pm-link]').getAttribute('d').includes('h13')")
            }
            try await captureWindow("Paper-Relations")
            if matrix {
                try await check("whole matrix within the selected node", """
                  (() => {
                    const m=document.querySelector('.pm-focus .po-display'), math=m?.querySelector('.katex-html');
                    if(!math) return false;
                    const r=m.getBoundingClientRect(), digits=[...math.querySelectorAll('.mtable .mord')].filter(n=>!n.children.length && /[01]/.test(n.textContent));
                    return digits.length===16 && digits.every(n=>{
                      const b=n.getBoundingClientRect();
                      return b.left>=r.left && b.right<=r.right && b.top>=r.top && b.bottom<=r.bottom;
                    });
                  })()
                """)
            }
            if matrix {
                let style = try await w.evaluateJavaScript("""
                  JSON.stringify([...document.querySelectorAll('.pm-focus .po-math,.pm-focus .katex,.pm-focus .mtable,.pm-focus .arraycolsep')].slice(0,6)
                    .map(n=>[n.className,n.style.cssText,getComputedStyle(n).fontSize,n.getBoundingClientRect()]))
                  """)
                record("Composited math \(String(describing:style))")
                let bounds = try await w.evaluateJavaScript("""
                  [...document.querySelectorAll('.pm-focus .katex-html .mtable .mord')]
                    .filter(n=>!n.children.length && /[01]/.test(n.textContent))
                    .map(n=>{const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})
                  """)
                guard let boxes = bounds as? [[Double]], boxes.count == 16 else { throw RpcError.runtime("matrix bounds") }
                try JSONEncoder().encode(boxes).write(to: URL(fileURLWithPath:output).appendingPathComponent("matrix.json"))
            }
            let metrics = try await w.evaluateJavaScript("""
              (()=>{const f=document.querySelector('.pm-focus'), mark=f.querySelector('.pm-mark').getBoundingClientRect();
                return [mark.right,mark.top+mark.height/2,f.getBoundingClientRect().right,innerWidth,innerHeight]})()
              """)
            guard let numbers = metrics as? [Double],numbers.count==5 else { throw RpcError.runtime("line measurements") }
            try JSONEncoder().encode(numbers).write(to: URL(fileURLWithPath:output).appendingPathComponent(prefix+"line.json"))
            try await step(1.25)
            let live = single+" && !!document.querySelector('.tex-preview-lens[data-paper-ink=live]')"
            try await check("native formula",live)
            try await check("single unfilled outlined source node", """
            (() => {
              const card = document.querySelector('.pm-focus[data-paper-bare]');
              if (!card) return false;
              const css = getComputedStyle(card);
              const bounds = () => [card, card.querySelector('.pm-number'),card.querySelector('.pm-port')].map(n=>n.getBoundingClientRect().toJSON());
              if (css.outlineWidth !== '1px' || css.outlineStyle !== 'solid' ||
                  css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.boxShadow !== 'none') return false;
              const rects=JSON.stringify(bounds());
              card.style.outline='none';
              const same=rects===JSON.stringify(bounds());
              card.style.removeProperty('outline');
              return same && document.querySelectorAll('[data-paper-bare]').length===1;
            })()
            """)
            try await check("visible source and anchored glass", """
              (() => {
                const lens = document.querySelector('.tex-preview-lens[data-paper-ink=live]');
                const pane = document.querySelector('#editor-pane')?.getBoundingClientRect();
                const top = [...document.querySelectorAll('.cm-line')].find(l=>l.textContent.includes('eq:walk'))?.getBoundingClientRect();
                return !!(lens && top && pane && top.top>=pane.top && top.bottom<=pane.bottom &&
                    lens.getBoundingClientRect().left < pane.right);
              })()
            """)
            try await captureWindow("Paper-Equation")
            if ProcessInfo.processInfo.environment["TEXLINE_PROBE_TEX"] == "1" {
                _ = try await w.evaluateJavaScript("document.querySelector('.tex-preview-lens').click()")
                try await check("true TeX in same surface",live+" && !!document.querySelector('.tex-preview-lens[data-mode=tex] canvas')")
                try await captureWindow("Paper-TeX")
            }
            try await step(0.8)
            try await check("reverse to native relations",eq+" && !!document.querySelector('.paper-map[data-level=relations]')")
            if finishMovie != nil {
                try await Task.sleep(for:.milliseconds(850))
                try await step(0.8)
                try await check("reverse to overview",eq+" && !!document.querySelector('.paper-map[data-level=overview]')")
                try await Task.sleep(for:.milliseconds(850))
                try await step(1.25)
                try await check("second relations",eq+" && !!document.querySelector('.paper-map[data-level=relations]')")
                try await Task.sleep(for:.milliseconds(550))
                try await step(1.25)
                try await check("second formula",live)
                try await Task.sleep(for:.milliseconds(560))
                if ProcessInfo.processInfo.environment["TEXLINE_PROBE_TEX"] == "1" {
                    _ = try await w.evaluateJavaScript("document.querySelector('.tex-preview-lens[data-mode=draft]')?.click()")
                    try await check("second real TeX in same surface",live+" && !!document.querySelector('.tex-preview-lens[data-mode=tex] canvas')")
                }
                try await Task.sleep(for:.milliseconds(710))
                try await step(0.8)
                try await check("return from second formula",eq+" && !!document.querySelector('.paper-map[data-level=relations]')")
                try await Task.sleep(for:.milliseconds(800))
            }
            try await check("initial gestures kept native ink","!window.paperLog.some(r=>r[0]==='texline-ink-fallback')")
            try await exerciseContinuity(w)
            if let stopMovie = finishMovie {
                finishMovie = nil
                try await stopMovie()
            }
            record("Foreground events " + String(describing:try await w.evaluateJavaScript("JSON.stringify(window.paperLog)")))
            try await check("no native fallback","!window.paperLog.some(r=>r[0]==='texline-ink-fallback')")
            win.setContentSize(NSSize(width:780,height:650))
            try await Task.sleep(for:.milliseconds(420))
            try await check("live resize",eq)
            try await captureWindow("Paper-Narrow")
            _ = try await w.evaluateJavaScript("document.querySelector('.pm-node:not(.pm-focus):not([data-kind=equation])').click()")
            try await check("change selection",single+" && !!document.querySelector('.pm-focus:not([data-kind=equation])[data-paper-ink=live]')")
            try await captureWindow("Paper-Select")
            _ = try await w.evaluateJavaScript("window.__texlineCommand('paperMap')")
            try await check("map closed", "!document.querySelector('.paper-map-open,[data-paper-ink]')")
            try await expect("surface unmounted") { w.subviews.count <= count }
            try await expect("no retained paper host, queued snapshot or active capture") {
                PaperSurfaceBridge.testActive?.testReleased ?? true
            }
            recordPaperFootprint("after unmount")
            if !matrix {
                try await check("visible equation reference", """
                    (() => {
                      const ref = [...document.querySelectorAll('#editor-host .cm-line')]
                        .find(el => el.textContent.includes('eqref{eq:walk}'));
                      if (!ref) return false;
                      ref.scrollIntoView({block:'center'});
                      return true;
                    })()
                    """)
                try await Task.sleep(for:.milliseconds(460))
                try await check("hover resolved reference in CodeMirror", """
                    (() => {
                      const ref = [...document.querySelectorAll('#editor-host .cm-line')]
                        .find(el => el.textContent.includes('eqref{eq:walk}'));
                      if (!ref) return false;
                      const scan = document.createTreeWalker(ref,NodeFilter.SHOW_TEXT);
                      let i = ref.textContent.indexOf('eq:walk') + 2;
                      while (scan.nextNode()) {
                        const text = scan.currentNode;
                        if (i >= text.length) { i -= text.length; continue; }
                        const range = new Range();
                        range.setStart(text,i); range.setEnd(text,i+1);
                        const r = range.getBoundingClientRect();
                        const clientX=r.left+r.width/2, clientY=r.top+r.height/2;
                        const hit = document.elementFromPoint(clientX,clientY);
                        if (!ref.contains(hit)) return false;
                        hit.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX,clientY}));
                        return true;
                      }
                      return false;
                    })()
                    """)
                try await check("reference Line anchored", "!!document.querySelector('.pm-peek.po-traced .po-line path[d]')")
                _ = try await w.evaluateJavaScript("""
                    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Meta',metaKey:true,bubbles:true}));
                    document.querySelector('.pm-peek .po-content').click()
                    """)
                try await check("held preview with explicit references", "!!document.querySelector('.pm-peek.po-held .po-links:not([hidden]) button')")
                try await captureWindow("Paper-Peek")
                _ = try await w.evaluateJavaScript("""
                    document.dispatchEvent(new KeyboardEvent('keyup',{key:'Meta',bubbles:true}));
                    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
                    """)
                try await check("Escape dismissed held preview", "!document.querySelector('.pm-peek')")
            }
            try await check("no JavaScript errors","!window.testErrors.length")
        } catch {
            let state = try? await w.evaluateJavaScript("""
              JSON.stringify({events:window.paperLog,hidden:document.hidden,viewport:[innerWidth,innerHeight],depth:document.querySelector('.paper-map')?.dataset.level,
              math:[...document.querySelectorAll('.pm-focus .po-display,.pm-focus .po-math,.pm-focus .katex,.pm-focus .katex-html')].map(n=>[n.className,n.style.cssText,getComputedStyle(n).fontSize,n.getBoundingClientRect()]),
              nodes:[...document.querySelectorAll('.pm-node,.tex-preview-lens')].map(n=>[n.className,n.dataset,n.getBoundingClientRect()]),
              menus:document.querySelectorAll('.modal-backdrop.visible,.popover.visible,.pm-actions').length,errors:window.testErrors})
              """)
            record("Native projection state \(String(describing:state)) \(w.bounds)")
            try? await captureWindow("Paper-Error")
            throw error
        }
    }
}
