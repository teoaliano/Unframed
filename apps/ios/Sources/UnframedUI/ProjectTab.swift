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
                OfflineBanner()
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(ItemFilter.allCases, id: \.self) { each in
                            Button(each.rawValue) { filter = each }
                                .buttonStyle(.bordered)
                                .tint(each == filter ? .accentColor : .secondary)
                        }
                    }
                    .padding(.horizontal)
                }
                let groups = app.model.groups(filter)
                if groups.isEmpty && !app.online && app.savedAt == nil {
                    CantReach()
                } else {
                    LazyVStack(alignment: .leading, spacing: 16, pinnedViews: .sectionHeaders) {
                        ForEach(groups) { group in
                            Section {
                                if asGrid {
                                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4)], spacing: 4) {
                                        ForEach(group.items) { item in
                                            NavigationLink(value: item.id) { ItemTile(item: item) }
                                        }
                                    }
                                } else {
                                    ForEach(group.items) { item in
                                        NavigationLink(value: item.id) { ItemRow(item: item) }
                                    }
                                }
                            } header: {
                                Text(group.title).font(.subheadline.bold()).padding(.vertical, 4).frame(maxWidth: .infinity, alignment: .leading).background(.background)
                            }
                        }
                    }
                    .padding(.horizontal)
                }
            }
            .refreshable { await app.connect() }
            .navigationDestination(for: String.self) { id in ItemScreen(itemId: id) }
            .toolbar {
                ToolbarItem(placement: .principal) { ProjectTitle() }
                ToolbarItem(placement: .topBarLeading) { SettingsButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { asGrid.toggle() } label: { Image(systemName: asGrid ? "list.bullet" : "square.grid.2x2") }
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
            Rectangle().fill(.quaternary)
            switch item.kind {
            case .image:
                RemoteImage(item: item)
            case .text:
                Text(item.text ?? "").font(.caption2).padding(6).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            case .video:
                Image(systemName: "play.rectangle").font(.title2)
            case .page, .motion:
                if item.picture != nil {
                    RemoteImage(item: item)
                } else {
                    Image(systemName: item.kind == .page ? "doc.richtext" : "film").font(.title2)
                }
            }
        }
        .opacity(app.policy.canOpenLive(item.kind) ? 1 : 0.4)
    }
}

struct ItemTile: View {
    let item: Item

    var body: some View {
        ItemThumbnail(item: item).aspectRatio(1, contentMode: .fill).clipShape(RoundedRectangle(cornerRadius: 6))
    }
}

struct ItemRow: View {
    let item: Item

    var body: some View {
        HStack {
            ItemThumbnail(item: item).frame(width: 56, height: 56).clipShape(RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading) {
                Text(item.title).lineLimit(1)
                Text(item.kind.rawValue.capitalized).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
        }
        .foregroundStyle(.primary)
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
                ProgressView()
            }
        }
        .task(id: item.picture) {
            if let saved = app.offline.thumbnail(itemId: item.id), let made = UIImage(data: saved) { image = made }
            guard let url = item.picture, let client = app.client, app.online, let data = try? await client.data(at: url), let made = UIImage(data: data) else { return }
            image = made
            if let small = made.preparingThumbnail(of: CGSize(width: 320, height: 320))?.jpegData(compressionQuality: 0.7) {
                app.offline.saveThumbnail(itemId: item.id, data: small)
            }
        }
    }
}
#endif
