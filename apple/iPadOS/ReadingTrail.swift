import SwiftUI
import PDFKit

// A trail belongs to a single open revision. Never retain PDF pages or selections.
struct ReadingTrail<Position: Equatable> {
    private var previous: [Position] = []
    private var next: [Position] = []
    var canGoBack: Bool { !previous.isEmpty }
    var canGoForward: Bool { !next.isEmpty }

    mutating func leave(_ position: Position) {
        if previous.last != position {
            previous.append(position)
            if previous.count > 64 { previous.removeFirst() }
        }
        next.removeAll(keepingCapacity: true)
    }

    mutating func travel(from current: Position, forward: Bool) -> Position? {
        if forward {
            guard let target = next.popLast() else { return nil }
            previous.append(current)
            return target
        }
        guard let target = previous.popLast() else { return nil }
        next.append(current)
        return target
    }
}

struct ReadingActions<Position: Equatable>: View {
    let trail: ReadingTrail<Position>
    let move: (Bool) -> Void
    var body: some View {
        Button { move(false) } label: { Label("reader.back", systemImage: "arrow.backward") }
            .keyboardShortcut(.leftArrow, modifiers: .option).disabled(!trail.canGoBack)
        Button { move(true) } label: { Label("reader.forward", systemImage: "arrow.forward") }
            .keyboardShortcut(.rightArrow, modifiers: .option).disabled(!trail.canGoForward)
    }
}

struct PDFHeading: Identifiable {
    let id: Int
    let title: String
    let depth: Int
    let page: Int
    let destination: PDFDestination

    // Malformed or pathological outlines fall back to the physical page list.
    @MainActor static func read(_ document: PDFDocument) -> [Self] {
        var entries = [Self]()
        var remaining = 4096
        @MainActor func visit(_ root: PDFOutline, depth: Int) -> Bool {
            let count = root.numberOfChildren
            guard count >= 0, count <= remaining, depth < 32 || count == 0 else { return false }
            remaining -= count
            for i in 0..<count {
                guard let child = root.child(at: i) else { continue }
                let destination = child.destination ?? (child.action as? PDFActionGoTo)?.destination
                if let destination, let target = destination.page, target.document === document,
                   let title = child.label, !title.isEmpty {
                    let index = document.index(for: target)
                    if (0..<document.pageCount).contains(index) {
                        entries.append(Self(id: entries.count, title: title, depth: depth,
                                            page: index, destination: destination))
                    }
                }
                if !visit(child, depth: depth + 1) { return false }
            }
            return true
        }
        guard let root = document.outlineRoot, visit(root, depth: 0) else { return [] }
        return entries
    }
}

struct ReadingOutline: View {
    let headings: [PDFHeading]
    let count: Int
    let page: Int
    let jump: (Int, PDFDestination?) -> Void
    @State private var query = ""

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var rows: [PDFHeading] {
        term.isEmpty ? headings : headings.filter { $0.title.localizedStandardContains(term) }
    }

    var body: some View {
        List {
            if let number = Int(term), number > 0, number <= count {
                pageRow(number - 1)
            }
            if headings.isEmpty && term.isEmpty {
                ForEach(0..<count, id: \.self) { pageRow($0) }
            } else {
                ForEach(rows) { heading in
                    Button { jump(heading.page, heading.destination) } label: {
                        HStack {
                            Text(heading.title).multilineTextAlignment(.leading)
                                .padding(.leading, CGFloat(min(heading.depth, 5)) * 10)
                            Spacer()
                            Text("\(heading.page + 1)").monospacedDigit()
                                .foregroundStyle(heading.page == page ? Color.accentColor : .secondary)
                        }
                    }.foregroundStyle(.primary)
                }
            }
        }
        .searchable(text: $query, prompt: "reader.search")
        .overlay {
            if !term.isEmpty && rows.isEmpty && !(1...count).contains(Int(term) ?? 0) {
                ContentUnavailableView.search(text: term)
            }
        }
    }

    private func pageRow(_ index: Int) -> some View {
        Button { jump(index, nil) } label: {
            HStack {
                Text("\(index + 1) / \(count)").monospacedDigit()
                Spacer()
                if page == index { Image(systemName: "checkmark") }
            }
        }.foregroundStyle(.primary)
    }
}
