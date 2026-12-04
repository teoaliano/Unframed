import Foundation

public struct AttachmentRef: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let type: String?
    public let kind: String?
    public let size: Int?

    public init(id: String, name: String, type: String? = nil, kind: String? = nil, size: Int? = nil) {
        self.id = id
        self.name = name
        self.type = type
        self.kind = kind
        self.size = size
    }
}

public struct ModelSelection: Codable, Equatable, Sendable {
    public let provider: String
    public let model: String
    public let effort: String?

    public init(provider: String, model: String, effort: String?) {
        self.provider = provider
        self.model = model
        self.effort = effort
    }

    var json: JSONValue {
        var traits: [String: JSONValue] = [:]
        if let effort { traits["effort"] = .string(effort) }
        return .object(["provider": .string(provider), "model": .string(model), "traits": .object(traits)])
    }
}

public enum RuntimeMode: String, Codable, Sendable, CaseIterable {
    case approvalRequired = "approval-required"
    case autoAcceptEdits = "auto-accept-edits"
    case auto
    case fullAccess = "full-access"
}

public enum InteractionMode: String, Codable, Sendable {
    case build = "default"
    case plan
}

public enum ApprovalDecision: String, Codable, Sendable {
    case accept
    case acceptForSession
    case decline
    case cancel
}

public struct PlanSource: Equatable, Sendable {
    public let threadId: String
    public let planId: String

    public init(threadId: String, planId: String) {
        self.threadId = threadId
        self.planId = planId
    }
}

public enum ChatCommand: Sendable {
    case create(threadId: String, model: ModelSelection, runtimeMode: RuntimeMode, interactionMode: InteractionMode, tags: [String])
    case send(threadId: String, messageId: String, text: String, attachments: [AttachmentRef], selection: [String], steer: Bool, fromPlan: PlanSource?)
    case interrupt(threadId: String)
    case approve(threadId: String, requestId: String, decision: ApprovalDecision)
    case answer(threadId: String, requestId: String, answers: [String: JSONValue])
    case dismiss(threadId: String, requestId: String)
    case setInteraction(threadId: String, mode: InteractionMode)
    case rename(threadId: String, title: String)

    func json(projectId: String, now: Date = Date()) -> JSONValue {
        var fields: [String: JSONValue] = ["commandId": .string(UUID().uuidString), "projectId": .string(projectId)]
        let createdAt = JSONValue.string(ISO8601DateFormatter().string(from: now))
        switch self {
        case .create(let threadId, let model, let runtimeMode, let interactionMode, let tags):
            fields["type"] = .string("thread.create")
            fields["threadId"] = .string(threadId)
            fields["modelSelection"] = model.json
            fields["runtimeMode"] = .string(runtimeMode.rawValue)
            fields["interactionMode"] = .string(interactionMode.rawValue)
            fields["tags"] = .array(tags.map(JSONValue.string))
            fields["createdAt"] = createdAt
        case .send(let threadId, let messageId, let text, let attachments, let selection, let steer, let fromPlan):
            fields["type"] = .string("thread.turn.start")
            fields["threadId"] = .string(threadId)
            let refs = attachments.map { (try? JSONValue.encoding($0)) ?? .null }
            var message: [String: JSONValue] = ["messageId": .string(messageId), "text": .string(text), "attachments": .array(refs)]
            if !selection.isEmpty { message["context"] = .object(["selection": .array(selection.map(JSONValue.string))]) }
            fields["message"] = .object(message)
            if steer { fields["steer"] = .bool(true) }
            if let fromPlan { fields["sourceProposedPlan"] = .object(["threadId": .string(fromPlan.threadId), "planId": .string(fromPlan.planId)]) }
            fields["createdAt"] = createdAt
        case .interrupt(let threadId):
            fields["type"] = .string("thread.turn.interrupt")
            fields["threadId"] = .string(threadId)
        case .approve(let threadId, let requestId, let decision):
            fields["type"] = .string("thread.approval.respond")
            fields["threadId"] = .string(threadId)
            fields["requestId"] = .string(requestId)
            fields["decision"] = .string(decision.rawValue)
        case .answer(let threadId, let requestId, let answers):
            fields["type"] = .string("thread.user-input.respond")
            fields["threadId"] = .string(threadId)
            fields["requestId"] = .string(requestId)
            fields["answers"] = .object(answers)
        case .dismiss(let threadId, let requestId):
            fields["type"] = .string("thread.user-input.dismiss")
            fields["threadId"] = .string(threadId)
            fields["requestId"] = .string(requestId)
        case .setInteraction(let threadId, let mode):
            fields["type"] = .string("thread.interaction-mode.set")
            fields["threadId"] = .string(threadId)
            fields["interactionMode"] = .string(mode.rawValue)
        case .rename(let threadId, let title):
            fields["type"] = .string("thread.meta.update")
            fields["threadId"] = .string(threadId)
            fields["title"] = .string(title)
        }
        return .object(fields)
    }
}

public struct ChatSummary: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let preview: String
    public let tags: [String]
    public let provider: String
    public let model: String
    public let status: String
    public let hasPendingApproval: Bool
    public let hasPendingUserInput: Bool
    public let hasActionableProposedPlan: Bool
    public let createdAt: String
    public let updatedAt: String

    public var waiting: Bool { hasPendingApproval || hasPendingUserInput }
}

public struct ChatList: Equatable, Sendable {
    public private(set) var chats: [ChatSummary] = []
    public private(set) var sequence = 0
    public private(set) var synchronized = false

    public init(chats: [ChatSummary] = []) {
        self.chats = chats
    }

    public var waitingCount: Int { chats.filter(\.waiting).count }

    public func linked(to shapeId: String) -> [ChatSummary] {
        chats.filter { $0.tags.contains(shapeId) }
    }

    public mutating func apply(_ item: JSONValue) {
        if let sequence = item["sequence"]?.number { self.sequence = max(self.sequence, Int(sequence)) }
        switch item["kind"]?.string {
        case "snapshot":
            chats = (try? item["chats"]?.decoded(as: [ChatSummary].self)) ?? []
        case "chat-upserted":
            guard let chat = try? item["chat"]?.decoded(as: ChatSummary.self) else { return }
            chats.removeAll { $0.id == chat.id }
            chats.append(chat)
        case "chat-removed":
            if let id = item["id"]?.string { chats.removeAll { $0.id == id } }
        case "synchronized":
            synchronized = true
        default:
            return
        }
        chats.sort { $0.updatedAt == $1.updatedAt ? $0.id > $1.id : $0.updatedAt > $1.updatedAt }
    }
}

public struct ChatMessage: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let role: String
    public var text: String
    public let turnId: String?
    public var streaming: Bool
    public let createdAt: String
    public let attachments: [AttachmentRef]?
}

public struct ChatActivity: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let tone: String
    public let kind: String
    public let summary: String
    public let payload: JSONValue?
    public let turnId: String?
    public let sequence: Int
    public let createdAt: String

    public var requestId: String? { payload?["requestId"]?.string }
}

public struct ProposedPlan: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let turnId: String?
    public let planMarkdown: String
    public let implementedAt: String?
    public let implementationThreadId: String?
}

public struct ChatSession: Codable, Equatable, Sendable {
    public let status: String
    public let activeTurnId: String?
    public let lastError: String?
}

public struct Question: Equatable, Sendable, Identifiable {
    public struct Option: Equatable, Sendable {
        public let label: String
        public let description: String
    }

    public let id: String
    public let header: String
    public let question: String
    public let options: [Option]
    public let allowCustomAnswer: Bool
    public let multiSelect: Bool
}

public enum Prompt: Equatable, Sendable {
    case approval(requestId: String, summary: String, detail: String)
    case questions(requestId: String, questions: [Question])
    case plan(ProposedPlan)
}

public struct Conversation: Codable, Equatable, Sendable {
    public let id: String
    public var title: String
    public var tags: [String]
    public var runtimeMode: String
    public var interactionMode: String
    public var session: ChatSession?
    public var messages: [ChatMessage]
    public var activities: [ChatActivity]
    public var proposedPlans: [ProposedPlan]
    public var modelSelection: JSONValue?

    public var model: ModelSelection? {
        guard let provider = modelSelection?["provider"]?.string, let model = modelSelection?["model"]?.string else { return nil }
        return ModelSelection(provider: provider, model: model, effort: modelSelection?["traits"]?["effort"]?.string)
    }

    public var running: Bool { session?.status == "running" || session?.status == "starting" }

    public var prompts: [Prompt] {
        var approvals: [String: ChatActivity] = [:]
        var inputs: [String: ChatActivity] = [:]
        for activity in activities {
            guard let id = activity.requestId else { continue }
            switch activity.kind {
            case "approval.requested": approvals[id] = activity
            case "approval.resolved": approvals[id] = nil
            case "user-input.requested": inputs[id] = activity
            case "user-input.resolved": inputs[id] = nil
            default: break
            }
        }
        var prompts: [Prompt] = approvals.values.sorted { $0.sequence < $1.sequence }.map { activity in
            .approval(requestId: activity.requestId!, summary: activity.summary, detail: Conversation.detail(of: activity.payload))
        }
        prompts += inputs.values.sorted { $0.sequence < $1.sequence }.map { activity in
            .questions(requestId: activity.requestId!, questions: Conversation.questions(of: activity.payload))
        }
        if !running, let plan = proposedPlans.last, plan.implementedAt == nil, approvals.isEmpty, inputs.isEmpty {
            prompts.append(.plan(plan))
        }
        return prompts
    }

    public func workLog(turnId: String?) -> [ChatActivity] {
        activities.filter { $0.turnId == turnId && $0.tone == "tool" }
    }

    mutating func apply(event: JSONValue) {
        guard let type = event["type"]?.string, let payload = event["payload"] else { return }
        switch type {
        case "thread.meta-updated":
            if let title = payload["title"]?.string { self.title = title }
        case "thread.runtime-mode-set":
            if let mode = payload["runtimeMode"]?.string { runtimeMode = mode }
        case "thread.interaction-mode-set":
            if let mode = payload["interactionMode"]?.string { interactionMode = mode }
        case "thread.message-sent":
            guard let id = payload["messageId"]?.string else { return }
            let streaming = payload["streaming"]?.bool == true
            let text = payload["text"]?.string ?? ""
            if let index = messages.firstIndex(where: { $0.id == id }) {
                messages[index].text = streaming ? messages[index].text + text : (text.isEmpty ? messages[index].text : text)
                messages[index].streaming = streaming
            } else {
                messages.append(ChatMessage(
                    id: id,
                    role: payload["role"]?.string ?? "assistant",
                    text: text,
                    turnId: payload["turnId"]?.string,
                    streaming: streaming,
                    createdAt: payload["createdAt"]?.string ?? event["occurredAt"]?.string ?? "",
                    attachments: try? payload["attachments"]?.decoded(as: [AttachmentRef].self)
                ))
            }
        case "thread.session-set":
            session = try? payload["session"]?.decoded(as: ChatSession.self)
        case "thread.proposed-plan-upserted":
            guard let plan = try? payload["plan"]?.decoded(as: ProposedPlan.self) else { return }
            if let index = proposedPlans.firstIndex(where: { $0.id == plan.id }) { proposedPlans[index] = plan } else { proposedPlans.append(plan) }
        case "thread.activity-appended":
            guard var object = payload["activity"]?.object else { return }
            object["sequence"] = event["sequence"] ?? .number(0)
            if let activity = try? JSONValue.object(object).decoded(as: ChatActivity.self) { activities.append(activity) }
        case "thread.tagged":
            for id in payload["ids"]?.array?.compactMap(\.string) ?? [] where !tags.contains(id) { tags.append(id) }
        case "thread.untagged":
            let gone = Set(payload["ids"]?.array?.compactMap(\.string) ?? [])
            tags.removeAll { gone.contains($0) }
        default:
            return
        }
    }

    private static func detail(of payload: JSONValue?) -> String {
        if let command = payload?["detail"]?.string ?? payload?["command"]?.string { return command }
        if let input = payload?["input"], let data = try? JSONEncoder().encode(input) { return String(decoding: data, as: UTF8.self) }
        return ""
    }

    private static func questions(of payload: JSONValue?) -> [Question] {
        (payload?["questions"]?.array ?? []).compactMap { item in
            guard let id = item["id"]?.string else { return nil }
            let options = (item["options"]?.array ?? []).map { Question.Option(label: $0["label"]?.string ?? "", description: $0["description"]?.string ?? "") }
            return Question(
                id: id,
                header: item["header"]?.string ?? "",
                question: item["question"]?.string ?? id,
                options: options,
                allowCustomAnswer: item["allowCustomAnswer"]?.bool ?? true,
                multiSelect: item["multiSelect"]?.bool ?? false
            )
        }
    }
}

public struct ThreadFollower: Sendable {
    public private(set) var thread: Conversation?
    public private(set) var sequence = 0

    public init() {}

    public mutating func apply(_ item: JSONValue) {
        switch item["kind"]?.string {
        case "snapshot":
            guard let snapshot = item["snapshot"] else { return }
            thread = try? snapshot["thread"]?.decoded(as: Conversation.self)
            if let at = snapshot["snapshotSequence"]?.number { sequence = Int(at) }
        case "event":
            guard let event = item["event"] else { return }
            if let at = event["sequence"]?.number { sequence = max(sequence, Int(at)) }
            thread?.apply(event: event)
        case "synchronized":
            if let at = item["sequence"]?.number { sequence = max(sequence, Int(at)) }
        default:
            return
        }
    }
}

public struct ProviderModel: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let efforts: [String]
    public let legacy: Bool
    public let defaultEffort: String?
}

public struct ProviderStatus: Codable, Equatable, Sendable {
    public let kind: String
    public let name: String
    public let status: String
    public let models: [ProviderModel]?
}

public struct ProviderStatuses: Codable, Equatable, Sendable {
    public let claude: ProviderStatus
    public let codex: ProviderStatus

    public var ready: [ProviderStatus] { [claude, codex].filter { $0.status == "ready" } }
}

public let noProviderLine = "Sign in to Claude or Codex on your Mac"

public struct AgentDefault: Codable, Equatable, Sendable {
    public let model: String?
    public let effort: String?

    public init(model: String?, effort: String?) {
        self.model = model
        self.effort = effort
    }
}

public let agentDefaultsKey = "agent.defaults"

public struct NewChatChoices: Equatable, Sendable {
    public let providers: [ProviderStatus]
    public let selection: ModelSelection?
    public let runtimeMode: RuntimeMode
    public let interactionMode: InteractionMode

    public init(statuses: ProviderStatuses, defaults: [String: AgentDefault] = [:]) {
        providers = statuses.ready
        runtimeMode = .fullAccess
        interactionMode = .build
        guard let provider = providers.first else {
            selection = nil
            return
        }
        let models = provider.models ?? []
        let chosen = defaults[provider.kind]
        let model = models.first { $0.id == chosen?.model } ?? models.first { !$0.legacy } ?? models.first
        let effort = model.flatMap { row in [chosen?.effort, row.defaultEffort, "high"].compactMap { $0 }.first { row.efforts.contains($0) } ?? row.efforts.first }
        selection = ModelSelection(provider: provider.kind, model: model?.id ?? "", effort: effort)
    }

    public var canSend: Bool { selection != nil }
}
