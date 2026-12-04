import XCTest
@testable import UnframedKit

final class PairingTests: XCTestCase {
    var engine: TestEngine!

    override func setUp() async throws {
        engine = try TestEngine()
    }

    override func tearDown() async throws {
        engine.stop()
    }

    func testReadsTheScannedCode() {
        XCTAssertEqual(PairText("UNFRAMED-PAIR Studio.ts.net 012345"), PairText(machine: "studio.ts.net", code: "012345"))
        XCTAssertNil(PairText("UNFRAMED-PAIR studio.ts.net 1234"))
        XCTAssertNil(PairText("https://example.com"))
    }

    func testPairingKeepsTheKeyAndTheMachine() async throws {
        let (client, pairing, paired) = try await engine.pairedClient(kind: .ipad)
        XCTAssertEqual(pairing.current, paired)
        XCTAssertEqual(pairing.endpoint(for: paired).key?.count, 64)
        let devices = try await client.devices()
        XCTAssertEqual(devices.map(\.kind), [.ipad])
        XCTAssertEqual(devices.first?.id, paired.deviceId)
        await client.close()
    }

    func testAWrongCodeSaysSoAndStoresNothing() async throws {
        let pairing = engine.pairing
        _ = try await engine.pairCode()
        do {
            _ = try await pairing.pair(PairText(machine: engine.machine, code: "999999"), name: "x", kind: .iphone)
            XCTFail("a wrong code paired")
        } catch EngineError.http(let status, let message) {
            XCTAssertEqual(status, 400)
            XCTAssertTrue(message.contains("not right") || message.contains("locked"))
        }
        XCTAssertNil(pairing.current)
    }

    func testUnpairForgetsTheMachineAndItsKey() async throws {
        let (client, pairing, paired) = try await engine.pairedClient()
        await client.close()
        pairing.unpair()
        XCTAssertNil(pairing.current)
        XCTAssertNil(pairing.endpoint(for: paired).key)
    }

    func testARemovedDeviceIsCutOffMidSession() async throws {
        let (client, _, paired) = try await engine.pairedClient()
        let stream = Reader(client.items(project: "board"))
        try await engine.createProject("board")
        _ = try await stream.next()
        let mac = engine.mac()
        _ = try await mac.call("native.revoke", .object(["id": .string(paired.deviceId)]))
        await mac.close()
        do {
            _ = try await stream.next()
            XCTFail("the stream kept going")
        } catch let error as EngineError {
            XCTAssertEqual(error, .unpaired)
        }
    }

    func testTheKeychainKeepsAndForgetsASecret() throws {
        let store = KeychainStore(service: "design.unframed.tests.\(UUID().uuidString)")
        do {
            try store.write("key:box", "secret")
        } catch let error as NSError where error.code == -34018 || error.code == -25308 {
            throw XCTSkip("no keychain for this test process")
        }
        XCTAssertEqual(store.read("key:box"), "secret")
        store.delete("key:box")
        XCTAssertNil(store.read("key:box"))
    }
}
