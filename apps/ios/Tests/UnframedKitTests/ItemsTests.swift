import XCTest
@testable import UnframedKit

final class ItemsTests: XCTestCase {
    var engine: TestEngine!

    override func setUp() async throws {
        engine = try TestEngine()
    }

    override func tearDown() async throws {
        engine.stop()
    }

    func testFollowsTheProjectIntoItemsFiltersAndDays() async throws {
        let (client, _, _) = try await engine.pairedClient()
        try await engine.createProject("board")
        let projects = try await client.projects()
        XCTAssertTrue(projects.contains("board"))
        try engine.writeFile("board", "fox.png", Data([0x89, 0x50, 0x4e, 0x47]))
        var model = ProjectModel(project: "board")
        let stream = Reader(client.items(project: "board"))
        model.apply(try await stream.next())
        XCTAssertEqual(model.items, [])

        try await engine.seed("board", Records.image("fox", file: "fox.png"))
        model.apply(try await stream.next())
        try await engine.seed("board", [Records.page("card", file: "card.html", title: "Card", dials: ["hue": .number(10)])])
        model.apply(try await stream.next())

        XCTAssertEqual(model.items.map(\.id), ["shape:card", "shape:fox"])
        XCTAssertEqual(model.groups(.all).map(\.title), ["Today"])
        XCTAssertEqual(model.groups(.images).first?.items.map(\.id), ["shape:fox"])
        XCTAssertEqual(model.groups(.pages).first?.items.first?.dials, ["hue": .number(10)])
        XCTAssertTrue(model.groups(.videos).isEmpty)

        let image = try XCTUnwrap(model.item("shape:fox")?.url)
        XCTAssertTrue(image.contains("?t="))
        let bytes = try await EngineClient(endpoint: engine.endpoint(key: nil)).data(at: image)
        XCTAssertEqual(bytes, Data([0x89, 0x50, 0x4e, 0x47]))
        await client.close()
    }

    func testSavesDialsSoTheItemListSeesThem() async throws {
        let (client, _, _) = try await engine.pairedClient()
        try await engine.createProject("board")
        try await engine.seed("board", [Records.page("card", file: "card.html", title: "Card")])
        let stream = Reader(client.items(project: "board"))
        let before = try await stream.next()
        XCTAssertNil(before.items.first?.dials)
        var session = DialsSession(project: "board", shapeId: "shape:card", saved: nil)
        XCTAssertTrue(session.hear(.object(["type": .string("dials"), "announcement": .object([
            "type": .string("unframed:dials"),
            "name": .string("Look"),
            "schema": .object(["hue": .object(["kind": .string("range"), "value": .number(10), "min": .number(0), "max": .number(360)])]),
            "values": .object(["hue": .number(10)]),
        ])])))
        let values = session.set("hue", .number(200))
        try await client.setDials(project: "board", shapeId: "shape:card", values: values)
        let after = try await stream.next()
        XCTAssertEqual(after.items.first?.dials, ["hue": .number(200)])
        XCTAssertEqual(session.reset(), ["hue": .number(10)])
        await client.close()
    }

    func testMadeWithIsRefusedForAShapeWithNoRecipe() async throws {
        let (client, _, _) = try await engine.pairedClient()
        try await engine.createProject("board")
        try engine.writeFile("board", "fox.png", Data([1]))
        try await engine.seed("board", Records.image("fox", file: "fox.png"))
        do {
            _ = try await client.recipe(project: "board", shapeId: "shape:fox")
            XCTFail("a recipe came back")
        } catch EngineError.refused(let error) {
            XCTAssertFalse(error.message.isEmpty)
        }
        await client.close()
    }
}

final class ModelTests: XCTestCase {
    func testDecodesTheSharedItemsExample() throws {
        let answer = try example("items").decoded(as: ItemsAnswer.self)
        XCTAssertEqual(answer.items.map(\.kind), [.page, .image, .text])
        XCTAssertEqual(answer.items.map(\.picture), ["/api/file/board/card.html?t=tok&snapshot=480x320&mode=none&kit=none&v=1", "/api/file/board/fox.png?t=tok", nil])
        let model = { var model = ProjectModel(project: "board"); model.apply(answer); return model }()
        let now = parseDate("2026-12-04T12:00:00.000Z")!
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        XCTAssertEqual(model.groups(.all, now: now, calendar: calendar).map(\.title), ["Today", "Yesterday", "Earlier"])
        XCTAssertEqual(model.groups(.text, now: now, calendar: calendar).first?.items.first?.text, "A haiku\nabout foxes")
    }

    func testKeysThumbnailsByWhatTheyShowNotByTheirSignedLink() throws {
        let answer = try example("items").decoded(as: ItemsAnswer.self)
        XCTAssertEqual(answer.items.map(\.pictureKey), ["/api/file/board/card.html?snapshot=480x320&mode=none&kit=none&v=1", "/api/file/board/fox.png", nil])
        XCTAssertEqual(answer.items.map(\.thumbnailPath), ["/api/file/board/card.html?t=tok&snapshot=480x320&mode=none&kit=none&v=1", "/api/file/board/fox.png?t=tok&preview=512", nil])
        XCTAssertEqual(unsignedPath("/api/file/b/x.png?t=a&v=2"), "/api/file/b/x.png?v=2")
        XCTAssertEqual(unsignedPath("/api/file/b/x.png?v=2&t=a"), "/api/file/b/x.png?v=2")
    }

    func testReadsMadeWithFromARecipe() throws {
        let recipe = try JSONValue.object([
            "medium": .string("image"), "model": .string("openai/gpt-image-2"), "params": .object([:]),
            "selectionPrompt": .string("A lone red fox"), "instruction": .string("in snow"), "references": .array([]), "sources": .array([.string("shape:a")]),
        ]).decoded(as: Recipe.self)
        XCTAssertEqual(recipe.prompt, "A lone red fox\n\nin snow")
        XCTAssertEqual(recipe.sources, ["shape:a"])
    }
}
