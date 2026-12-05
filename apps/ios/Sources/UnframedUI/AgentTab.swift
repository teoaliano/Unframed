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
            Text(chat.title.isEmpty ? "New chat" : chat.title).font(.body.weight(.medium)).lineLimit(2)
            HStack(spacing: 6) {
                if chat.status == "running" {
                    ProgressView().controlSize(.mini)
                    Text("Working").foregroundStyle(.secondary)
                } else if chat.waiting {
                    Circle().fill(Tokens.statusWarning).frame(width: 7, height: 7)
                    Text(chat.hasPendingApproval ? "Needs your approval" : "Waiting for your answer").foregroundStyle(Tokens.statusWarningText)
                } else {
                    Text(chat.preview).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 8)
                if let updated = parseDate(chat.updatedAt) {
                    Text(updated, format: .relative(presentation: .named)).foregroundStyle(.tertiary)
                }
            }
            .font(.footnote)
        }
        .padding(.vertical, 4)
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
    @State private var sentCount = 0

    private var thread: Conversation? { follower.thread }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if let item {
                        Label(item.title, systemImage: "paperclip").font(.footnote.weight(.medium)).padding(.horizontal, 10).padding(.vertical, 6).background(Tokens.surfaceAccent, in: Capsule())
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
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 6) {
                    if let error { Text(error).font(.footnote).foregroundStyle(Tokens.statusErrorText).padding(.horizontal) }
                    composer
                }
            }
        }
        .navigationTitle(thread?.title.isEmpty == false ? thread!.title : "New chat")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: threadId) { await follow() }
        .task { if let statuses = app.statuses { choices = NewChatChoices(statuses: statuses, defaults: app.agentDefaults) } }
        .onChange(of: photos) { _, picked in Task { await attach(picked) } }
    }

    private var canSubmit: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && app.policy.canSend && (!isNew || created || choices?.canSend == true)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if choices?.canSend == false && isNew && !created {
                Text(noProviderLine).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 6)
            }
            if !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack { ForEach(attachments, id: \.id) { Label($0.name, systemImage: "photo").font(.caption.weight(.medium)).padding(.horizontal, 10).padding(.vertical, 6).background(Tokens.surfaceAccent, in: Capsule()) } }
                }
            }
            TextField(thread?.running == true ? "Steer the agent" : "Ask the agent", text: $text, axis: .vertical)
                .lineLimit(1...6)
                .padding(.horizontal, 6)
                .padding(.top, 4)
            HStack(spacing: 8) {
                PhotosPicker(selection: $photos, matching: .images) {
                    Image(systemName: "plus").font(.body.weight(.semibold)).frame(width: 36, height: 36).background(Tokens.surfaceAccent, in: Circle())
                }
                .disabled(!app.policy.canAttach)
                .accessibilityLabel("Attach a photo")
                if isNew && !created {
                    Menu {
                        Picker("Mode", selection: $plan) {
                            Label("Build", systemImage: "hammer").tag(InteractionMode.build)
                            Label("Plan", systemImage: "list.bullet.clipboard").tag(InteractionMode.plan)
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(plan == .plan ? "Plan" : "Build")
                            Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.semibold))
                        }
                        .font(.subheadline.weight(.medium))
                        .padding(.horizontal, 12)
                        .frame(height: 36)
                        .background(Tokens.surfaceAccent, in: Capsule())
                    }
                    .foregroundStyle(.primary)
                }
                Spacer()
                if thread?.running == true {
                    Button { send([.interrupt(threadId: threadId)]) } label: {
                        Image(systemName: "stop.fill").font(.footnote.weight(.bold)).foregroundStyle(Tokens.actionOnPrimary).frame(width: 36, height: 36).background(Tokens.statusError, in: Circle())
                    }
                    .accessibilityLabel("Stop")
                }
                Button { submit() } label: {
                    Image(systemName: "arrow.up").font(.body.weight(.bold)).foregroundStyle(Tokens.actionOnPrimary).frame(width: 36, height: 36).background(Tokens.actionPrimary.opacity(canSubmit ? 1 : 0.25), in: Circle())
                }
                .disabled(!canSubmit)
                .accessibilityLabel("Send")
                .sensoryFeedback(.impact(weight: .light), trigger: sentCount)
            }
        }
        .padding(10)
        .glassPanel(cornerRadius: 27)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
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
        sentCount += 1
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
        switch message.role {
        case "user":
            HStack {
                Spacer(minLength: 48)
                Text(LocalizedStringKey(message.text))
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Tokens.surfaceAccent, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            }
        case "reasoning":
            Text(LocalizedStringKey(message.text)).font(.callout).italic().foregroundStyle(.secondary).textSelection(.enabled)
        default:
            Text(LocalizedStringKey(message.text)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct WorkLog: View {
    let steps: [String]
    @Binding var open: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 4) {
                    Text("Worked through \(steps.count) step\(steps.count == 1 ? "" : "s")")
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                        Text(step).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                    }
                }
                .padding(.leading, 10)
                .overlay(alignment: .leading) { Rectangle().fill(Tokens.borderDefault).frame(width: 1) }
                .transition(.opacity)
            }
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
        VStack(alignment: .leading, spacing: 10) {
            switch prompt {
            case .approval(let requestId, let summary, let detail):
                Eyebrow("Approval needed")
                Text(summary).font(.title3.weight(.bold))
                if !detail.isEmpty {
                    ScrollView {
                        Text(detail).font(.footnote.monospaced()).foregroundStyle(.secondary).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 160)
                    .fixedSize(horizontal: false, vertical: true)
                }
                VStack(spacing: 8) {
                    Button { respond(requestId, .accept) } label: { Text("Approve").frame(maxWidth: .infinity) }.primaryButton()
                    Button { respond(requestId, .acceptForSession) } label: { Text("Always allow this session").frame(maxWidth: .infinity) }.secondaryButton()
                    Button(role: .destructive) { respond(requestId, .decline) } label: { Text("Decline").frame(maxWidth: .infinity) }.secondaryButton().tint(.red)
                    Button("Cancel") { respond(requestId, .cancel) }.font(.footnote).foregroundStyle(.secondary)
                }
                .controlSize(.large)
                .padding(.top, 4)
            case .questions(let requestId, let questions):
                Eyebrow(questions.count == 1 ? "Question" : "Questions")
                ForEach(questions) { question in
                    Text(question.question).font(.title3.weight(.bold))
                    VStack(spacing: 8) {
                        ForEach(question.options, id: \.label) { option in
                            let selected = picked[question.id] == option.label
                            Button {
                                picked[question.id] = option.label
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(option.label).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                                    if !option.description.isEmpty { Text(option.description).font(.footnote).foregroundStyle(.secondary) }
                                }
                                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 6)
                                .background(selected ? Tokens.surfaceAccent : Tokens.surfaceBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(selected ? Tokens.actionPrimary : Tokens.borderDefault, lineWidth: selected ? 1.5 : 1))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .sensoryFeedback(.selection, trigger: selected)
                        }
                    }
                    if question.allowCustomAnswer {
                        TextField("Your own answer", text: Binding(get: { free[question.id] ?? "" }, set: { free[question.id] = $0 }), axis: .vertical)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 48)
                            .background(Tokens.surfaceBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Tokens.borderDefault))
                    }
                }
                Button {
                    var answers: [String: JSONValue] = [:]
                    for question in questions {
                        let own = free[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        answers[question.id] = .string(own.isEmpty ? (picked[question.id] ?? "") : own)
                    }
                    send([.answer(threadId: threadId, requestId: requestId, answers: answers)])
                } label: { Text("Answer").frame(maxWidth: .infinity) }
                .primaryButton()
                .controlSize(.large)
                .padding(.top, 4)
            case .plan(let plan):
                Eyebrow("Plan")
                Text(PlanActions.title(of: plan.planMarkdown) ?? "The plan is ready").font(.title3.weight(.bold))
                Text(LocalizedStringKey(plan.planMarkdown)).font(.callout)
                VStack(spacing: 8) {
                    Button { send(PlanActions.implementHere(threadId: threadId, plan: plan)) } label: { Text("Implement").frame(maxWidth: .infinity) }.primaryButton()
                    Button { implementElsewhere(plan) } label: { Text("Implement in a new chat").frame(maxWidth: .infinity) }.secondaryButton()
                    Button("Refine") { send([.setInteraction(threadId: threadId, mode: .plan)]) }.font(.footnote).foregroundStyle(.secondary)
                }
                .controlSize(.large)
                .padding(.top, 4)
            }
        }
        .disabled(!enabled)
        .card()
    }

    private func respond(_ requestId: String, _ decision: ApprovalDecision) {
        send([.approve(threadId: threadId, requestId: requestId, decision: decision)])
    }
}
#endif
