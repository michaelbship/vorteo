import AppKit
import SwiftUI

struct AuditReceipt: Decodable {
    struct Event: Decodable {
        let action, decision: String
        let hostId, jobId, commandSummary, path, reason: String?
        let exitCode: Int?
        let metadata: [String: String]?
    }
    struct Record: Decodable {
        let seq: UInt64
        let ts: Int64
        let event: Event
        var date: Date { Date(timeIntervalSince1970: Double(ts) / 1_000_000_000) }
    }
    let record: Record
}

struct RecentJob: Identifiable {
    let id: String
    let command, host, result, duration: String
    let finished: Date
    let cancelled, succeeded: Bool

    init(exit: AuditReceipt.Record, submission: AuditReceipt.Record?) {
        let event = exit.event
        id = event.jobId ?? String(exit.seq)
        command = submission?.event.commandSummary ?? id
        host = event.hostId ?? submission?.event.hostId ?? "Unknown Host"
        finished = exit.date
        cancelled = event.metadata?["state"] == "cancelled"
        succeeded = !cancelled && event.exitCode == 0 && event.decision == "allowed"
        result = cancelled ? "Cancelled" : event.exitCode.map { "Exit \($0)" } ?? "Failed"
        if let ms = event.metadata?["durationMs"].flatMap(Double.init), ms >= 0 {
            duration = Self.format(ms / 1000)
        } else if let start = submission?.date, start <= finished {
            duration = Self.format(finished.timeIntervalSince(start)) + " elapsed"
        } else {
            duration = ""
        }
    }

    private static func format(_ seconds: Double) -> String {
        if seconds < 1 { return String(format: "%.0f ms", seconds * 1000) }
        if seconds < 60 { return String(format: "%.1f s", seconds) }
        return String(format: "%.0f min %.0f s", floor(seconds / 60), floor(seconds.truncatingRemainder(dividingBy: 60)))
    }
}

struct NodeAudit {
    let directory: URL
    var log: URL { directory.appendingPathComponent("audit/events.jsonl") }

    // Scan backwards in blocks so a menu refresh only reads through the oldest
    // matching submission. Never retain the rest of a long audit trail here.
    func recent() throws -> [RecentJob] {
        let file = try FileHandle(forReadingFrom: log)
        defer { try? file.close() }
        var offset = try file.seekToEnd()
        var remainder = Data()
        let decoder = JSONDecoder()
        var exits: [AuditReceipt.Record] = []
        var pending = Set<String>()
        var submissions: [String: AuditReceipt.Record] = [:]
        while offset > 0 {
            let size = Int(min(offset, 64 * 1024))
            offset -= UInt64(size)
            try file.seek(toOffset: offset)
            var block = file.readData(ofLength: size)
            block.append(remainder)
            var lines = block.split(separator: 10, omittingEmptySubsequences: false)[...]
            if offset > 0, let prefix = lines.popFirst() { remainder = Data(prefix) }
            for line in lines.reversed() where !line.isEmpty {
                let record = try decoder.decode(AuditReceipt.self, from: line).record
                let event = record.event
                guard let id = event.jobId else { continue }
                // A running cancellation is only a request. Its exit follows.
                let queuedCancel = event.action == "exec.cancel" && event.metadata?["state"] == "cancelled"
                if exits.count < 20 && (event.action == "exec.exit" || queuedCancel) && pending.insert(id).inserted {
                    exits.append(record)
                } else if event.action == "exec.submit" && event.decision == "allowed" && pending.remove(id) != nil {
                    submissions[id] = record
                    if exits.count == 20 && pending.isEmpty { break }
                }
            }
            if exits.count == 20 && pending.isEmpty { break }
        }
        return exits.map { RecentJob(exit: $0, submission: submissions[$0.event.jobId ?? ""]) }
    }

    struct Row: Identifiable {
        let id: Int
        let record: AuditReceipt.Record?
        let raw: Data
    }

    struct Snapshot {
        let rows: [Row]
        let verified: Bool
        let message: String
    }

    // Only the explicit audit window runs the Node's canonical verifier.
    // A concurrent append must never give a different snapshot a verified badge.
    func snapshot() throws -> Snapshot {
        let data = try Data(contentsOf: log)
        let decoder = JSONDecoder()
        let rows = data.split(separator: 10).enumerated().map { index, line in
            Row(id: index, record: try? decoder.decode(AuditReceipt.self, from: line).record, raw: line)
        }
        let verifier = Process()
        verifier.executableURL = directory.appendingPathComponent("current")
        verifier.arguments = ["audit", "verify", "--log", log.path,
                              "--cert", directory.appendingPathComponent("node.crt").path,
                              "--checkpoint", directory.appendingPathComponent("audit/head.json").path]
        verifier.standardOutput = FileHandle.nullDevice
        verifier.standardError = FileHandle.nullDevice
        do {
            try verifier.run()
            verifier.waitUntilExit()
        } catch {
            return Snapshot(rows: rows, verified: false, message: "Node verifier unavailable")
        }
        guard try Data(contentsOf: log) == data else {
            return Snapshot(rows: rows, verified: false, message: "Log changed. Refresh to verify the new records.")
        }
        let verified = verifier.terminationStatus == 0 && !rows.isEmpty && rows.allSatisfy { $0.record != nil }
        return Snapshot(rows: rows, verified: verified,
                        message: verified ? "Signatures and checkpoint verified" : "Could not verify signatures or checkpoint")
    }
}

@MainActor
final class AuditHistory: ObservableObject {
    private let audit = NodeAudit(directory: URL(fileURLWithPath: LaunchAgentController().stateDir))
    @Published private(set) var jobs: [RecentJob] = []
    @Published private(set) var unavailable = false
    private var lastChange: Date?
    private var loading = false
    private var window: NSWindow?

    func refresh() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let change = try audit.log.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            if let change, lastChange == change { return }
            jobs = try await Task.detached(priority: .utility) { [audit] in try audit.recent() }.value
            lastChange = change
            unavailable = false
        } catch {
            lastChange = nil
            jobs = []
            unavailable = true
        }
    }

    func openAudit() {
        let panel = window ?? NSWindow(contentRect: NSRect(x: 0, y: 0, width: 780, height: 540),
                                       styleMask: [.titled, .closable, .resizable, .miniaturizable],
                                       backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.title = "Vorteo Node Audit"
        panel.contentViewController = NSHostingController(rootView: AuditViewer(audit: audit))
        if window == nil { panel.center() }
        window = panel
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
    }
}

private struct AuditViewer: View {
    let audit: NodeAudit
    @State private var snapshot: NodeAudit.Snapshot?
    @State private var generation = 0
    @State private var failed = false
    @State private var search = ""

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                if let snapshot {
                    Label(snapshot.message, systemImage: snapshot.verified ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(snapshot.verified ? Color.green : .orange)
                    Text("\(snapshot.rows.count) records").foregroundStyle(.secondary)
                } else if failed {
                    Text("Could not read the Node audit log.")
                } else {
                    ProgressView().controlSize(.small)
                    Text("Checking signatures and checkpoint…")
                }
                Spacer()
                Button("Refresh") { generation += 1 }.disabled(snapshot == nil && !failed)
            }
            TextField("Search actions, Hosts, commands and paths", text: $search)
                .textFieldStyle(.roundedBorder)
            if let snapshot {
                List {
                    ForEach(snapshot.rows.reversed()) { row in
                        if search.isEmpty || String(decoding: row.raw, as: UTF8.self).localizedCaseInsensitiveContains(search) {
                            auditRow(row)
                        }
                    }
                }
            } else { Spacer() }
        }
        .padding(16)
        .frame(minWidth: 680, idealWidth: 780, minHeight: 400, idealHeight: 540)
        .task(id: generation) {
            snapshot = nil
            failed = false
            do {
                let result = try await Task.detached(priority: .utility) { [audit] in try audit.snapshot() }.value
                if !Task.isCancelled { snapshot = result }
            } catch { failed = true }
        }
    }

    private func auditRow(_ row: NodeAudit.Row) -> some View {
        DisclosureGroup {
            Text(verbatim: String(decoding: row.raw, as: UTF8.self))
                .font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).padding(.vertical, 6)
        } label: {
            if let record = row.record {
                let event = record.event
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("#\(record.seq)").foregroundStyle(.secondary)
                        Text(event.action).bold()
                        Text(event.decision).foregroundStyle(event.decision == "allowed" ? Color.green : .orange)
                        Spacer()
                        Text(record.date.formatted(date: .abbreviated, time: .standard)).foregroundStyle(.secondary)
                    }
                    Text(verbatim: [event.hostId, event.commandSummary, event.path, event.reason,
                                    event.exitCode.map { "Exit \($0)" }].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption).lineLimit(2).textSelection(.enabled)
                }.padding(.vertical, 4)
            } else { Text("Unreadable record").foregroundStyle(.red) }
        }
    }
}
