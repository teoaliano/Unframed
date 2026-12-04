import XCTest
@testable import UnframedKit

final class OfflineTests: XCTestCase {
    func testKeepsTheLastListsAndServesThemBack() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = OfflineStore(folder: folder)
        let answer = try example("items").decoded(as: ItemsAnswer.self)
        let at = Date(timeIntervalSince1970: 1_000)
        store.saveItems(answer, at: at)
        store.saveThumbnail(itemId: "shape:fox", data: Data([1, 2, 3]))
        store.lastProject = "board"
        let again = OfflineStore(folder: folder)
        XCTAssertEqual(again.items(project: "board")?.value, answer)
        XCTAssertEqual(again.items(project: "board")?.savedAt, at)
        XCTAssertEqual(again.thumbnail(itemId: "shape:fox"), Data([1, 2, 3]))
        XCTAssertEqual(again.lastProject, "board")
        XCTAssertNil(again.items(project: "other"))
        again.clear()
        XCTAssertNil(OfflineStore(folder: folder).items(project: "board"))
    }

    func testKeepsConversations() throws {
        let store = OfflineStore(folder: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let thread = Conversation(id: "chat-1", title: "Card", tags: [], runtimeMode: "full-access", interactionMode: "default", session: nil, messages: [], activities: [], proposedPlans: [])
        store.saveThread(project: "board", thread: thread)
        XCTAssertEqual(store.thread(project: "board", id: "chat-1")?.value, thread)
    }

    func testOfflineGreysOutLiveWorkAndSending() {
        let offline = OfflinePolicy(online: false)
        XCTAssertFalse(offline.canOpenLive(.page))
        XCTAssertFalse(offline.canOpenLive(.motion))
        XCTAssertTrue(offline.canOpenLive(.image))
        XCTAssertFalse(offline.canSaveToPhotos)
        XCTAssertFalse(offline.canSend)
        XCTAssertFalse(offline.canAttach)
        XCTAssertFalse(offline.canAnswer)
        XCTAssertTrue(OfflinePolicy(online: true).canSaveToPhotos)
        XCTAssertTrue(offline.banner(savedAt: Date(timeIntervalSinceNow: -120)).hasPrefix("Offline. Showing what was loaded"))
    }
}
