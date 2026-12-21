import Foundation

public let implementPlanPrompt = "PLEASE IMPLEMENT THIS PLAN:\n<plan>"

public enum PlanActions {
    public static func implementText(_ plan: String) -> String {
        implementPlanPrompt.replacingOccurrences(of: "<plan>", with: plan.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    public static func title(of plan: String) -> String? {
        for line in plan.split(separator: "\n", omittingEmptySubsequences: false) {
            guard let match = line.wholeMatch(of: /\s{0,3}#{1,6}\s+(.+)/) else { continue }
            let heading = match.1.trimmingCharacters(in: .whitespaces)
            if !heading.isEmpty { return heading }
        }
        return nil
    }

    public static func newChatTitle(_ plan: String) -> String {
        title(of: plan).map { "Implement \($0)" } ?? "Implement plan"
    }

    public static func implementHere(threadId: String, plan: ProposedPlan, messageId: String = "msg-\(UUID().uuidString)") -> [ChatCommand] {
        [
            .setInteraction(threadId: threadId, mode: .build),
            .send(threadId: threadId, messageId: messageId, text: implementText(plan.planMarkdown), attachments: [], selection: [], steer: false, fromPlan: PlanSource(threadId: threadId, planId: plan.id)),
        ]
    }

    public static func implementInNewChat(
        from source: Conversation,
        plan: ProposedPlan,
        fallback: ModelSelection,
        newThreadId: String,
        messageId: String = "msg-\(UUID().uuidString)"
    ) -> [ChatCommand] {
        let text = implementText(plan.planMarkdown)
        return [
            .create(
                threadId: newThreadId,
                model: source.model ?? fallback,
                runtimeMode: RuntimeMode(rawValue: source.runtimeMode) ?? .fullAccess,
                interactionMode: .build,
                tags: source.tags
            ),
            .rename(threadId: newThreadId, title: newChatTitle(plan.planMarkdown)),
            .send(threadId: newThreadId, messageId: messageId, text: text, attachments: [], selection: [], steer: false, fromPlan: PlanSource(threadId: source.id, planId: plan.id)),
        ]
    }

    public static func refine(threadId: String, text: String, messageId: String = "msg-\(UUID().uuidString)") -> [ChatCommand] {
        [
            .setInteraction(threadId: threadId, mode: .plan),
            .send(threadId: threadId, messageId: messageId, text: text, attachments: [], selection: [], steer: false, fromPlan: nil),
        ]
    }
}
