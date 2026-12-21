import Foundation

public let nativeKeyHeader = "x-unframed-key"

public let minimumApiLevel = 1

public struct Endpoint: Sendable, Equatable {
    public let base: URL
    public let key: String?

    public init(base: URL, key: String?) {
        self.base = base
        self.key = key
    }

    public static func machine(_ name: String, key: String?) -> Endpoint {
        Endpoint(base: URL(string: "https://\(name)")!, key: key)
    }

    public var socketURL: URL {
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        components.scheme = base.scheme == "https" ? "wss" : "ws"
        components.path = "/ws"
        return components.url!
    }

    public func url(_ path: String) -> URL {
        if path.hasPrefix("https://") || path.hasPrefix("http://") { return URL(string: path)! }
        return URL(string: path, relativeTo: base)!.absoluteURL
    }

    public func request(_ path: String, method: String = "GET") -> URLRequest {
        var request = URLRequest(url: url(path))
        request.httpMethod = method
        if let key { request.setValue(key, forHTTPHeaderField: nativeKeyHeader) }
        return request
    }
}

public enum EngineError: Error, Equatable, Sendable {
    case closed(code: Int)
    case unpaired
    case tooOld(apiLevel: Int, kind: String)
    case refused(UnframedError)
    case http(status: Int, message: String)
    case unreachable
    case badAnswer(String)
}
