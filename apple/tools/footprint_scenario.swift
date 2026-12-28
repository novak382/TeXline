import AppKit
import WebKit

// Included only in the hosted memory harness. Keep the same workload on both builds.
extension MacSmoke {
    static func footprintScenario(_ host: TeXlineMacController, _ w: WKWebView) async throws {
        func mark(_ name: String, _ ms: Int = 0) async throws {
            record("TREE " + name)
            if ms > 0 { try await Task.sleep(for: .milliseconds(ms)) }
        }
        func wait(_ name: String, _ expression: String) async throws {
            try await expect(name) { try await w.evaluateJavaScript(expression) as? Bool == true }
        }
        func command(_ action: String) async throws {
            _ = try await w.evaluateJavaScript("window.__texlineCommand('\(action)')")
        }
        func openMap() async throws {
            try await command("paperMap")
            try await wait("mounted map","!!document.querySelector('.paper-map .pm-focus[data-paper-ink=live]')")
        }
        func closeMap() async throws {
            try await command("paperMap")
            try await wait("map removed","!document.querySelector('.paper-map,[data-paper-ink]')")
            try await expect("host released") { PaperSurfaceBridge.testActive?.testReleased ?? true }
        }
        try await wait("cycle source","document.querySelector('.cm-content')?.innerText.includes('(Pf)') === true")
        try await mark("settle",1200)
        try await mark("editor",1600)
        try await mark("mapOpen")
        try await openMap()
        try await mark("map",1400)
        try await mark("relations")
        _ = try await w.evaluateJavaScript("""
            (() => {
              const eq = document.querySelector('.pm-node[data-kind=equation]');
              if (!eq) throw Error("no formula");
              (eq.classList.contains('pm-focus') ? document.querySelector('[data-pm-depth=relations]') : eq).click()
            })()
            """)
        try await wait("relation","!!document.querySelector('.paper-map[data-level=relations] .pm-focus[data-kind=equation][data-paper-ink=live]')")
        try await Task.sleep(for:.milliseconds(500))
        try await mark("pinch")
        _ = try await w.evaluateJavaScript("""
            (() => {
              const b = document.querySelector('.pm-focus').getBoundingClientRect();
              const pinch = (k,s) => window.__texlineGesture(k,b.x+b.width/2,b.y+b.height/2,s);
              const samples = [];
              let begin, last;
              window.pinchResult = null;
              function frame(t) {
                if (!begin) { begin=t; pinch('begin',1); }
                if (last) samples.push(t-last);
                last=t;
                const p=Math.min(3,(t-begin)/1500);
                pinch('change', 1+0.08*Math.sin(p*Math.PI*4));
                if(p<3) requestAnimationFrame(frame);
                else { pinch('end',1); window.pinchResult=JSON.stringify(samples); }
              }
              requestAnimationFrame(frame);
            })()
            """)
        try await wait("complete gesture", "!!window.pinchResult")
        let frames = try await w.evaluateJavaScript("window.pinchResult") as? String ?? "[]"
        record("FRAMES " + frames)
        try await wait("reversible pinch returned to relation","!!document.querySelector('.paper-map[data-level=relations] .pm-focus[data-kind=equation][data-paper-ink=live]')")
        try await mark("sourceOpen")
        _ = try await w.evaluateJavaScript("document.querySelector('[data-pm-depth=source]').click()")
        try await wait("selected equation","!!document.querySelector('.tex-preview-lens[data-paper-ink=live]')")
        try await mark("formula",1000)
        try await mark("previewTex")
        _ = try await w.evaluateJavaScript("document.querySelector('.tex-preview-lens').click()")
        try await wait("typeset formula","!!document.querySelector('.tex-preview-lens[data-mode=tex] canvas')")
        try await mark("typeset",1200)
        try await closeMap()
        try await mark("mapClosed",1800)
        for i in 1...6 {
            try await mark("cycles")
            try await openMap()
            try await Task.sleep(for:.milliseconds(420))
            try await closeMap()
            try await mark("closed\(i)",600)
        }
        try await mark("compile")
        let start = ContinuousClock.now
        try await command("compile")
        try await expect("fully rendered PDF") {
            guard let pdf = host.pdfSlot?.webView else { return false }
            return try await pdf.evaluateJavaScript("document.querySelector('.pdf-page-wrap canvas')?.width>0 && document.querySelectorAll('.pdf-text-layer span').length>0") as? Bool == true
        }
        record("COMPILE " + String(describing:start.duration(to:.now)))
        host.pdfSlot?.window.orderFrontRegardless()
        w.window?.orderFrontRegardless()
        try await mark("pdf",1800)
        try await mark("detach")
        try await openMap()
        _ = try await w.evaluateJavaScript("document.querySelector('[data-pm-action=detach]').click()")
        try await expect("third pane") {
            guard let map = host.mapSlot else { return false }
            return try await map.webView.evaluateJavaScript("!!document.querySelector('.pm-window [data-pm-node]')") as? Bool == true
        }
        host.mapSlot?.window.orderFrontRegardless()
        guard w.window?.isVisible == true, host.pdfSlot?.window.isVisible == true, host.mapSlot?.window.isVisible == true else {
            throw RpcError.runtime("three visible windows required")
        }
        try await mark("threeWindows",2000)
        host.mapSlot?.window.close()
        try await expect("closed detached map") { host.mapSlot == nil }
        try await mark("afterDetach",1300)
        host.pdfSlot?.window.close()
        try await expect("PDF closed") { host.pdfSlot == nil }
        try await mark("afterPDF",1400)
        // The single-buffer tab strip is unmounted. Use the normal menu command.
        try await command("closeTab")
        try await wait("blank buffer","document.querySelector('#editor-host .cm-content')?.textContent.trim()==='' && !document.querySelector('.paper-map')")
        try await mark("closedDoc",2200)
        try await mark("idle",15000)
        try await mark("idleEnd",1800)
        try await wait("no runtime errors","!window.testErrors.length")
        record("TREE finished")
    }
}
