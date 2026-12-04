#if os(iOS)
import SwiftUI
import UIKit

extension Color {
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in UIColor(rgba: traits.userInterfaceStyle == .dark ? dark : light) })
    }
}

extension UIColor {
    convenience init(rgba: UInt32) {
        self.init(
            red: CGFloat((rgba >> 24) & 0xff) / 255,
            green: CGFloat((rgba >> 16) & 0xff) / 255,
            blue: CGFloat((rgba >> 8) & 0xff) / 255,
            alpha: CGFloat(rgba & 0xff) / 255
        )
    }
}

enum Space {
    static let xxs = Tokens.spacing1
    static let xs = Tokens.spacing1_5
    static let sm = Tokens.spacing2
    static let md = Tokens.spacing3
    static let lg = Tokens.spacing4
    static let xl = Tokens.spacing6
    static let xxl = Tokens.spacing8
}

enum Radius {
    static let tile = Tokens.radiusLg
    static let control = Tokens.radiusXl
    static let card = Tokens.radius2xl
    static let sheet = Tokens.radius3xl
}

extension Font {
    static let ufLargeTitle = Font.system(.largeTitle, design: .default, weight: .semibold)
    static let ufTitle = Font.system(.title3, design: .default, weight: .semibold)
    static let ufHeadline = Font.system(.headline, design: .default, weight: .semibold)
    static let ufBody = Font.system(.body)
    static let ufCallout = Font.system(.callout)
    static let ufLabel = Font.system(.subheadline, design: .default, weight: .medium)
    static let ufCaption = Font.system(.caption)
    static let ufSection = Font.system(.footnote, design: .default, weight: .semibold)
    static let ufMono = Font.system(.caption, design: .monospaced)
}

struct UnframedTheme: ViewModifier {
    func body(content: Content) -> some View {
        content
            .tint(Tokens.actionHighlight)
            .foregroundStyle(Tokens.textDefault)
            .background(Tokens.surfaceBackground.ignoresSafeArea())
    }
}

extension View {
    func unframedTheme() -> some View { modifier(UnframedTheme()) }

    func screenBackground() -> some View {
        scrollContentBackground(.hidden).background(Tokens.surfaceBackground.ignoresSafeArea())
    }
}
#endif
