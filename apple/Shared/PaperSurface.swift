import SwiftUI
import WebKit

// One source of geometry, in points in the unscrolled WebKit viewport.
@MainActor final class PaperSurfaceModel: ObservableObject {
    @Published var frame = CGRect.zero
    @Published var visible = false
    @Published var carriesInk = true
    @Published var traced = Set<Int>()
    var reduce = false
    var ink: PaperProjection?
    @Published var phase: CGFloat = 0

    func show(_ frame: CGRect, anchor: CGPoint, tracking: Bool = false) {
        let start = !visible
        if start && !reduce { self.frame = CGRect(x: anchor.x - 6, y: anchor.y - 2, width: 12, height: 4) }
        withAnimation(reduce || tracking ? nil : .spring(duration: start ? 0.30 : (ink?.travel != nil ? 0.42 : 0.26), bounce: 0.09)) {
            if !tracking { phase += 1 }
            self.visible = true
            self.frame = frame
        }
    }

    func retract(to anchor: CGPoint) {
        withAnimation(reduce ? nil : .easeOut(duration: 0.16)) {
            visible = false
            frame = CGRect(x: anchor.x - 5, y: anchor.y - 2, width: 10, height: 4)
        }
    }
}

struct ProjectedPaperPane: View {
    @ObservedObject var model: PaperSurfaceModel
    @Namespace private var identity
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        GeometryReader { _ in
            PaperMotion(box: model.frame, progress: model.phase, ink: model.ink, carriesInk: model.carriesInk, traced: model.traced, identity: identity)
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
        #if os(macOS)
        host.removeFromSuperview()
        #else
        host.willMove(toParent: nil)
        host.view.removeFromSuperview()
        host.removeFromParent()
        #endif
    }
}
