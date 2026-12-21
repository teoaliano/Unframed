import Foundation
import Security

public struct PairText: Equatable, Sendable {
    public let machine: String
    public let code: String

    public init?(_ text: String) {
        let parts = text.split(whereSeparator: \.isWhitespace).map(String.init)
        guard parts.count == 3, parts[0] == "UNFRAMED-PAIR", parts[2].count == 6, parts[2].allSatisfy(\.isNumber) else { return nil }
        machine = parts[1].lowercased()
        code = parts[2]
    }

    public init(machine: String, code: String) {
        self.machine = machine.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.code = code.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

public struct PairedMachine: Codable, Equatable, Sendable {
    public let machine: String
    public let deviceId: String
    public let kind: String
}

public protocol SecretStore: Sendable {
    func read(_ account: String) -> String?
    func write(_ account: String, _ value: String) throws
    func delete(_ account: String)
}

public struct KeychainStore: SecretStore {
    public let service: String

    public init(service: String = "design.unframed.app") {
        self.service = service
    }

    private func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    public func read(_ account: String) -> String? {
        var item: CFTypeRef?
        var search = query(account)
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func write(_ account: String, _ value: String) throws {
        delete(account)
        var item = query(account)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status != errSecSuccess { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    public func delete(_ account: String) {
        SecItemDelete(query(account) as CFDictionary)
    }
}

public final class MemoryStore: SecretStore, @unchecked Sendable {
    private var values: [String: String] = [:]
    private let lock = NSLock()

    public init() {}

    public func read(_ account: String) -> String? {
        lock.withLock { values[account] }
    }

    public func write(_ account: String, _ value: String) throws {
        lock.withLock { values[account] = value }
    }

    public func delete(_ account: String) {
        lock.withLock { values[account] = nil }
    }
}

public struct Pairing: Sendable {
    public static let machinesAccount = "machines"

    public let store: SecretStore
    public let endpointFor: @Sendable (String, String?) -> Endpoint

    public init(store: SecretStore, endpointFor: @escaping @Sendable (String, String?) -> Endpoint = { Endpoint.machine($0, key: $1) }) {
        self.store = store
        self.endpointFor = endpointFor
    }

    public var machines: [PairedMachine] {
        guard let text = store.read(Pairing.machinesAccount), let list = try? JSONDecoder().decode([PairedMachine].self, from: Data(text.utf8)) else { return [] }
        return list
    }

    public var current: PairedMachine? { machines.first }

    public func endpoint(for machine: PairedMachine) -> Endpoint {
        endpointFor(machine.machine, store.read(keyAccount(machine.machine)))
    }

    public func pair(_ text: PairText, name: String, kind: DeviceKind, session: URLSession = .shared) async throws -> PairedMachine {
        let client = EngineClient(endpoint: endpointFor(text.machine, nil), session: session)
        let hello = try await client.hello()
        let answer = try await client.pair(code: text.code, name: name, kind: kind)
        try store.write(keyAccount(text.machine), answer.key)
        let paired = PairedMachine(machine: text.machine, deviceId: answer.deviceId, kind: hello.kind)
        try save([paired])
        return paired
    }

    public func unpair() {
        for machine in machines { store.delete(keyAccount(machine.machine)) }
        store.delete(Pairing.machinesAccount)
    }

    private func save(_ list: [PairedMachine]) throws {
        try store.write(Pairing.machinesAccount, String(decoding: try JSONEncoder().encode(list), as: UTF8.self))
    }

    private func keyAccount(_ machine: String) -> String { "key:\(machine)" }
}
