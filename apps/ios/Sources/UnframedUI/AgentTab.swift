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
                ForEach(app.chats.chats) { chat in
                    NavigationLink(value: chat.id) { ChatRow(chat: chat) }
                }
            }
            .listStyle(.plain)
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
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(chat.title.isEmpty ? "New chat" : chat.title).font(.body.weight(.medium)).lineLimit(1)
                if chat.status == "running" { ProgressView().controlSize(.mini) }
            }
            Text(chat.waiting ? (chat.hasPendingApproval ? "Waiting for your approval" : "Waiting for your answer") : chat.preview)
                .font(.subheadline)
                .foregroundStyle(chat.waiting ? Color.orange : .secondary)
                .lineLimit(2)
        }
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
            }
            .overlay {
                if app.chats.linked(to: item.id).isEmpty { ContentUnavailableView("No conversations about this yet", systemImage: "bubble.left") }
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
                LazyVStack(alignment: .leading, spacing: 12) {
                    if let item {
                        Label(item.title, systemImage: "paperclip").font(.caption).padding(6).background(.quaternary, in: Capsule())
                    }
                    ForEach(thread?.messages ?? []) { message in
                        MessageBubble(message: message)
                        if message.role == "assistant", let turnId = message.turnId, let log = thread?.workLog(turnId: turnId), !log.isEmpty {
                            DisclosureGroup(isExpanded: Binding(get: { openLog.contains(turnId) }, set: { open in if open { openLog.insert(turnId) } else { openLog.remove(turnId) } })) {
                                ForEach(log) { Text($0.summary).font(.caption).foregroundStyle(.secondary) }
                            } label: {
                                Text("Worked through \(log.count) step\(log.count == 1 ? "" : "s")").font(.caption)
                            }
                        }
                    }
                    ForEach(Array((thread?.prompts ?? []).enumerated()), id: \.offset) { _, prompt in
                        PromptCard(threadId: threadId, prompt: prompt, enabled: app.policy.canAnswer, send: send, implementElsewhere: implementInNewChat)
                    }
                }
                .padding()
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red).padding(.horizontal) }
            composer
        }
        .navigationTitle(thread?.title.isEmpty == false ? thread!.title : "New chat")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: threadId) { await follow() }
        .task { if let statuses = app.statuses { choices = NewChatChoices(statuses: statuses, defaults: app.agentDefaults) } }
        .onChange(of: photos) { _, picked in Task { await attach(picked) } }
    }

    private var composer: some View {
        VStack(spacing: 8) {
            if choices?.canSend == false && isNew && !created {
                Text(noProviderLine).font(.footnote).foregroundStyle(.secondary)
            }
            if isNew && !created {
                Picker("Mode", selection: $plan) {
                    Text("Build").tag(InteractionMode.build)
                    Text("Plan").tag(InteractionMode.plan)
                }
                .pickerStyle(.segmented)
            }
            if !attachments.isEmpty {
                ScrollView(.horizontal) {
                    HStack { ForEach(attachments, id: \.id) { Label($0.name, systemImage: "photo").font(.caption).padding(6).background(.quaternary, in: Capsule()) } }
                }
            }
            HStack(alignment: .bottom) {
                PhotosPicker(selection: $photos, matching: .images) { Image(systemName: "photo.badge.plus") }
                    .disabled(!app.policy.canAttach)
                TextField("Message", text: $text, axis: .vertical).textFieldStyle(.roundedBorder).lineLimit(1...6)
                if thread?.running == true {
                    Button { send(.interrupt(threadId: threadId)) } label: { Image(systemName: "stop.circle.fill").font(.title2) }
                }
                Button { submit() } label: { Image(systemName: "arrow.up.circle.fill").font(.title2) }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !app.policy.canSend || (isNew && !created && choices?.canSend != true))
            }
        }
        .padding()
        .background(.bar)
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

    private func send(_ command: ChatCommand) {
        guard let client = app.client else { return }
        let project = app.model.project
        Task {
            do { try await client.dispatch(command, project: project) } catch { self.error = error.localizedDescription }
        }
    }

    private func implementInNewChat(_ plan: ProposedPlan) {
        guard let client = app.client, let model = choices?.selection else { return }
        let project = app.model.project
        let fresh = "chat-\(UUID().uuidString.prefix(8).lowercased())"
        let tags = thread?.tags ?? []
        Task {
            do {
                try await client.dispatch(.create(threadId: fresh, model: model, runtimeMode: choices?.runtimeMode ?? .fullAccess, interactionMode: .build, tags: tags), project: project)
                try await client.dispatch(.send(threadId: fresh, messageId: "msg-\(UUID().uuidString)", text: "Implement the plan.", attachments: [], selection: [], steer: false, fromPlan: PlanSource(threadId: threadId, planId: plan.id)), project: project)
            } catch {
                self.error = error.localizedDescription
            }
        }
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
            if message.role == "user" { Spacer(minLength: 40) }
            Text(LocalizedStringKey(message.text))
                .textSelection(.enabled)
                .padding(10)
                .background(message.role == "user" ? Color.accentColor.opacity(0.15) : Color.clear, in: RoundedRectangle(cornerRadius: 12))
            if message.role != "user" { Spacer(minLength: 40) }
        }
        .opacity(message.role == "reasoning" ? 0.6 : 1)
    }
}

struct PromptCard: View {
    let threadId: String
    let prompt: Prompt
    let enabled: Bool
    let send: (ChatCommand) -> Void
    let implementElsewhere: (ProposedPlan) -> Void
    @State private var picked: [String: String] = [:]
    @State private var free: [String: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch prompt {
            case .approval(let requestId, let summary, let detail):
                Text(summary).font(.headline)
                if !detail.isEmpty { Text(detail).font(.caption.monospaced()).foregroundStyle(.secondary) }
                HStack {
                    Button("Decline", role: .destructive) { respond(requestId, .decline) }
                    Button("Approve") { respond(requestId, .accept) }.buttonStyle(.borderedProminent)
                }
                HStack {
                    Button("Always allow this session") { respond(requestId, .acceptForSession) }
                    Button("Cancel") { respond(requestId, .cancel) }
                }
                .font(.footnote)
            case .questions(let requestId, let questions):
                ForEach(questions) { question in
                    Text(question.question).font(.headline)
                    ForEach(question.options, id: \.label) { option in
                        Button {
                            picked[question.id] = option.label
                        } label: {
                            HStack {
                                Image(systemName: picked[question.id] == option.label ? "largecircle.fill.circle" : "circle")
                                VStack(alignment: .leading) {
                                    Text(option.label)
                                    Text(option.description).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    if question.allowCustomAnswer {
                        TextField("Your own answer", text: Binding(get: { free[question.id] ?? "" }, set: { free[question.id] = $0 })).textFieldStyle(.roundedBorder)
                    }
                }
                Button("Answer") {
                    var answers: [String: JSONValue] = [:]
                    for question in questions {
                        let own = free[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        answers[question.id] = .string(own.isEmpty ? (picked[question.id] ?? "") : own)
                    }
                    send(.answer(threadId: threadId, requestId: requestId, answers: answers))
                }
                .buttonStyle(.borderedProminent)
            case .plan(let plan):
                Text("The plan is ready").font(.headline)
                Text(LocalizedStringKey(plan.planMarkdown)).font(.callout)
                HStack {
                    Button("Implement") {
                        send(.setInteraction(threadId: threadId, mode: .build))
                        send(.send(threadId: threadId, messageId: "msg-\(UUID().uuidString)", text: "Implement the plan.", attachments: [], selection: [], steer: false, fromPlan: PlanSource(threadId: threadId, planId: plan.id)))
                    }
                    .buttonStyle(.borderedProminent)
                    Button("Implement in a new chat") { implementElsewhere(plan) }
                }
                Button("Refine") { send(.setInteraction(threadId: threadId, mode: .plan)) }.font(.footnote)
            }
        }
        .disabled(!enabled)
        .padding()
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 12))
    }

    private func respond(_ requestId: String, _ decision: ApprovalDecision) {
        send(.approve(threadId: threadId, requestId: requestId, decision: decision))
    }
}
#endif
