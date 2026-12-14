import SwiftUI

/// Drawn at the window's scale. No sample documents or network resources.
struct LibraryArt: View {
    let computer: Bool

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / 320, size.height / 210)
            context.translateBy(x: size.width / 2, y: size.height / 2)
            context.scaleBy(x: scale, y: scale)
            context.translateBy(x: -160, y: -105)
            if computer { devices(&context) } else { paper(&context) }
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }

    private let blue = Color(red: 0.13, green: 0.35, blue: 0.96)
    private let ink = Color(red: 0.08, green: 0.11, blue: 0.17)

    private func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> Path {
        Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r, style: .continuous)
    }

    private func metal(_ start: CGPoint, _ end: CGPoint) -> GraphicsContext.Shading {
        .linearGradient(Gradient(colors: [.white, Color(white: 0.87), Color(white: 0.68), .white]),
                        startPoint: start, endPoint: end)
    }

    private func devices(_ g: inout GraphicsContext) {
        g.translateBy(x: 3, y: -2)
        var shadow = g
        shadow.addFilter(.blur(radius: 7))
        shadow.fill(rect(37, 161, 237, 9, 5), with: .color(ink.opacity(0.24)))
        let lid = rect(42, 32, 198, 128, 9)
        g.fill(lid, with: .color(ink))
        g.stroke(lid, with: .color(.white.opacity(0.76)), lineWidth: 1.4)
        g.fill(rect(47, 37, 188, 115, 5), with: .color(Color(red: 0.975, green: 0.984, blue: 1)))
        for i in 0..<3 { g.fill(rect(53 + CGFloat(i)*6, 42, 3.6, 3.6, 2), with: .color(ink.opacity(0.23))) }
        g.fill(rect(47, 50, 29, 102, 1), with: .color(blue.opacity(0.065)))
        g.fill(rect(50, 65, 23, 6, 2), with: .color(blue.opacity(0.18)))
        for i in 0..<5 { g.fill(rect(54, 58 + 9*CGFloat(i), 15, 2, 1), with: .color(ink.opacity(0.23))) }
        for (i, length) in [48, 70, 35, 0, 56, 75, 40, 82, 65, 0, 50].enumerated() where length > 0 {
            let x: CGFloat = (5...8).contains(i) ? 99 : 87
            let y = 60 + 7.7 * CGFloat(i)
            g.fill(rect(x, y, CGFloat(length)*0.42, 3, 1.5), with: .color(i % 3 == 1 ? .indigo : blue))
            g.fill(rect(x + CGFloat(length)*0.42 + 4, y, CGFloat(length)*0.58, 3, 1.5), with: .color(ink.opacity(0.24)))
        }
        g.fill(rect(25, 156, 232, 9, 4.5), with: metal(.init(x: 0, y: 156), .init(x: 0, y: 167)))
        g.fill(rect(121, 156, 40, 3, 1.5), with: .color(ink.opacity(0.32)))
        g.translateBy(x: 227, y: 123)
        g.rotate(by: .degrees(7))
        var pad = g
        pad.addFilter(.shadow(color: ink.opacity(0.23), radius: 6, x: -3, y: 6))
        pad.fill(rect(-49, -63, 98, 126, 9), with: .color(ink))
        g.stroke(rect(-49, -63, 98, 126, 9), with: .color(.white.opacity(0.8)), lineWidth: 1.3)
        g.fill(rect(-43, -57, 86, 114, 4), with: .color(.white))
        g.fill(rect(-28, -40, 40, 4, 2), with: .color(ink))
        for i in 0..<4 { g.fill(rect(-28, CGFloat(i*5-29), i == 3 ? 42 : 56, 1.6, 1), with: .color(ink.opacity(0.24))) }
        g.draw(Text("∫  e⁻ˣ² dx").font(.system(size: 15, design: .serif)).italic().foregroundColor(blue), at: CGPoint(x: 0, y: 6))
        for i in 0..<4 { g.fill(rect(-28, CGFloat(i*5+24), i == 3 ? 31 : 56, 1.6, 1), with: .color(ink.opacity(0.24))) }
    }

    private func paper(_ g: inout GraphicsContext) {
        g.translateBy(x: 147, y: 106)
        let page = rect(-61, -80, 122, 160, 5)
        for angle in [-14.0, -5.0] {
            var sheet = g
            sheet.rotate(by: .degrees(angle))
            if angle < -10 { sheet.translateBy(x: -6, y: -1) }
            sheet.addFilter(.shadow(color: ink.opacity(0.16), radius: 7, y: 6))
            sheet.fill(page, with: .color(angle < -10 ? Color(white: 0.98) : .white))
        }
        g.rotate(by: .degrees(-5))
        g.fill(rect(-43, -61, 62, 5, 2), with: .color(ink))
        g.fill(rect(-45, -32, 67, 7, 1), with: .color(.yellow.opacity(0.46)))
        for i in 0..<5 { g.fill(rect(-43, CGFloat(i*7-46), i == 4 ? 58 : 86, 2.4, 1.2), with: .color(ink.opacity(0.28))) }
        g.draw(Text("f (x) = x²").font(.system(size: 18, design: .serif)).italic().foregroundColor(ink), at: CGPoint(x: 0, y: 7))
        for i in 0..<5 { g.fill(rect(-43, CGFloat(i*7+31), i == 4 ? 62 : 86, 2.4, 1.2), with: .color(ink.opacity(0.22))) }
        var loop = Path()
        loop.move(to: .init(x: 13, y: -9))
        loop.addCurve(to: .init(x: -39, y: 14), control1: .init(x: -22, y: -11), control2: .init(x: -52, y: 1))
        loop.addCurve(to: .init(x: 39, y: 8), control1: .init(x: -25, y: 29), control2: .init(x: 36, y: 23))
        loop.addCurve(to: .init(x: -8, y: -6), control1: .init(x: 43, y: -9), control2: .init(x: 17, y: -10))
        g.stroke(loop, with: .color(blue), style: .init(lineWidth: 2.1, lineCap: .round))
        g.translateBy(x: 29, y: 20)
        g.rotate(by: .degrees(-39))
        var pen = Path()
        pen.move(to: .zero)
        pen.addLine(to: .init(x: 17, y: -6))
        pen.addLine(to: .init(x: 147, y: -6))
        pen.addQuadCurve(to: .init(x: 147, y: 6), control: .init(x: 157, y: 0))
        pen.addLine(to: .init(x: 17, y: 6))
        pen.closeSubpath()
        g.addFilter(.shadow(color: ink.opacity(0.3), radius: 3, x: 1, y: 4))
        g.fill(pen, with: .linearGradient(Gradient(colors: [.init(white: 0.89), .white, .white, .init(white: 0.81)]),
                                        startPoint: .init(x: 0, y: -6), endPoint: .init(x: 0, y: 6)))
    }
}
