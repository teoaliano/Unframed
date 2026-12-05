#if os(iOS) && DEBUG
import SwiftUI
import UnframedKit

struct PrototypesList: View {
    var body: some View {
        List {
            Section {
                NavigationLink { SplitChatPrototype() } label: {
                    Label { VStack(alignment: .leading, spacing: 2) { Text("Split view chat"); Text("The board on top, the agent below, a handle to resize.").font(.footnote).foregroundStyle(.secondary) } } icon: { Image(systemName: "rectangle.split.1x2") }
                }
                NavigationLink { AskAnywherePrototype() } label: {
                    Label { VStack(alignment: .leading, spacing: 2) { Text("Ask from anywhere"); Text("A composer on the board, a thinking pill, the answer as a card.").font(.footnote).foregroundStyle(.secondary) } } icon: { Image(systemName: "text.bubble") }
                }
            } footer: {
                Text("Prototypes with sample answers. Nothing is sent to the agent.")
            }
        }
        .navigationTitle("Prototypes")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct BoardGrid: View {
    @Environment(AppModel.self) private var app
    var compact = false

    var body: some View {
        let items = Array(app.model.items.prefix(compact ? 9 : 30))
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(app.project ?? "Project").font(.largeTitle.weight(.bold)).padding(.top, 8)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 4)], spacing: 4) {
                    if items.isEmpty {
                        ForEach(0..<12, id: \.self) { _ in
                            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Tokens.surfaceAccent).aspectRatio(1, contentMode: .fit)
                        }
                    } else {
                        ForEach(items) { ItemTile(item: $0) }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 120)
        }
        .background(Tokens.surfaceBackground)
    }
}

private struct SampleMessage: Identifiable {
    let id = UUID()
    let user: Bool
    let text: String
    var unreadBefore = false
}

private let sampleChat: [SampleMessage] = [
    SampleMessage(user: true, text: "Make the poster grid denser and warmer."),
    SampleMessage(user: false, text: "I tightened the gaps to 4px and shifted the palette toward amber. The dials now have a **Warmth** slider."),
    SampleMessage(user: true, text: "Can you add a dial for the corner radius?", unreadBefore: false),
    SampleMessage(user: false, text: "Added **Corners** (0 to 32px). It's live on the page above.", unreadBefore: true),
]

private struct ChatTranscript: View {
    let messages: [SampleMessage]
    var thinking = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                ForEach(messages) { message in
                    if message.unreadBefore {
                        HStack(spacing: 8) {
                            Rectangle().fill(Tokens.actionHighlight).frame(height: 1)
                            Text("New").font(.caption2.weight(.bold)).foregroundStyle(Tokens.actionHighlight)
                            Rectangle().fill(Tokens.actionHighlight).frame(height: 1)
                        }
                    }
                    if message.user {
                        HStack {
                            Spacer(minLength: 48)
                            Text(LocalizedStringKey(message.text))
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .background(Tokens.surfaceAccent, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                        }
                    } else {
                        Text(LocalizedStringKey(message.text)).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                if thinking { ThinkingPill() }
            }
            .padding(16)
        }
        .defaultScrollAnchor(.bottom)
    }
}

private struct ThinkingPill: View {
    var body: some View {
        Image(systemName: "ellipsis")
            .font(.body.weight(.bold))
            .symbolEffect(.variableColor.iterative, options: .repeating)
            .foregroundStyle(.secondary)
            .frame(width: 52, height: 30)
            .glassPanel(cornerRadius: 15)
    }
}

private struct MiniComposer: View {
    @Binding var text: String
    var placeholder = "Ask the agent"
    var running = false
    let send: () -> Void
    var stop: () -> Void = {}
    var close: (() -> Void)?

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "paperclip").foregroundStyle(.secondary)
                TextField(placeholder, text: $text, axis: .vertical).lineLimit(1...4).submitLabel(.send).onSubmit(send)
                if running {
                    Button(action: stop) {
                        Image(systemName: "stop.fill").font(.caption.weight(.bold)).foregroundStyle(Tokens.actionOnPrimary).frame(width: 30, height: 30).background(Tokens.actionPrimary, in: Circle())
                    }
                } else if !text.isEmpty {
                    Button(action: send) {
                        Image(systemName: "arrow.up").font(.footnote.weight(.bold)).foregroundStyle(Tokens.actionOnPrimary).frame(width: 30, height: 30).background(Tokens.actionPrimary, in: Circle())
                    }
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .frame(minHeight: 44)
            .glassPanel(cornerRadius: 22)
            if let close {
                Button(action: close) {
                    Image(systemName: "xmark").font(.footnote.weight(.bold)).frame(width: 44, height: 44).glassPanel(cornerRadius: 22)
                }
                .foregroundStyle(.primary)
            }
        }
    }
}

struct SplitChatPrototype: View {
    @State private var open = false
    @State private var fraction: CGFloat = 0.5
    @State private var dragStart: CGFloat?
    @State private var text = ""
    @State private var messages = sampleChat
    @State private var thinking = false

    var body: some View {
        GeometryReader { geo in
            let height = geo.size.height
            let top = open ? min(max(height * fraction, 140), height - 220) : height
            ZStack(alignment: .bottom) {
                Color.black.ignoresSafeArea()
                VStack(spacing: 0) {
                    BoardGrid(compact: open)
                        .frame(height: top)
                        .clipShape(UnevenRoundedRectangle(bottomLeadingRadius: open ? 28 : 0, bottomTrailingRadius: open ? 28 : 0, style: .continuous))
                    if open {
                        handle(height: height)
                        VStack(spacing: 0) {
                            HStack {
                                Image(systemName: "clock.arrow.circlepath")
                                Spacer()
                                Text("Poster grid").font(.subheadline.weight(.semibold))
                                Spacer()
                                Button { withAnimation(.snappy) { fraction = 0.12 } } label: { Image(systemName: "arrow.up.left.and.arrow.down.right") }
                            }
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 16)
                            .padding(.top, 12)
                            ChatTranscript(messages: messages, thinking: thinking)
                            MiniComposer(text: $text, running: thinking, send: send, stop: { thinking = false })
                                .padding(.horizontal, 12)
                                .padding(.bottom, 8)
                        }
                        .background(Tokens.surfaceBackground)
                        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous))
                        .transition(.move(edge: .bottom))
                    }
                }
                if !open { pill.padding(.bottom, 12) }
            }
        }
        .toolbar(open ? .hidden : .visible, for: .navigationBar)
        .animation(.spring(duration: 0.4, bounce: 0.15), value: open)
    }

    private var pill: some View {
        HStack(spacing: 22) {
            Image(systemName: "square.grid.2x2")
            Button { open = true } label: { Text("Chat").font(.subheadline.weight(.semibold)) }
            Image(systemName: "slider.horizontal.3")
            Image(systemName: "ellipsis")
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 22)
        .frame(height: 48)
        .background(.black, in: Capsule())
        .shadow(color: .black.opacity(0.25), radius: 16, y: 8)
        .sensoryFeedback(.impact(weight: .medium), trigger: open)
    }

    private func handle(height: CGFloat) -> some View {
        HStack(spacing: 22) {
            Image(systemName: "square.grid.2x2")
            Image(systemName: "slider.horizontal.3")
            Spacer()
            Capsule().fill(.white.opacity(0.5)).frame(width: 40, height: 5)
            Spacer()
            Button { open = false } label: { Image(systemName: "chevron.down") }
            Image(systemName: "ellipsis")
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(.white.opacity(0.85))
        .padding(.horizontal, 22)
        .frame(height: 40)
        .contentShape(Rectangle())
        .gesture(
            DragGesture()
                .onChanged { value in
                    let start = dragStart ?? fraction
                    if dragStart == nil { dragStart = fraction }
                    fraction = start + value.translation.height / height
                }
                .onEnded { value in
                    dragStart = nil
                    let projected = fraction + (value.predictedEndTranslation.height - value.translation.height) / height
                    withAnimation(.spring(duration: 0.35, bounce: 0.2)) {
                        if projected > 0.85 { open = false; fraction = 0.5 } else { fraction = [0.12, 0.5, 0.72].min { abs($0 - projected) < abs($1 - projected) }! }
                    }
                }
        )
    }

    private func send() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty else { return }
        text = ""
        messages.append(SampleMessage(user: true, text: message))
        thinking = true
        Task {
            try? await Task.sleep(for: .seconds(1.6))
            guard thinking else { return }
            thinking = false
            messages.append(SampleMessage(user: false, text: "Done. I updated the page above. Drag the handle to see more of it."))
        }
    }
}

struct AskAnywherePrototype: View {
    enum Phase { case idle, typing, thinking, answered }

    @State private var phase: Phase = .idle
    @State private var text = ""
    @State private var question = ""
    @State private var expanded = false
    @FocusState private var focused: Bool

    var body: some View {
        BoardGrid()
            .overlay(alignment: .bottom) {
                VStack(spacing: 10) {
                    if phase == .thinking { ThinkingPill().transition(.scale.combined(with: .opacity)) }
                    if phase == .answered { answerCard.transition(.move(edge: .bottom).combined(with: .opacity)) }
                    bar
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            }
            .animation(.spring(duration: 0.4, bounce: 0.15), value: phase)
            .sheet(isPresented: $expanded) {
                NavigationStack {
                    ChatTranscript(messages: sampleChat + [SampleMessage(user: true, text: question), SampleMessage(user: false, text: answer)])
                        .navigationTitle("Poster grid")
                        .navigationBarTitleDisplayMode(.inline)
                        .safeAreaInset(edge: .bottom) { MiniComposer(text: $text, send: {}).padding(.horizontal, 12) }
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
            .navigationBarTitleDisplayMode(.inline)
    }

    private var answer: String { "The three warmest posters are the amber grid, the rust remix and the sunset tile. Want me to make a set from them?" }

    @ViewBuilder
    private var bar: some View {
        switch phase {
        case .idle:
            HStack(spacing: 8) {
                Button { phase = .typing; focused = true } label: {
                    HStack {
                        Image(systemName: "sparkle")
                        Text("Ask about this project").foregroundStyle(.secondary)
                        Spacer()
                    }
                    .padding(.horizontal, 16)
                    .frame(height: 48)
                    .glassPanel(cornerRadius: 24)
                }
                .foregroundStyle(.primary)
            }
        case .typing:
            MiniComposer(text: $text, placeholder: "Ask about this project", send: send, close: { focused = false; phase = .idle })
                .focused($focused)
        case .thinking:
            MiniComposer(text: .constant(question), running: true, send: {}, stop: { phase = .idle }, close: { phase = .idle })
                .disabled(true)
        case .answered:
            MiniComposer(text: $text, placeholder: "Reply", send: send, close: { phase = .idle })
        }
    }

    private var answerCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Eyebrow("Agent")
                Spacer()
                Button { expanded = true } label: { Image(systemName: "arrow.up.left.and.arrow.down.right") }
                Button { phase = .idle } label: { Image(systemName: "xmark") }
            }
            .foregroundStyle(.secondary)
            Text(answer)
            HStack(spacing: 18) {
                Image(systemName: "doc.on.doc")
                Image(systemName: "arrow.clockwise")
                Image(systemName: "hand.thumbsup")
                Image(systemName: "hand.thumbsdown")
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .padding(16)
        .glassPanel(cornerRadius: 22)
    }

    private func send() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty else { return }
        question = message
        text = ""
        focused = false
        phase = .thinking
        Task {
            try? await Task.sleep(for: .seconds(1.8))
            if phase == .thinking { phase = .answered }
        }
    }
}
#endif
