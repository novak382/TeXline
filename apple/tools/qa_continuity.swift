import AppKit
import WebKit
@preconcurrency import Darwin

// Only linked into test_mac.py paper. These are samples of the AppKit host,
// excluding WebContent and GPU processes. They aren't process-tree totals.
extension MacSmoke {
    static func recordPaperFootprint(_ label: String) {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        if result == KERN_SUCCESS {
            record("AppKit host \(label) phys_footprint=\(info.phys_footprint) resident=\(info.resident_size) bytes")
        } else {
            record("AppKit footprint unavailable (\(result))")
        }
    }

    // Inputs are synthetic. Exercise the actual gesture entry, WebKit hit
    // testing, projection bridge and SwiftUI model in a composed window.
    static func exerciseContinuity(_ web: WKWebView) async throws {
        guard let bridge = PaperSurfaceBridge.testActive else { throw RpcError.runtime("missing paper bridge") }
        func center() async throws -> CGPoint {
            let js = """
            (() => {
              const r = document.querySelector('[data-paper-ink=live]')?.getBoundingClientRect();
              return r ? [r.left+r.width/2, r.top+r.height/2] : [];
            })()
            """
            guard let p = try await web.evaluateJavaScript(js) as? [Double], p.count == 2 else {
                throw RpcError.runtime("missing live contact point")
            }
            return CGPoint(x:p[0], y:p[1])
        }
        let initial = try await web.evaluateJavaScript("document.querySelector('.pm-focus')?.dataset.pmNode") as? String
        guard let initial, !initial.isEmpty else { throw RpcError.runtime("missing selection") }
        func level(_ name: String, _ label: String) async throws {
            try await expect(label) {
                let js = """
                (() => {
                  if (document.querySelector('.paper-map')?.dataset.level !== '\(name)') return '';
                  const live = document.querySelectorAll('[data-paper-ink=live]');
                  if (live.length !== 1 || !live[0].matches('\(name == "source" ? ".tex-preview-lens" : ".pm-focus")')) return '';
                  return document.querySelector('.pm-focus')?.dataset.pmNode ?? '';
                })()
                """
                return try await web.evaluateJavaScript(js) as? String == initial
            }
        }
        func sweep(_ point: CGPoint, from: CGFloat, to: CGFloat, steps: Int) async throws {
            for i in 1...steps {
                let scale = from + (to - from) * CGFloat(i) / CGFloat(steps)
                AppleInteractions.gesture(web, kind:"change", point:point, scale:scale)
                try await Task.sleep(for:.milliseconds(24))
            }
        }
        func zoom(_ scale: CGFloat, _ steps: Int) async throws {
            let point = try await center()
            AppleInteractions.gesture(web, kind:"begin", point:point)
            try await sweep(point, from:1, to:scale, steps:steps)
            AppleInteractions.gesture(web, kind:"end", point:point, scale:scale)
        }
        try await Task.sleep(for:.milliseconds(450))
        try await level("relations", "continuity starts with one projected equation")
        recordPaperFootprint("relations")
        let point = try await center()
        let captures = bridge.testCaptureCount
        let motion = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if !motion { record("SKIP spring, drag and partial response checks under reduced motion") }
        AppleInteractions.gesture(web, kind:"begin", point:point)
        let inject = ContinuousClock.now
        AppleInteractions.gesture(web, kind:"change", point:point, scale:1.04)
        if motion {
            // Time to model only. A UI frame can appear later, and a hosted
            // runner cannot establish physical input or screen latency.
            while (bridge.testContact?.amount ?? 0) <= 0 {
                guard ContinuousClock.now < inject + .seconds(3) else {
                    throw RpcError.runtime("partial gesture did not reach native glass")
                }
                try await Task.sleep(for:.milliseconds(4))
            }
            record("PASS first pinch sample to native model \(inject.duration(to: ContinuousClock.now)), 4 ms sample interval")
        }
        let half = bridge.testContact?.amount ?? 0
        try await sweep(point, from:1.04, to:1.08, steps:12)
        if motion {
            try await expect("partial pinch progressed before release") {
                (bridge.testContact?.amount ?? 0) > half
            }
        }
        try await level("relations", "partial pinch preserved level and selection")
        try await sweep(point, from:1.08, to:0.94, steps:16)
        if motion {
            try await expect("native gesture changed direction without release") {
                (bridge.testContact?.amount ?? 0) < 0
            }
        }
        AppleInteractions.gesture(web, kind:"cancel", point:point, scale:0.94)
        try await expect("cancel reset native zoom") { bridge.testContact?.amount == 0 }
        try await level("relations", "cancel preserved selection")
        if motion {
            func pointer(_ type:String, _ offset:Int = 0) async throws {
                _ = try await web.evaluateJavaScript("""
                document.querySelector('.pm-focus').dispatchEvent(new PointerEvent('\(type)', {
                  bubbles:true, pointerId:43, isPrimary:true, pointerType:'mouse', button:0,
                  buttons:\(type == "pointerup" ? 0 : 1), clientX:\(point.x)+\(offset), clientY:\(point.y)
                }))
                """)
            }
            try await pointer("pointerdown")
            try await expect("native press through WebKit") { bridge.testContact?.pressed == true }
            try await pointer("pointermove", 15)
            try await expect("native node responds to drag") { (bridge.testContact?.dx ?? 0) > 0 }
            try await pointer("pointerup")
            try await expect("release cleared press and displacement") {
                bridge.testContact?.pressed == false && bridge.testContact?.dx == 0
            }
            try await pointer("pointerdown")
            try await expect("second press") { bridge.testContact?.pressed == true }
            _ = try await web.evaluateJavaScript("window.dispatchEvent(new Event('scroll'))")
            try await expect("scroll cleared native press") { bridge.testContact?.pressed == false }
            try await pointer("pointerup")
        }
        try await Task.sleep(for:.milliseconds(250))
        guard captures > 0, captures == bridge.testCaptureCount else {
            throw RpcError.runtime("contact unexpectedly changed snapshot count \(captures) to \(bridge.testCaptureCount)")
        }
        record("PASS partial gesture sequence required zero new snapshots")
        if motion {
            let p = try await center()
            AppleInteractions.gesture(web, kind:"begin", point:p)
            try await sweep(p, from:1, to:0.76, steps:16)
            try await level("overview", "crossed read-only boundary before release")
            AppleInteractions.gesture(web, kind:"cancel", point:p, scale:0.76)
            try await level("relations", "cancel restored original level after crossing boundary")
            try await Task.sleep(for:.milliseconds(500))
        }
        try await zoom(0.8, 12)
        try await level("overview", "continuous zoom reached overview")
        try await Task.sleep(for:.milliseconds(500))
        try await zoom(1.75, 38)
        let released = ContinuousClock.now
        try await level("source", "one gesture reached original equation at source")
        record("Two-level release to source live ink check \(released.duration(to: ContinuousClock.now)), 150 ms sample interval")
        try await Task.sleep(for:.milliseconds(600))
        try await zoom(0.57, 38)
        try await level("overview", "one reverse gesture reached overview with same selection")
        try await Task.sleep(for:.milliseconds(500))
        try await zoom(1.25, 12)
        try await level("relations", "original relation restored with one active glass surface")
        try await Task.sleep(for:.milliseconds(500))
        recordPaperFootprint("after continuity round trip")
    }
}
