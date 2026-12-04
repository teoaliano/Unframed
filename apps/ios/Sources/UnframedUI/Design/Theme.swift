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

    func primaryButton() -> some View { buttonStyle(.borderedProminent).foregroundStyle(Tokens.actionOnPrimary) }
}
#endif
