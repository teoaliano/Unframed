#if os(iOS)
import SwiftUI

enum ButtonVariant {
    case primary, secondary, outline, ghost, destructive, destructiveOutline

    var surface: Color {
        switch self {
        case .primary: Tokens.buttonDefaultSurface
        case .secondary: Tokens.buttonSecondarySurface
        case .outline: Tokens.buttonOutlineSurface
        case .ghost: Tokens.buttonGhostSurface
        case .destructive: Tokens.buttonDestructiveSurface
        case .destructiveOutline: Tokens.buttonDestructiveOutlineSurface
        }
    }

    var foreground: Color {
        switch self {
        case .primary: Tokens.buttonDefaultForeground
        case .secondary: Tokens.buttonSecondaryForeground
        case .outline: Tokens.buttonOutlineForeground
        case .ghost: Tokens.buttonGhostForeground
        case .destructive: Tokens.buttonDestructiveForeground
        case .destructiveOutline: Tokens.buttonDestructiveOutlineForeground
        }
    }

    var border: Color {
        switch self {
        case .primary: Tokens.buttonDefaultBorder
        case .secondary: Tokens.buttonSecondaryBorder
        case .outline: Tokens.buttonOutlineBorder
        case .ghost: Tokens.buttonGhostBorder
        case .destructive: Tokens.buttonDestructiveBorder
        case .destructiveOutline: Tokens.buttonDestructiveOutlineBorder
        }
    }
}

enum ButtonSize {
    case small, regular, large

    var height: CGFloat {
        switch self {
        case .small: Tokens.spacing8
        case .regular: Tokens.spacing10
        case .large: Tokens.spacing12
        }
    }

    var padding: CGFloat {
        switch self {
        case .small: Space.md
        case .regular: Space.lg
        case .large: Space.xl
        }
    }

    var font: Font {
        switch self {
        case .small: .ufLabel
        case .regular, .large: .ufHeadline
        }
    }
}

struct UFButtonStyle: ButtonStyle {
    var variant: ButtonVariant = .primary
    var size: ButtonSize = .regular
    var fullWidth = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(size.font)
            .labelStyle(GapLabelStyle())
            .lineLimit(1)
            .foregroundStyle(variant.foreground)
            .padding(.horizontal, size.padding)
            .frame(minHeight: size.height)
            .frame(maxWidth: fullWidth ? .infinity : nil)
            .background(variant.surface, in: Capsule())
            .overlay(Capsule().strokeBorder(variant.border, lineWidth: 1))
            .contentShape(Capsule())
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .brightness(configuration.isPressed ? -0.04 : 0)
            .opacity(enabled ? 1 : Tokens.opacityDisabled)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct GapLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: Space.xs) {
            configuration.icon
            configuration.title
        }
    }
}

extension ButtonStyle where Self == UFButtonStyle {
    static func uf(_ variant: ButtonVariant = .primary, size: ButtonSize = .regular, fullWidth: Bool = false) -> UFButtonStyle {
        UFButtonStyle(variant: variant, size: size, fullWidth: fullWidth)
    }
}

struct IconButtonStyle: ButtonStyle {
    var variant: ButtonVariant = .secondary
    var diameter: CGFloat = Tokens.spacing9
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(.iconOnly)
            .font(.system(size: diameter * 0.42, weight: .semibold))
            .foregroundStyle(variant.foreground)
            .frame(width: diameter, height: diameter)
            .background(variant.surface, in: Circle())
            .overlay(Circle().strokeBorder(variant.border, lineWidth: 1))
            .contentShape(Circle())
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .opacity(enabled ? 1 : Tokens.opacityDisabled)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == IconButtonStyle {
    static func icon(_ variant: ButtonVariant = .secondary, diameter: CGFloat = Tokens.spacing9) -> IconButtonStyle {
        IconButtonStyle(variant: variant, diameter: diameter)
    }
}

struct Chip: View {
    let title: String
    var systemImage: String?
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Space.xs) {
                if let systemImage { Image(systemName: systemImage) }
                Text(title)
            }
            .font(.ufLabel)
            .foregroundStyle(selected ? Tokens.actionOnPrimary : Tokens.buttonSecondaryForeground)
            .padding(.horizontal, Space.md)
            .frame(height: Tokens.spacing8)
            .background(selected ? Tokens.actionPrimary : Tokens.buttonSecondarySurface, in: Capsule())
            .overlay(Capsule().strokeBorder(selected ? .clear : Tokens.buttonSecondaryBorder, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.15), value: selected)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct CardModifier: ViewModifier {
    var padding: CGFloat = Space.lg
    var surface: Color = Tokens.surfaceCard

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Tokens.borderDefault, lineWidth: 1))
            .shadow(color: .black.opacity(0.04), radius: 8, y: 2)
    }
}

extension View {
    func card(padding: CGFloat = Space.lg, surface: Color = Tokens.surfaceCard) -> some View {
        modifier(CardModifier(padding: padding, surface: surface))
    }
}

enum Tone {
    case neutral, info, success, warning, error

    var foreground: Color {
        switch self {
        case .neutral: Tokens.badgeSecondaryForeground
        case .info: Tokens.statusInfoText
        case .success: Tokens.statusSuccessText
        case .warning: Tokens.statusWarningText
        case .error: Tokens.statusErrorText
        }
    }

    var surface: Color {
        switch self {
        case .neutral: Tokens.badgeSecondarySurface
        case .info: Tokens.statusInfoSurface
        case .success: Tokens.statusSuccessSurface
        case .warning: Tokens.statusWarningSurface
        case .error: Tokens.statusErrorSurface
        }
    }

    var accent: Color {
        switch self {
        case .neutral: Tokens.textMuted
        case .info: Tokens.statusInfo
        case .success: Tokens.statusSuccess
        case .warning: Tokens.statusWarning
        case .error: Tokens.statusError
        }
    }
}

struct Badge: View {
    let text: String
    var tone: Tone = .neutral
    var systemImage: String?

    var body: some View {
        HStack(spacing: Space.xxs) {
            if let systemImage { Image(systemName: systemImage).imageScale(.small) }
            Text(text)
        }
        .font(.ufCaption.weight(.medium))
        .foregroundStyle(tone.foreground)
        .padding(.horizontal, Space.sm)
        .padding(.vertical, Space.xxs / 2)
        .background(tone.surface, in: Capsule())
    }
}

struct Banner<Actions: View>: View {
    var tone: Tone = .neutral
    var systemImage: String
    var title: String?
    var message: String
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        HStack(alignment: .top, spacing: Space.md) {
            Image(systemName: systemImage)
                .font(.ufHeadline)
                .foregroundStyle(tone.accent)
            VStack(alignment: .leading, spacing: Space.xxs) {
                if let title { Text(title).font(.ufLabel).foregroundStyle(Tokens.bannerForeground) }
                Text(message).font(.ufCaption).foregroundStyle(Tokens.bannerDescription)
                actions().padding(.top, Space.xs)
            }
            Spacer(minLength: 0)
        }
        .padding(Space.md)
        .background(Tokens.bannerSurface, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .background(tone.surface, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(tone == .neutral ? Tokens.bannerBorder : tone.accent.opacity(0.3), lineWidth: 1))
    }
}

extension Banner where Actions == EmptyView {
    init(tone: Tone = .neutral, systemImage: String, title: String? = nil, message: String) {
        self.init(tone: tone, systemImage: systemImage, title: title, message: message) { EmptyView() }
    }
}

struct EmptyState<Actions: View>: View {
    let systemImage: String
    let title: String
    var message: String?
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        VStack(spacing: Space.md) {
            Image(systemName: systemImage)
                .font(.system(size: 26, weight: .medium))
                .foregroundStyle(Tokens.chatListRowMeta)
                .frame(width: Tokens.spacing14, height: Tokens.spacing14)
                .background(Tokens.surfaceMuted, in: Circle())
                .overlay(Circle().strokeBorder(Tokens.borderDefault, lineWidth: 1))
            Text(title).font(.ufHeadline).multilineTextAlignment(.center)
            if let message {
                Text(message).font(.ufCallout).foregroundStyle(Tokens.textMuted).multilineTextAlignment(.center)
            }
            actions().padding(.top, Space.xs)
        }
        .padding(Space.xl)
        .frame(maxWidth: 360)
        .frame(maxWidth: .infinity)
    }
}

extension EmptyState where Actions == EmptyView {
    init(systemImage: String, title: String, message: String? = nil) {
        self.init(systemImage: systemImage, title: title, message: message) { EmptyView() }
    }
}

struct SectionLabel: View {
    let text: String

    var body: some View {
        Text(text.uppercased())
            .font(.ufSection)
            .tracking(0.6)
            .foregroundStyle(Tokens.textMuted)
    }
}

struct Pill: View {
    let text: String
    var systemImage: String?

    var body: some View {
        HStack(spacing: Space.xxs) {
            if let systemImage { Image(systemName: systemImage).imageScale(.small) }
            Text(text).lineLimit(1)
        }
        .font(.ufCaption.weight(.medium))
        .foregroundStyle(Tokens.attachmentThumbForeground)
        .padding(.horizontal, Space.sm)
        .frame(height: Tokens.spacing7)
        .background(Tokens.surfaceMuted, in: Capsule())
        .overlay(Capsule().strokeBorder(Tokens.borderDefault, lineWidth: 1))
    }
}

struct FieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .font(.ufBody)
            .padding(.horizontal, Space.md)
            .frame(minHeight: Tokens.spacing10)
            .background(Tokens.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Tokens.borderStrong, lineWidth: 1))
    }
}

extension TextFieldStyle where Self == FieldStyle {
    static var uf: FieldStyle { FieldStyle() }
}

struct Divided: View {
    var body: some View {
        Rectangle().fill(Tokens.borderDefault).frame(height: 1)
    }
}
#endif
