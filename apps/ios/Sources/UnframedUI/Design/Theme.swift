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

extension View {
    func unframedTheme() -> some View { tint(Tokens.actionPrimary) }

    func primaryButton() -> some View {
        buttonStyle(.borderedProminent).buttonBorderShape(.capsule).foregroundStyle(Tokens.actionOnPrimary)
    }

    func secondaryButton() -> some View { buttonStyle(.bordered).buttonBorderShape(.capsule) }

    func card() -> some View {
        padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Tokens.surfaceCard, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Tokens.borderDefault))
    }

    @ViewBuilder
    func glassPanel(cornerRadius: CGFloat) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26, *) {
            glassEffect(.regular, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        } else {
            materialPanel(cornerRadius: cornerRadius)
        }
        #else
        materialPanel(cornerRadius: cornerRadius)
        #endif
    }

    private func materialPanel(cornerRadius: CGFloat) -> some View {
        background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).strokeBorder(Tokens.borderDefault))
    }
}

struct Eyebrow: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text.uppercased()).font(.caption2.weight(.bold)).tracking(1.1).foregroundStyle(.secondary)
    }
}
#endif
