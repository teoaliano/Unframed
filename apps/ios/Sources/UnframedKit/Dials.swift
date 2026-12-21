import Foundation

public enum DialEntry: Equatable, Sendable {
    case number(key: String, value: Double)
    case range(key: String, value: Double, min: Double, max: Double, step: Double?)
    case boolean(key: String, value: Bool)
    case color(key: String, value: String)
    case text(key: String, value: String)
    case select(key: String, value: String, options: [String])
    case folder(key: String, entries: [DialEntry])

    public var key: String {
        switch self {
        case .number(let key, _), .range(let key, _, _, _, _), .boolean(let key, _), .color(let key, _), .text(let key, _), .select(let key, _, _), .folder(let key, _): return key
        }
    }

    var defaultValue: JSONValue {
        switch self {
        case .number(_, let value), .range(_, let value, _, _, _): return .number(value)
        case .boolean(_, let value): return .bool(value)
        case .color(_, let value), .text(_, let value), .select(_, let value, _): return .string(value)
        case .folder(_, let entries): return .object(Dictionary(uniqueKeysWithValues: entries.map { ($0.key, $0.defaultValue) }))
        }
    }

    static func parse(_ schema: JSONValue?) -> [DialEntry] {
        guard let object = schema?.object else { return [] }
        return object.keys.sorted().compactMap { key in
            let entry = object[key]!
            switch entry["kind"]?.string {
            case "number": return entry["value"]?.number.map { .number(key: key, value: $0) }
            case "range": return entry["value"]?.number.map { .range(key: key, value: $0, min: entry["min"]?.number ?? 0, max: entry["max"]?.number ?? 1, step: entry["step"]?.number) }
            case "boolean": return entry["value"]?.bool.map { .boolean(key: key, value: $0) }
            case "color": return entry["value"]?.string.map { .color(key: key, value: $0) }
            case "text": return entry["value"]?.string.map { .text(key: key, value: $0) }
            case "select": return entry["value"]?.string.map { .select(key: key, value: $0, options: entry["options"]?.array?.compactMap(\.string) ?? []) }
            case "folder": return .folder(key: key, entries: parse(entry["of"]))
            default: return nil
            }
        }
    }
}

public struct DialsSession: Sendable {
    public let project: String
    public let shapeId: String
    public private(set) var name = "Parameters"
    public private(set) var entries: [DialEntry] = []
    public private(set) var values: [String: JSONValue] = [:]
    public private(set) var toPage: [String: JSONValue]?
    private var saved: [String: JSONValue]

    public init(project: String, shapeId: String, saved: [String: JSONValue]?) {
        self.project = project
        self.shapeId = shapeId
        self.saved = saved ?? [:]
        values = saved ?? [:]
    }

    public var hasDials: Bool { !entries.isEmpty }

    public var defaults: [String: JSONValue] {
        Dictionary(uniqueKeysWithValues: entries.map { ($0.key, $0.defaultValue) })
    }

    public var changed: Bool { values != defaults }

    public mutating func hear(_ message: JSONValue) -> Bool {
        guard message["type"]?.string == "dials", let announcement = message["announcement"], announcement["type"]?.string == "unframed:dials" else { return false }
        name = announcement["name"]?.string.flatMap { $0.isEmpty ? nil : $0 } ?? "Parameters"
        entries = DialEntry.parse(announcement["schema"])
        let announced = announcement["values"]?.object ?? defaults
        values = announced.merging(saved) { _, kept in kept }
        toPage = values == announced ? nil : values
        return true
    }

    public mutating func set(_ key: String, _ value: JSONValue) -> [String: JSONValue] {
        values[key] = value
        saved = values
        return values
    }

    public mutating func reset() -> [String: JSONValue] {
        values = defaults
        saved = values
        return values
    }

    public static func hostScript(_ values: [String: JSONValue]) -> String {
        let data = (try? JSONEncoder().encode(JSONValue.object(values))) ?? Data("{}".utf8)
        return "window.unframedHost.setDials(\(String(decoding: data, as: UTF8.self)))"
    }

    public static func openScript(_ url: String) -> String {
        let data = (try? JSONEncoder().encode(JSONValue.string(url))) ?? Data("\"\"".utf8)
        return "window.unframedHost.open(\(String(decoding: data, as: UTF8.self)))"
    }
}

public enum DialsApply {
    public static func commands(
        chats: [ChatSummary],
        shapeId: String,
        text: String,
        model: ModelSelection,
        runtimeMode: RuntimeMode,
        newThreadId: String,
        messageId: String = "msg-\(UUID().uuidString)"
    ) -> (threadId: String, commands: [ChatCommand]) {
        let send: (String) -> ChatCommand = { .send(threadId: $0, messageId: messageId, text: text, attachments: [], selection: [shapeId], steer: false, fromPlan: nil) }
        let idle = chats.sorted { $0.updatedAt > $1.updatedAt }.first { $0.status != "running" && $0.tags.contains(shapeId) }
        if let idle { return (idle.id, [send(idle.id)]) }
        return (newThreadId, [.create(threadId: newThreadId, model: model, runtimeMode: runtimeMode, interactionMode: .build, tags: [shapeId]), send(newThreadId)])
    }
}
