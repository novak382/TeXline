import SwiftUI
#if os(macOS)
import AppKit
#endif

/// A per-device preference. The Companion never chooses the appearance of this window.
enum AppleAppearance: String, CaseIterable {
    case system, light, dark
    static let key = "TeXline.interfaceAppearance"
    var title: String {
        switch self { case .system: "跟随系统"; case .light: "浅色"; case .dark: "深色" }
    }
    var scheme: ColorScheme? {
        switch self { case .system: nil; case .light: .light; case .dark: .dark }
    }
    static var current: Self { Self(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .system }

    @MainActor func select() {
        UserDefaults.standard.set(rawValue, forKey: Self.key)
        #if os(macOS)
        apply()
        #endif
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }
    static let changed = Notification.Name("TeXline.appearanceChanged")
    #if os(macOS)
    @MainActor func apply() {
        switch self {
        case .system: NSApp.appearance = nil
        case .light: NSApp.appearance = NSAppearance(named: .aqua)
        case .dark: NSApp.appearance = NSAppearance(named: .darkAqua)
        }
    }
    #endif
}

#if os(iOS)
struct AppearancePicker: View {
    @AppStorage(AppleAppearance.key) private var appearance = AppleAppearance.system
    var body: some View {
        Picker("界面外观", selection: Binding(get: { appearance }, set: { $0.select() })) {
            ForEach(AppleAppearance.allCases, id: \.self) { Text($0.title).tag($0) }
        }
    }
}

struct AppearanceMenu: View {
    var body: some View {
        Menu {
            AppearancePicker().pickerStyle(.inline)
        } label: {
            Image(systemName: "circle.lefthalf.filled").frame(width: 44, height: 44)
        }
        .foregroundStyle(.secondary)
        .accessibilityLabel("界面外观")
    }
}
#endif
