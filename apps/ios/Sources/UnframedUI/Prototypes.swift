#if os(iOS) && DEBUG
import SwiftUI
import UnframedKit

struct PrototypesList: View {
    @Environment(AppModel.self) private var app
    @State private var showing: Prototype?

    enum Prototype: String, Identifiable {
        case split, ask
        var id: String { rawValue }
    }

    var body: some View {
        List {
            Section {
                row(.split, title: "Split view chat", detail: "The board on top, the agent below. Swipe from the left edge for projects and chats.", icon: "rectangle.split.1x2")
                row(.ask, title: "Ask from anywhere", detail: "A composer that turns into a thinking pill, then into the answer.", icon: "text.bubble")
            } footer: {
                Text("Prototypes with sample answers. Nothing is sent to the agent.")
            }
        }
        .navigationTitle("Prototypes")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(item: $showing) { prototype in
            Group {
                switch prototype {
                case .split: SplitChatPrototype()
                case .ask: AskAnywherePrototype()
                }
            }
            .environment(app)
            .unframedTheme()
        }
    }

    private func row(_ prototype: Prototype, title: String, detail: String, icon: String) -> some View {
        Button { showing = prototype } label: {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    Text(detail).font(.footnote).foregroundStyle(.secondary)
                }
            } icon: {
                Image(systemName: icon)
            }
        }
        .foregroundStyle(.primary)
    }
}

private enum Motion {
    static let snap = Animation.spring(duration: 0.42, bounce: 0.16)
    static let morph = Animation.spring(duration: 0.5, bounce: 0.14)
    static let press = Animation.spring(duration: 0.25, bounce: 0.35)

    static func release(velocity: CGFloat, distance: CGFloat) -> Animation {
        let relative = abs(distance) < 1 ? 0 : velocity / distance
        return .interpolatingSpring(mass: 1, stiffness: 320, damping: 31, initialVelocity: Double(min(max(relative, -14), 14)))
    }
}

private func rubberBand(_ value: CGFloat, min lower: CGFloat, max upper: CGFloat, give: CGFloat = 60) -> CGFloat {
    if value < lower { return lower - give * (1 - 1 / ((lower - value) / give * 0.55 + 1)) }
    if value > upper { return upper + give * (1 - 1 / ((value - upper) / give * 0.55 + 1)) }
    return value
}

private struct BlurFade: ViewModifier {
    let active: Bool

    func body(content: Content) -> some View {
        content.blur(radius: active ? 6 : 0).opacity(active ? 0 : 1).scaleEffect(active ? 0.97 : 1)
    }
}

extension AnyTransition {
    fileprivate static var blurFade: AnyTransition { .modifier(active: BlurFade(active: true), identity: BlurFade(active: false)) }
}

private struct PressableStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(Motion.press, value: configuration.isPressed)
    }
}

private struct RevealRenderer: TextRenderer, Animatable {
    var progress: Double

    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        let slices = layout.flatMap { line in line.flatMap { run in Array(run) } }
        let spread = 10.0
        let head = progress * (Double(slices.count) + spread)
        for (index, slice) in slices.enumerated() {
            let amount = min(max((head - Double(index)) / spread, 0), 1)
            guard amount > 0 else { continue }
            var copy = context
            copy.opacity = amount
            if amount < 1 {
                copy.translateBy(x: 0, y: (1 - amount) * 4)
                copy.addFilter(.blur(radius: (1 - amount) * 3))
            }
            copy.draw(slice)
        }
    }
}

private struct RevealText: View {
    let text: String
    let animate: Bool
    @State private var progress: Double = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Text(LocalizedStringKey(text))
            .textRenderer(RevealRenderer(progress: animate && !reduceMotion ? progress : 1))
            .onAppear {
                guard animate, progress == 0 else { return }
                withAnimation(.linear(duration: min(Double(text.count) * 0.016, 2.2))) { progress = 1 }
            }
    }
}

private struct ThinkingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let time = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: 4) {
                ForEach(0..<3, id: \.self) { index in
                    let wave = Self.wave(time: time, index: index, still: reduceMotion)
                    Circle()
                        .frame(width: 6, height: 6)
                        .offset(y: -wave * 4)
                        .opacity(0.35 + wave * 0.65)
                }
            }
            .foregroundStyle(.secondary)
        }
        .frame(height: 14)
    }

    private static func wave(time: Double, index: Int, still: Bool) -> CGFloat {
        if still { return 0.5 }
        let phase: Double = time * 2 * Double.pi / 1.1 - Double(index) * 0.8
        return CGFloat(max(sin(phase), 0))
    }
}

private struct Shimmer: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let cycle = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.8) / 1.8
            let center = -0.3 + cycle * 1.6
            let clamp = { (value: Double) in min(max(value, 0), 1) }
            content.mask(
                LinearGradient(
                    stops: [
                        .init(color: .black.opacity(0.4), location: clamp(center - 0.3)),
                        .init(color: .black, location: clamp(center)),
                        .init(color: .black.opacity(0.4), location: clamp(center + 0.3)),
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
        }
    }
}

private struct BoardGrid: View {
    @Environment(AppModel.self) private var app
    var selected: Set<String> = []
    var topInset: CGFloat = 8
    var bottomInset: CGFloat = 120
    var onTitle: (() -> Void)?
    var onTap: ((Item) -> Void)?

    var body: some View {
        let items = Array(app.model.items.prefix(36))
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Button { onTitle?() } label: {
                    HStack(spacing: 6) {
                        Text(app.project ?? "Project").font(.largeTitle.weight(.bold)).lineLimit(1)
                        if onTitle != nil {
                            Image(systemName: "chevron.down").font(.headline).foregroundStyle(.secondary)
                        }
                    }
                    .contentTransition(.opacity)
                }
                .buttonStyle(.plain)
                .disabled(onTitle == nil)
                .padding(.top, topInset)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4)], spacing: 4) {
                    if items.isEmpty {
                        ForEach(0..<12, id: \.self) { _ in
                            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Tokens.surfaceAccent).aspectRatio(1, contentMode: .fit)
                        }
                    } else {
                        ForEach(items) { tile($0) }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, bottomInset)
        }
        .scrollIndicators(.hidden)
    }

    private func tile(_ item: Item) -> some View {
        let picked = selected.contains(item.id)
        return Button { onTap?(item) } label: {
            ItemTile(item: item)
                .overlay {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(Tokens.actionPrimary, lineWidth: picked ? 3 : 0)
                }
                .overlay(alignment: .topTrailing) {
                    if picked {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.title3)
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(Tokens.actionOnPrimary, Tokens.actionPrimary)
                            .padding(6)
                            .transition(.scale(scale: 0.4).combined(with: .opacity))
                    }
                }
                .scaleEffect(picked ? 0.92 : 1)
                .animation(Motion.press, value: picked)
        }
        .buttonStyle(PressableStyle())
        .disabled(onTap == nil)
        .sensoryFeedback(.selection, trigger: picked)
    }
}

private struct SampleMessage: Identifiable {
    let id = UUID()
    let user: Bool
    let text: String
    var attachments: [String] = []
    var unreadBefore = false
    var fresh = false
}

private let sampleChat: [SampleMessage] = [
    SampleMessage(user: true, text: "Make the poster grid denser and warmer."),
    SampleMessage(user: false, text: "I tightened the gaps to 4px and shifted the palette toward amber. The dials now have a **Warmth** slider."),
    SampleMessage(user: true, text: "Can you add a dial for the corner radius?"),
    SampleMessage(user: false, text: "Added **Corners** (0 to 32px). It's live on the page above.", unreadBefore: true),
]

private let sampleReplies = [
    "Done. I updated the page above. Drag the handle down to see more of it.",
    "I made three variations and put them next to the original on the board.",
    "The dials now remember your last values. Try **Warmth** at 70.",
]

private struct NewDivider: View {
    var body: some View {
        HStack(spacing: 8) {
            Rectangle().fill(Tokens.actionHighlight).frame(height: 1)
            Text("New").font(.caption2.weight(.bold)).foregroundStyle(Tokens.actionHighlight)
            Rectangle().fill(Tokens.actionHighlight).frame(height: 1)
        }
    }
}

private struct MessageView: View {
    let message: SampleMessage

    var body: some View {
        VStack(alignment: message.user ? .trailing : .leading, spacing: 6) {
            if message.unreadBefore { NewDivider().padding(.vertical, 4) }
            if !message.attachments.isEmpty {
                HStack(spacing: 4) {
                    Image(systemName: "paperclip")
                    Text(message.attachments.joined(separator: ", ")).lineLimit(1)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            if message.user {
                Text(LocalizedStringKey(message.text))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Tokens.surfaceAccent, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .padding(.leading, 48)
            } else {
                RevealText(text: message.text, animate: message.fresh)
            }
        }
        .frame(maxWidth: .infinity, alignment: message.user ? .trailing : .leading)
    }
}

private struct ThinkingRow: View {
    var body: some View {
        HStack(spacing: 10) {
            ThinkingDots()
            Text("Thinking").font(.subheadline.weight(.medium)).foregroundStyle(.secondary).modifier(Shimmer())
        }
    }
}

private struct ChatTranscript: View {
    let messages: [SampleMessage]
    var thinking = false

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(messages) { message in
                        MessageView(message: message)
                            .id(message.id)
                            .transition(message.user ? .scale(scale: 0.85, anchor: .bottomTrailing).combined(with: .opacity) : .blurFade)
                    }
                    if thinking {
                        ThinkingRow().id("thinking").transition(.blurFade)
                    }
                }
                .padding(16)
                .animation(Motion.snap, value: messages.count)
                .animation(Motion.snap, value: thinking)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.count) {
                withAnimation(Motion.snap) { proxy.scrollTo(messages.last?.id, anchor: .bottom) }
            }
            .onChange(of: thinking) {
                if thinking { withAnimation(Motion.snap) { proxy.scrollTo("thinking", anchor: .bottom) } }
            }
        }
    }
}

private struct AttachmentChip: View {
    let item: Item
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            ItemThumbnail(item: item).frame(width: 22, height: 22).clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            Text(item.title).font(.caption.weight(.medium)).lineLimit(1).frame(maxWidth: 120, alignment: .leading)
            Button(action: remove) {
                Image(systemName: "xmark.circle.fill").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, 6)
        .padding(.vertical, 4)
        .background(Tokens.surfaceAccent, in: Capsule())
    }
}

private struct SendButton: View {
    let active: Bool
    var running = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: running ? "stop.fill" : "arrow.up")
                .font(.footnote.weight(.bold))
                .contentTransition(.symbolEffect(.replace))
                .foregroundStyle(active ? Tokens.actionOnPrimary : Tokens.textMuted)
                .frame(width: 32, height: 32)
                .background(active ? Tokens.actionPrimary : Tokens.surfaceAccent, in: Circle())
        }
        .disabled(!active)
        .animation(Motion.press, value: active)
        .animation(Motion.press, value: running)
    }
}

private struct Composer: View {
    @Binding var text: String
    @Binding var attached: [Item]
    var placeholder = "Message the agent"
    var running = false
    var focused: FocusState<Bool>.Binding
    let send: () -> Void
    var stop: () -> Void = {}

    private var ready: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attached.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !attached.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(attached) { item in
                            AttachmentChip(item: item) { attached.removeAll { $0.id == item.id } }
                                .transition(.scale(scale: 0.6).combined(with: .opacity))
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .transition(.blurFade)
            }
            HStack(alignment: .bottom, spacing: 8) {
                Image(systemName: "plus")
                    .font(.body.weight(.medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
                    .background(Tokens.surfaceAccent, in: Circle())
                TextField(placeholder, text: $text, axis: .vertical)
                    .lineLimit(1...5)
                    .focused(focused)
                    .padding(.vertical, 6)
                SendButton(active: running || ready, running: running, action: running ? stop : send)
            }
        }
        .padding(8)
        .glassPanel(cornerRadius: 24)
        .animation(Motion.snap, value: attached.map(\.id))
    }
}

private enum SidebarSection: String, CaseIterable {
    case agents = "Agents"
    case projects = "Projects"
}

private struct SidebarHost<Sidebar: View, Content: View>: View {
    @Binding var open: Bool
    @ViewBuilder var sidebar: () -> Sidebar
    @ViewBuilder var content: () -> Content
    @State private var drag: CGFloat = 0
    @State private var horizontal: Bool?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geo in
            let width = min(geo.size.width * 0.82, 340)
            let x = rubberBand((open ? width : 0) + drag, min: 0, max: width, give: 36)
            let progress = min(max(x / width, 0), 1)
            ZStack(alignment: .leading) {
                Tokens.surfaceMuted.ignoresSafeArea()
                sidebar()
                    .frame(width: width)
                    .offset(x: reduceMotion ? 0 : (progress - 1) * 56)
                    .opacity(0.25 + 0.75 * progress)
                    .simultaneousGesture(slide(width: width))
                content()
                    .frame(width: geo.size.width, height: geo.size.height)
                    .overlay {
                        if open || drag != 0 {
                            Color.black.opacity(0.08 * progress)
                                .ignoresSafeArea()
                                .contentShape(Rectangle())
                                .onTapGesture { withAnimation(Motion.snap) { open = false } }
                                .gesture(slide(width: width))
                        }
                    }
                    .mask { RoundedRectangle(cornerRadius: 44 * progress, style: .continuous).ignoresSafeArea() }
                    .scaleEffect(reduceMotion ? 1 : 1 - 0.05 * progress)
                    .shadow(color: .black.opacity(0.22 * progress), radius: 30, x: -8)
                    .offset(x: x)
                if !open {
                    Color.clear
                        .frame(width: 22)
                        .contentShape(Rectangle())
                        .gesture(slide(width: width))
                        .ignoresSafeArea()
                }
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: open)
    }

    private func slide(width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { value in
                if horizontal == nil { horizontal = abs(value.translation.width) > abs(value.translation.height) }
                guard horizontal == true else { return }
                drag = value.translation.width
            }
            .onEnded { value in
                defer { horizontal = nil }
                guard horizontal == true else {
                    drag = 0
                    return
                }
                let current = (open ? width : 0) + drag
                let projected = current + (value.predictedEndTranslation.width - value.translation.width)
                let target = projected > width / 2
                withAnimation(Motion.release(velocity: value.velocity.width, distance: (target ? width : 0) - current)) {
                    open = target
                    drag = 0
                }
            }
    }
}

private struct PrototypeSidebar: View {
    @Environment(AppModel.self) private var app
    @Binding var section: SidebarSection
    let activeChat: String?
    let pickChat: (ChatSummary) -> Void
    let newChat: () -> Void
    let pickProject: (String) -> Void
    let leave: () -> Void
    @State private var query = ""

    private var chats: [ChatSummary] {
        app.chats.chats
            .filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    private var projects: [String] {
        app.projects.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                LogoMark(size: 28)
                Text("Unframed").font(.title3.weight(.bold))
                Spacer()
                Button(action: newChat) {
                    Image(systemName: "square.and.pencil")
                        .font(.body.weight(.semibold))
                        .frame(width: 38, height: 38)
                        .background(Tokens.surfaceAccent, in: Circle())
                }
                .buttonStyle(PressableStyle())
                .foregroundStyle(.primary)
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search", text: $query).textInputAutocapitalization(.never)
            }
            .padding(.horizontal, 12)
            .frame(height: 38)
            .background(Tokens.surfaceAccent, in: Capsule())
            Picker("Show", selection: $section.animation(Motion.snap)) {
                ForEach(SidebarSection.allCases, id: \.self) { Text($0.rawValue) }
            }
            .pickerStyle(.segmented)
            ZStack(alignment: .top) {
                switch section {
                case .agents: agentList.transition(.blurFade)
                case .projects: projectList.transition(.blurFade)
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)
            Button(action: leave) {
                Label("Leave prototype", systemImage: "rectangle.portrait.and.arrow.right")
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 6)
    }

    private var agentList: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                let waiting = chats.filter(\.waiting)
                if !waiting.isEmpty {
                    Eyebrow("Needs you").padding(.horizontal, 12).padding(.top, 4)
                    ForEach(waiting) { chatRow($0) }
                }
                if !chats.isEmpty {
                    Eyebrow("Recent").padding(.horizontal, 12).padding(.top, 10)
                    ForEach(chats.filter { !$0.waiting }) { chatRow($0) }
                } else {
                    ContentUnavailableView(query.isEmpty ? "No chats in this project" : "No matches", systemImage: "bubble.left")
                        .padding(.top, 40)
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private func chatRow(_ chat: ChatSummary) -> some View {
        Button { pickChat(chat) } label: {
            ChatRow(chat: chat)
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(activeChat == chat.title ? Tokens.surfaceAccent : .clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle())
        .foregroundStyle(.primary)
    }

    private var projectList: some View {
        ScrollView {
            LazyVStack(spacing: 2) {
                ForEach(projects, id: \.self) { name in
                    let current = name == app.project
                    Button { pickProject(name) } label: {
                        HStack(spacing: 12) {
                            Text(String(name.prefix(1)).uppercased())
                                .font(.subheadline.weight(.bold))
                                .frame(width: 36, height: 36)
                                .background(current ? Tokens.actionPrimary : Tokens.surfaceAccent, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .foregroundStyle(current ? Tokens.actionOnPrimary : Tokens.textDefault)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(name).font(.body.weight(.medium)).lineLimit(1)
                                if current {
                                    Text("\(app.model.items.count) items").font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            if current { Image(systemName: "checkmark").font(.footnote.weight(.bold)) }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(current ? Tokens.surfaceAccent : .clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressableStyle())
                    .foregroundStyle(.primary)
                }
                if projects.isEmpty {
                    ContentUnavailableView("No matches", systemImage: "folder").padding(.top, 40)
                }
            }
        }
        .scrollIndicators(.hidden)
    }
}

struct SplitChatPrototype: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var open = false
    @State private var fraction: CGFloat = 0.5
    @State private var drag: CGFloat = 0
    @State private var pillDragging = false
    @State private var sidebar = false
    @State private var section: SidebarSection = .agents
    @State private var chatTitle = "Poster grid"
    @State private var chatMeta = "Claude · Build"
    @State private var text = ""
    @State private var attached: [Item] = []
    @State private var messages = sampleChat
    @State private var thinking = false
    @State private var sent = 0
    @FocusState private var focused: Bool

    private let detents: [CGFloat] = [0.14, 0.5, 0.74]

    private var detentIndex: Int {
        detents.indices.min { abs(detents[$0] - fraction) < abs(detents[$1] - fraction) } ?? 1
    }

    var body: some View {
        SidebarHost(open: $sidebar) {
            PrototypeSidebar(section: $section, activeChat: open ? chatTitle : nil, pickChat: pick, newChat: newChat, pickProject: pickProject, leave: { dismiss() })
        } content: {
            GeometryReader { geo in stage(height: geo.size.height) }
                .background((open ? Color.black : Tokens.surfaceBackground).ignoresSafeArea())
        }
        .sensoryFeedback(.impact(weight: .medium), trigger: open)
        .sensoryFeedback(.selection, trigger: detentIndex)
        .sensoryFeedback(.impact(weight: .light), trigger: sent)
        .onChange(of: focused) {
            if focused, fraction > 0.5 { withAnimation(Motion.snap) { fraction = 0.5 } }
        }
    }

    private func stage(height: CGFloat) -> some View {
        let boardHeight = open ? rubberBand(min(height * fraction + drag, height), min: height * detents[0], max: height) : height
        let boardShare = boardHeight / height
        return ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                BoardGrid(
                    selected: Set(attached.map(\.id)),
                    onTitle: { openSidebar(.projects) },
                    onTap: attach
                )
                .frame(height: boardHeight)
                .background(Tokens.surfaceBackground.ignoresSafeArea(edges: .top))
                .overlay {
                    Color.black.opacity(open ? min(max((0.32 - boardShare) * 1.4, 0), 0.25) : 0)
                        .ignoresSafeArea(edges: .top)
                        .allowsHitTesting(false)
                }
                .mask {
                    UnevenRoundedRectangle(bottomLeadingRadius: open ? 30 : 0, bottomTrailingRadius: open ? 30 : 0, style: .continuous)
                        .ignoresSafeArea(edges: .top)
                }
                if open {
                    handle(height: height).transition(.opacity)
                    chatPanel.transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            pill(height: height)
                .padding(.bottom, 10)
                .opacity(open ? 0 : 1)
                .scaleEffect(open ? 0.9 : 1)
                .offset(y: open ? 20 : 0)
                .allowsHitTesting(!open || pillDragging)
        }
    }

    private func pill(height: CGFloat) -> some View {
        HStack(spacing: 2) {
            pillIcon("sidebar.leading") { openSidebar(.agents) }
            Button { openChat() } label: {
                Label("Chat", systemImage: "bubble.left.fill")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14)
                    .frame(height: 44)
                    .background(.white.opacity(0.14), in: Capsule())
            }
            .buttonStyle(PressableStyle())
            Menu {
                Button("Leave prototype", systemImage: "xmark") { dismiss() }
            } label: {
                Image(systemName: "ellipsis").frame(width: 44, height: 44)
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 4)
        .frame(height: 52)
        .background(.black, in: Capsule())
        .shadow(color: .black.opacity(0.28), radius: 18, y: 8)
        .gesture(
            DragGesture(minimumDistance: 6, coordinateSpace: .global)
                .onChanged { value in
                    guard value.translation.height < 0 || open else { return }
                    if !open {
                        pillDragging = true
                        var quiet = Transaction()
                        quiet.disablesAnimations = true
                        withTransaction(quiet) {
                            open = true
                            fraction = 1
                        }
                    }
                    drag = value.translation.height
                }
                .onEnded { value in
                    pillDragging = false
                    if open { finishDrag(value, height: height) }
                }
        )
    }

    private func pillIcon(_ name: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name).frame(width: 44, height: 44)
        }
        .buttonStyle(PressableStyle())
    }

    private func handle(height: CGFloat) -> some View {
        HStack(spacing: 0) {
            pillIcon("sidebar.leading") { openSidebar(.agents) }
            Spacer()
            Capsule().fill(.white.opacity(0.45)).frame(width: 36, height: 5)
            Spacer()
            pillIcon("chevron.down") { closeChat() }
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(.white.opacity(0.9))
        .padding(.horizontal, 8)
        .frame(height: 40)
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 2, coordinateSpace: .global)
                .onChanged { drag = $0.translation.height }
                .onEnded { finishDrag($0, height: height) }
        )
    }

    private var chatPanel: some View {
        let large = detentIndex == 0
        return VStack(spacing: 0) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(chatTitle).font(.headline).lineLimit(1).contentTransition(.opacity)
                    HStack(spacing: 5) {
                        Circle().fill(thinking ? Tokens.statusSuccess : Tokens.iconMuted).frame(width: 6, height: 6)
                        Text(thinking ? "Working" : chatMeta).contentTransition(.opacity)
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    withAnimation(Motion.snap) { fraction = large ? 0.5 : detents[0] }
                } label: {
                    Image(systemName: large ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                        .font(.footnote.weight(.semibold))
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 34, height: 34)
                        .background(Tokens.surfaceAccent, in: Circle())
                }
                .buttonStyle(PressableStyle())
                .foregroundStyle(.primary)
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 4)
            .animation(Motion.snap, value: thinking)
            ChatTranscript(messages: messages, thinking: thinking)
            Composer(text: $text, attached: $attached, running: thinking, focused: $focused, send: send, stop: { thinking = false })
                .padding(.horizontal, 10)
                .padding(.bottom, 6)
        }
        .background(Tokens.surfaceBackground.ignoresSafeArea(edges: .bottom))
        .mask {
            UnevenRoundedRectangle(topLeadingRadius: 30, topTrailingRadius: 30, style: .continuous).ignoresSafeArea(edges: .bottom)
        }
    }

    private func finishDrag(_ value: DragGesture.Value, height: CGFloat) {
        let current = min(height * fraction + value.translation.height, height)
        let projected = (current + value.predictedEndTranslation.height - value.translation.height) / height
        if projected > 0.88 {
            focused = false
            withAnimation(Motion.release(velocity: value.velocity.height, distance: height - current)) {
                open = false
                fraction = 0.5
                drag = 0
            }
        } else {
            let target = detents.min { abs($0 - projected) < abs($1 - projected) } ?? 0.5
            withAnimation(Motion.release(velocity: value.velocity.height, distance: height * target - current)) {
                fraction = target
                drag = 0
            }
        }
    }

    private func openChat() {
        withAnimation(Motion.snap) {
            open = true
            fraction = 0.5
        }
    }

    private func closeChat() {
        focused = false
        withAnimation(Motion.snap) {
            open = false
            fraction = 0.5
        }
    }

    private func openSidebar(_ which: SidebarSection) {
        focused = false
        section = which
        withAnimation(Motion.snap) { sidebar = true }
    }

    private func attach(_ item: Item) {
        withAnimation(Motion.snap) {
            if attached.contains(where: { $0.id == item.id }) {
                attached.removeAll { $0.id == item.id }
            } else {
                attached.append(item)
            }
            if !open {
                open = true
                fraction = 0.5
            }
        }
    }

    private func pick(_ chat: ChatSummary) {
        chatTitle = chat.title.isEmpty ? "New chat" : chat.title
        chatMeta = "\(chat.provider.capitalized) · \(chat.status == "running" ? "Working" : "Idle")"
        messages = sampleChat
        thinking = false
        withAnimation(Motion.snap) {
            sidebar = false
            open = true
            fraction = 0.5
        }
    }

    private func newChat() {
        chatTitle = "New chat"
        chatMeta = "Claude · Build"
        messages = []
        thinking = false
        withAnimation(Motion.snap) {
            sidebar = false
            open = true
            fraction = 0.5
        }
        Task {
            try? await Task.sleep(for: .seconds(0.45))
            focused = true
        }
    }

    private func pickProject(_ name: String) {
        attached = []
        withAnimation(Motion.snap) {
            app.project = name
            sidebar = false
        }
    }

    private func send() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty || !attached.isEmpty else { return }
        messages.append(SampleMessage(user: true, text: message.isEmpty ? "What do you think of these?" : message, attachments: attached.map(\.title)))
        text = ""
        attached = []
        sent += 1
        thinking = true
        let reply = sampleReplies[(sent - 1) % sampleReplies.count]
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            guard thinking else { return }
            thinking = false
            messages.append(SampleMessage(user: false, text: reply, fresh: true))
        }
    }
}

struct AskAnywherePrototype: View {
    enum Phase { case idle, typing, thinking, answered }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var phase: Phase = .idle
    @State private var text = ""
    @State private var question = ""
    @State private var attached: [Item] = []
    @State private var sources: [Item] = []
    @State private var expanded = false
    @State private var cardDrag: CGFloat = 0
    @State private var liked: Bool?
    @State private var copied = false
    @State private var asked = 0
    @FocusState private var focused: Bool

    private var answer: String {
        sources.isEmpty
            ? "The three warmest posters are the amber grid, the rust remix and the sunset tile. Want me to make a set from them?"
            : "These share a warm palette and tight spacing. The first one has the strongest contrast, so I'd use it as the base for a set."
    }

    var body: some View {
        board
            .overlay { dimmer }
            .overlay(alignment: .topTrailing) { closeButton }
            .safeAreaInset(edge: .bottom) { bottomStack }
            .sheet(isPresented: $expanded) { expandedChat }
            .sensoryFeedback(.impact(weight: .light), trigger: asked)
            .sensoryFeedback(.success, trigger: phase == .answered)
    }

    private var picking: Set<String> {
        phase == .typing || phase == .idle ? Set(attached.map(\.id)) : []
    }

    private var board: some View {
        let tap: ((Item) -> Void)? = phase == .thinking ? nil : { toggle($0) }
        return BoardGrid(selected: picking, bottomInset: 40, onTap: tap)
            .background(Tokens.surfaceBackground.ignoresSafeArea())
    }

    private var dimmer: some View {
        Color.black.opacity(phase == .answered ? 0.16 : 0)
            .ignoresSafeArea()
            .allowsHitTesting(phase == .answered)
            .onTapGesture { dismissCard() }
            .animation(Motion.snap, value: phase)
    }

    private var closeButton: some View {
        Button { dismiss() } label: {
            Image(systemName: "xmark")
                .font(.subheadline.weight(.semibold))
                .frame(width: 40, height: 40)
                .glassPanel(cornerRadius: 20)
        }
        .buttonStyle(PressableStyle())
        .foregroundStyle(.primary)
        .padding(.trailing, 16)
    }

    private var bottomStack: some View {
        VStack(alignment: .trailing, spacing: 8) {
            if phase == .thinking {
                Text(question)
                    .lineLimit(3)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Tokens.surfaceAccent, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .padding(.leading, 60)
                    .transition(.scale(scale: 0.8, anchor: .bottomTrailing).combined(with: .opacity))
            }
            island
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
        .animation(Motion.morph, value: phase)
    }

    private var expandedChat: some View {
        ExpandedChat(title: app.project ?? "Chat", messages: sampleChat + [SampleMessage(user: true, text: question), SampleMessage(user: false, text: answer)])
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
    }

    private var island: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch phase {
            case .idle: idleBar.transition(.blurFade)
            case .typing: typingContent.transition(.blurFade)
            case .thinking: thinkingContent.transition(.blurFade)
            case .answered: answerContent.transition(.blurFade)
            }
        }
        .frame(maxWidth: phase == .thinking ? 200 : .infinity, alignment: .leading)
        .glassPanel(cornerRadius: phase == .answered ? 28 : 24)
        .offset(y: cardDrag > 0 ? cardDrag : rubberBand(cardDrag, min: 0, max: 0, give: 30))
        .opacity(Double(1 - min(max(cardDrag, 0) / CGFloat(500), 0.35)))
        .gesture(cardGesture, including: phase == .answered ? .all : .subviews)
        .frame(maxWidth: .infinity, alignment: phase == .thinking ? .leading : .center)
    }

    private var idleBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "sparkle").font(.body.weight(.semibold))
            Text(attached.isEmpty ? "Ask about this project" : "Ask about \(attached.count) selected").foregroundStyle(.secondary).contentTransition(.opacity)
            Spacer()
            Image(systemName: "mic").foregroundStyle(.secondary)
        }
        .padding(.horizontal, 18)
        .frame(height: 52)
        .contentShape(Rectangle())
        .onTapGesture { startTyping() }
    }

    private var typingContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            if attached.isEmpty {
                Text("Tap items on the board to ask about them").font(.caption).foregroundStyle(.secondary).transition(.blurFade)
            } else {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(attached) { item in
                            AttachmentChip(item: item) { toggle(item) }.transition(.scale(scale: 0.6).combined(with: .opacity))
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .transition(.blurFade)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Ask about this project", text: $text, axis: .vertical)
                    .lineLimit(1...5)
                    .focused($focused)
                    .padding(.vertical, 6)
                Button {
                    focused = false
                    withAnimation(Motion.morph) { phase = .idle }
                } label: {
                    Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(.secondary).frame(width: 32, height: 32).background(Tokens.surfaceAccent, in: Circle())
                }
                SendButton(active: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attached.isEmpty, action: send)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .animation(Motion.snap, value: attached.map(\.id))
    }

    private var thinkingContent: some View {
        HStack(spacing: 10) {
            ThinkingDots()
            Text("Thinking").font(.subheadline.weight(.medium)).foregroundStyle(.secondary).modifier(Shimmer())
            Spacer(minLength: 4)
            Button {
                withAnimation(Motion.morph) { phase = .typing }
                text = question
            } label: {
                Image(systemName: "stop.fill").font(.caption2.weight(.bold)).frame(width: 30, height: 30).background(Tokens.surfaceAccent, in: Circle())
            }
            .foregroundStyle(.primary)
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .frame(height: 46)
    }

    private var answerContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            Capsule().fill(.secondary.opacity(0.35)).frame(width: 36, height: 5).frame(maxWidth: .infinity)
            HStack(spacing: 6) {
                Eyebrow("Agent")
                Text("just now").font(.caption2).foregroundStyle(.tertiary)
                Spacer()
                iconButton("arrow.up.left.and.arrow.down.right") { expanded = true }
                iconButton("xmark") { dismissCard() }
            }
            Text(question).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).lineLimit(2)
            RevealText(text: answer, animate: true).id(asked)
            let shown = sources.isEmpty ? Array(app.model.items.prefix(3)) : Array(sources.prefix(4))
            if !shown.isEmpty {
                HStack(spacing: 6) {
                    ForEach(shown) { item in
                        ItemTile(item: item).frame(width: 54)
                    }
                }
            }
            HStack(spacing: 22) {
                Button {
                    UIPasteboard.general.string = answer
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.4))
                        copied = false
                    }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc").contentTransition(.symbolEffect(.replace))
                }
                .sensoryFeedback(.success, trigger: copied) { _, now in now }
                Button { regenerate() } label: {
                    Image(systemName: "arrow.clockwise").symbolEffect(.rotate, value: asked)
                }
                Button { liked = liked == true ? nil : true } label: {
                    Image(systemName: liked == true ? "hand.thumbsup.fill" : "hand.thumbsup").contentTransition(.symbolEffect(.replace))
                }
                .sensoryFeedback(.selection, trigger: liked)
                Button { liked = liked == false ? nil : false } label: {
                    Image(systemName: liked == false ? "hand.thumbsdown.fill" : "hand.thumbsdown").contentTransition(.symbolEffect(.replace))
                }
                Spacer()
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                TextField("Reply", text: $text, axis: .vertical).lineLimit(1...4).focused($focused)
                SendButton(active: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, action: send)
            }
            .padding(.leading, 14)
            .padding(.trailing, 5)
            .padding(.vertical, 5)
            .background(Tokens.surfaceAccent, in: RoundedRectangle(cornerRadius: 21, style: .continuous))
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 14)
    }

    private func iconButton(_ name: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name).font(.footnote.weight(.semibold)).frame(width: 30, height: 30).background(Tokens.surfaceAccent, in: Circle())
        }
        .buttonStyle(PressableStyle())
        .foregroundStyle(.secondary)
    }

    private var cardGesture: some Gesture {
        DragGesture(minimumDistance: 8)
            .onChanged { cardDrag = $0.translation.height }
            .onEnded { value in
                if value.predictedEndTranslation.height > 160 || value.translation.height > 110 {
                    dismissCard()
                } else if value.translation.height < -50 || value.predictedEndTranslation.height < -140 {
                    expanded = true
                    withAnimation(Motion.snap) { cardDrag = 0 }
                } else {
                    withAnimation(Motion.release(velocity: value.velocity.height, distance: -cardDrag)) { cardDrag = 0 }
                }
            }
    }

    private func toggle(_ item: Item) {
        withAnimation(Motion.snap) {
            if attached.contains(where: { $0.id == item.id }) {
                attached.removeAll { $0.id == item.id }
            } else {
                attached.append(item)
            }
        }
        if phase == .idle || phase == .answered { startTyping() }
    }

    private func startTyping() {
        withAnimation(Motion.morph) {
            phase = .typing
            cardDrag = 0
        }
        Task {
            try? await Task.sleep(for: .seconds(0.15))
            focused = true
        }
    }

    private func dismissCard() {
        focused = false
        withAnimation(Motion.morph) {
            phase = .idle
            cardDrag = 0
            attached = []
        }
    }

    private func send() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty || !attached.isEmpty else { return }
        question = message.isEmpty ? "What do these have in common?" : message
        sources = attached
        text = ""
        focused = false
        think()
    }

    private func regenerate() { think() }

    private func think() {
        asked += 1
        liked = nil
        withAnimation(Motion.morph) {
            phase = .thinking
            attached = []
            cardDrag = 0
        }
        let round = asked
        Task {
            try? await Task.sleep(for: .seconds(1.8))
            guard phase == .thinking, round == asked else { return }
            withAnimation(Motion.morph) { phase = .answered }
        }
    }
}

private struct ExpandedChat: View {
    let title: String
    let messages: [SampleMessage]
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var attached: [Item] = []
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ChatTranscript(messages: messages)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
                .safeAreaInset(edge: .bottom) {
                    Composer(text: $text, attached: $attached, placeholder: "Reply", focused: $focused, send: {})
                        .padding(.horizontal, 12)
                        .padding(.bottom, 6)
                }
        }
    }
}
#endif
