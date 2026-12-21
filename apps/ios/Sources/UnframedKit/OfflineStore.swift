import Foundation

public struct Saved<T: Sendable>: Sendable {
    public let value: T
    public let savedAt: Date
}

public final class OfflineStore: @unchecked Sendable {
    public let folder: URL
    private let lock = NSLock()

    public init(folder: URL) {
        self.folder = folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    public func saveItems(_ answer: ItemsAnswer, at date: Date = Date()) {
        write(Entry(value: answer, savedAt: date), to: "items-\(safe(answer.project)).json")
    }

    public func items(project: String) -> Saved<ItemsAnswer>? {
        read(Entry<ItemsAnswer>.self, from: "items-\(safe(project)).json").map { Saved(value: $0.value, savedAt: $0.savedAt) }
    }

    public func saveThumbnail(itemId: String, data: Data) {
        lock.withLock { try? data.write(to: folder.appendingPathComponent("thumb-\(safe(itemId))"), options: .atomic) }
    }

    public func thumbnail(itemId: String) -> Data? {
        lock.withLock { try? Data(contentsOf: folder.appendingPathComponent("thumb-\(safe(itemId))")) }
    }

    public func saveChats(project: String, chats: [ChatSummary], at date: Date = Date()) {
        write(Entry(value: chats, savedAt: date), to: "chats-\(safe(project)).json")
    }

    public func chats(project: String) -> Saved<[ChatSummary]>? {
        read(Entry<[ChatSummary]>.self, from: "chats-\(safe(project)).json").map { Saved(value: $0.value, savedAt: $0.savedAt) }
    }

    public func saveThread(project: String, thread: Conversation, at date: Date = Date()) {
        write(Entry(value: thread, savedAt: date), to: "thread-\(safe(project))-\(safe(thread.id)).json")
    }

    public func thread(project: String, id: String) -> Saved<Conversation>? {
        read(Entry<Conversation>.self, from: "thread-\(safe(project))-\(safe(id)).json").map { Saved(value: $0.value, savedAt: $0.savedAt) }
    }

    public var lastProject: String? {
        get { read(String.self, from: "last-project.json") }
        set {
            if let newValue { write(newValue, to: "last-project.json") } else { remove("last-project.json") }
        }
    }

    public func clear() {
        lock.withLock {
            try? FileManager.default.removeItem(at: folder)
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
    }

    private struct Entry<T: Codable>: Codable {
        let value: T
        let savedAt: Date
    }

    private func safe(_ name: String) -> String {
        Data(name.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-")
    }

    private func write<T: Encodable>(_ value: T, to name: String) {
        lock.withLock {
            guard let data = try? JSONEncoder().encode(value) else { return }
            try? data.write(to: folder.appendingPathComponent(name), options: .atomic)
        }
    }

    private func read<T: Decodable>(_ type: T.Type, from name: String) -> T? {
        lock.withLock {
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)) else { return nil }
            return try? JSONDecoder().decode(type, from: data)
        }
    }

    private func remove(_ name: String) {
        lock.withLock { _ = try? FileManager.default.removeItem(at: folder.appendingPathComponent(name)) }
    }
}

public struct OfflinePolicy: Equatable, Sendable {
    public let online: Bool

    public init(online: Bool) {
        self.online = online
    }

    public func canOpenLive(_ kind: ItemKind) -> Bool { online || (kind != .page && kind != .motion) }
    public var canSaveToPhotos: Bool { online }
    public var canSend: Bool { online }
    public var canAttach: Bool { online }
    public var canAnswer: Bool { online }

    public func banner(savedAt: Date, now: Date = Date()) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return "Offline. Showing what was loaded \(formatter.localizedString(for: savedAt, relativeTo: now))."
    }
}
