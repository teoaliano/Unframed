import XCTest
@testable import UnframedKit

final class ReachTests: XCTestCase {
    func testAClosedPortIsOfflineAndNamesTheMachine() async {
        let reach = await Probe(endpoint: Endpoint(base: URL(string: "http://localhost:9")!, key: nil), machine: "studio").check(timeout: 2)
        XCTAssertEqual(reach, .offline(machine: "studio"))
        XCTAssertEqual(reach.message, "Can't reach studio. Check that Unframed is open on it (on Linux: that it's on) and that Tailscale is on here.")
    }

    func testARunningEngineIsOnline() async throws {
        let engine = try TestEngine()
        defer { engine.stop() }
        let (client, pairing, paired) = try await engine.pairedClient()
        await client.close()
        let reach = await Probe(endpoint: pairing.endpoint(for: paired), machine: paired.machine).check()
        guard case .online(let hello) = reach else { return XCTFail("not online: \(reach)") }
        XCTAssertEqual(hello.machine, "localhost")
    }

    func testAnUnknownKeyIsUnpaired() async throws {
        let engine = try TestEngine()
        defer { engine.stop() }
        let reach = await Probe(endpoint: engine.endpoint(key: String(repeating: "a", count: 64)), machine: "localhost").check()
        XCTAssertEqual(reach, .unpaired(machine: "localhost"))
    }
}
