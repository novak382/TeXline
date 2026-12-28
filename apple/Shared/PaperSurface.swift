import SwiftUI
import WebKit

// A single transient pose. The DOM remains the hit target, including during
// pencil input, text selection and the editor's existing formula drag.
struct PaperContact: Equatable {
    var amount: CGFloat = 0
    var pressed = false
    var hover = false
    var dx: CGFloat = 0
    var dy: CGFloat = 0
}

// One source of geometry, in points in the unscrolled WebKit viewport.
@MainActor final class PaperSurfaceModel: ObservableObject {
    @Published var frame = CGRect.zero
    @Published var visible = false
    @Published var traced = Set<Int>()
    var reduce = false
    var ink: PaperProjection?
    @Published var phase: CGFloat = 0
    @Published private(set) var contact = PaperContact()
    var rail = false

    func respond(_ next: PaperContact, immediate: Bool = false) {
        guard next != contact else { return }
        let direct = immediate || reduce || next.amount != 0 ||
            (next.pressed && contact.pressed)
        let spring = Animation.spring(duration: next.pressed ? 0.10 : 0.16, bounce: 0.03)
        withAnimation(direct ? nil : spring) { contact = next }
    }

    func show(_ frame: CGRect, anchor: CGPoint, tracking: Bool = false) {
        let start = !visible
        if start && !reduce { self.frame = CGRect(x: anchor.x - 6, y: anchor.y - 2, width: 12, height: 4) }
        withAnimation(reduce || tracking ? nil : .spring(duration: start ? 0.30 : (ink?.travel != nil ? 0.42 : 0.26), bounce: 0.09)) {
            if !tracking { phase += 1 }
            if start { self.visible = true }
            if self.frame != frame { self.frame = frame }
        }
    }

    func retract(to anchor: CGPoint) {
        withAnimation(reduce ? nil : .easeOut(duration: 0.16)) {
            visible = false
            frame = CGRect(x: anchor.x - 5, y: anchor.y - 2, width: 10, height: 4)
        }
    }
}

// During a pinch only the outer scale changes. A projection is immutable for
// its revision. Keep the same SwiftUI subtree until its geometry, projection
// or highlight really changes. No retained second bitmap or raster layer.
private struct PaperLayer: View, Equatable {
    nonisolated let box: CGRect
    nonisolated let phase: CGFloat
    nonisolated let revision: Int?
    nonisolated let traced: Set<Int>
    let ink: PaperProjection?
    let identity: Namespace.ID

    init(_ model: PaperSurfaceModel, box: CGRect, identity: Namespace.ID) {
        self.box = box
        self.identity = identity
        phase = model.phase
        revision = model.ink?.revision
        traced = model.traced
        ink = model.ink
    }

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.box == rhs.box && lhs.phase == rhs.phase &&
            lhs.revision == rhs.revision && lhs.traced == rhs.traced
    }

    var body: some View {
        PaperMotion(box:box, progress:phase, ink:ink, traced:traced, identity:identity)
    }
}

struct ProjectedPaperPane: View {
    @ObservedObject var model: PaperSurfaceModel
    @Namespace private var identity
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        GeometryReader { proxy in
            let pose = reduced || model.reduce ? PaperContact() : model.contact
            let base = model.frame
            // Keep the transparent web hit bounds exact. Only the material
            // breathes on hover and press; the native lead follows the ink.
            let edge: CGFloat = pose.pressed ? 1.1 : (pose.hover ? -0.85 : 0)
            let box = base.insetBy(dx: edge, dy: edge)
                .offsetBy(dx: pose.dx, dy: pose.dy)
            // The source rail is tethered to a web line on its left edge.
            // Transform all native paths and the glyphs in a single layer.
            let pivot = UnitPoint(x: (model.rail ? base.minX : base.midX) / max(1,proxy.size.width),
                                  y: base.midY / max(1,proxy.size.height))
            PaperLayer(model, box:box, identity:identity)
                .equatable()
                .scaleEffect(1 + 0.07 * pose.amount, anchor: pivot)
                .opacity(model.visible ? 1 : 0)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false).accessibilityHidden(true)
        .transaction { if reduced || model.reduce { $0.animation = nil } }
    }
}

#if os(macOS)
private final class PaperHosting: NSHostingView<ProjectedPaperPane> {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var acceptsFirstResponder: Bool { false }
}
#endif

@MainActor final class PaperSurfaceHost {
    let model = PaperSurfaceModel()
    #if os(macOS)
    private let host: PaperHosting
    #else
    private let host: UIHostingController<ProjectedPaperPane>
    #endif
    init(_ web: WKWebView) {
        let glass = ProjectedPaperPane(model: model)
        #if os(macOS)
        host = PaperHosting(rootView: glass)
        host.sizingOptions = []
        host.frame = web.bounds
        host.autoresizingMask = [.width, .height]
        web.addSubview(host, positioned: .above, relativeTo: nil)
        #else
        host = UIHostingController(rootView: glass)
        var responder: UIResponder? = web.next
        while let next = responder, !(next is UIViewController) { responder = next.next }
        let parent = responder as? UIViewController
        parent?.addChild(host)
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        host.view.isOpaque = false
        host.view.isUserInteractionEnabled = false
        // Never put the pane in the snapshot subtree on iPadOS.
        host.view.frame = web.frame
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.superview?.insertSubview(host.view, aboveSubview:web)
        if let parent { host.didMove(toParent: parent) }
        #endif
    }

    func detach() {
        model.ink = nil
        #if os(macOS)
        host.removeFromSuperview()
        #else
        host.willMove(toParent: nil)
        host.view.removeFromSuperview()
        host.removeFromParent()
        #endif
    }
}
