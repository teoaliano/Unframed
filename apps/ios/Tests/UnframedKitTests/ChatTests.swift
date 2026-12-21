import XCTest
@testable import UnframedKit

final class ChatTests: XCTestCase {
    var engine: TestEngine!
    var client: EngineClient!

    override func setUp() async throws {
        engine = try TestEngine()
        try await engine.createProject("board")
        (client, _, _) = try await engine.pairedClient()
    }

    override func tearDown() async throws {
        await client.close()
        engine.stop()
    }

    private let selection = ModelSelection(provider: "claude", model: "", effort: nil)

    private func follow(_ threadId: String, until check: (Conversation) -> Bool, after: Int? = nil) async throws -> ThreadFollower {
        var follower = ThreadFollower()
        let stream = Reader(client.thread(project: "board", threadId: threadId, after: after))
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            follower.apply(try await stream.next(timeout: 20))
            if let thread = follower.thread, check(thread) { return follower }
        }
        XCTFail("the thread never got there")
        return follower
    }

    func testListsConversationsAndLinksOneToAnItem() async throws {
        try await engine.seed("board", [Records.page("card", file: "card.html", title: "Card")])
        var list = ChatList()
        let shell = Reader(client.shell(project: "board"))
        list.apply(try await shell.next())
        XCTAssertEqual(list.chats, [])
        try await client.dispatch(.create(threadId: "chat-card", model: selection, runtimeMode: .fullAccess, interactionMode: .build, tags: ["shape:card"]), project: "board")
        while list.linked(to: "shape:card").isEmpty { list.apply(try await shell.next()) }
        XCTAssertEqual(list.linked(to: "shape:card").map(\.id), ["chat-card"])
        XCTAssertEqual(list.waitingCount, 0)
    }

    func testStreamsAReplyAndAnswersAQuestion() async throws {
        try await client.dispatch(.create(threadId: "chat-q", model: selection, runtimeMode: .fullAccess, interactionMode: .build, tags: []), project: "board")
        try await client.dispatch(.send(threadId: "chat-q", messageId: "m1", text: "ask me first", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
        let asked = try await follow("chat-q") { thread in thread.prompts.contains { if case .questions = $0 { return true } else { return false } } }
        guard case .questions(let requestId, let questions) = asked.thread!.prompts.first(where: { if case .questions = $0 { return true } else { return false } })! else { return XCTFail() }
        XCTAssertEqual(questions.first?.options.map(\.label), ["Warm", "Cool"])
        var answers: [String: JSONValue] = [:]
        for question in questions { answers[question.id] = .string(question.options.first?.label ?? "Yes") }
        try await client.dispatch(.answer(threadId: "chat-q", requestId: requestId, answers: answers), project: "board")
        let answered = try await follow("chat-q", until: { thread in thread.prompts.isEmpty && !thread.running && thread.messages.contains { $0.role == "assistant" && !$0.text.isEmpty } })
        XCTAssertEqual(answered.thread?.messages.first?.text, "ask me first")
    }

    func testAnswersAnApproval() async throws {
        try await client.dispatch(.create(threadId: "chat-a", model: selection, runtimeMode: .approvalRequired, interactionMode: .build, tags: []), project: "board")
        try await client.dispatch(.send(threadId: "chat-a", messageId: "m1", text: "clean the build", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
        let waiting = try await follow("chat-a") { thread in thread.prompts.contains { if case .approval = $0 { return true } else { return false } } }
        guard case .approval(let requestId, _, _) = waiting.thread!.prompts.first! else { return XCTFail() }
        try await client.dispatch(.approve(threadId: "chat-a", requestId: requestId, decision: .decline), project: "board")
        let done = try await follow("chat-a", until: { thread in !thread.running && thread.prompts.isEmpty && thread.messages.contains { $0.text.contains("did not remove") } })
        XCTAssertNotNil(done.thread)
    }

    func testResumesFromWhereItLeftOffAfterAReconnect() async throws {
        try await client.dispatch(.create(threadId: "chat-r", model: selection, runtimeMode: .fullAccess, interactionMode: .build, tags: []), project: "board")
        let first = try await follow("chat-r", until: { _ in true })
        await client.close()
        client = EngineClient(endpoint: client.endpoint)
        try await client.dispatch(.send(threadId: "chat-r", messageId: "m1", text: "hello there", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
        var resumed = ThreadFollower()
        let stream = Reader(client.thread(project: "board", threadId: "chat-r", after: first.sequence))
        let item = try await stream.next()
        XCTAssertNotEqual(item["kind"]?.string, "snapshot")
        resumed.apply(item)
    }

    func testStopsARunningTurn() async throws {
        try await client.dispatch(.create(threadId: "chat-s", model: selection, runtimeMode: .approvalRequired, interactionMode: .build, tags: []), project: "board")
        try await client.dispatch(.send(threadId: "chat-s", messageId: "m1", text: "clean the build", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
        _ = try await follow("chat-s") { $0.running }
        try await client.dispatch(.interrupt(threadId: "chat-s"), project: "board")
        _ = try await follow("chat-s") { !$0.running }
    }

    private func run(_ commands: [ChatCommand]) async throws {
        for command in commands { try await client.dispatch(command, project: "board") }
    }

    private func readyPlan(_ threadId: String) async throws -> ProposedPlan {
        try await engine.seed("board", [Records.page("card", file: "card.html", title: "Card")])
        try await client.dispatch(.create(threadId: threadId, model: selection, runtimeMode: .fullAccess, interactionMode: .plan, tags: ["shape:card"]), project: "board")
        try await client.dispatch(.send(threadId: threadId, messageId: "m1", text: "plan the landing page", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
        let ready = try await follow(threadId) { thread in thread.prompts.contains { if case .plan = $0 { return true } else { return false } } }
        guard case .plan(let plan)? = ready.thread?.prompts.last else { throw XCTSkip("no plan") }
        return plan
    }

    func testImplementSendsTheMacsTextAndTitle() throws {
        let shared = try example("plan-implement")
        let plan = shared["plan"]!.string!
        XCTAssertEqual(PlanActions.implementText(plan), shared["text"]?.string)
        XCTAssertEqual(PlanActions.newChatTitle(plan), shared["title"]?.string)
        XCTAssertEqual(PlanActions.newChatTitle("- just steps"), shared["untitled"]?.string)
    }

    func testImplementsAReadyPlanInTheSameChat() async throws {
        let plan = try await readyPlan("chat-plan")
        try await run(PlanActions.implementHere(threadId: "chat-plan", plan: plan))
        let done = try await follow("chat-plan") { thread in
            !thread.running && thread.proposedPlans.first?.implementedAt != nil && thread.messages.contains { $0.text == "Built the landing page from the plan." }
        }
        XCTAssertEqual(done.thread?.interactionMode, "default")
        XCTAssertEqual(done.thread?.messages.filter { $0.role == "user" }.last?.text, PlanActions.implementText(plan.planMarkdown))
        XCTAssertFalse(done.thread!.prompts.contains { if case .plan = $0 { return true } else { return false } })
    }

    func testImplementsAReadyPlanInANewChat() async throws {
        let plan = try await readyPlan("chat-source")
        let source = try await follow("chat-source") { _ in true }.thread!
        try await run(PlanActions.implementInNewChat(from: source, plan: plan, fallback: selection, newThreadId: "chat-built"))
        let built = try await follow("chat-built") { thread in !thread.running && thread.messages.contains { $0.text == "Built the landing page from the plan." } }
        XCTAssertEqual(built.thread?.title, PlanActions.newChatTitle(plan.planMarkdown))
        XCTAssertTrue(source.tags.contains("shape:card"))
        XCTAssertTrue(built.thread!.tags.contains("shape:card"))
        XCTAssertEqual(built.thread?.interactionMode, "default")
        let marked = try await follow("chat-source") { $0.proposedPlans.first?.implementationThreadId == "chat-built" }
        XCTAssertNotNil(marked.thread?.proposedPlans.first?.implementedAt)
    }

    func testRefinesAReadyPlanAndStaysInPlanMode() async throws {
        _ = try await readyPlan("chat-refine")
        try await run(PlanActions.refine(threadId: "chat-refine", text: "make the hero taller"))
        let refined = try await follow("chat-refine") { thread in !thread.running && thread.messages.filter { $0.role == "assistant" }.count >= 2 }
        XCTAssertEqual(refined.thread?.interactionMode, "plan")
        XCTAssertEqual(refined.thread?.messages.filter { $0.role == "user" }.map(\.text), ["plan the landing page", "make the hero taller"])
    }

    func testSendingWhileATurnRunsSteersIt() async throws {
        try await client.dispatch(.create(threadId: "chat-steer", model: selection, runtimeMode: .approvalRequired, interactionMode: .build, tags: []), project: "board")
        try await client.dispatch(.send(threadId: "chat-steer", messageId: "m1", text: "clean the build", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
        let running = try await follow("chat-steer") { $0.running }
        let turn = running.thread?.messages.first?.turnId
        try await client.dispatch(.send(threadId: "chat-steer", messageId: "m2", text: "keep the logs", attachments: [], selection: [], steer: true, fromPlan: nil), project: "board")
        let steered = try await follow("chat-steer") { thread in thread.messages.filter { $0.role == "user" }.count == 2 }
        XCTAssertTrue(steered.thread!.running)
        XCTAssertEqual(steered.thread?.messages.filter { $0.role == "user" }.map(\.turnId), [turn, turn])
        do {
            try await client.dispatch(.send(threadId: "chat-steer", messageId: "m3", text: "not a steer", attachments: [], selection: [], steer: false, fromPlan: nil), project: "board")
            XCTFail("a plain send into a running turn should be refused")
        } catch {}
    }

    func testNewChatsStartFromTheMacsSavedModelAndEffort() async throws {
        let mac = engine.mac()
        _ = try await mac.call("preferences.set", .object(["key": .string("agent.defaults"), "value": .object(["claude": .object(["model": .string("claude-sonnet"), "effort": .string("low")])])]))
        await mac.close()
        let defaults = try await client.agentDefaults()
        XCTAssertEqual(defaults["claude"], AgentDefault(model: "claude-sonnet", effort: "low"))
        let statuses = try JSONValue.object([
            "claude": .object(["kind": .string("claude"), "name": .string("Claude"), "status": .string("ready"), "models": .array([
                .object(["id": .string("claude-opus"), "name": .string("Opus"), "efforts": .array([.string("low"), .string("high")]), "legacy": .bool(false), "defaultEffort": .string("high")]),
                .object(["id": .string("claude-sonnet"), "name": .string("Sonnet"), "efforts": .array([.string("low"), .string("high")]), "legacy": .bool(false)]),
            ])]),
            "codex": .object(["kind": .string("codex"), "name": .string("Codex"), "status": .string("signed_out")]),
        ]).decoded(as: ProviderStatuses.self)
        XCTAssertEqual(NewChatChoices(statuses: statuses, defaults: defaults).selection, ModelSelection(provider: "claude", model: "claude-sonnet", effort: "low"))
        let gone = ["claude": AgentDefault(model: "removed-model", effort: "low")]
        XCTAssertEqual(NewChatChoices(statuses: statuses, defaults: gone).selection, ModelSelection(provider: "claude", model: "claude-opus", effort: "low"))
    }

    func testNewChatChoicesNeedASignedInProvider() throws {
        let statuses = try JSONValue.object([
            "claude": .object(["kind": .string("claude"), "name": .string("Claude"), "status": .string("ready"), "models": .array([
                .object(["id": .string("old"), "name": .string("Old"), "efforts": .array([]), "legacy": .bool(true)]),
                .object(["id": .string("claude-opus-5-5"), "name": .string("Opus"), "efforts": .array([.string("low"), .string("high")]), "legacy": .bool(false), "defaultEffort": .string("high")]),
            ])]),
            "codex": .object(["kind": .string("codex"), "name": .string("Codex"), "status": .string("signed_out")]),
        ]).decoded(as: ProviderStatuses.self)
        let choices = NewChatChoices(statuses: statuses)
        XCTAssertEqual(choices.selection, ModelSelection(provider: "claude", model: "claude-opus-5-5", effort: "high"))
        XCTAssertTrue(choices.canSend)
        let none = try JSONValue.object([
            "claude": .object(["kind": .string("claude"), "name": .string("Claude"), "status": .string("signed_out")]),
            "codex": .object(["kind": .string("codex"), "name": .string("Codex"), "status": .string("not_installed")]),
        ]).decoded(as: ProviderStatuses.self)
        XCTAssertFalse(NewChatChoices(statuses: none).canSend)
        XCTAssertEqual(noProviderLine, "Sign in to Claude or Codex on your Mac")
    }
}
