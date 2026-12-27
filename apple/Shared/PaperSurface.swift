import SwiftUI
import WebKit

// One source of geometry, in points in the unscrolled WebKit viewport.
@MainActor final class PaperSurfaceModel: ObservableObject {
    @Published var frame = CGRect.zero
    @Published var visible = false
    var reduce = false

    func show(_ frame: CGRect, anchor: CGPoint, tracking: Bool = false) {
        let start = !visible
        if start && !reduce { self.frame = CGRect(x: anchor.x - 6, y: anchor.y - 2, width: 12, height: 4) }
        withAnimation(reduce || tracking ? nil : .spring(duration: start ? 0.30 : 0.26, bounce: 0.09)) {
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

struct PaperSurface: View {
    @ObservedObject var model: PaperSurfaceModel
    @Namespace private var identity
    @Environment(\.accessibilityReduceMotion) private var reduced

    private var pane: some View {
        Color.clear.frame(width: model.frame.width, height: model.frame.height)
            .texlineLiquidGlass(in: RoundedRectangle(cornerRadius: min(28, model.frame.height * 0.32), style: .continuous), interactive: false)
    }

    @ViewBuilder private var glass: some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            GlassEffectContainer(spacing: 0) {
                pane.glassEffectID("paper", in: identity)
            }
        } else { pane }
        #else
        pane
        #endif
    }

    var body: some View {
        GeometryReader { _ in
            glass.position(x: model.frame.midX, y: model.frame.midY)
                .opacity(model.visible ? 1 : 0)
        }
        .allowsHitTesting(false).accessibilityHidden(true)
        .transaction { if reduced || model.reduce { $0.animation = nil } }
    }
}

#if os(macOS)
private final class PaperHosting: NSHostingView<PaperSurface> {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var acceptsFirstResponder: Bool { false }
}
#endif

@MainActor final class PaperSurfaceHost {
    let model = PaperSurfaceModel()
    #if os(macOS)
    private let host: PaperHosting
    #else
    private let host: UIHostingController<PaperSurface>
    #endif
    init(_ web: WKWebView) {
        let glass = PaperSurface(model: model)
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
        host.view.backgroundColor = .clear
        host.view.isOpaque = false
        host.view.isUserInteractionEnabled = false
        host.view.frame = web.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.addSubview(host.view)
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
