import WebKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Keep actions in the existing editor. Only display strings, state and
/// transient numeric identifiers cross this boundary, never executable code.
struct AppleMenuEntry: Identifiable {
    let id: Int
    let kind: String
    let title: String
    let shortcut: String
    let checked: Bool
    let enabled: Bool
    let children: [AppleMenuEntry]

    init?(_ value: JSONValue, nested: Bool = false) {
        guard let obj = value.objectValue, let number = obj["id"]?.intValue, number > 0 else { return nil }
        id = number
        kind = obj.string("kind")
        title = obj.string("title")
        shortcut = obj.string("shortcut")
        checked = obj.bool("checked")
        enabled = obj.bool("enabled")
        children = nested ? [] : (obj["children"]?.arrayValue ?? []).compactMap { Self($0, nested: true) }
    }
}

@MainActor
final class AppleMenuPresenter: NSObject {
    private weak var web: WKWebView?
    private var sequence = 0
    #if os(macOS)
    private(set) var menu: NSMenu?
    private var selected = 0
    #else
    private weak var overlay: UIHostingController<PadMenu>?
    #endif

    func present(_ payload: [String: JSONValue], in web: WKWebView) {
        guard let number = payload["sequence"]?.intValue, number > 0 else { return }
        if payload.bool("dismiss") {
            if number == sequence { dismiss() }
            return
        }
        dismiss()
        sequence = number
        self.web = web
        let items = (payload["items"]?.arrayValue ?? []).compactMap { AppleMenuEntry($0) }
        guard !items.isEmpty, web.window != nil else { finish(0); return }
        let ratio = web.bounds.width / max(1, payload.double("width"))
        let point = CGPoint(x: max(0, payload.double("x") * ratio),
                            y: max(0, payload.double("y") * ratio))
        #if os(macOS)
        let popup = buildMenu(items)
        menu = popup
        selected = 0
        #if !TEXLINE_SMOKE
        let anchor = CGPoint(x: min(point.x, web.bounds.width),
                             y: web.isFlipped ? point.y : web.bounds.height - point.y)
        // Leave WebKit's message-handler stack before entering AppKit tracking.
        DispatchQueue.main.async { [weak self, weak web] in
            guard let self, let web, self.menu === popup else { return }
            popup.popUp(positioning: nil, at: anchor, in: web)
            if self.menu === popup { self.finish(self.selected) }
        }
        #endif
        #else
        var responder: UIResponder? = web.next
        while let current = responder, !(current is UIViewController) { responder = current.next }
        guard let parent = responder as? UIViewController else { finish(0); return }
        let content = PadMenu(entries: items, origin: point) { [weak self] id in
            guard self?.sequence == number else { return }
            self?.finish(id)
        }
        let host = UIHostingController(rootView: content)
        parent.addChild(host)
        host.view.backgroundColor = .clear
        host.view.frame = web.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.view.accessibilityViewIsModal = true
        web.addSubview(host.view)
        host.didMove(toParent: parent)
        overlay = host
        UIAccessibility.post(notification: .screenChanged, argument: host.view)
        #endif
    }

    func dismiss() {
        #if os(macOS)
        let old = menu
        menu = nil
        old?.cancelTracking()
        #else
        overlay?.willMove(toParent: nil)
        overlay?.view.removeFromSuperview()
        overlay?.removeFromParent()
        overlay = nil
        #endif
        sequence = 0
    }

    func finish(_ id: Int) {
        let number = sequence
        guard number > 0, let web else { return }
        dismiss()
        web.evaluateJavaScript("window.__texlinePickMenu?.(\(number),\(id))", completionHandler: nil)
    }

    #if os(macOS)
    @objc private func pick(_ sender: NSMenuItem) {
        selected = sender.tag
        #if TEXLINE_SMOKE
        finish(selected)
        #endif
    }

    private func buildMenu(_ entries: [AppleMenuEntry]) -> NSMenu {
        let result = NSMenu()
        result.autoenablesItems = false
        for entry in entries {
            if entry.kind == "separator" { result.addItem(.separator()); continue }
            if entry.kind == "header" { result.addItem(.sectionHeader(title: entry.title)); continue }
            let item = NSMenuItem(title: entry.title, action: nil, keyEquivalent: "")
            item.isEnabled = entry.enabled
            item.tag = entry.id
            item.state = entry.checked ? .on : .off
            if entry.children.isEmpty {
                item.action = #selector(pick(_:))
                item.target = self
                let hint = entry.shortcut
                var mask: NSEvent.ModifierFlags = []
                if hint.contains("⌘") { mask.insert(.command) }
                if hint.contains("⇧") { mask.insert(.shift) }
                if hint.contains("⌥") { mask.insert(.option) }
                if hint.contains("⌃") { mask.insert(.control) }
                let key = hint.filter { !"⌘⇧⌥⌃ ".contains($0) }
                let special = ["↑": NSUpArrowFunctionKey, "↓": NSDownArrowFunctionKey,
                               "←": NSLeftArrowFunctionKey, "→": NSRightArrowFunctionKey,
                               "F2": NSF2FunctionKey, "F11": NSF11FunctionKey, "F12": NSF12FunctionKey,
                               "⌫": NSDeleteCharacter, "⇥": NSTabCharacter, "⎋": 0x1B]
                if let code = special[key], let scalar = UnicodeScalar(code) {
                    item.keyEquivalent = String(scalar)
                } else if key.count == 1 && !mask.isEmpty {
                    item.keyEquivalent = (key == "↩" || key == "⏎") ? "\r" : key.lowercased()
                }
                item.keyEquivalentModifierMask = mask
            } else {
                item.submenu = buildMenu(entry.children)
            }
            result.addItem(item)
        }
        return result
    }
    #endif
}

#if os(iOS)
private struct PadMenu: View {
    let entries: [AppleMenuEntry]
    let origin: CGPoint
    let choose: (Int) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            let width = min(320, max(1, size.width - 24))
            let estimated = entries.reduce(CGFloat(16)) {
                $0 + ($1.kind == "separator" ? 9 : $1.kind == "header" ? 32 : 44)
            }
            let height = min(estimated, max(1, size.height - 24))
            ZStack(alignment: .topLeading) {
                Color.clear.contentShape(Rectangle()).onTapGesture { choose(0) }
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(entries) { entry in
                            if entry.kind == "separator" {
                                Divider().padding(.vertical, 4)
                            } else if entry.kind == "header" {
                                Text(entry.title).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                                    .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading).padding(.leading, 12)
                            } else if !entry.children.isEmpty {
                                Menu {
                                    ForEach(entry.children) { child in
                                        if child.kind == "separator" { Divider() }
                                        else {
                                            Button { choose(child.id) } label: {
                                                if child.checked { Label(child.title, systemImage: "checkmark") }
                                                else { Text(child.title) }
                                            }.disabled(!child.enabled)
                                        }
                                    }
                                } label: { row(entry) }.menuOrder(.fixed)
                            } else {
                                Button { choose(entry.id) } label: { row(entry) }.disabled(!entry.enabled)
                            }
                        }
                    }.padding(8)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(width: width, height: height)
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .texlineLiquidGlass(in: RoundedRectangle(cornerRadius: 24, style: .continuous), interactive: false)
                .accessibilityAction(.escape) { choose(0) }
                .offset(x: min(origin.x, size.width - width - 12).clampedInset,
                        y: min(origin.y, size.height - height - 12).clampedInset)
                .transaction { if reduceMotion { $0.animation = nil } }
            }
        }
    }

    private func row(_ entry: AppleMenuEntry) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark").font(.footnote.bold()).opacity(entry.checked ? 1 : 0)
            Text(entry.title).lineLimit(2).truncationMode(.middle)
            Spacer(minLength: 4)
            if !entry.children.isEmpty { Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.secondary) }
            else { Text(entry.shortcut).font(.subheadline).foregroundStyle(.secondary) }
        }
        .foregroundStyle(.primary).padding(.horizontal, 8)
        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle()).hoverEffect(.highlight)
    }
}

private extension CGFloat {
    var clampedInset: CGFloat { Swift.max(12, self) }
}
#endif
