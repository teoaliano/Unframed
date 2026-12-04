import Foundation

public actor RpcConnection {
    private let endpoint: Endpoint
    private let session: URLSession
    private var task: URLSessionWebSocketTask?
    private var nextId = 0
    private var calls: [String: CheckedContinuation<JSONValue, Error>] = [:]
    private var streams: [String: AsyncThrowingStream<JSONValue, Error>.Continuation] = [:]
    private var closedWith: EngineError?
    private var receiver: Task<Void, Never>?

    public init(endpoint: Endpoint, session: URLSession = .shared) {
        self.endpoint = endpoint
        self.session = session
    }

    public var isOpen: Bool { task != nil && closedWith == nil }

    public func connect() async throws {
        if task != nil { return }
        var request = URLRequest(url: endpoint.socketURL)
        if let key = endpoint.key { request.setValue(key, forHTTPHeaderField: nativeKeyHeader) }
        request.timeoutInterval = 10
        let task = session.webSocketTask(with: request)
        self.task = task
        closedWith = nil
        task.resume()
        do {
            try await send(.ping)
        } catch {
            self.task = nil
            let refused = (task.response as? HTTPURLResponse)?.statusCode
            throw refused == 401 ? EngineError.unpaired : refused.map { EngineError.http(status: $0, message: "") } ?? EngineError.unreachable
        }
        receiver = Task { [weak self] in await self?.receiveLoop() }
    }

    public func call(_ tag: String, _ payload: JSONValue = .null) async throws -> JSONValue {
        try await connect()
        if let closedWith { throw closedWith }
        let id = takeId()
        return try await withCheckedThrowingContinuation { continuation in
            calls[id] = continuation
            Task { await self.sendOrFail(.request(id: id, tag: tag, payload: payload), id: id) }
        }
    }

    public func stream(_ tag: String, _ payload: JSONValue = .null) -> AsyncThrowingStream<JSONValue, Error> {
        let id = takeId()
        return AsyncThrowingStream { continuation in
            Task {
                do {
                    try await self.connect()
                    await self.openStream(id: id, tag: tag, payload: payload, continuation: continuation)
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { reason in
                if case .cancelled = reason { Task { await self.interrupt(id) } }
            }
        }
    }

    public func close() {
        fail(with: .closed(code: 1000))
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
    }

    private func takeId() -> String {
        nextId += 1
        return String(nextId)
    }

    private func openStream(id: String, tag: String, payload: JSONValue, continuation: AsyncThrowingStream<JSONValue, Error>.Continuation) async {
        if let closedWith {
            continuation.finish(throwing: closedWith)
            return
        }
        streams[id] = continuation
        await sendOrFail(.request(id: id, tag: tag, payload: payload), id: id)
    }

    private func interrupt(_ id: String) async {
        guard streams.removeValue(forKey: id) != nil else { return }
        try? await send(.interrupt(requestId: id))
    }

    private func sendOrFail(_ message: ClientMessage, id: String) async {
        do {
            try await send(message)
        } catch {
            calls.removeValue(forKey: id)?.resume(throwing: error)
            streams.removeValue(forKey: id)?.finish(throwing: error)
        }
    }

    private func send(_ message: ClientMessage) async throws {
        guard let task else { throw EngineError.closed(code: 1006) }
        let data = try JSONEncoder().encode(message.json)
        try await task.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private func receiveLoop() async {
        while let task {
            do {
                let frame = try await task.receive()
                let data: Data
                switch frame {
                case .string(let text): data = Data(text.utf8)
                case .data(let bytes): data = bytes
                @unknown default: continue
                }
                guard let json = try? JSONDecoder().decode(JSONValue.self, from: data) else { continue }
                for item in json.array ?? [json] {
                    if let message = ServerMessage(json: item) { await handle(message) }
                }
            } catch {
                let code = task.closeCode.rawValue
                let refused = (task.response as? HTTPURLResponse)?.statusCode == 401
                fail(with: code == 1008 || refused ? .unpaired : .closed(code: code == 0 ? 1006 : code))
                self.task = nil
                return
            }
        }
    }

    private func handle(_ message: ServerMessage) async {
        switch message {
        case .chunk(let requestId, let values):
            if let stream = streams[requestId] {
                for value in values { stream.yield(value) }
            }
            try? await send(.ack(requestId: requestId))
        case .exit(let requestId, let outcome):
            if let call = calls.removeValue(forKey: requestId) {
                switch outcome {
                case .success(let value): call.resume(returning: value)
                case .failure(let error): call.resume(throwing: EngineError.refused(error))
                case .defect(let text): call.resume(throwing: EngineError.badAnswer(text))
                }
            }
            if let stream = streams.removeValue(forKey: requestId) {
                switch outcome {
                case .success: stream.finish()
                case .failure(let error): stream.finish(throwing: EngineError.refused(error))
                case .defect(let text): stream.finish(throwing: EngineError.badAnswer(text))
                }
            }
        case .defect(let text):
            fail(with: .badAnswer(text))
        case .ping, .pong:
            break
        }
    }

    private func fail(with error: EngineError) {
        closedWith = error
        for (_, call) in calls { call.resume(throwing: error) }
        for (_, stream) in streams { stream.finish(throwing: error) }
        calls = [:]
        streams = [:]
    }
}
