import Foundation

public struct UnframedError: Error, Codable, Equatable, Sendable {
    public let code: String
    public let message: String
}

public enum ClientMessage: Equatable, Sendable {
    case request(id: String, tag: String, payload: JSONValue)
    case ack(requestId: String)
    case interrupt(requestId: String)
    case ping

    public var json: JSONValue {
        switch self {
        case .request(let id, let tag, let payload):
            return .object(["_tag": .string("Request"), "id": .string(id), "tag": .string(tag), "payload": payload, "headers": .array([])])
        case .ack(let requestId):
            return .object(["_tag": .string("Ack"), "requestId": .string(requestId)])
        case .interrupt(let requestId):
            return .object(["_tag": .string("Interrupt"), "requestId": .string(requestId)])
        case .ping:
            return .object(["_tag": .string("Ping")])
        }
    }
}

public enum ExitOutcome: Equatable, Sendable {
    case success(JSONValue)
    case failure(UnframedError)
    case defect(String)
}

public enum ServerMessage: Equatable, Sendable {
    case chunk(requestId: String, values: [JSONValue])
    case exit(requestId: String, outcome: ExitOutcome)
    case defect(String)
    case ping
    case pong

    public init?(json: JSONValue) {
        guard let tag = json["_tag"]?.string else { return nil }
        let requestId = json["requestId"]?.string ?? json["requestId"]?.number.map { String(Int($0)) }
        switch tag {
        case "Chunk":
            guard let requestId, let values = json["values"]?.array else { return nil }
            self = .chunk(requestId: requestId, values: values)
        case "Exit":
            guard let requestId, let exit = json["exit"] else { return nil }
            self = .exit(requestId: requestId, outcome: ServerMessage.outcome(of: exit))
        case "Defect":
            self = .defect(ServerMessage.text(json["defect"]))
        case "Ping":
            self = .ping
        case "Pong":
            self = .pong
        default:
            return nil
        }
    }

    private static func outcome(of exit: JSONValue) -> ExitOutcome {
        if exit["_tag"]?.string == "Success" { return .success(exit["value"] ?? .null) }
        for reason in exit["cause"]?.array ?? [] {
            if reason["_tag"]?.string == "Fail", let error = reason["error"], let code = error["code"]?.string {
                return .failure(UnframedError(code: code, message: error["message"]?.string ?? ""))
            }
        }
        return .defect(text(exit["cause"]))
    }

    private static func text(_ value: JSONValue?) -> String {
        guard let value, let data = try? JSONEncoder().encode(value) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }
}
