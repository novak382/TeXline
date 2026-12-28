import SwiftUI
import WebKit

// WebKit owns glyph layout, selection and hit testing. Snapshot just the
// selected ink on content changes. Only a rect crosses on a caret scroll.
@MainActor final class PaperSurfaceBridge {
    private weak var web: WKWebView?
    private var host: PaperSurfaceHost?
    private var latest = 0
    private var anchor = CGPoint.zero
    private var pending: [String:JSONValue]?
    private var capturing = false
    private var matte: Task<CGImage?,Never>?
    private var removal: Task<Void,Never>?
    private static let pixelBudget = 2_500_000

    #if TEXLINE_PAPER_TEST
    static weak var testActive: PaperSurfaceBridge?
    private(set) var testCaptureCount = 0
    var testReleased: Bool { host == nil && !capturing && pending == nil && matte == nil }
    var testContact: (pressed:Bool, amount:CGFloat, dx:CGFloat, dy:CGFloat)? {
        guard let state = host?.model.contact else { return nil }
        return (state.pressed, state.amount, state.dx, state.dy)
    }
    #endif

    init(_ view: WKWebView) {
        web = view
        #if TEXLINE_PAPER_TEST
        Self.testActive = self
        #endif
    }

    func reset() {
        matte?.cancel()
        removal?.cancel()
        removal = nil
        pending = nil
        latest = 0
        host?.detach()
        host = nil
    }

    private enum Result: String {
        case ready, arrived, viewport, snapshot, budget, unsupported, stale
    }
    private func reply(_ id: Int, _ result: Result) {
        web?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('texline-ink',{detail:{revision:\(id),ok:\(result == .ready || result == .arrived),reason:'\(result.rawValue)'}}))", completionHandler: nil)
    }

    func receive(_ p: [String:JSONValue]) {
        let n = p.int("revision")
        guard n > 0, n <= 9007199254740991, let web else { return }
        if p.string("action") == "contact" {
            guard n == latest, let model = host?.model, model.visible,
                  let ink = model.ink, ink.revision == n else { return }
            let amount = CGFloat(p.double("amount"))
            let dx = CGFloat(p.double("dx")), dy = CGFloat(p.double("dy"))
            guard abs(amount) <= 1, abs(dx) <= 2, abs(dy) <= 2 else { return }
            let press = p.bool("pressed") && amount == 0
            let drag = press && !model.rail && !ink.strokes.isEmpty
            model.respond(model.reduce ? PaperContact() : PaperContact(
                amount:amount, pressed:press, hover:p.bool("hover") && amount == 0,
                dx:drag ? dx * ink.scale : 0, dy:drag ? dy * ink.scale : 0))
            return
        }
        if p.string("action") == "trace" {
            guard n == latest, let model = host?.model, model.ink?.revision == n,
                  let items = p["selected"]?.arrayValue, items.count <= 128 else { return }
            let next = Set(items.compactMap { $0.intValue })
            if next != model.traced { model.traced = next }
            return
        }
        if p.string("action") == "track" {
            guard n == latest, let model = host?.model, model.ink?.revision == n else { return }
            guard let (rect,_) = viewport(p,web),
                  abs(model.frame.width - rect.width) <= 0.5,
                  abs(model.frame.height - rect.height) <= 0.5 else {
                reply(n,.viewport)
                return
            }
            if rect == model.frame { return }
            anchor.x += rect.minX - model.frame.minX
            anchor.y += rect.minY - model.frame.minY
            model.show(rect,anchor:anchor,tracking:true)
            return
        }
        guard n > latest, ["handoff","glide","hide","show"].contains(p.string("action")) else { return }
        latest = n
        matte?.cancel()
        host?.model.respond(PaperContact(), immediate:true)
        pending = nil
        removal?.cancel()
        removal = nil
        if p.string("action") == "handoff" {
            // Invalidate outgoing captures now, but keep the last complete
            // frame while WebKit is still laying out the next scene.
            return
        } else if p.string("action") == "glide" {
            // The destination DOM stays invisible until the single native
            // foreground has reached it. A superseding revision cancels the
            // acknowledgement, even on reversal during the spring.
            guard let model = host?.model, model.visible, !model.reduce,
                  let (target,_) = viewport(p,web), model.ink != nil else {
                reply(n,.arrived)
                return
            }
            let from = model.frame
            // Reserve both glyph bounds before exposing the incoming DOM.
            // The short source lens must already cover the map's number
            // and title on the frame WebKit snapshots the taller card.
            let width = max(from.width,target.width)
            let height = max(from.height,target.height)
            let step = CGRect(x:target.midX-width/2,y:target.midY-height/2,width:width,height:height)
            // Shorter transfers in split windows need less travel time.
            // Keep the original spring for long cross-window transitions.
            let distance = hypot(target.midX - from.midX, target.midY - from.midY)
            let duration = min(0.24, 0.17 + Double(distance) * 0.00012)
            withAnimation(.spring(duration:duration,bounce:0.03),completionCriteria:.logicallyComplete) {
                // Advance past this projection's end to retract the old
                // network into its underline as the glyphs leave the node.
                model.phase += 1
                model.frame = step
            } completion: { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self, latest == n else { return }
                    reply(n,.arrived)
                }
            }
        } else if p.string("action") == "hide" {
            guard let host else { return }
            host.model.reduce = p.bool("reduce")
            host.model.retract(to: anchor)
            removal = Task { [weak self] in
                if !p.bool("reduce") { try? await Task.sleep(for:.milliseconds(180)) }
                guard !Task.isCancelled, let self, latest == n else { return }
                self.host?.detach()
                self.host = nil
                self.removal = nil
            }
        } else if p.string("action") == "show" {
            // Keep the last complete projection (including strokes) until
            // new foreground pixels and geometry can be committed together.
            pending = p
            pump()
        }
    }

    private func viewport(_ p: [String:JSONValue], _ web: WKWebView) -> (CGRect,CGFloat)? {
        let scale = web.bounds.width / CGFloat(p.double("viewport"))
        let r = CGRect(x:p.double("x")*scale,y:p.double("y")*scale,
                       width:p.double("w")*scale,height:p.double("h")*scale)
        guard (0.25...4).contains(scale), r.width >= 2, r.height >= 2,
              r.width*r.height <= 600_000, web.bounds.insetBy(dx:-1,dy:-1).contains(r),
              abs(web.bounds.height-p.double("height")*scale) <= 2 else { return nil }
        return (r,scale)
    }

    private func pump() {
        guard !capturing, let info = pending else { return }
        pending = nil
        capturing = true
        Task { [weak self] in
            guard let self else { return }
            let id = info.int("revision")
            let result = await capture(info,id)
            if id == latest { reply(id,result) }
            capturing = false
            pump()
        }
    }

    private func capture(_ p: [String:JSONValue], _ n: Int) async -> Result {
        guard let web, n == latest else { return .stale }
        guard let (rect,scale) = viewport(p,web) else { return .viewport }
        guard let raw = p["lines"]?.arrayValue, raw.count <= 128 else { return .unsupported }
        let lines = raw.compactMap { PaperStroke($0.objectValue ?? [:],scale:scale) }
        guard lines.count == raw.count else { return .unsupported }
        let cfg = WKSnapshotConfiguration()
        cfg.rect = rect
        cfg.afterScreenUpdates = true
        #if os(macOS)
        let density = web.window?.backingScaleFactor ?? 1
        #else
        let density = web.traitCollection.displayScale
        #endif
        // Refuse oversized backing stores *before* asking WebKit to allocate.
        guard ceil(rect.width*density) * ceil(rect.height*density) <= CGFloat(Self.pixelBudget) else { return .budget }
        #if TEXLINE_PAPER_TEST
        testCaptureCount += 1
        #endif
        guard let snapshot = try? await web.takeSnapshot(configuration:cfg), n == latest else { return .snapshot }
        #if os(macOS)
        let bitmap = snapshot.cgImage(forProposedRect:nil,context:nil,hints:nil)
        #else
        let bitmap = snapshot.cgImage
        #endif
        let dark = p.bool("dark")
        guard let bitmap else { return .snapshot }
        guard bitmap.height * bitmap.width <= Self.pixelBudget else { return .budget }
        let protected = (p["pictures"]?.arrayValue ?? []).prefix(12).map { item -> CGRect in
            let f = item.objectValue ?? [:]
            return CGRect(x:f.double("x"),y:f.double("y"),width:f.double("w"),height:f.double("h"))
        }
        // WebKit may return the preceding composited frame even with
        // afterScreenUpdates. The empty gutter to the right of the digits
        // belongs exclusively to the vector stroke, never the snapshot.
        let lead = lines.first(where: { $0.primary })?.points.first
        let exit = lead.map { point in
            CGRect(x:(point.x-rect.minX-0.7*scale)/rect.width,
                   y:(point.y-rect.minY-10*scale)/rect.height,
                   width:(rect.maxX-point.x+2*scale)/rect.width,
                   height:22*scale/rect.height)
        }
        let worker = Task.detached(priority:.userInitiated) {
            Self.foreground(bitmap,dark,protected,exit)
        }
        matte = worker
        let ink = await worker.value
        matte = nil
        guard n == latest else { return .stale }
        guard let ink else { return .snapshot }
        guard viewport(p,web)?.0 == rect else { return .viewport }
        #if os(iOS)
        guard web.superview != nil else { return .viewport }
        #endif
        let layer = host ?? PaperSurfaceHost(web)
        let new = host == nil
        host = layer
        let model = layer.model
        anchor = CGPoint(x:p.double("ax")*scale,y:p.double("ay")*scale)
        model.reduce = p.bool("reduce")
        let travel = p["travel"].flatMap { PaperStroke(["points":$0],scale:scale) }?.path()
        if new && !model.reduce {
            model.frame = CGRect(x:anchor.x-6,y:anchor.y-2,width:12,height:4)
            await Task.yield()
            guard n == latest else { return .stale }
        }
        if !model.traced.isEmpty { model.traced.removeAll() }
        model.rail = p.bool("rail")
        model.ink = PaperProjection(rect:rect,image:ink,strokes:lines,scale:scale,dark:dark,travel:travel,end:model.phase+1,revision:n)
        model.show(rect,anchor:anchor)
        return .ready
    }

    // Remove only the known neutral matte. Keep pixels inside photographs and
    // charts opaque. This runs off the main actor and never touches a TeX file.
    nonisolated private static func foreground(_ source: CGImage, _ dark: Bool, _ protected: [CGRect], _ exit: CGRect?) -> CGImage? {
        guard !Task.isCancelled else { return nil }
        let w = source.width, h = source.height
        let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let ctx = CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:4*w,
            space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:info), let bytes = ctx.data else { return nil }
        ctx.draw(source,in:CGRect(x:0,y:0,width:w,height:h))
        let pixels = bytes.assumingMemoryBound(to:UInt8.self)
        // Sort the protected spans once. Scanning only the gaps avoids a
        // temporary array per row and a rectangle search for every pixel.
        let bounds = CGRect(x:0,y:0,width:w,height:h)
        let keep = protected.map { $0.applying(.init(scaleX:CGFloat(w),y:CGFloat(h))).integral.intersection(bounds) }
            .filter { !$0.isEmpty && $0.minX.isFinite && $0.maxX.isFinite }
            .sorted { $0.minX < $1.minX }
        var visible = false
        func unmatte(_ y: Int, _ start: Int, _ end: Int) {
            for x in start..<end {
                let ptr = pixels.advanced(by:4*(y*w+x))
                if dark {
                    ptr[3] = max(ptr[0],ptr[1],ptr[2])
                } else {
                    let paper = min(ptr[0],ptr[1],ptr[2])
                    ptr[0] -= paper
                    ptr[1] -= paper
                    ptr[2] -= paper
                    ptr[3] = 255 - paper
                }
                if !visible && ptr[3] > 48 { visible = true }
            }
        }
        for y in 0..<h {
            if y % 16 == 0 && Task.isCancelled { return nil }
            var start = 0
            for area in keep where area.minY <= CGFloat(y) && CGFloat(y) < area.maxY {
                let left = Int(area.minX)
                if start < left { unmatte(y,start,left) }
                start = max(start,Int(area.maxX))
            }
            if start < w { unmatte(y,start,w) }
        }
        if let exit {
            // CSS uses a top-left origin, bitmap drawing uses bottom-left.
            let area = CGRect(x:exit.minX, y:1-exit.maxY, width:exit.width,height:exit.height)
            ctx.clear(area.applying(.init(scaleX:CGFloat(w),y:CGFloat(h))).integral)
        }
        // A stale all-matte WK frame cannot become the live glass.
        guard visible || !keep.isEmpty else { return nil }
        return ctx.makeImage()
    }
}
