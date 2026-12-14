import AppKit

// Finder supplies the draggable icons and localizes the labels. Only the separate
// website illustration composites icons, never the actual installation background.
let out = URL(fileURLWithPath: CommandLine.arguments[1])
let app = URL(fileURLWithPath: CommandLine.arguments[2])
let w = 720, h = 440
let ink = NSColor(srgbRed: 0.05, green: 0.06, blue: 0.08, alpha: 1)
let blue = NSColor(srgbRed: 0.145, green: 0.388, blue: 0.92, alpha: 1)

func draw(_ scale: Int, _ preview: Bool, _ file: String) throws {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w * scale, pixelsHigh: h * scale,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0)!
    let size = NSSize(width: w, height: h)
    bitmap.size = size
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: bitmap)!
    NSGraphicsContext.current = ctx
    let rect = NSRect(origin: .zero, size: size)
    NSGradient(starting: .white, ending: NSColor(srgbRed: 0.949, green: 0.971, blue: 1, alpha: 1))!
        .draw(in: rect, angle: -90)
    for i in 0..<36 {
        let n = CGFloat(i) / 35
        let p = NSBezierPath()
        p.move(to: NSPoint(x: -10, y: 18 + n*70))
        p.curve(to: NSPoint(x: 730, y: 92 - n*78),
                controlPoint1: NSPoint(x: 156 + 220*n, y: 168 - n*220),
                controlPoint2: NSPoint(x: 435, y: -126 + n*260))
        p.lineWidth = 0.65
        blue.withAlphaComponent(0.06 + 0.17 * n).setStroke()
        p.stroke()
    }
    @discardableResult func label(_ text: String, _ x: CGFloat, _ y: CGFloat, _ points: CGFloat,
                                 _ weight: NSFont.Weight, _ color: NSColor, _ kern: CGFloat = 0) -> CGFloat {
        let string = NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: points, weight: weight), .foregroundColor: color, .kern: kern])
        let s = string.size()
        string.draw(at: NSPoint(x: x - s.width / 2, y: CGFloat(h) - y - s.height / 2))
        return s.width
    }
    let width = label("TeXline", 348, 62, 38, .bold, ink, -1.35)
    blue.setFill()
    NSRect(x: 351 + width/2, y: 364, width: 21, height: 4).fill()
    label("for macOS", 360, 98, 13, .medium, ink.withAlphaComponent(0.58), 0.55)
    let arrow = NSBezierPath()
    arrow.move(to: NSPoint(x: 319, y: 238))
    arrow.line(to: NSPoint(x: 401, y: 238))
    arrow.move(to: NSPoint(x: 388, y: 251))
    arrow.line(to: NSPoint(x: 401, y: 238))
    arrow.line(to: NSPoint(x: 388, y: 225))
    arrow.lineWidth = 2.7
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    blue.setStroke()
    arrow.stroke()
    label("将 TeXline 拖到「应用程序」", 360, 329, 17, .medium, ink)
    label("Drag TeXline to Applications", 360, 355, 14, .regular, ink.withAlphaComponent(0.65))
    if preview {
        let logo = NSImage(contentsOf: app.appendingPathComponent("Contents/Resources/AppIcon.icns"))!
        let folder = NSWorkspace.shared.icon(forFile: "/Applications")
        for (x, image, name) in [(176.0, logo, "TeXline"), (544.0, folder, "Applications")] {
            image.draw(in: NSRect(x: x - 56, y: 182, width: 112, height: 112))
            label(name, x, 274, 14, .medium, ink)
        }
    }
    NSGraphicsContext.restoreGraphicsState()
    try bitmap.representation(using: .png, properties: [:])!.write(to: out.appendingPathComponent(file))
}
try draw(1, false, "install.png")
try draw(2, false, "install@2x.png")
try draw(2, true, "Installer-Preview.png")
