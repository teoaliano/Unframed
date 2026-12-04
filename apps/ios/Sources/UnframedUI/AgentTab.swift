#if os(iOS)
import PhotosUI
import SwiftUI
import UnframedKit

struct AgentTab: View {
    @Environment(AppModel.self) private var app
    @State private var newChat: String?

    var body: some View {
        NavigationStack {
            List {
                OfflineBanner().listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                if app.chats.chats.isEmpty && !app.online && app.savedAt == nil {
                    CantReach()
                }
                if app.chats.chats.isEmpty && (app.online || app.savedAt != nil) {
                    EmptyState(systemImage: "bubble.left.and.bubble.right", title: "No chats yet", message: "Start one here, or from an item's Agent button.") {
                        Button { newChat = "chat-\(UUID().uuidString.prefix(8).lowercased())" } label: { Label("New chat", systemImage: "square.and.pencil") }
                            .buttonStyle(.uf())
                            .disabled(!app.policy.canSend)
                    }
                    .padding(.top, Space.xxl)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
                ForEach(app.chats.chats) { chat in
                    NavigationLink(value: chat.id) { ChatRow(chat: chat) }
                        .listRowBackground(Color.clear)
                        .listRowSeparatorTint(Tokens.borderDefault)
                }
            }
            .listStyle(.plain)
            .screenBackground()
            .refreshable { await app.connect() }
            .navigationDestination(for: String.self) { ConversationScreen(threadId: $0, item: nil) }
            .navigationDestination(item: $newChat) { ConversationScreen(threadId: $0, item: nil, isNew: true) }
            .toolbar {
                ToolbarItem(placement: .principal) { ProjectTitle() }
                ToolbarItem(placement: .topBarLeading) { SettingsButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { newChat = "chat-\(UUID().uuidString.prefix(8).lowercased())" } label: { Image(systemName: "square.and.pencil") }
                        .disabled(!app.policy.canSend)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

struct ChatRow: View {
    let chat: ChatSummary

    var body: some View {
        HStack(alignment: .top, spacing: Space.md) {
            Circle()
                .fill(dot)
                .frame(width: Tokens.spacing2, height: Tokens.spacing2)
                .padding(.top, Space.xs)
            VStack(alignment: .leading, spacing: Space.xxs) {
                HStack(spacing: Space.xs) {
                    Text(chat.title.isEmpty ? "New chat" : chat.title).font(.ufLabel).foregroundStyle(Tokens.chatListRowTitle).lineLimit(1)
                    Spacer(minLength: 0)
                    if chat.status == "running" { ProgressView().controlSize(.mini).tint(Tokens.textMuted) }
                }
                if chat.waiting {
                    Badge(text: chat.hasPendingApproval ? "Waiting for your approval" : "Waiting for your answer", tone: .info, systemImage: "hand.raised.fill")
                } else {
                    Text(chat.preview).font(.ufCallout).foregroundStyle(Tokens.chatListRowPreview).lineLimit(2)
                }
            }
        }
        .padding(.vertical, Space.xs)
    }

    private var dot: Color {
        if chat.waiting { return Tokens.statusInfo }
        if chat.status == "running" { return Tokens.textDefault }
        return .clear
    }
}

struct ItemChats: View {
    @Environment(AppModel.self) private var app
    let item: Item
    @State private var newChat: String?

    var body: some View {
        NavigationStack {
            List(app.chats.linked(to: item.id)) { chat in
                NavigationLink { ConversationScreen(threadId: chat.id, item: item) } label: { ChatRow(chat: chat) }
                    .listRowBackground(Color.clear)
            }
            .listStyle(.plain)
            .screenBackground()
            .overlay {
                if app.chats.linked(to: item.id).isEmpty {
                    EmptyState(systemImage: "bubble.left", title: "No chats about this yet", message: "Start one and this item goes along as context.") {
                        Button { newChat = "chat-\(UUID().uuidString.prefix(8).lowercased())" } label: { Label("New chat", systemImage: "square.and.pencil") }
                            .buttonStyle(.uf())
                            .disabled(!app.policy.canSend)
                    }
                }
            }
            .navigationDestination(item: $newChat) { ConversationScreen(threadId: $0, item: item, isNew: true) }
            .navigationTitle(item.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button { newChat = "chat-\(UUID().uuidString.prefix(8).lowercased())" } label: { Label("New chat", systemImage: "square.and.pencil") }
                    .disabled(!app.policy.canSend)
            }
        }
    }
}

struct ConversationScreen: View {
    @Environment(AppModel.self) private var app
    let threadId: String
    let item: Item?
    var isNew = false
    @State private var follower = ThreadFollower()
    @State private var text = ""
    @State private var photos: [PhotosPickerItem] = []
    @State private var attachments: [AttachmentRef] = []
    @State private var created = false
    @State private var error: String?
    @State private var plan: InteractionMode = .build
    @State private var choices: NewChatChoices?
    @State private var openLog: Set<String> = []

    private var thread: Conversation? { follower.thread }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Space.md) {
                    if let item {
                        Pill(text: item.title, systemImage: "paperclip")
                    }
                    ForEach(thread?.messages ?? []) { message in
                        MessageBubble(message: message)
                        if message.role == "assistant", let turnId = message.turnId, let log = thread?.workLog(turnId: turnId), !log.isEmpty {
                            WorkLog(steps: log.map(\.summary), open: Binding(get: { openLog.contains(turnId) }, set: { open in if open { openLog.insert(turnId) } else { openLog.remove(turnId) } }))
                        }
                    }
                    ForEach(Array((thread?.prompts ?? []).enumerated()), id: \.offset) { _, prompt in
                        PromptCard(threadId: threadId, prompt: prompt, enabled: app.policy.canAnswer, send: send, implementElsewhere: implementInNewChat)
                    }
                }
                .padding(Space.lg)
            }
            .defaultScrollAnchor(.bottom)
            if let error {
                Banner(tone: .error, systemImage: "exclamationmark.triangle.fill", message: error).padding(.horizontal, Space.lg).padding(.bottom, Space.sm)
            }
            composer
        }
        .background(Tokens.surfaceBackground.ignoresSafeArea())
        .navigationTitle(thread?.title.isEmpty == false ? thread!.title : "New chat")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: threadId) { await follow() }
        .task { if let statuses = app.statuses { choices = NewChatChoices(statuses: statuses, defaults: app.agentDefaults) } }
        .onChange(of: photos) { _, picked in Task { await attach(picked) } }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: Space.sm) {
            if choices?.canSend == false && isNew && !created {
                Text(noProviderLine).font(.ufCaption).foregroundStyle(Tokens.composerNote)
            }
            if isNew && !created {
                Picker("Mode", selection: $plan) {
                    Text("Build").tag(InteractionMode.build)
                    Text("Plan").tag(InteractionMode.plan)
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 220)
            }
            VStack(alignment: .leading, spacing: Space.sm) {
                if !attachments.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: Space.xs) { ForEach(attachments, id: \.id) { Pill(text: $0.name, systemImage: "photo") } }
                    }
                }
                TextField("Message", text: $text, axis: .vertical)
                    .font(.ufBody)
                    .foregroundStyle(Tokens.composerForeground)
                    .lineLimit(1...6)
                    .padding(.horizontal, Space.xs)
                HStack(spacing: Space.sm) {
                    PhotosPicker(selection: $photos, matching: .images) { Label("Attach a photo", systemImage: "photo.badge.plus") }
                        .buttonStyle(.icon(.ghost, diameter: Tokens.spacing8))
                        .disabled(!app.policy.canAttach)
                    Spacer()
                    if thread?.running == true {
                        Button { send([.interrupt(threadId: threadId)]) } label: { Label("Stop", systemImage: "stop.fill") }
                            .buttonStyle(SendButtonStyle(stop: true))
                    }
                    Button { submit() } label: { Label("Send", systemImage: "arrow.up") }
                        .buttonStyle(SendButtonStyle(stop: false))
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !app.policy.canSend || (isNew && !created && choices?.canSend != true))
                }
            }
            .padding(Space.sm)
            .background(Tokens.composerSurface, in: RoundedRectangle(cornerRadius: Radius.sheet, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.sheet, style: .continuous).strokeBorder(Tokens.composerBorder, lineWidth: 1))
            .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
        }
        .padding(.horizontal, Space.md)
        .padding(.bottom, Space.sm)
        .padding(.top, Space.xs)
    }

    private func follow() async {
        if let saved = app.offline.thread(project: app.model.project, id: threadId) {
            follower = ThreadFollower()
            follower.applySaved(saved.value)
        }
        guard let client = app.client, app.online, !isNew || created else { return }
        while !Task.isCancelled {
            do {
                for try await value in client.thread(project: app.model.project, threadId: threadId, after: follower.thread == nil ? nil : follower.sequence) {
                    follower.apply(value)
                    if let thread = follower.thread { app.offline.saveThread(project: app.model.project, thread: thread) }
                }
            } catch {
                try? await Task.sleep(for: .seconds(2))
            }
            if !app.online { return }
        }
    }

    private func submit() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let client = app.client else { return }
        let project = app.model.project
        let selection = item.map { [$0.id] } ?? []
        let refs = attachments
        text = ""
        attachments = []
        Task {
            do {
                if isNew && !created {
                    guard let model = choices?.selection else { return }
                    try await client.dispatch(.create(threadId: threadId, model: model, runtimeMode: choices?.runtimeMode ?? .fullAccess, interactionMode: plan, tags: selection), project: project)
                    created = true
                    Task { await follow() }
                }
                try await client.dispatch(.send(threadId: threadId, messageId: "msg-\(UUID().uuidString)", text: message, attachments: refs, selection: selection, steer: thread?.running == true, fromPlan: nil), project: project)
            } catch {
                self.error = "Could not send: \(error.localizedDescription)"
            }
        }
    }

    private func send(_ commands: [ChatCommand]) {
        guard let client = app.client else { return }
        let project = app.model.project
        Task {
            do {
                for command in commands { try await client.dispatch(command, project: project) }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func implementInNewChat(_ plan: ProposedPlan) {
        guard let thread, let model = choices?.selection else { return }
        send(PlanActions.implementInNewChat(from: thread, plan: plan, fallback: model, newThreadId: "chat-\(UUID().uuidString.prefix(8).lowercased())"))
    }

    private func attach(_ picked: [PhotosPickerItem]) async {
        guard let client = app.client else { return }
        for photo in picked {
            guard let data = try? await photo.loadTransferable(type: Data.self) else { continue }
            do {
                let prepared = try preparePhoto(data, name: "\(photo.itemIdentifier ?? "photo").heic")
                attachments.append(try await client.upload(name: prepared.name, mimeType: prepared.mimeType, data: prepared.data))
            } catch {
                self.error = "Could not attach a photo."
            }
        }
        photos = []
    }
}

extension ThreadFollower {
    mutating func applySaved(_ thread: Conversation) {
        apply(.object(["kind": .string("snapshot"), "snapshot": .object(["snapshotSequence": .number(0), "thread": (try? JSONValue.encoding(thread)) ?? .null])]))
    }
}

struct MessageBubble: View {
    let message: ChatMessage

    var body: some View {
        HStack {
            if message.role == "user" { Spacer(minLength: Tokens.spacing12) }
            Text(LocalizedStringKey(message.text))
                .font(message.role == "reasoning" ? .ufCallout.italic() : .ufBody)
                .foregroundStyle(message.role == "reasoning" ? Tokens.textMuted : Tokens.textDefault)
                .textSelection(.enabled)
                .padding(.horizontal, message.role == "user" ? Space.md : 0)
                .padding(.vertical, message.role == "user" ? Space.sm : 0)
                .background(message.role == "user" ? Tokens.surfaceAccent : .clear, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
            if message.role != "user" { Spacer(minLength: Tokens.spacing12) }
        }
    }
}

struct PromptCard: View {
    let threadId: String
    let prompt: Prompt
    let enabled: Bool
    let send: ([ChatCommand]) -> Void
    let implementElsewhere: (ProposedPlan) -> Void
    @State private var picked: [String: String] = [:]
    @State private var free: [String: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: Space.md) {
            switch prompt {
            case .approval(let requestId, let summary, let detail):
                Badge(text: "Needs your approval", tone: .info, systemImage: "hand.raised.fill")
                Text(summary).font(.ufHeadline)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.ufMono)
                        .foregroundStyle(Tokens.textMuted)
                        .padding(Space.sm)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Tokens.surfaceMuted, in: RoundedRectangle(cornerRadius: Radius.tile, style: .continuous))
                }
                HStack(spacing: Space.sm) {
                    Button("Approve") { respond(requestId, .accept) }.buttonStyle(.uf(.primary, fullWidth: true))
                    Button("Decline") { respond(requestId, .decline) }.buttonStyle(.uf(.destructiveOutline, fullWidth: true))
                }
                HStack(spacing: Space.sm) {
                    Button("Always allow this session") { respond(requestId, .acceptForSession) }.buttonStyle(.uf(.ghost, size: .small))
                    Spacer()
                    Button("Cancel") { respond(requestId, .cancel) }.buttonStyle(.uf(.ghost, size: .small))
                }
            case .questions(let requestId, let questions):
                ForEach(questions) { question in
                    Text(question.question).font(.ufHeadline)
                    ForEach(question.options, id: \.label) { option in
                        let chosen = picked[question.id] == option.label
                        Button {
                            picked[question.id] = option.label
                        } label: {
                            HStack(alignment: .top, spacing: Space.md) {
                                Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(chosen ? Tokens.bannerOptionIconSelected : Tokens.textMuted)
                                VStack(alignment: .leading, spacing: Space.xxs) {
                                    Text(option.label).font(.ufLabel).foregroundStyle(Tokens.textDefault)
                                    if !option.description.isEmpty { Text(option.description).font(.ufCaption).foregroundStyle(Tokens.textMuted) }
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(Space.md)
                            .background(chosen ? Tokens.surfaceAccent : Tokens.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(chosen ? Tokens.borderStrong : Tokens.borderDefault, lineWidth: 1))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if question.allowCustomAnswer {
                        TextField("Your own answer", text: Binding(get: { free[question.id] ?? "" }, set: { free[question.id] = $0 })).textFieldStyle(.uf)
                    }
                }
                Button("Answer") {
                    var answers: [String: JSONValue] = [:]
                    for question in questions {
                        let own = free[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        answers[question.id] = .string(own.isEmpty ? (picked[question.id] ?? "") : own)
                    }
                    send([.answer(threadId: threadId, requestId: requestId, answers: answers)])
                }
                .buttonStyle(.uf(.primary, fullWidth: true))
            case .plan(let plan):
                Badge(text: "Plan", tone: .neutral, systemImage: "list.bullet.clipboard")
                Text("The plan is ready").font(.ufHeadline).foregroundStyle(Tokens.planCardTitle)
                Text(LocalizedStringKey(plan.planMarkdown)).font(.ufCallout)
                Button("Implement") { send(PlanActions.implementHere(threadId: threadId, plan: plan)) }
                    .buttonStyle(.uf(.primary, fullWidth: true))
                HStack(spacing: Space.sm) {
                    Button("Implement in a new chat") { implementElsewhere(plan) }.buttonStyle(.uf(.secondary, size: .small))
                    Button("Refine") { send([.setInteraction(threadId: threadId, mode: .plan)]) }.buttonStyle(.uf(.ghost, size: .small))
                }
            }
        }
        .disabled(!enabled)
        .card()
    }

    private func respond(_ requestId: String, _ decision: ApprovalDecision) {
        send([.approve(threadId: threadId, requestId: requestId, decision: decision)])
    }
}
struct WorkLog: View {
    let steps: [String]
    @Binding var open: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Button { withAnimation(.snappy) { open.toggle() } } label: {
                HStack(spacing: Space.xs) {
                    Image(systemName: "chevron.right").font(.caption2.weight(.bold)).rotationEffect(.degrees(open ? 90 : 0))
                    Text("Worked through \(steps.count) step\(steps.count == 1 ? "" : "s")")
                }
                .font(.ufCaption.weight(.medium))
                .foregroundStyle(Tokens.textMuted)
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: Space.xs) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                        Text(step).font(.ufCaption).foregroundStyle(Tokens.textMuted)
                    }
                }
                .padding(.leading, Space.md)
                .overlay(alignment: .leading) { Rectangle().fill(Tokens.borderDefault).frame(width: 1) }
            }
        }
    }
}

struct SendButtonStyle: ButtonStyle {
    let stop: Bool
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(.iconOnly)
            .font(.system(size: 14, weight: .bold))
            .foregroundStyle(stop ? Tokens.messageActionStopForeground : Tokens.messageActionSendForeground)
            .frame(width: Tokens.spacing8, height: Tokens.spacing8)
            .background(stop ? Tokens.messageActionStopSurface : Tokens.messageActionSendSurface, in: Circle())
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .opacity(enabled ? 1 : 0.3)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
#endif
