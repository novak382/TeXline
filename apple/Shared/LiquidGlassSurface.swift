import SwiftUI

/// Real Apple Liquid Glass surface wrapper:
/// - On macOS 26 (Tahoe) / iPadOS 26+ (built with Xcode 26 SDK), uses native `.glassEffect(...)`
///   rendered by the system compositor with live refraction over underlying WKWebView content.
/// - On macOS 14–15 / iPadOS 17–18, falls back gracefully to `.ultraThinMaterial` + hairline rim.
public struct LiquidGlassModifier<S: InsettableShape>: ViewModifier {
    private let shape: S
    private let interactive: Bool

    public init(shape: S, interactive: Bool = true) {
        self.shape = shape
        self.interactive = interactive
    }

    public func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) {
            content.glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
        } else {
            fallbackGlass(content)
        }
        #else
        fallbackGlass(content)
        #endif
    }

    private func fallbackGlass(_ content: Content) -> some View {
        content
            .background(.ultraThinMaterial, in: shape)
            .overlay(
                shape.strokeBorder(
                    LinearGradient(
                        colors: [
                            Color.white.opacity(0.68),
                            Color.white.opacity(0.14),
                            Color.black.opacity(0.08),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 0.75
                )
            )
            .shadow(color: Color.black.opacity(0.12), radius: 14, x: 0, y: 6)
    }
}

public extension View {
    func texlineLiquidGlass<S: InsettableShape>(in shape: S = Capsule(), interactive: Bool = true) -> some View {
        modifier(LiquidGlassModifier(shape: shape, interactive: interactive))
    }

    static var supportsNativeAppleLiquidGlass: Bool {
        #if compiler(>=6.2)
        if #available(macOS 26.0, iOS 26.0, *) { return true }
        #endif
        return false
    }
}

/// Shared native Liquid Glass PDF floating control capsule synced with the WebView PDF viewer.
public struct NativePdfLiquidGlassDock: View {
    public struct StateModel: Equatable {
        public var page: Int = 0
        public var totalPages: Int = 0
        public var zoomPercent: Int = 100
        public var statusText: String = ""
        public var isStale: Bool = false
        public var hasPreviousBuild: Bool = false
        public var diffActive: Bool = false
        public var citeArmed: Bool = false
        public init() {}
    }

    public let state: StateModel
    public let onPrevPage: () -> Void
    public let onNextPage: () -> Void
    public let onZoomOut: () -> Void
    public let onZoomIn: () -> Void
    public let onToggleFit: () -> Void
    public let onGoToPage: (Int) -> Void
    public let onToggleLightTable: () -> Void
    public let onToggleCiteMode: () -> Void
    public let onCompile: () -> Void

    public init(
        state: StateModel,
        onPrevPage: @escaping () -> Void,
        onNextPage: @escaping () -> Void,
        onZoomOut: @escaping () -> Void,
        onZoomIn: @escaping () -> Void,
        onToggleFit: @escaping () -> Void,
        onGoToPage: @escaping (Int) -> Void,
        onToggleLightTable: @escaping () -> Void,
        onToggleCiteMode: @escaping () -> Void,
        onCompile: @escaping () -> Void
    ) {
        self.state = state
        self.onPrevPage = onPrevPage
        self.onNextPage = onNextPage
        self.onZoomOut = onZoomOut
        self.onZoomIn = onZoomIn
        self.onToggleFit = onToggleFit
        self.onGoToPage = onGoToPage
        self.onToggleLightTable = onToggleLightTable
        self.onToggleCiteMode = onToggleCiteMode
        self.onCompile = onCompile
    }

    private static let pageFormatter: NumberFormatter = {
        let formatter = NumberFormatter()
        formatter.allowsFloats = false
        formatter.minimum = 1
        return formatter
    }()

    public var body: some View {
        HStack(spacing: 3) {
            Button(action: onPrevPage) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 25, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("上一页")
            .accessibilityLabel("上一页")
            .disabled(state.page <= 1)

            HStack(spacing: 3) {
                TextField("页码", value: Binding(get: { state.page }, set: { page in
                    if page > 0 && page <= state.totalPages && page != state.page { onGoToPage(page) }
                }), formatter: Self.pageFormatter)
                    .textFieldStyle(.plain)
                    .multilineTextAlignment(.trailing)
                    .frame(width: 30)
                    .accessibilityLabel("跳转到页码")
                Text("/ \(state.totalPages)").foregroundStyle(.secondary)
            }
            .font(.system(size: 12, weight: .medium).monospacedDigit())

            Button(action: onNextPage) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 25, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("下一页")
            .accessibilityLabel("下一页")
            .disabled(state.totalPages == 0 || state.page >= state.totalPages)

            Divider().frame(height: 14)

            Button(action: onZoomOut) {
                Image(systemName: "minus")
                    .font(.system(size: 11, weight: .medium))
                    .frame(width: 25, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("缩小")
            .accessibilityLabel("缩小")

            Button(action: onToggleFit) {
                Text("\(state.zoomPercent)%")
                    .font(.system(size: 11.5, weight: .medium).monospacedDigit())
                    .frame(minWidth: 38, minHeight: 26)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("切换适合页宽与实际大小")

            Button(action: onZoomIn) {
                Image(systemName: "plus")
                    .font(.system(size: 11, weight: .medium))
                    .frame(width: 25, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("放大")
            .accessibilityLabel("放大")

            if state.hasPreviousBuild {
                Divider().frame(height: 14)
                Button(action: onToggleLightTable) {
                    Image(systemName: state.diffActive ? "square.split.2x1.fill" : "square.split.2x1")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(state.diffActive ? Color.accentColor : Color.primary)
                        .frame(width: 25, height: 28).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("灯箱对比")
                .accessibilityLabel("灯箱对比")
            }

            Button(action: onToggleCiteMode) {
                Image(systemName: "scope")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(state.citeArmed ? Color.accentColor : Color.primary)
                    .frame(width: 25, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("指向引用")
            .accessibilityLabel("指向引用")

            if state.isStale {
                Divider().frame(height: 14)
                Button(action: onCompile) {
                    Text("重编")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                }
                .buttonStyle(.plain)
                .help("重新编译")
                .accessibilityLabel("重新编译")
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 38)
        .texlineLiquidGlass(in: Capsule(), interactive: true)
    }
}
