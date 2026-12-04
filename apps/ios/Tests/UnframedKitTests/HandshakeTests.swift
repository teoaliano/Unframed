import XCTest
@testable import UnframedKit

final class HandshakeTests: XCTestCase {
    var engine: TestEngine!

    override func setUp() async throws {
        engine = try TestEngine()
    }

    override func tearDown() async throws {
        engine.stop()
    }

    func testHelloAnswersTheApiLevelAndMachineBeforePairing() async throws {
        let hello = try await EngineClient(endpoint: engine.endpoint(key: nil)).hello()
        XCTAssertEqual(hello.apiLevel, 1)
        XCTAssertEqual(hello.machine, "localhost")
    }

    func testHealthAnswersTheHandshakeToAPairedDevice() async throws {
        let (client, _, _) = try await engine.pairedClient()
        let health = try await client.health()
        XCTAssertEqual(health.client, "device")
        XCTAssertEqual(health.apiLevel, 1)
        XCTAssertTrue(health.desktop)
        await client.close()
    }

    func testAnEngineWhoseLevelIsTooOldIsRefusedWithTheFix() {
        XCTAssertEqual(classify(EngineError.tooOld(apiLevel: 0, kind: "linux"), machine: "box"), .tooOld(machine: "box", fix: "Update Unframed on your machine: run unframed update."))
        XCTAssertEqual(classify(EngineError.tooOld(apiLevel: 0, kind: "mac"), machine: "box"), .tooOld(machine: "box", fix: "Update the Unframed app on your Mac."))
    }

    func testAMethodOutsideTheSubsetIsRefused() async throws {
        let (client, _, _) = try await engine.pairedClient()
        do {
            _ = try await client.rpc.call("settings.get")
            XCTFail("settings.get answered a device key")
        } catch EngineError.refused(let error) {
            XCTAssertEqual(error.code, "mac_only")
        }
        await client.close()
    }
}
