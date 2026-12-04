import XCTest
@testable import UnframedKit

final class PanelTests: XCTestCase {
    func testDecodesWhatTheCanvasSends() throws {
        guard case .parameters(let parameters) = CanvasToPanel(json: try example("canvas-parameters")) else { return XCTFail("not parameters") }
        XCTAssertEqual(parameters.shapeId, "shape:card")
        XCTAssertEqual(parameters.agent.chatId, "chat-card")
        XCTAssertEqual(parameters.entries.map(\.key), ["accent", "layout", "size"])
        guard case .generate(let tray) = CanvasToPanel(json: try example("canvas-generate")) else { return XCTFail("not generate") }
        XCTAssertEqual(tray.model?.id, "openai/gpt-image-2")
        XCTAssertEqual(tray.props.first?.values, ["1024x1024", "1536x1024"])
        XCTAssertTrue(tray.canGenerate)
        XCTAssertEqual(CanvasToPanel(json: try example("canvas-close")), .close(.generate))
        XCTAssertNil(CanvasToPanel(json: .object(["type": .string("parameters")])))
    }

    func testEncodesEditsAndActionsAsTheCanvasExpects() throws {
        let pairs: [(PanelToCanvas, String)] = [
            (.dialsSet(shapeId: "shape:card", values: ["size": .number(30)]), "panel-dials-set"),
            (.dialsReset(shapeId: "shape:card"), "panel-dials-reset"),
            (.agentSend(shapeId: "shape:card", by: "add", text: "the title size"), "panel-agent-send"),
            (.agentOpenChat(chatId: "chat-card"), "panel-agent-open-chat"),
            (.generateMedium("video"), "panel-generate-medium"),
            (.generateInstruction("make it blue"), "panel-generate-instruction"),
            (.generateModel("openai/gpt-image-2"), "panel-generate-model"),
            (.generateProp(key: "size", value: "1536x1024"), "panel-generate-prop"),
            (.generatePress, "panel-generate-press"),
            (.closed(.parameters), "panel-closed"),
        ]
        for (message, name) in pairs { XCTAssertEqual(message.json, try example(name), name) }
        XCTAssertTrue(PanelToCanvas.generatePress.script.hasPrefix("window.unframedPanel && window.unframedPanel.receive("))
    }

    func testTheMarkerCarriesTheBridgeVersion() {
        XCTAssertEqual(markerScript(), "window.unframedNative = {\"app\":\"unframed-native\",\"bridge\":1};")
    }

    func testSavedDialsWinOverWhatAFreshPageAnnounces() throws {
        let announce: ([String: JSONValue]) -> JSONValue = { values in
            .object(["type": .string("dials"), "announcement": .object([
                "type": .string("unframed:dials"),
                "schema": .object([
                    "hue": .object(["kind": .string("range"), "value": .number(10), "min": .number(0), "max": .number(360)]),
                    "label": .object(["kind": .string("text"), "value": .string("Hi")]),
                ]),
                "values": .object(values),
            ])])
        }
        var session = DialsSession(project: "board", shapeId: "shape:card", saved: ["hue": .number(200)])
        XCTAssertTrue(session.hear(announce(["hue": .number(10), "label": .string("Hi")])))
        XCTAssertEqual(session.values, ["hue": .number(200), "label": .string("Hi")])
        XCTAssertEqual(session.toPage, ["hue": .number(200), "label": .string("Hi")])
        XCTAssertTrue(session.hear(announce(["hue": .number(200), "label": .string("Hi")])))
        XCTAssertNil(session.toPage)
        var fresh = DialsSession(project: "board", shapeId: "shape:card", saved: nil)
        XCTAssertTrue(fresh.hear(announce(["hue": .number(10), "label": .string("Hi")])))
        XCTAssertNil(fresh.toPage)
    }

    func testDialsFromTheHostPageAndTheirDefaults() throws {
        var session = DialsSession(project: "board", shapeId: "shape:card", saved: nil)
        guard case .parameters(let parameters) = CanvasToPanel(json: try example("canvas-parameters")) else { return XCTFail() }
        XCTAssertTrue(session.hear(.object(["type": .string("dials"), "announcement": .object(["type": .string("unframed:dials"), "name": .string("Look"), "schema": parameters.schema!, "values": .object(parameters.values)])])))
        XCTAssertTrue(session.changed)
        XCTAssertEqual(session.reset(), ["size": .number(12), "accent": .string("#a78bfa"), "layout": .object(["dense": .bool(false), "style": .string("soft")])])
        XCTAssertFalse(session.hear(.object(["type": .string("loaded")])))
        XCTAssertEqual(DialsSession.hostScript(["size": .number(3)]), "window.unframedHost.setDials({\"size\":3})")
    }
}
