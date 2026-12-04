import Foundation

public final class EngineClient: Sendable {
    public let endpoint: Endpoint
    public let session: URLSession
    public let rpc: RpcConnection

    public init(endpoint: Endpoint, session: URLSession = .shared) {
        self.endpoint = endpoint
        self.session = session
        self.rpc = RpcConnection(endpoint: endpoint, session: session)
    }

    public func hello(timeout: TimeInterval = 5) async throws -> Hello {
        var request = endpoint.request("/api/native/hello")
        request.setValue(nil, forHTTPHeaderField: nativeKeyHeader)
        request.timeoutInterval = timeout
        let hello: Hello = try await fetch(request)
        if hello.apiLevel < minimumApiLevel { throw EngineError.tooOld(apiLevel: hello.apiLevel, kind: hello.kind) }
        return hello
    }

    public func pair(code: String, name: String, kind: DeviceKind) async throws -> PairAnswer {
        var request = endpoint.request("/api/native/pair", method: "POST")
        request.setValue(nil, forHTTPHeaderField: nativeKeyHeader)
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "name": name, "kind": kind.rawValue])
        return try await fetch(request)
    }

    public func health() async throws -> Health {
        let health = try await rpc.call("server.health").decoded(as: Health.self)
        if health.apiLevel < minimumApiLevel { throw EngineError.tooOld(apiLevel: health.apiLevel, kind: health.kind) }
        return health
    }

    public func projects() async throws -> [String] {
        try await rpc.call("projects.list")["projects"]?.decoded(as: [String].self) ?? []
    }

    public func items(project: String) -> AsyncThrowingStream<ItemsAnswer, Error> {
        decodedStream(rpc: rpc, tag: "native.items", payload: .object(["project": .string(project)]), as: ItemsAnswer.self)
    }

    public func setDials(project: String, shapeId: String, values: [String: JSONValue]) async throws {
        _ = try await rpc.call("native.setDials", .object(["project": .string(project), "shapeId": .string(shapeId), "values": .object(values)]))
    }

    public func applyDialsText(project: String, shapeId: String, name: String) async throws -> String {
        let answer = try await rpc.call("native.applyDialsText", .object(["project": .string(project), "shapeId": .string(shapeId), "name": .string(name)]))
        guard let text = answer["text"]?.string else { throw EngineError.badAnswer("no text") }
        return text
    }

    public func recipe(project: String, shapeId: String) async throws -> Recipe {
        try await rpc.call("recipe.read", .object(["project": .string(project), "shapeId": .string(shapeId)])).decoded(as: Recipe.self)
    }

    public func providers(refresh: Bool = false) async throws -> ProviderStatuses {
        try await rpc.call("providers.getStatuses", .object(["refresh": .bool(refresh)])).decoded(as: ProviderStatuses.self)
    }

    public func agentDefaults() async throws -> [String: AgentDefault] {
        let values = try await rpc.call("preferences.get", .object(["keys": .array([.string(agentDefaultsKey)])]))["values"]
        guard case .object(let byProvider)? = values?[agentDefaultsKey] else { return [:] }
        return byProvider.compactMapValues { try? $0.decoded(as: AgentDefault.self) }
    }

    public func devices() async throws -> [NativeDevice] {
        try await rpc.call("native.devices")["devices"]?.decoded(as: [NativeDevice].self) ?? []
    }

    public func revoke(deviceId: String) async throws {
        _ = try await rpc.call("native.revoke", .object(["id": .string(deviceId)]))
    }

    @discardableResult
    public func dispatch(_ command: ChatCommand, project: String) async throws -> Int {
        let answer = try await rpc.call("orchestration.dispatchCommand", command.json(projectId: project))
        return Int(answer["sequence"]?.number ?? 0)
    }

    public func shell(project: String, after: Int? = nil) -> AsyncThrowingStream<JSONValue, Error> {
        var payload: [String: JSONValue] = ["projectId": .string(project)]
        if let after { payload["afterSequence"] = .number(Double(after)) }
        return rpcStream("orchestration.subscribeShell", .object(payload))
    }

    public func thread(project: String, threadId: String, after: Int? = nil) -> AsyncThrowingStream<JSONValue, Error> {
        var payload: [String: JSONValue] = ["projectId": .string(project), "threadId": .string(threadId)]
        if let after { payload["afterSequence"] = .number(Double(after)) }
        return rpcStream("orchestration.subscribeThread", .object(payload))
    }

    public func upload(name: String, mimeType: String, data: Data) async throws -> AttachmentRef {
        let answer = try await rpc.call("attachments.createUploadUrl", .object(["name": .string(name), "mimeType": .string(mimeType), "sizeBytes": .number(Double(data.count))]))
        guard let path = answer["relativeUrl"]?.string else { throw EngineError.badAnswer("no upload URL") }
        var request = endpoint.request(path, method: "POST")
        request.setValue(mimeType, forHTTPHeaderField: "content-type")
        request.httpBody = data
        let stored: JSONValue = try await fetch(request)
        guard let attachment = stored["attachment"], let id = attachment["id"]?.string else { throw EngineError.badAnswer("no attachment") }
        return AttachmentRef(id: id, name: attachment["name"]?.string ?? name, type: attachment["type"]?.string, kind: attachment["kind"]?.string, size: attachment["size"]?.number.map(Int.init))
    }

    public func thumbnail(at path: String, fallback: String?) async throws -> Data {
        do {
            return try await data(at: path, session: Self.thumbnails)
        } catch EngineError.http(status: 404, _) where fallback != nil {
            return try await data(at: fallback!, session: Self.thumbnails)
        }
    }

    private static let thumbnails: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.httpMaximumConnectionsPerHost = 3
        configuration.timeoutIntervalForRequest = 30
        return URLSession(configuration: configuration)
    }()

    private func data(at path: String, session: URLSession) async throws -> Data {
        let (data, response) = try await session.data(for: endpoint.request(path))
        try check(response, data)
        return data
    }

    public func data(at path: String) async throws -> Data {
        let (data, response) = try await session.data(for: endpoint.request(path))
        try check(response, data)
        return data
    }

    public func close() async {
        await rpc.close()
    }

    private func rpcStream(_ tag: String, _ payload: JSONValue) -> AsyncThrowingStream<JSONValue, Error> {
        let rpc = rpc
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await value in await rpc.stream(tag, payload) { continuation.yield(value) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func fetch<T: Decodable>(_ request: URLRequest) async throws -> T {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw EngineError.unreachable
        }
        try check(response, data)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw EngineError.badAnswer(String(decoding: data, as: UTF8.self))
        }
    }

    private func check(_ response: URLResponse, _ data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw EngineError.badAnswer("no HTTP response") }
        if http.statusCode == 200 { return }
        let message = (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? ""
        if http.statusCode == 401 { throw EngineError.unpaired }
        throw EngineError.http(status: http.statusCode, message: message)
    }
}

func decodedStream<T: Decodable & Sendable>(rpc: RpcConnection, tag: String, payload: JSONValue, as type: T.Type) -> AsyncThrowingStream<T, Error> {
    AsyncThrowingStream { continuation in
        let task = Task {
            do {
                for try await value in await rpc.stream(tag, payload) { continuation.yield(try value.decoded(as: type)) }
                continuation.finish()
            } catch {
                continuation.finish(throwing: error)
            }
        }
        continuation.onTermination = { _ in task.cancel() }
    }
}
