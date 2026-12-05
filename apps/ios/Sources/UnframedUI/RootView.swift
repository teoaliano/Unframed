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
    }
}

struct OfflineBanner: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        if !app.online, let reach = app.reach {
            VStack(alignment: .leading, spacing: 6) {
                if let savedAt = app.savedAt, case .offline = reach {
                    Text(app.policy.banner(savedAt: savedAt)).font(.footnote.weight(.bold)).foregroundStyle(Tokens.statusWarningText)
                }
                Text(reach.message).font(.footnote).foregroundStyle(.secondary)
                Button("Try again") { Task { await app.connect() } }.secondaryButton().controlSize(.small).padding(.top, 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(Tokens.statusWarningSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Tokens.statusWarning.opacity(0.32)))
            .padding(.horizontal)
        }
    }
}

struct CantReach: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ContentUnavailableView {
            Label("Can't reach \(app.machine?.machine ?? "your machine")", systemImage: "wifi.slash")
        } description: {
            Text(app.reach?.message ?? "")
        } actions: {
            Button("Try again") { Task { await app.connect() } }
        }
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
            HStack(spacing: 4) {
                Text(app.project ?? "Projects").font(.headline)
                Image(systemName: "chevron.down").font(.caption.bold())
            }
        }
    }
}
#endif
