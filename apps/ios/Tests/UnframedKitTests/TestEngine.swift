import Foundation
import XCTest
@testable import UnframedKit

final class TestEngine: @unchecked Sendable {
    let apiPort: Int
    let appPort: Int
    let previewPort: Int
    let dataDir: URL
    private let process: Process
    private let input: Pipe

    static var packageDir: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    init() throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", "scripts/testEngine.ts"]
        process.currentDirectoryURL = TestEngine.packageDir
        let output = Pipe()
        let input = Pipe()
        process.standardOutput = output
        process.standardInput = input
        process.standardError = FileHandle.nullDevice
        try process.run()
        var line = Data()
        while true {
            let byte = output.fileHandleForReading.readData(ofLength: 1)
            if byte.isEmpty { throw NSError(domain: "TestEngine", code: 1, userInfo: [NSLocalizedDescriptionKey: "the test engine did not start"]) }
            if byte == Data("\n".utf8) { break }
            line.append(byte)
        }
        let info = try JSONDecoder().decode(Info.self, from: line)
        apiPort = info.apiPort
        appPort = info.appPort
        previewPort = info.previewPort
        dataDir = URL(fileURLWithPath: info.dataDir)
        self.process = process
        self.input = input
    }

    private struct Info: Decodable {
        let apiPort: Int
        let appPort: Int
        let previewPort: Int
        let dataDir: String
    }

    var machine: String { "localhost" }

    func endpoint(key: String?) -> Endpoint {
        Endpoint(base: URL(string: "http://localhost:\(appPort)")!, key: key)
    }

    var pairing: Pairing {
        let port = appPort
        return Pairing(store: MemoryStore()) { _, key in Endpoint(base: URL(string: "http://localhost:\(port)")!, key: key) }
    }

    func mac() -> RpcConnection {
        RpcConnection(endpoint: Endpoint(base: URL(string: "http://127.0.0.1:\(apiPort)")!, key: nil))
    }

    func pairCode() async throws -> String {
        let rpc = mac()
        defer { Task { await rpc.close() } }
        return try await rpc.call("native.pairStart")["code"]?.string ?? ""
    }

    func pairedClient(kind: DeviceKind = .iphone) async throws -> (EngineClient, Pairing, PairedMachine) {
        let pairing = self.pairing
        let paired = try await pairing.pair(PairText(machine: machine, code: try await pairCode()), name: "Test phone", kind: kind)
        return (EngineClient(endpoint: pairing.endpoint(for: paired)), pairing, paired)
    }

    func createProject(_ name: String) async throws {
        let rpc = mac()
        defer { Task { await rpc.close() } }
        _ = try await rpc.call("projects.create", .object(["name": .string(name)]))
    }

    func seed(_ project: String, _ records: [JSONValue]) async throws {
        let rpc = mac()
        defer { Task { await rpc.close() } }
        _ = try await rpc.call("testCanvas.apply", .object([
            "project": .string(project),
            "change": .object(["put": .array(records), "remove": .array([])]),
            "origin": .object(["kind": .string("server"), "id": .string("swift-test")]),
        ]))
    }

    func writeFile(_ project: String, _ name: String, _ data: Data) throws {
        let folder = dataDir.appendingPathComponent("output").appendingPathComponent(project)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: folder.appendingPathComponent(name))
    }

    func stop() {
        try? input.fileHandleForWriting.close()
        process.waitUntilExit()
    }
}

enum Records {
    static func base(_ id: String, _ type: String) -> [String: JSONValue] {
        ["id": .string("shape:\(id)"), "typeName": .string("shape"), "type": .string(type), "x": .number(0), "y": .number(0), "rotation": .number(0), "index": .string("a5"), "parentId": .string("page:page"), "isLocked": .bool(false), "opacity": .number(1)]
    }

    static func image(_ id: String, file: String) -> [JSONValue] {
        var shape = base(id, "image")
        shape["props"] = .object(["w": .number(240), "h": .number(140), "playing": .bool(true), "url": .string(""), "assetId": .string("asset:\(id)"), "crop": .null, "flipX": .bool(false), "flipY": .bool(false), "altText": .string("")])
        shape["meta"] = .object(["ref": .string("1")])
        let asset: JSONValue = .object(["id": .string("asset:\(id)"), "typeName": .string("asset"), "type": .string("image"), "props": .object(["w": .number(1024), "h": .number(1024), "name": .string(file), "isAnimated": .bool(false), "mimeType": .string("image/png"), "src": .string("project-file:\(file)")]), "meta": .object([:])])
        return [asset, .object(shape)]
    }

    static func page(_ id: String, file: String, title: String, dials: [String: JSONValue]? = nil) -> JSONValue {
        var shape = base(id, "page")
        var props: [String: JSONValue] = ["w": .number(480), "h": .number(320), "file": .string(file), "title": .string(title), "fileName": .string(file)]
        if let dials { props["dials"] = .object(dials) }
        shape["props"] = .object(props)
        shape["meta"] = .object(["ref": .string("2")])
        return .object(shape)
    }
}

final class Reader<T: Sendable>: @unchecked Sendable {
    private var buffer: [Result<T?, Error>] = []
    private let lock = NSLock()
    private var task: Task<Void, Never>?

    init(_ stream: AsyncThrowingStream<T, Error>) {
        task = Task { [weak self] in
            do {
                for try await value in stream { self?.push(.success(value)) }
                self?.push(.success(nil))
            } catch {
                self?.push(.failure(error))
            }
        }
    }

    deinit {
        task?.cancel()
    }

    private func push(_ item: Result<T?, Error>) {
        lock.withLock { buffer.append(item) }
    }

    private func pop() -> Result<T?, Error>? {
        lock.withLock { buffer.isEmpty ? nil : buffer.removeFirst() }
    }

    func next(timeout: TimeInterval = 20) async throws -> T {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let item = pop() {
                switch item {
                case .success(let value?): return value
                case .success(nil): throw NSError(domain: "TestEngine", code: 3, userInfo: [NSLocalizedDescriptionKey: "the stream ended"])
                case .failure(let error): throw error
                }
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw NSError(domain: "TestEngine", code: 2, userInfo: [NSLocalizedDescriptionKey: "timed out"])
    }

    func cancel() {
        task?.cancel()
    }
}

func example(_ name: String) throws -> JSONValue {
    let url = Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Examples")!
    return try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
}
