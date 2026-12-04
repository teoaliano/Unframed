import Foundation

public let nativeBridgeVersion = 1

public let panelHandlerName = "unframedPanel"

public let hostHandlerName = "unframed"

public func markerScript(bridge: Int = nativeBridgeVersion) -> String {
    "window.unframedNative = {\"app\":\"unframed-native\",\"bridge\":\(bridge)};"
}

public func keyProtocolScript(key: String) -> String {
    let data = (try? JSONEncoder().encode(JSONValue.string(key))) ?? Data("\"\"".utf8)
    return "window.unframedDeviceKey = \(String(decoding: data, as: UTF8.self));"
}

public struct PanelChoice: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let label: String
}

public struct PanelProp: Codable, Equatable, Sendable {
    public let key: String
    public let label: String
    public let value: String
    public let values: [String]
}

public struct PanelTray: Codable, Equatable, Sendable {
    public let medium: String
    public let media: [PanelChoice]
    public let sources: String
    public let instruction: String
    public let placeholder: String
    public let model: PanelChoice?
    public let models: [PanelChoice]
    public let props: [PanelProp]
    public let finalPrompt: String
    public let cost: String?
    public let warnings: [String]
    public let blockers: [String]
    public let failure: String?
    public let sendLabel: String
    public let sending: Bool
    public let canGenerate: Bool
}

public struct PanelAgent: Codable, Equatable, Sendable {
    public let state: String
    public let by: String?
    public let chatId: String?
    public let error: String?
}

public struct PanelParameters: Codable, Equatable, Sendable {
    public let shapeId: String
    public let kind: String
    public let title: String
    public let name: String
    public let schema: JSONValue?
    public let values: [String: JSONValue]
    public let changed: Bool
    public let canApply: Bool
    public let agent: PanelAgent

    public var entries: [DialEntry] { DialEntry.parse(schema) }
}

public enum PanelKind: String, Codable, Sendable {
    case parameters
    case generate
}

public enum CanvasToPanel: Equatable, Sendable {
    case parameters(PanelParameters)
    case generate(PanelTray)
    case close(PanelKind)

    public init?(json: JSONValue) {
        switch json["type"]?.string {
        case "parameters":
            guard let value = try? json.decoded(as: PanelParameters.self) else { return nil }
            self = .parameters(value)
        case "generate":
            guard let tray = try? json["tray"]?.decoded(as: PanelTray.self) else { return nil }
            self = .generate(tray)
        case "close":
            guard let panel = json["panel"]?.string.flatMap(PanelKind.init(rawValue:)) else { return nil }
            self = .close(panel)
        default:
            return nil
        }
    }
}

public enum PanelToCanvas: Equatable, Sendable {
    case dialsSet(shapeId: String, values: [String: JSONValue])
    case dialsReset(shapeId: String)
    case agentSend(shapeId: String, by: String, text: String)
    case agentOpenChat(chatId: String)
    case generateMedium(String)
    case generateInstruction(String)
    case generateModel(String)
    case generateProp(key: String, value: String)
    case generatePress
    case closed(PanelKind)

    public var json: JSONValue {
        switch self {
        case .dialsSet(let shapeId, let values): return .object(["type": .string("dials.set"), "shapeId": .string(shapeId), "values": .object(values)])
        case .dialsReset(let shapeId): return .object(["type": .string("dials.reset"), "shapeId": .string(shapeId)])
        case .agentSend(let shapeId, let by, let text): return .object(["type": .string("agent.send"), "shapeId": .string(shapeId), "by": .string(by), "text": .string(text)])
        case .agentOpenChat(let chatId): return .object(["type": .string("agent.openChat"), "chatId": .string(chatId)])
        case .generateMedium(let medium): return .object(["type": .string("generate.medium"), "medium": .string(medium)])
        case .generateInstruction(let text): return .object(["type": .string("generate.instruction"), "text": .string(text)])
        case .generateModel(let id): return .object(["type": .string("generate.model"), "id": .string(id)])
        case .generateProp(let key, let value): return .object(["type": .string("generate.prop"), "key": .string(key), "value": .string(value)])
        case .generatePress: return .object(["type": .string("generate.press")])
        case .closed(let panel): return .object(["type": .string("closed"), "panel": .string(panel.rawValue)])
        }
    }

    public var script: String {
        let data = (try? JSONEncoder().encode(json)) ?? Data("{}".utf8)
        return "window.unframedPanel && window.unframedPanel.receive(\(String(decoding: data, as: UTF8.self)))"
    }
}
