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
                    HStack(spacing: 8) {
                        ForEach(ItemFilter.allCases, id: \.self) { each in
                            if each == filter {
                                Button(each.rawValue) { filter = each }.primaryButton()
                            } else {
                                Button(each.rawValue) { filter = each }.secondaryButton().tint(.secondary)
                            }
                        }
                    }
                    .controlSize(.small)
                    .sensoryFeedback(.selection, trigger: filter)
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
                                Text(group.title).font(.footnote.weight(.semibold)).foregroundStyle(.secondary).padding(.vertical, 6).frame(maxWidth: .infinity, alignment: .leading).background(.background)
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
                ThumbnailImage(item: item)
            case .text:
                Text(item.text ?? "").font(.caption2).padding(6).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            case .video:
                Image(systemName: "play.rectangle").font(.title2)
            case .page, .motion:
                if item.picture != nil {
                    ThumbnailImage(item: item)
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
        Color.clear
            .aspectRatio(1, contentMode: .fit)
            .overlay { ItemThumbnail(item: item) }
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
    }
}

struct ItemRow: View {
    let item: Item

    var body: some View {
        HStack {
            ItemThumbnail(item: item).frame(width: 56, height: 56).clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            VStack(alignment: .leading) {
                Text(item.title).lineLimit(1)
                Text(item.kind.rawValue.capitalized).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
        }
        .foregroundStyle(.primary)
    }
}

@MainActor
enum ThumbnailCache {
    static let images: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 400
        return cache
    }()
}

struct ThumbnailImage: View {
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
        .task(id: item.pictureKey) {
            guard let key = item.pictureKey else { return }
            if let cached = ThumbnailCache.images.object(forKey: key as NSString) {
                image = cached
                return
            }
            if image == nil, let saved = app.offline.thumbnail(itemId: item.id) { image = UIImage(data: saved) }
            guard let path = item.thumbnailPath, let client = app.client, app.online else { return }
            guard let data = try? await client.thumbnail(at: path, fallback: item.picture), let made = UIImage(data: data) else { return }
            let small = made.preparingThumbnail(of: CGSize(width: 320, height: 320)) ?? made
            ThumbnailCache.images.setObject(small, forKey: key as NSString)
            image = small
            if let jpeg = small.jpegData(compressionQuality: 0.7) { app.offline.saveThumbnail(itemId: item.id, data: jpeg) }
        }
    }
}

struct RemoteImage: View {
    @Environment(AppModel.self) private var app
    let item: Item
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                ProgressView()
            }
        }
        .task(id: item.pictureKey) {
            if let saved = app.offline.thumbnail(itemId: item.id), let made = UIImage(data: saved) { image = made }
            guard let url = item.picture, let client = app.client, app.online, let data = try? await client.data(at: url), let made = UIImage(data: data) else { return }
            image = made
        }
    }
}
#endif
