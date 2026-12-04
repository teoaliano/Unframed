#if os(iOS)
import Foundation
import Network
import Observation
import UIKit
import UnframedKit

@MainActor
@Observable
public final class AppModel {
    public let pairing: Pairing
    public let offline: OfflineStore
    public private(set) var machine: PairedMachine?
    public private(set) var reach: Reach?
    public private(set) var client: EngineClient?
    public private(set) var projects: [String] = []
    public var project: String? {
        didSet {
            offline.lastProject = project
            followProject()
        }
    }
    public private(set) var model = ProjectModel(project: "")
    public private(set) var chats = ChatList()
    public private(set) var savedAt: Date?
    public private(set) var statuses: ProviderStatuses?
    public private(set) var agentDefaults: [String: AgentDefault] = [:]

    private var itemsTask: Task<Void, Never>?
    private var following: String?
    private var shellTask: Task<Void, Never>?
    private let monitor = NWPathMonitor()

    public init(pairing: Pairing = Pairing(store: KeychainStore()), offline: OfflineStore = OfflineStore(folder: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("unframed"))) {
        self.pairing = pairing
        self.offline = offline
        machine = pairing.current
        project = offline.lastProject
        monitor.pathUpdateHandler = { [weak self] _ in Task { @MainActor in await self?.connect() } }
        monitor.start(queue: .main)
    }

    public var online: Bool {
        if case .online = reach { return true }
        return false
    }

    public var policy: OfflinePolicy { OfflinePolicy(online: online) }

    public var deviceKind: DeviceKind { UIDevice.current.userInterfaceIdiom == .pad ? .ipad : .iphone }

    public func pair(_ text: PairText) async throws {
        machine = try await pairing.pair(text, name: UIDevice.current.name, kind: deviceKind)
        await connect()
    }

    public func unpair() async {
        itemsTask?.cancel()
        shellTask?.cancel()
        await client?.close()
        client = nil
        pairing.unpair()
        offline.clear()
        machine = nil
        reach = nil
        project = nil
    }

    public func connect() async {
        guard let machine else { return }
        let endpoint = pairing.endpoint(for: machine)
        let next = await Probe(endpoint: endpoint, machine: machine.machine).check()
        let open: Bool
        if let client { open = await client.rpc.isOpen } else { open = false }
        if case .offline = next, open, online, following == project { return }
        reach = next
        guard case .online = next else {
            loadSaved()
            return
        }
        if !open {
            await client?.close()
            client = EngineClient(endpoint: endpoint)
            following = nil
        }
        projects = (try? await client?.projects()) ?? projects
        statuses = try? await client?.providers()
        agentDefaults = (try? await client?.agentDefaults()) ?? agentDefaults
        if project == nil || !projects.contains(project!) { project = projects.first }
        if following != project { followProject() }
    }

    public var endpoint: Endpoint? { machine.map { pairing.endpoint(for: $0) } }

    private func loadSaved() {
        guard let project else { return }
        if let saved = offline.items(project: project) {
            model = ProjectModel(project: project, items: saved.value.items)
            savedAt = saved.savedAt
        }
        if let saved = offline.chats(project: project) { chats = ChatList(chats: saved.value) }
    }

    private func followProject() {
        itemsTask?.cancel()
        shellTask?.cancel()
        following = nil
        guard let project else { return }
        model = ProjectModel(project: project, items: offline.items(project: project)?.value.items ?? [])
        guard let client, online else {
            loadSaved()
            return
        }
        following = project
        itemsTask = Task { [weak self] in
            do {
                for try await answer in client.items(project: project) {
                    guard let self else { return }
                    self.model.apply(answer)
                    self.offline.saveItems(answer)
                    self.savedAt = Date()
                }
            } catch {
                await self?.dropped(error)
            }
        }
        shellTask = Task { [weak self] in
            var list = ChatList()
            do {
                for try await item in client.shell(project: project) {
                    guard let self else { return }
                    list.apply(item)
                    self.chats = list
                    self.offline.saveChats(project: project, chats: list.chats)
                }
            } catch {
                await self?.dropped(error)
            }
        }
    }

    private func dropped(_ error: Error) async {
        guard !(error is CancellationError), let machine else { return }
        following = nil
        reach = classify(error, machine: machine.machine)
        if case .unpaired = reach { return }
        try? await Task.sleep(for: .seconds(2))
        await connect()
    }
}
#endif
