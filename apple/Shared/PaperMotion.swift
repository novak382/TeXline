import SwiftUI
import WebKit

struct PaperStroke {
    let points: [CGPoint]
    let tone: Int
    let primary, dashed, spine: Bool
    let radius: CGFloat

    init?(_ fields: [String: JSONValue], scale: CGFloat) {
        guard let raw = fields["points"]?.arrayValue, raw.count <= 92, raw.count % 2 == 0 else { return nil }
        var points = [CGPoint]()
        for i in stride(from: 0,to: raw.count,by: 2) {
            guard case let .number(x) = raw[i], case let .number(y) = raw[i+1],
                  abs(x) < 32769, abs(y) < 32769 else { return nil }
            points.append(CGPoint(x: x*scale,y: y*scale))
        }
        let r = fields.double("radius")
        guard (points.count == 1 && r > 0 && r <= 6) ||
              (points.count >= 4 && points.count % 3 == 1 && r == 0) else { return nil }
        self.points = points
        tone = fields.int("tone")
        spine = fields.bool("spine")
        primary = fields.bool("primary")
        dashed = fields.bool("dashed")
        radius = r*scale
    }

    func path(_ offset: CGSize = .zero, retract: CGFloat = 0) -> Path {
        var p = Path()
        if radius > 0 {
            let c = points[0]
            p.addEllipse(in: CGRect(x: c.x-radius, y: c.y-radius, width: 2*radius, height: 2*radius))
            return p
        }
        // The lead, its two control points and the outgoing tangent translate
        // together. There is never a second line cap at the join after 137.
        func pt(_ i: Int) -> CGPoint {
            let point = points[i]
            guard primary else { return point }
            if i <= 3 { return CGPoint(x:point.x+offset.width, y:point.y+offset.height) }
            if i == 4 {
                return CGPoint(x:point.x + offset.width + retract * (points[3].x - point.x),
                               y:point.y + offset.height + retract * (points[3].y - point.y))
            }
            // The first cubic is always the 13 pt horizontal underline.
            // Collapse the rest toward its moving tip, not a stale node.
            if retract > 0 {
                let tip = points[3]
                return CGPoint(x:point.x + retract * (tip.x + offset.width - point.x),
                               y:point.y + retract * (tip.y + offset.height - point.y))
            }
            return point
        }
        p.move(to: pt(0))
        for i in stride(from: 1, to: points.count, by: 3) {
            p.addCurve(to: pt(i+2), control1: pt(i), control2: pt(i+1))
        }
        return p
    }
}

struct PaperProjection {
    let rect: CGRect
    let image: CGImage
    let strokes: [PaperStroke]
    let scale: CGFloat
    let dark: Bool
    let travel: Path?
    let end: CGFloat
    let revision: Int
}

// Keep the glyph run at final resolution. Animate only the material and the
// path origin. The hidden HTML button still handles focus, keyboard and clicks.
struct PaperMotion: View, Animatable {
    nonisolated var box: CGRect
    nonisolated var progress: CGFloat
    let ink: PaperProjection?
    let traced: Set<Int>
    let identity: Namespace.ID
    @Environment(\.accessibilityReduceTransparency) private var opaque
    typealias Pair = AnimatablePair<CGFloat, CGFloat>
    nonisolated var animatableData: AnimatablePair<AnimatablePair<Pair, Pair>, CGFloat> {
        get { .init(.init(.init(box.minX,box.minY), .init(box.width,box.height)), progress) }
        set {
            let v = newValue.first
            box = CGRect(x:v.first.first,y:v.first.second,width:max(1,v.second.first),height:max(1,v.second.second))
            progress = newValue.second
        }
    }

    private var frame: CGRect {
        guard let ink, let curve = ink.travel else { return box }
        let t = min(1,max(0,1 + progress - ink.end))
        guard t > 0 && t < 1, let tip = curve.trimmedPath(from:0,to:t).currentPoint else { return box }
        let weight = sin(.pi*t)
        // The active spot moves toward the picked endpoint while the graph
        // recentres. Curve direction comes from geometry, not citation order.
        let dx = max(-170,min(170,tip.x-box.midX))
        let dy = max(-120,min(120,tip.y-box.midY))
        return box.insetBy(dx: box.width * 0.036 * weight,dy: box.height * 0.04 * weight)
            .offsetBy(dx: dx*weight*0.57,dy: dy*weight*0.57)
    }

    @ViewBuilder private func material(_ shape: RoundedRectangle, _ rect: CGRect) -> some View {
        let fallback = (ink?.dark == true ? Color.black : Color.white).opacity(0.62)
            .frame(width: rect.width, height: rect.height).clipShape(shape)
            .texlineLiquidGlass(in: shape, interactive: false)
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            GlassEffectContainer(spacing: 0) {
                if opaque {
                    // In reduced transparency mode let the system supply
                    // its own accessible tint, without a second paper layer.
                    Color.clear.frame(width: rect.width,height: rect.height)
                        .texlineLiquidGlass(in: shape,interactive:false)
                        .glassEffectID("paper", in: identity)
                } else {
                    let paper = ink?.dark == true ? Color.black : Color.white
                    // Leave the refractive edges clear. Keep a quiet band
                    // behind glyphs when the lens floats above dense code.
                    let center = ink?.strokes.isEmpty == false ? 0.38 : 0.65
                    let tint = LinearGradient(stops: [
                        .init(color:paper.opacity(0.12), location:0),
                        .init(color:paper.opacity(center), location:0.16),
                        .init(color:paper.opacity(center), location:0.84),
                        .init(color:paper.opacity(0.12), location:1)
                    ], startPoint:.top, endPoint:.bottom)
                    shape.fill(tint)
                        .frame(width: rect.width, height: rect.height)
                        .glassEffect(.clear, in: shape)
                        .glassEffectID("paper", in: identity)
                }
            }
        } else { fallback }
        #else
        fallback
        #endif
    }

    private func stroke(_ ink: PaperProjection, _ i: Int, _ movement: CGSize, _ fraction: CGFloat)
        -> (path:Path, color:Color, style:StrokeStyle) {
        let blue = ink.dark ? Color(red:0.39,green:0.67,blue:1) : Color(red:0.145,green:0.388,blue:0.922)
        let line = ink.strokes[i]
        let retract = min(1,max(0,progress - ink.end) * 4)
        let path = line.path(movement,retract:retract)
        let lit = traced.contains(i)
        let dim = !traced.isEmpty && !lit && !line.primary && !line.spine && line.radius == 0
        let base = line.tone == 0 || lit ? blue : Color.secondary.opacity(line.tone == 1 ? 0.62 : 0.35)
        let width: CGFloat = line.primary ? 1.45 : (line.tone == 2 ? 0.9 : 1.13)
        let visible = line.primary && fraction < 1 ? path.trimmedPath(from:0,to:max(0.15,fraction)) : path
        let style = StrokeStyle(lineWidth:width*ink.scale,lineCap:.round,lineJoin:.round,dash:line.dashed ? [3,5] : [])
        let alpha = (dim ? 0.3 : 1.0) * (line.primary ? 1.0 : 1.0 - Double(retract))
        return (visible,base.opacity(alpha),style)
    }

    var body: some View {
        let rect = frame
        let shape = RoundedRectangle(cornerRadius:min(30,rect.height*0.32),style:.continuous)
        ZStack(alignment:.topLeading) {
            material(shape,rect)
                .overlay(shape.strokeBorder(Color(red:0.49,green:0.61,blue:0.84).opacity(0.28), lineWidth:0.8))
                .shadow(color:Color(red:0.11,green:0.18,blue:0.33).opacity(0.09),radius:10,y:4)
                .overlay {
                    if let ink {
                        Image(decorative:ink.image,scale:1)
                            .resizable().interpolation(.high)
                            .frame(width:ink.rect.width,height:ink.rect.height)
                            .frame(width:rect.width,height:rect.height,alignment:.center)
                            .clipShape(shape)
                    }
                }
                .overlay(alignment:.topLeading) {
                    // Keep the entire lead on the same positioned layer as
                    // the digits. Canvas can present a frame behind SwiftUI.
                    if let ink, let i = ink.strokes.firstIndex(where: { $0.primary }) {
                        let delta = CGSize(width:rect.midX-ink.rect.midX,height:rect.midY-ink.rect.midY)
                        let part = min(1,max(0,1 + progress - ink.end))
                        let lead = stroke(ink,i,delta,part)
                        lead.path.offsetBy(dx:-rect.minX,dy:-rect.minY)
                            .stroke(lead.color,style:lead.style)
                    }
                }
                .position(x:rect.midX,y:rect.midY)
            if let ink, !ink.strokes.isEmpty {
                let movement = CGSize(width:rect.midX-ink.rect.midX,height:rect.midY-ink.rect.midY)
                let fraction = min(1,max(0,1 + progress - ink.end))
                #if os(macOS) && arch(x86_64)
                // Canvas can abort in MTLLoader on Intel Macs without a GPU.
                // Use the same paths with SwiftUI's retained shape renderer.
                ForEach(ink.strokes.indices.filter { !ink.strokes[$0].primary }, id: \.self) { i in
                    let item = stroke(ink,i,movement,fraction)
                    if ink.strokes[i].radius > 0 {
                        item.path.fill(item.color)
                    } else {
                        item.path.stroke(item.color,style:item.style)
                    }
                }
                #else
                Canvas { ctx,_ in
                    for i in ink.strokes.indices where !ink.strokes[i].primary {
                        let item = stroke(ink,i,movement,fraction)
                        if ink.strokes[i].radius > 0 {
                            ctx.fill(item.path,with:.color(item.color))
                        } else {
                            ctx.stroke(item.path,with:.color(item.color),style:item.style)
                        }
                    }
                }
                #endif
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        // PaperMotion already interpolates geometry. Never interpolate the
        // snapshots themselves or animate the same path origin a second time.
        .transaction { $0.animation = nil }
    }
}
