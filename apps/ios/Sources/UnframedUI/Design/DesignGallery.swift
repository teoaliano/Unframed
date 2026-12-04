#if os(iOS)
import SwiftUI

struct DesignGallery: View {
    @State private var filter = "All"
    @State private var text = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                group("Brand") {
                    HStack(spacing: Space.lg) {
                        LogoMark(size: 56)
                        LogoMark(size: 40)
                        LogoMark(size: 28)
                    }
                }
                group("Buttons") {
                    VStack(alignment: .leading, spacing: Space.sm) {
                        Button("Primary") {}.buttonStyle(.uf(.primary))
                        Button("Secondary") {}.buttonStyle(.uf(.secondary))
                        Button("Outline") {}.buttonStyle(.uf(.outline))
                        Button("Ghost") {}.buttonStyle(.uf(.ghost))
                        Button("Destructive") {}.buttonStyle(.uf(.destructive))
                        Button("Destructive outline") {}.buttonStyle(.uf(.destructiveOutline))
                        Button("Disabled") {}.buttonStyle(.uf()).disabled(true)
                        Button { } label: { Label("Large, full width", systemImage: "qrcode.viewfinder") }.buttonStyle(.uf(size: .large, fullWidth: true))
                        HStack(spacing: Space.sm) {
                            Button { } label: { Label("Settings", systemImage: "gearshape") }.buttonStyle(.icon())
                            Button { } label: { Label("Close", systemImage: "xmark") }.buttonStyle(.icon(.ghost))
                            Button { } label: { Label("Send", systemImage: "arrow.up") }.buttonStyle(SendButtonStyle(stop: false))
                            Button { } label: { Label("Stop", systemImage: "stop.fill") }.buttonStyle(SendButtonStyle(stop: true))
                        }
                    }
                }
                group("Chips") {
                    HStack(spacing: Space.xs) {
                        ForEach(["All", "Images", "Pages"], id: \.self) { each in
                            Chip(title: each, selected: filter == each) { filter = each }
                        }
                    }
                }
                group("Badges and pills") {
                    VStack(alignment: .leading, spacing: Space.sm) {
                        HStack(spacing: Space.xs) {
                            Badge(text: "Neutral")
                            Badge(text: "Info", tone: .info)
                            Badge(text: "Done", tone: .success)
                        }
                        HStack(spacing: Space.xs) {
                            Badge(text: "Offline", tone: .warning)
                            Badge(text: "Failed", tone: .error, systemImage: "xmark")
                        }
                        Pill(text: "poster.png", systemImage: "paperclip")
                    }
                }
                group("Banners") {
                    VStack(spacing: Space.sm) {
                        Banner(systemImage: "info.circle", title: "Heads up", message: "A neutral note.")
                        Banner(tone: .warning, systemImage: "wifi.slash", title: "Offline since 10:42", message: "Can't reach linuxbox.") {
                            Button("Try again") {}.buttonStyle(.uf(.secondary, size: .small))
                        }
                        Banner(tone: .error, systemImage: "exclamationmark.triangle.fill", message: "Pairing did not work.")
                    }
                }
                group("Card") {
                    VStack(alignment: .leading, spacing: Space.sm) {
                        Text("The plan is ready").font(.ufHeadline)
                        Text("Cards hold prompts, plans and lists.").font(.ufCallout).foregroundStyle(Tokens.textMuted)
                    }
                    .card()
                }
                group("Field") {
                    TextField("Machine name", text: $text).textFieldStyle(.uf)
                }
                group("Empty state") {
                    EmptyState(systemImage: "square.grid.2x2", title: "Nothing here yet", message: "What you make on the canvas shows up here.").card()
                }
                group("Type") {
                    VStack(alignment: .leading, spacing: Space.xs) {
                        Text("Large title").font(.ufLargeTitle)
                        Text("Title").font(.ufTitle)
                        Text("Headline").font(.ufHeadline)
                        Text("Body text").font(.ufBody)
                        Text("Callout").font(.ufCallout)
                        Text("Label").font(.ufLabel)
                        Text("Caption").font(.ufCaption).foregroundStyle(Tokens.textMuted)
                        Text("mono caption").font(.ufMono)
                    }
                }
            }
            .padding(Space.lg)
        }
        .background(Tokens.surfaceBackground.ignoresSafeArea())
        .navigationTitle("Components")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Space.md) {
            SectionLabel(text: title)
            content()
        }
    }
}

#Preview("Light") {
    NavigationStack { DesignGallery() }.unframedTheme()
}

#Preview("Dark") {
    NavigationStack { DesignGallery() }.unframedTheme().preferredColorScheme(.dark)
}
#endif
