import SwiftUI

/// Presentation only. No filtered bitmap enters PDFKit export, PencilKit or sync.
enum PadPaper: String, CaseIterable {
    case white, warm, cool, sage, night
    static let key = "TeXline.pdfPaperColor"
    static var current: Self { Self(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .white }
    var title: String {
        switch self {
        case .white: "原色"
        case .warm: "微暖"
        case .cool: "浅灰"
        case .sage: "护眼"
        case .night: "夜间反色"
        }
    }
    var wash: Color {
        switch self {
        case .white: .clear
        case .warm: Color(red: 0.98, green: 0.96, blue: 0.91)
        case .cool: Color(red: 0.93, green: 0.95, blue: 0.97)
        case .sage: Color(red: 0.89, green: 0.95, blue: 0.89)
        case .night: .white
        }
    }

}

// Keep display preferences on this iPad, even when switching projects or computers.
@MainActor enum PadAppearance {
    static let paletteKey = "TeXline.themePalette"
    static let cssKey = "TeXline.customCss"
    static let enabledKey = "TeXline.appearanceThemes"
    static let defaults = UserDefaults.standard
    static func consume(_ patch: inout [String: JSONValue]) {
        if let raw = patch.removeValue(forKey: "pdfPaperColor")?.stringValue, let next = PadPaper(rawValue: raw) {
            defaults.set(next.rawValue, forKey: PadPaper.key)
        }
        if let palette = patch.removeValue(forKey: "themePalette")?.stringValue {
            defaults.set(palette, forKey: paletteKey)
        }
        patch.removeValue(forKey: "darkTheme")
        if let css = patch.removeValue(forKey: "customCss")?.stringValue {
            defaults.set(css, forKey: cssKey)
        }
        if var extensions = patch["enabledExtensions"]?.objectValue {
            defaults.set(extensions.bool("appearanceThemes"), forKey: enabledKey)
            extensions.removeValue(forKey: "appearanceThemes")
            patch["enabledExtensions"] = .object(extensions)
        }
    }
    static func localSettings(_ incoming: [String: JSONValue]) -> [String: JSONValue] {
        var result = incoming
        result["windowLayoutMode"] = .string("single")
        result["pdfPaperColor"] = .string(PadPaper.current.rawValue)
        result["themePalette"] = .string(defaults.string(forKey: paletteKey) ?? "light-classic")
        result["darkTheme"] = .bool(false)
        result["customCss"] = .string(defaults.string(forKey: cssKey) ?? "")
        var extensions = result["enabledExtensions"]?.objectValue ?? [:]
        extensions["appearanceThemes"] = .bool(defaults.bool(forKey: enabledKey))
        result["enabledExtensions"] = .object(extensions)
        return result
    }
}

struct PaperDisplay: ViewModifier {
    @AppStorage(PadPaper.key) private var paper = PadPaper.white
    func body(content: Content) -> some View {
        content
            .overlay {
                paper.wash.blendMode(paper == .night ? .difference : .multiply)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
            .compositingGroup()
            .hueRotation(.degrees(paper == .night ? 180 : 0))
            .contrast(paper == .night ? 0.88 : 1)
    }
}
