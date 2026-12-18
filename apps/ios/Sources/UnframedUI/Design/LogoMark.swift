#if os(iOS)
import SwiftUI

struct LogoShapes: Shape {
    func path(in rect: CGRect) -> Path {
        let unit = min(rect.width, rect.height) / 1024
        let corner = 52.8 * unit
        func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
            CGRect(x: rect.minX + x * unit, y: rect.minY + y * unit, width: w * unit, height: h * unit)
        }
        var path = Path()
        path.addRoundedRect(in: box(179, 251, 301, 154), cornerRadii: RectangleCornerRadii(topLeading: corner, bottomLeading: 0, bottomTrailing: 0, topTrailing: corner), style: .continuous)
        path.addRoundedRect(in: box(568, 224, 288, 240), cornerSize: CGSize(width: corner, height: corner), style: .continuous)
        path.addEllipse(in: box(160, 528, 304, 304))
        path.addRoundedRect(in: box(544, 619, 300, 154), cornerSize: CGSize(width: corner, height: corner), style: .continuous)
        return path
    }
}

struct LogoMark: View {
    var size: CGFloat = 72

    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(light: 0x1f1f1fff, dark: 0x1f1f1fff), Color(light: 0x000000ff, dark: 0x000000ff)], startPoint: .leading, endPoint: .trailing)
            LogoShapes().fill(.white)
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous).strokeBorder(Tokens.borderDefault, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: size * 0.2, y: size * 0.08)
        .accessibilityHidden(true)
    }
}
#endif
