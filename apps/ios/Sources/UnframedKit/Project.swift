import Foundation

public enum ItemFilter: String, CaseIterable, Sendable {
    case all = "All"
    case images = "Images"
    case videos = "Videos"
    case text = "Text"
    case pages = "Pages"
    case motions = "Motions"

    public func allows(_ kind: ItemKind) -> Bool {
        switch self {
        case .all: return true
        case .images: return kind == .image
        case .videos: return kind == .video
        case .text: return kind == .text
        case .pages: return kind == .page
        case .motions: return kind == .motion
        }
    }
}

public struct DayGroup: Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let items: [Item]
}

public struct ProjectModel: Equatable, Sendable {
    public let project: String
    public private(set) var items: [Item]

    public init(project: String, items: [Item] = []) {
        self.project = project
        self.items = items
    }

    public mutating func apply(_ answer: ItemsAnswer) {
        guard answer.project == project else { return }
        items = answer.items
    }

    public func item(_ id: String) -> Item? { items.first { $0.id == id } }

    public func groups(_ filter: ItemFilter, now: Date = Date(), calendar: Calendar = .current) -> [DayGroup] {
        var order: [String] = []
        var byDay: [String: (title: String, items: [Item])] = [:]
        for item in items where filter.allows(item.kind) {
            let (key, title) = ProjectModel.day(of: item.created, now: now, calendar: calendar)
            if byDay[key] == nil {
                order.append(key)
                byDay[key] = (title, [])
            }
            byDay[key]!.items.append(item)
        }
        return order.map { DayGroup(id: $0, title: byDay[$0]!.title, items: byDay[$0]!.items) }
    }

    static func day(of date: Date?, now: Date, calendar: Calendar) -> (String, String) {
        guard let date else { return ("unknown", "Earlier") }
        let start = calendar.startOfDay(for: date)
        let key = ISO8601DateFormatter().string(from: start)
        if calendar.isDate(date, inSameDayAs: now) { return (key, "Today") }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return (key, "Yesterday") }
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.dateFormat = calendar.isDate(date, equalTo: now, toGranularity: .year) ? "EEEE d MMMM" : "d MMMM yyyy"
        return (key, formatter.string(from: date))
    }
}
