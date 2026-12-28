import WebKit
import Foundation
import PencilKit
import PDFKit
import SwiftUI

// Compiled only into a disposable simulator copy with a separate bundle ID.
@MainActor
enum PadSmoke {
    static var pending: PaperReview?
    static var close: (() -> Void)?
    static let folder = URL.documentsDirectory
    static func record(_ label: String) {
        try? label.write(to: folder.appendingPathComponent("result"), atomically: true, encoding: .utf8)
    }
    static func transport() -> RemoteRpcTransport {
        guard FileManager.default.fileExists(atPath: folder.appending(path:"fixture.json").path) else { return RemoteRpcTransport() }
        let data = try! Data(contentsOf: folder.appendingPathComponent("fixture.json"))
        let profile = try! JSONDecoder().decode(CompanionProfile.self, from: data)
        // Only a newly created, disposable CoreSimulator device runs this code.
        let live = RemoteRpcTransport()
        precondition(!live.hasSavedProfile)
        var bad = profile
        bad.token = "invalid"
        live.saveAndConnect(bad)
        Task { @MainActor in
            for _ in 0..<100 {
                if case .error = live.connectionState { break }
                try? await Task.sleep(for: .milliseconds(200))
            }
            guard case .error = live.connectionState, !RemoteRpcTransport().hasSavedProfile else {
                record("FAIL invalid authentication")
                return
            }
            live.saveAndConnect(profile)
        }
        return live
    }
    static func checkpoint(_ name: String) async throws {
        record(name)
        // The host also waits for the desktop PDF, then invokes simctl.
        // Keep the external capture handshake independent from app deadlines.
        for _ in 0..<800 {
            if FileManager.default.fileExists(atPath: folder.appending(path: name).path) { return }
            try await Task.sleep(for: .milliseconds(150))
        }
        throw RpcError.runtime("missing screenshot " + name)
    }
    static func checkPageHistory(review: PaperReview) throws -> PaperReview {
        let doc = PDFDocument(data: review.file.bytes)!
        doc.insert(PDFPage(), at: 1)
        let test = ReviewFile(path: review.file.path, bytes: doc.dataRepresentation()!, page: 1,
                              workspace: review.file.workspace, host: "page-test") { _ in }
        let model = try PaperReview(file: test)
        let stale = try PaperReview(file:test)
        model.canvas.drawing = review.canvas.drawing
        model.markChanged()
        model.jump(to: 1)
        stale.canvas.drawing = PKDrawing(strokes:Array(review.canvas.drawing.strokes.prefix(1)))
        stale.markChanged()
        guard !stale.flush(), stale.conflictingInk, stale.canvas.drawing.strokes.count == 1,
              try PaperReview(file:test).canvas.drawing.strokes.count == 2 else {
            throw RpcError.runtime("overwrote ink from another window")
        }
        stale.discardConflictingInk()
        guard let shifted = review.document.page(at:0),
              InkCopy.initialPage(for:shifted,at:1,in:doc,pages:[0,1]) == 0 else {
            throw RpcError.runtime("shifted revision")
        }
        model.travel(forward: false)
        guard model.index == 0, !model.canvas.drawing.strokes.isEmpty else { throw RpcError.runtime("back lost ink") }
        model.travel(forward: true)
        guard model.index == 1, model.canvas.drawing.strokes.isEmpty else { throw RpcError.runtime("ink crossed pages") }
        var history = ReadingTrail<Int>()
        for page in 0..<80 { history.leave(page) }
        for page in (16..<80).reversed() {
            guard history.travel(from: page + 1, forward: false) == page else { throw RpcError.runtime("trail order") }
        }
        guard !history.canGoBack && history.canGoForward else { throw RpcError.runtime("trail bounds") }
        history.leave(16)
        guard !history.canGoForward else { throw RpcError.runtime("stale forward path") }
        var oldBytes = test.bytes
        oldBytes.append(10)
        let updated = try PaperReview(file: ReviewFile(path: test.path, bytes: oldBytes, page: 1, workspace: test.workspace, host: "page-test") { _ in })
        guard updated.canvas.drawing.strokes.isEmpty, let older = updated.older.first,
              try PDFDocument(data: updated.export(history: older))?.pageCount == 2 else {
            throw RpcError.runtime("wrong revision")
        }
        let circle = (0...48).map { i in
            let phase = Double(i) * Double.pi / 24
            return CGPoint(x: 80 + 36 * cos(phase), y: 60 + 18 * sin(phase))
        }
        guard let target = CircleInspector.center(of: circle), abs(target.x - 80) < 1,
              abs(target.y - 60) < 1, CircleInspector.center(of: Array(circle.prefix(25))) == nil,
              CircleInspector.center(of: circle + [CGPoint(x:CGFloat.nan,y:60)]) == nil,
              CircleInspector.center(of: Array(repeating:circle,count:11).flatMap { $0 }) == nil,
              CircleInspector.center(of: Array(circle.prefix(2))) == nil else {
            throw RpcError.runtime("Pencil target")
        }
        let source = InkSource(history: older)
        let match = try updated.planInkCopy(source)
        guard match.pages == [0], updated.inkPages.isEmpty,
              updated.canvas.drawing.strokes.isEmpty else { throw RpcError.runtime("ink comparison") }
        updated.turn(1)
        guard (try? updated.acceptInkCopy(match, from: 0)) == nil,
              updated.inkPages.isEmpty else { throw RpcError.runtime("stale ink plan") }
        updated.turn(-1)
        try updated.acceptInkCopy(match, from: 0)
        guard updated.canvas.drawing.strokes.count == 2, updated.inkPages == [0],
              (try? updated.acceptInkCopy(match, from: 0)) == nil,
              try PaperReview(file: updated.file).canvas.drawing.strokes.count == 2,
              try PaperReview(file: test).canvas.drawing.strokes.count == 2 else {
            throw RpcError.runtime("copy isolation")
        }
        updated.canvas.undoManager?.undo()
        guard updated.inkPages.isEmpty, try PaperReview(file: updated.file).inkPages.isEmpty,
              try PaperReview(file: test).inkPages == [0] else { throw RpcError.runtime("copy undo") }
        return model
    }
    static func ink(_ review: PaperReview, transport: RemoteRpcTransport) async throws {
        func stroke(_ points: [CGPoint], marker: Bool) -> PKStroke {
            let samples = points.enumerated().map { i, p in
                PKStrokePoint(location: p, timeOffset: Double(i) / 100, size: CGSize(width: marker ? 14 : 3.5, height: marker ? 14 : 3.5),
                              opacity: marker ? 0.4 : 1, force: 1, azimuth: 0, altitude: 1.5)
            }
            return PKStroke(ink: PKInk(marker ? .marker : .monoline, color: marker ? .systemYellow : .systemRed),
                            path: PKStrokePath(controlPoints: samples, creationDate: Date()))
        }
        let curve = (0...128).map { i in
            CGPoint(x: 298 + 88 * cos(Double(i) * Double.pi/64), y: 219 + 20 * sin(Double(i) * Double.pi/64))
        }
        let highlight = (0...117).map { CGPoint(x: 101 + $0, y: 150) }
        review.canvas.drawing = PKDrawing(strokes: [stroke(curve, marker: false), stroke(highlight, marker: true)])
        review.markChanged()
        guard review.flush() else { throw RpcError.runtime("save ink") }
        let restored = try PaperReview(file: review.file)
        guard !restored.hasCanvas, restored.inkPages == [0], let first = restored.document.page(at:0) else {
            throw RpcError.runtime("cold ink")
        }
        let reader = try restored.readerDocument()
        guard !restored.hasCanvas else { throw RpcError.runtime("reader created editing canvas") }
        if first.rotation == 0 && first.bounds(for:.cropBox) == first.bounds(for:.mediaBox) {
            guard reader === restored.document, let raw = restored.savedInk(on:0),
                  let overlay = ReaderInk(page:first,data:raw), overlay.loaded else {
                throw RpcError.runtime("cold ink overlay")
            }
            overlay.releaseImage()
            guard !overlay.loaded else { throw RpcError.runtime("ink image retained") }
            overlay.display()
            guard overlay.loaded else { throw RpcError.runtime("ink image lost") }
        }
        let standard = CGSize(width:612,height:792)
        let fit = MarkupPixels.size(page:standard,zoom:1,display:2)
        let enlarged = MarkupPixels.size(page:standard,zoom:18,display:3)
        guard fit.height > 0, fit.height < enlarged.height, enlarged.width * enlarged.height <= 7_500_000,
              enlarged.height <= 3200 else { throw RpcError.runtime("markup raster budget") }
        let data = try restored.export()
        guard restored.canvas.drawing.strokes.count == 2, let pdf = PDFDocument(data: data),
              pdf.pageCount == review.document.pageCount, pdf.string?.contains("cycle") == true,
              let notes = pdf.page(at: 0)?.annotations.filter({ $0.type == "Ink" }), notes.count == 2,
              notes.contains(where: { abs($0.bounds.midX - 298) < 3 }) else { throw RpcError.runtime("ink export") }
        if review.local != nil { return }
        try data.write(to: folder.appending(path: "review.pdf"))
        let page = try checkPageHistory(review: review)
        guard page.index == 1, page.canvas.drawing.strokes.isEmpty else { throw RpcError.runtime("page switch") }
        page.turn(-1)
        guard page.canvas.drawing.strokes.count == 2 else { throw RpcError.runtime("per-page ink") }
        await review.send(transport)
        guard review.notice.hasPrefix("已发送") else { throw RpcError.runtime("upload " + review.notice) }
        review.notice = ""
    }

    static func cold(_ library: LocalLibrary, review: Binding<PaperReview?>, transport: RemoteRpcTransport) async {
        guard !FileManager.default.fileExists(atPath: folder.appending(path:"fixture.json").path) else { return }
        do {
            precondition(!transport.profile.isConfigured && transport.workspaceID == nil)
            let url = folder.appending(path: "Graph theory.pdf")
            let original = try Data(contentsOf: url)
            let paper = try await library.importURL(url)
            let same = try await library.importURL(url)
            guard paper.local?.id == same.local?.id, library.papers.count == 1 else { throw RpcError.runtime("duplicate") }
            try await ink(paper, transport: transport)
            guard try Data(contentsOf: url) == original else { throw RpcError.runtime("source changed") }
            review.wrappedValue = paper
            try await checkpoint("OfflineReader")
            UserDefaults.standard.set("night", forKey: PadPaper.key)
            try await checkpoint("OfflineNight")
            UserDefaults.standard.set("white", forKey: PadPaper.key)
            close?()
            try await Task.sleep(for: .milliseconds(800))
            library.reload()
            guard library.pending.count == 1 else { throw RpcError.runtime("pending") }
            try await checkpoint("Library")
            record("ColdDone")
        } catch { record("FAIL cold " + error.localizedDescription) }
    }

    static func run(_ web: WKWebView, transport: RemoteRpcTransport) async {
        do {
            try "reduce transparency \(UIAccessibility.isReduceTransparencyEnabled), reduce motion \(UIAccessibility.isReduceMotionEnabled)".write(
                to:folder.appendingPathComponent("display.txt"),atomically:true,encoding:.utf8)
            func wait(_ label: String, _ predicate: String) async throws {
                record(label)
                for _ in 0..<180 {
                    if (try? await web.evaluateJavaScript(predicate)) as? Bool == true { return }
                    try await Task.sleep(for: .milliseconds(250))
                }
                let state = try? await web.evaluateJavaScript("""
                    JSON.stringify([innerWidth,innerHeight,visualViewport?.height,document.hidden,window.__TEXLINE_PAPER__,
                      document.querySelector('.paper-map')?.dataset.level,document.querySelector('.pm-focus')?.dataset,
                      document.querySelector('.pm-focus')?.getBoundingClientRect(),window.inkReplies,
                      !!document.querySelector('.modal-backdrop.visible,.popover.visible,.pm-actions,.pm-panel[data-find]'),
                      Array.from(document.querySelectorAll('[data-paper-ink],[data-paper-wires]'),e=>[e.className.baseVal||e.className,e.dataset])])
                    """)
                throw RpcError.runtime("\(label) \(web.bounds) \(web.scrollView.adjustedContentInset) \(state as? String ?? "-")")
            }
            let restoredLibrary = LocalLibrary()
            guard let pendingItem = restoredLibrary.pending.first, let target = DesktopTarget(transport), let liveID = transport.workspaceID else {
                throw RpcError.runtime("no draft after launch")
            }
            let localDraft = try restoredLibrary.open(pendingItem)
            guard localDraft.canvas.drawing.strokes.count == 2 else { throw RpcError.runtime("reopened local ink") }
            try await checkpoint("Send")
            try await localDraft.syncCopy(transport, to: target, workspace: liveID)
            let reopened = try restoredLibrary.open(pendingItem)
            try await reopened.syncCopy(transport, to: target, workspace: liveID)
            restoredLibrary.reload()
            guard restoredLibrary.pending.isEmpty, reopened.local?.receipt != nil else { throw RpcError.runtime("receipt") }
            try await wait("Opening", "document.querySelector('.cm-content')?.innerText.includes('The spectrum of a cycle')")
            _ = try await web.evaluateJavaScript("""
            (()=>{const target=document.querySelector('.cm-content'), line=target.querySelectorAll('.cm-line')[2];
            target.focus(); window.getSelection().collapse(line,line.childNodes.length);
            document.dispatchEvent(new Event('selectionchange'))})()
            """)
            try await Task.sleep(for: .milliseconds(500))
            _ = try await web.evaluateJavaScript("document.execCommand('insertText',false,' % Layout')")
            try await wait("Editing", "document.querySelector('.cm-content').innerText.includes('% Layout')")
            _ = try await web.evaluateJavaScript("window.__texlineCommand('s')")
            try await Task.sleep(for: .milliseconds(800))
            _ = try await web.evaluateJavaScript("window.__texlineCommand('source'); window.__texlineCommand('compile')")
            try await wait("Code only", "document.querySelector('#editor-pane').offsetWidth>innerWidth*0.9 && document.querySelector('[data-pad=source]').getAttribute('aria-pressed')==='true'")
            try await checkpoint("Code")
            _ = try await web.evaluateJavaScript("""
                (() => {
                  window.inkReplies = [];
                  window.addEventListener('texline-ink-fallback', e=>window.inkReplies.push(e.detail));
                  window.addEventListener('texline-ink', e => {
                    window.inkReplies.push(e.detail);
                    if (window.inkReplies.length>8) window.inkReplies.shift();
                  });
                  window.paperStep = delta => {
                    const el=document.querySelector('.tex-preview-lens[data-paper-ink=live],.pm-focus[data-paper-ink=live]');
                    const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
                    window.__texlineGesture('begin',x,y,1);
                    window.__texlineGesture('change',x,y,delta>0?1.24:0.8);
                    window.__texlineGesture('end',x,y,1);
                  };
                })()
                """)
            try await Task.sleep(for:.milliseconds(450))
            _ = try await web.evaluateJavaScript("window.__texlineCommand('paperMap')")
            try await wait("Map overview", "!!document.querySelector('.paper-map-open [data-pm-node]')")
            let projected = "document.querySelectorAll('[data-paper-ink=live]').length===1 && !!document.querySelector('.pm-focus[data-kind=equation][data-paper-ink=live]') && !!document.querySelector('.pm-connections[data-paper-wires=live]')"
            // A compile may invalidate the graph between two JS round trips.
            // Resolve and click once, in the same live scene.
            try await wait("pick live branch", """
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
            try await wait("Picked equation", projected + " && !!document.querySelector('.paper-map[data-level=relations]')")
            _ = try await web.evaluateJavaScript("document.querySelector('[data-pm-depth=overview]').click()")
            try await wait("Projected overview", projected + " && !!document.querySelector('.paper-map[data-level=overview]')")
            try await checkpoint("Overview")
            _ = try await web.evaluateJavaScript("window.paperStep(1)")
            try await wait("Map relations", "!!document.querySelector('.paper-map[data-level=relations] [data-pm-node]')")
            try await Task.sleep(for: .milliseconds(600))
            try await wait("Projected relations", projected)
            try await checkpoint("Map")
            _ = try await web.evaluateJavaScript("window.paperStep(1)")
            try await wait("Native formula", "document.querySelectorAll('[data-paper-ink=live]').length===1 && !!document.querySelector('.paper-map-near .tex-preview-lens[data-paper-ink=live], body:has(.paper-map-near) .tex-preview-lens[data-paper-ink=live]')")
            try await wait("Unfilled source outline", """
              (() => {
                const n = document.querySelector('.pm-focus[data-paper-bare]');
                if (!n) return false;
                const s = getComputedStyle(n);
                return s.outlineWidth==='1px' && s.outlineStyle==='solid' && s.boxShadow==='none' && s.backgroundColor==='rgba(0, 0, 0, 0)';
              })()
              """)
            try await checkpoint("Equation")
            _ = try await web.evaluateJavaScript("window.paperStep(-1)")
            try await wait("Reverse handoff", projected + " && !!document.querySelector('.paper-map[data-level=relations]')")
            try await Task.sleep(for:.milliseconds(420))
            _ = try await web.evaluateJavaScript("window.paperStep(-1)")
            try await wait("Reverse overview", projected + " && !!document.querySelector('.paper-map[data-level=overview]')")
            try await Task.sleep(for:.milliseconds(420))
            // Replay the event produced by a completed Pencil loop. The
            // contour recognizer is independently exercised in checkPageHistory.
            _ = try await web.evaluateJavaScript("""
              (() => {
                const n = document.querySelector('.pm-focus');
                window.loopNode = n.dataset.pmNode;
                const r = n.getBoundingClientRect();
                window.dispatchEvent(new CustomEvent('texline-pencil-inspect',
                  {detail:{x:r.left+r.width/2,y:r.top+r.height/2}}));
              })()
            """)
            try await wait("Pencil inspected selected equation", projected + " && document.querySelector('.paper-map')?.dataset.level === 'relations' && document.querySelector('.pm-focus')?.dataset.pmNode === window.loopNode")
            _ = try await web.evaluateJavaScript("window.paperStep(-1)")
            try await wait("Overview after Pencil", projected + " && !!document.querySelector('.paper-map[data-level=overview]')")
            try await Task.sleep(for:.milliseconds(420))
            _ = try await web.evaluateJavaScript("document.querySelector('.pm-node:not(.pm-focus):not([data-kind=equation])').click()")
            try await wait("Node changed", "!!document.querySelector('.pm-focus:not([data-kind=equation])[data-paper-ink=live]')")
            try await checkpoint("ChangedNode")
            _ = try await web.evaluateJavaScript("window.__texlineCommand('paperMap')")
            try await wait("Map closed", "!document.querySelector('.paper-map-open')")
            // Exercise the native bridge against an actual CodeMirror position.
            try await wait("Pencil source visible", """
              (() => {
                const line = [...document.querySelectorAll('#editor-host .cm-line')].find(el => el.textContent.includes('(Pf)'));
                if (!line) return false;
                line.scrollIntoView({block:'center'});
                const r = line.getBoundingClientRect();
                const x = r.left + 24, y = r.top + r.height / 2;
                if (!line.contains(document.elementFromPoint(x,y))) return false;
                window.padPoint = [x/innerWidth, y/innerHeight];
                return true;
              })()
              """)
            guard let point = try await web.evaluateJavaScript("window.padPoint") as? [Double], point.count == 2 else {
                throw RpcError.runtime("Pencil source coordinates")
            }
            CircleInspector.inspect(CGPoint(x:web.bounds.width * CGFloat(point[0]), y:web.bounds.height * CGFloat(point[1])), in:web)
            try await wait("Pencil source equation", projected + " && !!document.querySelector('.paper-map[data-level=relations]')")
            _ = try await web.evaluateJavaScript("window.__texlineCommand('paperMap')")
            try await wait("Close Pencil inspection", "!document.querySelector('.paper-map-open')")
            // The runner releases this checkpoint only after the desktop PDF has rendered.
            try await wait("Still code after PDF opened on desktop",
                           "document.querySelector('#embedded-pdf-pane').offsetWidth===0 && document.querySelector('#editor-pane').offsetWidth>innerWidth*0.9 && document.querySelector('[data-pad=source]').getAttribute('aria-pressed')==='true'")
            transport.chooseRole?("read")
            try await wait("Compiling", "document.querySelector('#emb-pdf-scroll canvas')?.width>0 && document.querySelectorAll('#emb-pdf-scroll .pdf-text-layer span').length>0")
            _ = try await web.evaluateJavaScript("document.activeElement.blur()")
            guard RemoteRpcTransport().profile == transport.profile else {
                throw RpcError.runtime("simulator keychain")
            }
            _ = try await web.evaluateJavaScript("document.querySelector('[data-pad=read]').click()")
            try await wait("Read", "document.querySelector('#editor-pane').offsetWidth===0 && document.querySelector('#embedded-pdf-pane').offsetWidth>innerWidth*0.9")
            // Cross-device fixtures may not share a current SyncTeX build.
            // Verify routing and conversion independently of inverse search.
            try await wait("Pencil PDF visible", "!!document.elementFromPoint(innerWidth/2,innerHeight*0.45)?.closest('#emb-pdf-scroll')")
            _ = try await web.evaluateJavaScript("""
                window.addEventListener('texline-pencil-inspect', ev => {
                    ev.stopImmediatePropagation();
                    const {x,y} = ev.detail;
                    window.padPDF = Math.abs(x - innerWidth/2) < 1 && Math.abs(y - innerHeight*0.45) < 1 &&
                        !!document.elementFromPoint(x,y)?.closest('#emb-pdf-scroll');
                }, {capture:true, once:true})
                """)
            CircleInspector.inspect(CGPoint(x:web.bounds.width/2,y:web.bounds.height*0.45),in:web)
            try await wait("Pencil PDF bridge", "window.padPDF === true")
            _ = try await web.evaluateJavaScript("window.__texlineCommand('paperMap')")
            try await wait("Map from PDF", "document.querySelector('.paper-map-open .pm-board')?.offsetWidth > 0")
            _ = try await web.evaluateJavaScript("document.querySelector('[data-pm-depth=source]').click()")
            try await wait("Map near", "document.querySelector('.paper-map-near #editor-host')?.offsetWidth > 0")
            _ = try await web.evaluateJavaScript("window.__texlineCommand('paperMap')")
            try await wait("Return to PDF", "!document.querySelector('.paper-map-open') && document.querySelector('#embedded-pdf-pane').offsetWidth > 0")
            guard AppleAppearance.current == .system, PadPaper.current == .white else { throw RpcError.runtime("iPad defaults") }
            // Let the code-to-reader transition finish before testing a separate appearance change.
            try await Task.sleep(for: .milliseconds(1500))
            // Confirm the very same page and viewport survive a system appearance change.
            _ = try await web.evaluateJavaScript("""
                (() => {
                    const scroll = document.getElementById('emb-pdf-scroll');
                    scroll.scrollTop = 80;
                    const y = scroll.scrollTop, canvas = scroll.querySelector('canvas');
                    window.samePaper = () => canvas === scroll.querySelector('canvas') && Math.abs(scroll.scrollTop - y) < 2;
                })()
                """)
            func captureAppearance(_ label: String) async throws {
                guard try await web.evaluateJavaScript("window.samePaper()") as? Bool == true else {
                    throw RpcError.runtime("PDF viewport changed on " + label)
                }
                if FileManager.default.fileExists(atPath: folder.appending(path: "captureAppearance").path) {
                    let image = try await web.takeSnapshot(configuration: nil)
                    try image.pngData()?.write(to: folder.appending(path: label + ".png"))
                }
                try await checkpoint(label)
            }
            try await checkpoint("ChangeSystem")
            try await wait("System dark", "matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.classList.contains('theme-dark') && getComputedStyle(document.querySelector('#emb-pdf-scroll canvas')).filter==='none'")
            try await captureAppearance("SystemDark")
            try await wait("System light", "!matchMedia('(prefers-color-scheme: dark)').matches && !document.documentElement.classList.contains('theme-dark')")
            try await captureAppearance("SystemLight")
            _ = try await web.evaluateJavaScript("document.getElementById('emb-pdf-scroll').scrollTop = 0")
            AppleAppearance.dark.select()
            try await wait("Dark workspace, original paper",
                           "document.documentElement.classList.contains('theme-dark') && getComputedStyle(document.querySelector('#emb-pdf-scroll canvas')).filter==='none'")
            try await checkpoint("DarkReader")
            AppleAppearance.light.select()
            var patch: [String: JSONValue] = ["pdfPaperColor": .string("night")]
            PadAppearance.consume(&patch)
            guard patch.isEmpty, PadAppearance.localSettings(["pdfPaperColor": .string("white")])["pdfPaperColor"] == .string("night")
            else { throw RpcError.runtime("paper leaked across devices") }
            try await wait("Light workspace, night paper",
                           "!document.documentElement.classList.contains('theme-dark') && getComputedStyle(document.querySelector('#emb-pdf-scroll canvas')).filter.includes('invert') && !document.querySelector('#emb-pdf-stage').classList.contains('pdf-night-mode')")
            try await checkpoint("NightReader")
            AppleAppearance.system.select()
            UserDefaults.standard.set("white", forKey: PadPaper.key)
            try await wait("System workspace", "window.__TEXLINE_APPEARANCE__==='system' && matchMedia('(prefers-color-scheme: dark)').matches===document.documentElement.classList.contains('theme-dark') && getComputedStyle(document.querySelector('#emb-pdf-scroll canvas')).filter==='none'")
            try await checkpoint("Reader")
            try await wait("Desktop update", "document.querySelector('#emb-pdf-scroll').textContent.includes('Revised')")
            _ = try await web.evaluateJavaScript("""
            (()=>{const page=document.querySelector('.pdf-page-wrap');
            for(const type of ['pointerdown','pointerup']) page.dispatchEvent(new PointerEvent(type,{pointerType:'touch',isPrimary:true,bubbles:true}))})()
            """)
            try await wait("Immersive", "document.querySelector('#chrome-top').offsetWidth===0 && document.querySelector('#emb-pdf-dock').offsetWidth===0")
            try await checkpoint("Paper")
            _ = try await web.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',cancelable:true}))")
            _ = try await web.evaluateJavaScript("document.querySelector('#btn-sidebar').click()")
            try await wait("Outline", "getComputedStyle(document.querySelector('#sidebar')).position==='absolute' && document.querySelector('#embedded-pdf-pane').offsetWidth>innerWidth*0.9")
            _ = try await web.evaluateJavaScript("document.querySelector('#pad-shade').click();document.querySelector('#pad-ink').click()")
            for _ in 0..<100 {
                if let review = pending {
                    try await ink(review, transport: transport)
                    let shelf = LocalLibrary()
                    try shelf.keep(review, transport: transport)
                    guard let offline = shelf.papers.first(where: { $0.origin != nil }), try shelf.open(offline).hasInk else {
                        throw RpcError.runtime("remote offline snapshot")
                    }
                    try await checkpoint("Ink")
                    close?()
                    break
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            guard pending != nil else { throw RpcError.runtime("markup did not open") }
            try await Task.sleep(for: .milliseconds(600))
            _ = try await web.evaluateJavaScript("window.__texlineCommand('source')")
            try await wait("Source", "document.querySelector('#editor-pane').offsetWidth>innerWidth*0.9 && document.querySelector('#embedded-pdf-pane').offsetWidth===0")
            _ = try await web.evaluateJavaScript("document.documentElement.classList.add('pad-typing');document.querySelector('.cm-content').focus()")
            try await wait("Keyboard strip", "document.querySelector('#pad-keys').offsetHeight>=44")
            _ = try await web.evaluateJavaScript("document.documentElement.classList.remove('pad-typing');document.activeElement.blur()")
            let id = transport.workspaceID
            record("Ready")
            for _ in 0..<200 {
                if case .error = transport.connectionState { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            guard case .error = transport.connectionState else { throw RpcError.runtime("no disconnect") }
            _ = try await web.evaluateJavaScript("""
                (()=>{const t=document.querySelector('.cm-content'); t.focus();
                window.getSelection().collapse(t.querySelectorAll('.cm-line')[3],1);
                document.dispatchEvent(new Event('selectionchange'))})()
                """)
            try await Task.sleep(for: .milliseconds(300))
            _ = try await web.evaluateJavaScript("document.execCommand('insertText',false,' % Offline')")
            try await wait("Offline draft", "document.querySelector('.cm-content').innerText.includes('% Offline')")
            do {
                _ = try await transport.call(method: "file.write", params: [:])
                throw RpcError.runtime("unexpected write")
            } catch where transport.connectionState != .connected && error.localizedDescription != "unexpected write" {}
            record("Restart")
            for _ in 0..<220 {
                if transport.connectionState == .connected { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            guard transport.workspaceID == id, transport.connectionState == .connected else {
                throw RpcError.runtime("no reconnect")
            }
            try await wait("Reconnected", "document.querySelector('.cm-content').innerText.includes('% Offline')")
            _ = try await transport.call(method: "app.init", params: [:])
            transport.requestWorkspaceClose = { [weak transport] in transport?.finishWorkspaceClose() }
            transport.forgetHost()
            guard !transport.profile.isConfigured, !RemoteRpcTransport().profile.isConfigured,
                  transport.connectionState != .connected else { throw RpcError.runtime("forget host") }
            record("PASS")
        } catch { record("FAIL " + error.localizedDescription) }
    }
}
