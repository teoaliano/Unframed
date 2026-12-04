import Foundation

public struct Hello: Codable, Equatable, Sendable {
    public let apiLevel: Int
    public let machine: String
    public let kind: String
}

public struct Health: Decodable, Equatable, Sendable {
    public let apiLevel: Int
    public let machine: String
    public let kind: String
    public let desktop: Bool
    public let client: String
}

public struct PairAnswer: Codable, Equatable, Sendable {
    public let deviceId: String
    public let key: String
}

public enum DeviceKind: String, Codable, Sendable {
    case iphone
    case ipad
}

public struct NativeDevice: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let kind: DeviceKind
    public let pairedAt: String
    public let lastSeenAt: String?
}

public enum ItemKind: String, Codable, Sendable, CaseIterable {
    case image
    case video
    case text
    case page
    case motion
}

public struct Item: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: ItemKind
    public let title: String
    public let createdAt: String?
    public let url: String?
    public let still: String?
    public let text: String?
    public let dials: [String: JSONValue]?
    public let cost: Double?
    public let chats: [String]

    public var created: Date? { createdAt.flatMap(parseDate) }

    public var picture: String? {
        switch kind {
        case .image: url
        case .page, .motion: still
        case .video, .text: nil
        }
    }

    public var pictureKey: String? { picture.map(unsignedPath) }

    public var thumbnailPath: String? {
        guard let picture else { return nil }
        return kind == .image ? "\(picture)\(picture.contains("?") ? "&" : "?")preview=512" : picture
    }
}

public func unsignedPath(_ path: String) -> String {
    guard let mark = path.firstIndex(of: "?") else { return path }
    let kept = path[path.index(after: mark)...].split(separator: "&").filter { !$0.hasPrefix("t=") }
    return kept.isEmpty ? String(path[..<mark]) : "\(path[..<mark])?\(kept.joined(separator: "&"))"
}

public struct ItemsAnswer: Codable, Equatable, Sendable {
    public let project: String
    public let items: [Item]
}

public struct Recipe: Decodable, Equatable, Sendable {
    public let medium: String
    public let model: String
    public let selectionPrompt: String
    public let instruction: String
    public let sources: [String]
    public let sentPrompt: String?
    public let provider: String?

    public var prompt: String {
        if let sentPrompt, !sentPrompt.isEmpty { return sentPrompt }
        return [selectionPrompt, instruction].filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.joined(separator: "\n\n")
    }
}

public func parseDate(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: text) { return date }
    return ISO8601DateFormatter().date(from: text)
}
