#if os(iOS)
import SwiftUI
import UnframedKit

public struct RootView: View {
    @State private var app = AppModel()

    public init() {}

    public var body: some View {
        Group {
            if app.machine == nil {
                PairingView()
            } else if app.deviceKind == .ipad {
                CanvasScreen()
            } else {
                PhoneTabs()
            }
        }
        .unframedTheme()
        .environment(app)
        .task { await app.connect() }
    }
}

struct PhoneTabs: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        TabView {
            ProjectTab().tabItem { Label("Project", systemImage: "square.grid.2x2") }
            AgentTab().tabItem { Label("Agent", systemImage: "bubble.left.and.bubble.right") }
                .badge(app.chats.waitingCount)
        }
        .tint(Tokens.actionPrimary)
    }
}

struct OfflineBanner: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        if !app.online, let reach = app.reach {
            Banner(
                tone: .warning,
                systemImage: "wifi.slash",
                title: app.savedAt.flatMap { savedAt in if case .offline = reach { app.policy.banner(savedAt: savedAt) } else { nil } },
                message: reach.message
            ) {
                Button("Try again") { Task { await app.connect() } }.buttonStyle(.uf(.secondary, size: .small))
            }
            .padding(.horizontal, Space.lg)
            .padding(.vertical, Space.sm)
        }
    }
}

struct CantReach: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        EmptyState(systemImage: "wifi.slash", title: "Can't reach \(app.machine?.machine ?? "your machine")", message: app.reach?.message) {
            Button("Try again") { Task { await app.connect() } }.buttonStyle(.uf())
        }
        .padding(.top, Space.xxl)
    }
}

struct ProjectTitle: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Menu {
            ForEach(app.projects, id: \.self) { name in
                Button(name) { app.project = name }
            }
        } label: {
            HStack(spacing: Space.xxs) {
                Text(app.project ?? "Projects").font(.ufHeadline).foregroundStyle(Tokens.textDefault)
                Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(Tokens.textMuted)
            }
            .padding(.horizontal, Space.md)
            .frame(height: Tokens.spacing8)
            .background(Tokens.surfaceAccent, in: Capsule())
        }
    }
}
#endif
