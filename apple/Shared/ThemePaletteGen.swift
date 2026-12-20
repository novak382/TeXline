// Auto-generated from src/ui/themes.json by tools/sync_themes.py — DO NOT EDIT MANUALLY.
import Foundation

struct TeXlineThemeChromeSpec: Sendable {
    let id: String
    let isDark: Bool
    let captionHex: String
    let r: Double
    let g: Double
    let b: Double
}

enum TeXlineThemeManifest {
    static let palettes: [TeXlineThemeChromeSpec] = [
        TeXlineThemeChromeSpec(id: "light-classic", isDark: false, captionHex: "#f7f8fa", r: 0.968627, g: 0.972549, b: 0.980392),
        TeXlineThemeChromeSpec(id: "paper-sepia", isDark: false, captionHex: "#f7f3ea", r: 0.968627, g: 0.952941, b: 0.917647),
        TeXlineThemeChromeSpec(id: "dark-obsidian", isDark: true, captionHex: "#111317", r: 0.066667, g: 0.074510, b: 0.090196),
        TeXlineThemeChromeSpec(id: "nord-frost", isDark: true, captionHex: "#1b212c", r: 0.105882, g: 0.129412, b: 0.172549),
        TeXlineThemeChromeSpec(id: "slate-ink", isDark: true, captionHex: "#141923", r: 0.078431, g: 0.098039, b: 0.137255),
        TeXlineThemeChromeSpec(id: "forest-night", isDark: true, captionHex: "#121917", r: 0.070588, g: 0.098039, b: 0.090196),
    ]

    static func chrome(for id: String) -> TeXlineThemeChromeSpec {
        palettes.first { $0.id == id } ?? palettes[0]
    }
}
