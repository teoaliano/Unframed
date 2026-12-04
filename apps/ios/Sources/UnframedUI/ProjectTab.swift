#if os(iOS)
import SwiftUI
import UnframedKit

struct ProjectTab: View {
    @Environment(AppModel.self) private var app
    @State private var filter: ItemFilter = .all
    @State private var asGrid = true

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    OfflineBanner()
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: Space.xs) {
                            ForEach(ItemFilter.allCases, id: \.self) { each in
                                Chip(title: each.rawValue, selected: each == filter) { filter = each }
                            }
                        }
                        .padding(.horizontal, Space.lg)
                        .padding(.vertical, Space.sm)
                    }
                    let groups = app.model.groups(filter)
                    if groups.isEmpty && !app.online && app.savedAt == nil {
                        CantReach()
                    } else if groups.isEmpty {
                        EmptyState(systemImage: "square.grid.2x2", title: "Nothing here yet", message: "What you make on the canvas shows up here.")
                            .padding(.top, Space.xxl)
                    } else {
                        LazyVStack(alignment: .leading, spacing: Space.lg, pinnedViews: .sectionHeaders) {
                            ForEach(groups) { group in
                                Section {
                                    if asGrid {
                                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: Space.xs)], spacing: Space.xs) {
                                            ForEach(group.items) { item in
                                                NavigationLink(value: item.id) { ItemTile(item: item) }.buttonStyle(.plain)
                                            }
                                        }
                                    } else {
                                        VStack(spacing: 0) {
                                            ForEach(group.items) { item in
                                                NavigationLink(value: item.id) { ItemRow(item: item) }.buttonStyle(.plain)
                                                if item.id != group.items.last?.id { Divided().padding(.leading, 56 + Space.md + Space.md) }
                                            }
                                        }
                                        .card(padding: 0)
                                    }
                                } header: {
                                    SectionLabel(text: group.title)
                                        .padding(.vertical, Space.sm)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(Tokens.surfaceBackground)
                                }
                            }
                        }
                        .padding(.horizontal, Space.lg)
                        .padding(.bottom, Space.xl)
                    }
                }
            }
            .screenBackground()
            .refreshable { await app.connect() }
            .navigationDestination(for: String.self) { id in ItemScreen(itemId: id) }
            .toolbar {
                ToolbarItem(placement: .principal) { ProjectTitle() }
                ToolbarItem(placement: .topBarLeading) { SettingsButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { withAnimation(.snappy) { asGrid.toggle() } } label: { Image(systemName: asGrid ? "list.bullet" : "square.grid.2x2") }
                        .accessibilityLabel(asGrid ? "Show as list" : "Show as grid")
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

struct ItemThumbnail: View {
    @Environment(AppModel.self) private var app
    let item: Item

    var body: some View {
        ZStack {
            Rectangle().fill(Tokens.surfaceMuted)
            switch item.kind {
            case .image:
                RemoteImage(item: item)
            case .text:
                Text(item.text ?? "")
                    .font(.system(size: Tokens.fontSize3xs))
                    .foregroundStyle(Tokens.textDefault)
                    .padding(Space.sm)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(Tokens.surfaceCard)
            case .video, .page, .motion:
                Image(systemName: item.kind.symbol)
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(Tokens.textMuted)
            }
        }
        .opacity(app.policy.canOpenLive(item.kind) ? 1 : 0.4)
    }
}

struct ItemTile: View {
    let item: Item

    var body: some View {
        Color.clear
            .aspectRatio(1, contentMode: .fit)
            .overlay { ItemThumbnail(item: item) }
            .clipShape(RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.tile, style: .continuous).strokeBorder(Tokens.borderDefault, lineWidth: 1))
            .overlay(alignment: .bottomLeading) {
                if item.kind != .image && item.kind != .text {
                    Image(systemName: item.kind.symbol).font(.caption2.weight(.semibold)).foregroundStyle(Tokens.textMuted).padding(Space.xs)
                }
            }
    }
}

struct ItemRow: View {
    let item: Item

    var body: some View {
        HStack(spacing: Space.md) {
            ItemThumbnail(item: item)
                .frame(width: 56, height: 56)
                .clipShape(RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
            VStack(alignment: .leading, spacing: Space.xxs) {
                Text(item.title).font(.ufLabel).foregroundStyle(Tokens.textDefault).lineLimit(1)
                Label(item.kind.rawValue.capitalized, systemImage: item.kind.symbol).font(.ufCaption).foregroundStyle(Tokens.textMuted).labelStyle(GapLabelStyle())
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Tokens.textMuted)
        }
        .padding(Space.md)
        .contentShape(Rectangle())
    }
}

struct RemoteImage: View {
    @Environment(AppModel.self) private var app
    let item: Item
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                ProgressView().tint(Tokens.textMuted)
            }
        }
        .task(id: item.url) {
            if let saved = app.offline.thumbnail(itemId: item.id), let made = UIImage(data: saved) { image = made }
            guard let url = item.url, let client = app.client, app.online, let data = try? await client.data(at: url), let made = UIImage(data: data) else { return }
            image = made
            if let small = made.preparingThumbnail(of: CGSize(width: 320, height: 320))?.jpegData(compressionQuality: 0.7) {
                app.offline.saveThumbnail(itemId: item.id, data: small)
            }
        }
    }
}
extension ItemKind {
    var symbol: String {
        switch self {
        case .image: "photo"
        case .video: "play.rectangle"
        case .text: "text.alignleft"
        case .page: "doc.richtext"
        case .motion: "film"
        }
    }
}
#endif
