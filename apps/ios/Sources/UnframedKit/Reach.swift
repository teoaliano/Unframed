import Foundation

public enum Reach: Equatable, Sendable {
    case online(Hello)
    case offline(machine: String)
    case tooOld(machine: String, fix: String)
    case unpaired(machine: String)

    public var message: String {
        switch self {
        case .online(let hello): return "Connected to \(hello.machine)."
        case .offline(let machine): return offlineLine(machine)
        case .tooOld(_, let fix): return fix
        case .unpaired(let machine): return "\(machine) no longer knows this device. Pair it again."
        }
    }
}

public func offlineLine(_ machine: String) -> String {
    "Can't reach \(machine). Check that Unframed is open on it (on Linux: that it's on) and that Tailscale is on here."
}

public func updateFix(kind: String) -> String {
    kind == "linux" ? "Update Unframed on your machine: run unframed update." : "Update the Unframed app on your Mac."
}

public func classify(_ error: Error, machine: String) -> Reach {
    switch error {
    case EngineError.tooOld(_, let kind): return .tooOld(machine: machine, fix: updateFix(kind: kind))
    case EngineError.unpaired: return .unpaired(machine: machine)
    default: return .offline(machine: machine)
    }
}

public struct Probe: Sendable {
    public let endpoint: Endpoint
    public let session: URLSession
    public let machine: String

    public init(endpoint: Endpoint, machine: String, session: URLSession = .shared) {
        self.endpoint = endpoint
        self.machine = machine
        self.session = session
    }

    public func check(timeout: TimeInterval = 4) async -> Reach {
        let client = EngineClient(endpoint: endpoint, session: session)
        do {
            let hello = try await client.hello(timeout: timeout)
            _ = try await client.health()
            await client.close()
            return .online(hello)
        } catch {
            await client.close()
            return classify(error, machine: machine)
        }
    }
}
