#if os(iOS)
import AVKit
import Photos
import SwiftUI
import UnframedKit
import WebKit

struct ItemScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let itemId: String
    @State private var showDials = false
    @State private var showMadeWith = false
    @State private var showAgent = false
    @State private var dials: DialsSession?
    @State private var preview = PreviewController()
    @State private var saved: String?

    private var item: Item? { app.model.item(itemId) }

    var body: some View {
        Group {
            if let item {
                content(item)
            } else {
                EmptyState(systemImage: "questionmark.square.dashed", title: "This item is gone", message: "It was removed from the canvas.")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let item { ShareButton(item: item) }
            }
        }
        .onChange(of: app.online) { _, online in
            if !online, let item, !app.policy.canOpenLive(item.kind) { dismiss() }
        }
    }

    @ViewBuilder
    private func content(_ item: Item) -> some View {
        VStack(spacing: 0) {
            switch item.kind {
            case .image:
                RemoteImage(item: item).scaledToFit().frame(maxWidth: .infinity, maxHeight: .infinity)
            case .video:
                if let url = item.url, let endpoint = app.endpoint {
                    VideoPlayer(player: AVPlayer(url: endpoint.url(url)))
                }
            case .text:
                ScrollView {
                    Text(item.text ?? "")
                        .font(.ufBody)
                        .lineSpacing(4)
                        .textSelection(.enabled)
                        .card(padding: Space.lg)
                        .padding(Space.lg)
                }
            case .page, .motion:
                LivePreview(item: item, controller: preview) { message in
                    var session = dials ?? DialsSession(project: app.model.project, shapeId: item.id, saved: item.dials)
                    if session.hear(message) { dials = session }
                }
            }
            buttons(item)
        }
        .background(Tokens.surfaceBackground.ignoresSafeArea())
        .navigationTitle(item.title)
        .sheet(isPresented: $showDials) {
            if let dials { DialsSheet(session: dials, preview: preview) { self.dials = $0 }.presentationDetents([.medium]) }
        }
        .sheet(isPresented: $showMadeWith) { MadeWithSheet(item: item).presentationDetents([.medium, .large]) }
        .sheet(isPresented: $showAgent) { ItemChats(item: item) }
    }

    private func buttons(_ item: Item) -> some View {
        HStack(spacing: Space.xs) {
            if item.kind == .page || item.kind == .motion {
                ActionItem(title: "Dials", systemImage: "slider.horizontal.3") { showDials = true }
                    .disabled(dials?.hasDials != true || !app.online)
            }
            ActionItem(title: "Made with", systemImage: "info.circle") { showMadeWith = true }
            ActionItem(title: "Agent", systemImage: "bubble.left") { showAgent = true }
            if item.kind == .image || item.kind == .video {
                ActionItem(title: saved ?? "Save", systemImage: saved == "Saved" ? "checkmark" : "square.and.arrow.down") { Task { await saveToPhotos(item) } }
                    .disabled(!app.policy.canSaveToPhotos)
            }
            if item.kind == .text {
                ActionItem(title: "Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = item.text }
            }
        }
        .padding(Space.xs)
        .background(Tokens.surfaceCard, in: Capsule())
        .overlay(Capsule().strokeBorder(Tokens.borderDefault, lineWidth: 1))
        .shadow(color: .black.opacity(0.08), radius: 16, y: 6)
        .padding(.vertical, Space.md)
    }

    private func saveToPhotos(_ item: Item) async {
        guard let url = item.url, let client = app.client, let data = try? await client.data(at: url) else { return }
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(item.title)
        try? data.write(to: file)
        do {
            try await PHPhotoLibrary.shared().performChanges {
                if item.kind == .video {
                    PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: file)
                } else {
                    PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
                }
            }
            saved = "Saved"
        } catch {
            saved = "Not saved"
        }
    }
}

struct ActionItem: View {
    let title: String
    let systemImage: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            VStack(spacing: Space.xxs) {
                Image(systemName: systemImage).font(.system(size: 17, weight: .medium)).frame(height: 22)
                Text(title).font(.system(size: Tokens.fontSize2xs, weight: .medium))
            }
            .foregroundStyle(Tokens.buttonGhostForeground)
            .frame(width: 68, height: 52)
            .contentShape(Capsule())
        }
        .buttonStyle(PressFade())
        .opacity(enabled ? 1 : Tokens.opacityDisabled)
    }
}

struct PressFade: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Tokens.surfaceAccent : .clear, in: Capsule())
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct ShareButton: View {
    @Environment(AppModel.self) private var app
    let item: Item
    @State private var file: URL?

    var body: some View {
        Group {
            if item.kind == .text {
                ShareLink(item: item.text ?? "")
            } else if let file {
                ShareLink(item: file)
            } else {
                ProgressView()
            }
        }
        .task(id: item.url) {
            guard item.kind != .text, let url = item.url, let client = app.client else { return }
            if item.kind == .page || item.kind == .motion {
                file = app.endpoint?.url(url)
                return
            }
            guard let data = try? await client.data(at: url) else { return }
            let local = FileManager.default.temporaryDirectory.appendingPathComponent(item.title)
            try? data.write(to: local)
            file = local
        }
    }
}

@MainActor
final class PreviewController {
    weak var web: WKWebView?

    func run(_ script: String) {
        web?.evaluateJavaScript(script)
    }
}

struct LivePreview: UIViewRepresentable {
    @Environment(AppModel.self) private var app
    let item: Item
    let controller: PreviewController
    let heard: (JSONValue) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(heard: heard, open: item.url ?? "") }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, name: hostHandlerName)
        configuration.allowsInlineMediaPlayback = true
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        controller.web = web
        context.coordinator.web = web
        if let endpoint = app.endpoint { web.load(endpoint.request("/native/host")) }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let heard: (JSONValue) -> Void
        let open: String
        weak var web: WKWebView?

        init(heard: @escaping (JSONValue) -> Void, open: String) {
            self.heard = heard
            self.open = open
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.evaluateJavaScript(DialsSession.openScript(open))
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let data = try? JSONSerialization.data(withJSONObject: message.body), let json = try? JSONDecoder().decode(JSONValue.self, from: data) else { return }
            heard(json)
        }
    }
}

struct DialsSheet: View {
    @Environment(AppModel.self) private var app
    @State var session: DialsSession
    let preview: PreviewController
    let changed: (DialsSession) -> Void

    var body: some View {
        NavigationStack {
            Form {
                DialControls(entries: session.entries, values: session.values) { key, value in
                    apply(session.set(key, value))
                }
            }
            .screenBackground()
            .navigationTitle(session.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Reset") { apply(session.reset()) }.disabled(!session.changed)
                }
            }
        }
    }

    private func apply(_ values: [String: JSONValue]) {
        changed(session)
        preview.run(DialsSession.hostScript(values))
        guard let client = app.client else { return }
        let project = session.project
        let shapeId = session.shapeId
        Task { try? await client.setDials(project: project, shapeId: shapeId, values: values) }
    }
}

struct DialControls: View {
    let entries: [DialEntry]
    let values: [String: JSONValue]
    let set: (String, JSONValue) -> Void

    var body: some View {
        ForEach(entries, id: \.key) { entry in
            switch entry {
            case .range(let key, let value, let min, let max, let step):
                VStack(alignment: .leading) {
                    Text(key)
                    Slider(value: Binding(get: { values[key]?.number ?? value }, set: { set(key, .number($0)) }), in: min...max, step: step ?? (max - min) / 100)
                }
            case .number(let key, let value):
                Stepper("\(key): \(values[key]?.number ?? value, specifier: "%g")", value: Binding(get: { values[key]?.number ?? value }, set: { set(key, .number($0)) }))
            case .boolean(let key, let value):
                Toggle(key, isOn: Binding(get: { values[key]?.bool ?? value }, set: { set(key, .bool($0)) }))
            case .color(let key, let value):
                ColorPicker(key, selection: Binding(get: { Color(hex: values[key]?.string ?? value) }, set: { set(key, .string($0.hex)) }))
            case .text(let key, let value):
                TextField(key, text: Binding(get: { values[key]?.string ?? value }, set: { set(key, .string($0)) }))
            case .select(let key, let value, let options):
                Picker(key, selection: Binding(get: { values[key]?.string ?? value }, set: { set(key, .string($0)) })) {
                    ForEach(options, id: \.self) { Text($0).tag($0) }
                }
            case .folder(let key, let children):
                Section(key) {
                    DialControls(entries: children, values: values[key]?.object ?? [:]) { child, value in
                        var folder = values[key]?.object ?? [:]
                        folder[child] = value
                        set(key, .object(folder))
                    }
                }
            }
        }
    }
}

extension Color {
    init(hex: String) {
        let digits = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        let value = UInt64(digits, radix: 16) ?? 0
        self.init(red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }

    var hex: String {
        let components = UIColor(self).cgColor.components ?? [0, 0, 0]
        let rgb = components.count >= 3 ? components : [components[0], components[0], components[0]]
        return String(format: "#%02x%02x%02x", Int(rgb[0] * 255), Int(rgb[1] * 255), Int(rgb[2] * 255))
    }
}

struct MadeWithSheet: View {
    @Environment(AppModel.self) private var app
    let item: Item
    @State private var recipe: Recipe?
    @State private var missing = false

    var body: some View {
        NavigationStack {
            List {
                if item.kind == .page || item.kind == .motion {
                    let chats = app.chats.linked(to: item.id)
                    if chats.isEmpty { Text("No conversation made this.").foregroundStyle(.secondary) }
                    ForEach(chats) { chat in
                        NavigationLink { ConversationScreen(threadId: chat.id, item: item) } label: {
                            VStack(alignment: .leading) {
                                Text(chat.title)
                                Text("Last change \(chat.updatedAt.prefix(10))").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                } else if let recipe {
                    Section {
                        Text(recipe.prompt).font(.ufCallout).textSelection(.enabled)
                        Button { UIPasteboard.general.string = recipe.prompt } label: { Label("Copy prompt", systemImage: "doc.on.doc") }
                    } header: {
                        SectionLabel(text: "Prompt")
                    }
                    Section {
                        LabeledContent("Model", value: recipe.model)
                        LabeledContent("Made from", value: "\(recipe.sources.count) item\(recipe.sources.count == 1 ? "" : "s")")
                        if let cost = item.cost { LabeledContent("Cost", value: String(format: "$%.3f", cost)) }
                        if let created = item.created { LabeledContent("When", value: created.formatted(date: .abbreviated, time: .shortened)) }
                    }
                } else if missing {
                    Text("Unframed has no record of how this was made.").foregroundStyle(.secondary)
                } else {
                    ProgressView()
                }
            }
            .screenBackground()
            .navigationTitle("Made with")
            .navigationBarTitleDisplayMode(.inline)
        }
        .task {
            guard item.kind != .page, item.kind != .motion, let client = app.client else { return }
            do { recipe = try await client.recipe(project: app.model.project, shapeId: item.id) } catch { missing = true }
        }
    }
}
#endif
