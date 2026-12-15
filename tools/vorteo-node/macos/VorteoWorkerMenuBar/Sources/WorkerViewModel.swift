import AppKit
import Combine
import Foundation

@MainActor
final class WorkerViewModel: ObservableObject {
    @Published var status: LocalStatusResponse?
    @Published var isReachable: Bool = false
    @Published var isBusy: Bool = false
    @Published var lastError: String?
    @Published var copiedToast: String?
    @Published var workerAutoStart: Bool = false
    @Published var menuBarAutoStart: Bool = false
    @Published var workerDisabledInSystemSettings: Bool = false
    @Published var menuBarDisabledInSystemSettings: Bool = false
    @Published var tailscaleHost: String?

    private let launchAgent = LaunchAgentController()
    private let client: UnixHTTPClient
    private var timer: Timer?

    init() {
        self.client = UnixHTTPClient(socketPath: launchAgent.controlSocketPath)
        launchAgent.ensureMenuBarDefaultAutoStart()
        self.workerAutoStart = launchAgent.workerAutoStartEnabled()
        self.menuBarAutoStart = launchAgent.menuBarAutoStartEnabled()
        self.workerDisabledInSystemSettings = launchAgent.workerDisabledInSystemSettings()
        self.menuBarDisabledInSystemSettings = launchAgent.menuBarDisabledInSystemSettings()
        self.tailscaleHost = launchAgent.tailscaleHost()
        startPolling()
    }

    deinit {
        timer?.invalidate()
    }

    func startPolling() {
        refresh()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refresh()
            }
        }
    }

    func refresh() {
        let client = self.client
        let launchAgent = self.launchAgent
        Task.detached(priority: .utility) {
            do {
                let data = try client.request(method: "GET", path: "/local/status")
                let decoded = try JSONDecoder().decode(LocalStatusResponse.self, from: data)
                let autoStart = launchAgent.workerAutoStartEnabled()
                let mbAutoStart = launchAgent.menuBarAutoStartEnabled()
                let wDis = launchAgent.workerDisabledInSystemSettings()
                let mbDis = launchAgent.menuBarDisabledInSystemSettings()
                await MainActor.run {
                    self.status = decoded
                    self.isReachable = true
                    self.lastError = nil
                    self.workerAutoStart = autoStart
                    self.menuBarAutoStart = mbAutoStart
                    self.workerDisabledInSystemSettings = wDis
                    self.menuBarDisabledInSystemSettings = mbDis
                }
            } catch {
                let autoStart = launchAgent.workerAutoStartEnabled()
                let mbAutoStart = launchAgent.menuBarAutoStartEnabled()
                let wDis = launchAgent.workerDisabledInSystemSettings()
                let mbDis = launchAgent.menuBarDisabledInSystemSettings()
                await MainActor.run {
                    self.isReachable = false
                    self.status = nil
                    self.lastError = error.localizedDescription
                    self.workerAutoStart = autoStart
                    self.menuBarAutoStart = mbAutoStart
                    self.workerDisabledInSystemSettings = wDis
                    self.menuBarDisabledInSystemSettings = mbDis
                }
            }
        }
    }

    func toggleManualPause() {
        guard let current = status else { return }
        let nextPaused = !current.isLocallyPaused
        performControlPost(path: "/local/pause", payload: ["paused": nextPaused])
    }

    func setPauseOnBattery(_ enabled: Bool) {
        performControlPost(path: "/local/preferences", payload: ["pauseOnBattery": enabled])
    }

    func setKeepAwakeOnAC(_ enabled: Bool) {
        performControlPost(path: "/local/preferences", payload: ["keepAwakeOnAC": enabled])
    }

    func setNodeName(_ name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 64 else {
            lastError = "Nickname must be 1 to 64 characters."
            return
        }
        performControlPost(
            path: "/local/preferences",
            payload: ["name": trimmed],
            successToast: "Saved nickname"
        )
    }

    static func formatElapsedPing(_ seconds: Int64) -> String {
        if seconds < 0 { return "Waiting for ping" }
        if seconds < 3 { return "Just now" }
        if seconds < 60 { return "\(seconds)s ago" }
        let mins = seconds / 60
        let secs = seconds % 60
        if mins < 60 {
            return secs > 0 ? "\(mins)m \(secs)s ago" : "\(mins)m ago"
        }
        let hours = mins / 60
        let remMins = mins % 60
        if hours < 24 {
            return remMins > 0 ? "\(hours)h \(remMins)m ago" : "\(hours)h ago"
        }
        let days = hours / 24
        let remHours = hours % 24
        return remHours > 0 ? "\(days)d \(remHours)h ago" : "\(days)d ago"
    }

    func confirmAndQuitAll() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Quit Vorteo Node?"
        alert.informativeText = "This will shut down both the menu bar monitor and the background Vorteo Node daemon. Connected Hosts will not be able to run jobs on this machine until you start Vorteo Node again."
        alert.addButton(withTitle: "Quit Node & Monitor")
        alert.addButton(withTitle: "Cancel")
        if let first = alert.buttons.first {
            first.hasDestructiveAction = true
        }
        let response = alert.runModal()
        if response == .alertFirstButtonReturn {
            launchAgent.stopWorkerDaemon()
            NSApplication.shared.terminate(nil)
        }
    }

    func setWorkerAutoStart(_ enabled: Bool) {
        isBusy = true
        let launchAgent = self.launchAgent
        Task.detached(priority: .userInitiated) {
            do {
                try launchAgent.setWorkerAutoStart(enabled)
                let wAuto = launchAgent.workerAutoStartEnabled()
                let wDis = launchAgent.workerDisabledInSystemSettings()
                await MainActor.run {
                    self.workerAutoStart = wAuto
                    self.workerDisabledInSystemSettings = wDis
                    self.lastError = nil
                    self.isBusy = false
                    self.refresh()
                }
            } catch {
                let wAuto = launchAgent.workerAutoStartEnabled()
                let wDis = launchAgent.workerDisabledInSystemSettings()
                await MainActor.run {
                    self.lastError = error.localizedDescription
                    self.workerAutoStart = wAuto
                    self.workerDisabledInSystemSettings = wDis
                    self.isBusy = false
                }
            }
        }
    }

    func setMenuBarAutoStart(_ enabled: Bool) {
        let launchAgent = self.launchAgent
        Task.detached(priority: .userInitiated) {
            do {
                try launchAgent.setMenuBarAutoStart(enabled)
                let mbAuto = launchAgent.menuBarAutoStartEnabled()
                let mbDis = launchAgent.menuBarDisabledInSystemSettings()
                await MainActor.run {
                    self.menuBarAutoStart = mbAuto
                    self.menuBarDisabledInSystemSettings = mbDis
                    self.lastError = nil
                }
            } catch {
                let mbAuto = launchAgent.menuBarAutoStartEnabled()
                let mbDis = launchAgent.menuBarDisabledInSystemSettings()
                await MainActor.run {
                    self.lastError = error.localizedDescription
                    self.menuBarAutoStart = mbAuto
                    self.menuBarDisabledInSystemSettings = mbDis
                }
            }
        }
    }

    func startOrRestartWorker() {
        isBusy = true
        let launchAgent = self.launchAgent
        Task.detached(priority: .userInitiated) {
            do {
                try launchAgent.startOrRestartWorker()
                try? await Task.sleep(nanoseconds: 700_000_000)
                await MainActor.run {
                    self.isBusy = false
                    self.lastError = nil
                    self.refresh()
                }
            } catch {
                await MainActor.run {
                    self.isBusy = false
                    self.lastError = error.localizedDescription
                }
            }
        }
    }

    func copyEndpoint() {
        let endpoint = displayEndpoint
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(endpoint, forType: .string)
        showToast("Copied hostname")
    }

    func openDaemonLog() {
        let url = URL(fileURLWithPath: launchAgent.daemonLogPath)
        NSWorkspace.shared.open(url)
    }

    var displayEndpoint: String {
        if let ep = status?.endpoint,
           !ep.isEmpty,
           !ep.hasPrefix("0.0.0.0:"),
           !ep.hasPrefix("[::]:") {
            return ep
        }
        guard let st = status else {
            return tailscaleHost.map { "\($0):9443" } ?? "localhost:9443"
        }
        if st.listenAddr.hasPrefix("0.0.0.0:") || st.listenAddr.hasPrefix("[::]:") {
            let port = st.listenAddr.split(separator: ":").last.map(String.init) ?? "9443"
            if let host = tailscaleHost {
                return "\(host):\(port)"
            }
        }
        return st.listenAddr
    }

    var menuBarIconName: String {
        guard isReachable, let st = status else {
            return "bolt.slash"
        }
        if st.isLocallyPaused || st.draining {
            return "pause.circle.fill"
        }
        if st.batteryPaused {
            return "battery.50percent"
        }
        if st.activeJobs > 0 || st.queuedJobs > 0 {
            return "bolt.fill"
        }
        return "bolt.circle"
    }

    var menuBarBadgeText: String? {
        guard isReachable, let st = status else { return nil }
        if st.activeJobs > 0 && st.queuedJobs > 0 {
            return "\(st.activeJobs)·\(st.queuedJobs)q"
        }
        if st.activeJobs > 0 {
            return "\(st.activeJobs)"
        }
        if st.queuedJobs > 0 {
            return "\(st.queuedJobs)q"
        }
        return nil
    }

    private func performControlPost(path: String, payload: [String: Any], successToast: String? = nil) {
        isBusy = true
        let client = self.client
        Task.detached(priority: .userInitiated) {
            do {
                let body = try JSONSerialization.data(withJSONObject: payload)
                let data = try client.request(method: "POST", path: path, jsonBody: body)
                let decoded = try JSONDecoder().decode(LocalStatusResponse.self, from: data)
                await MainActor.run {
                    self.status = decoded
                    self.isReachable = true
                    self.lastError = nil
                    self.isBusy = false
                    if let toast = successToast {
                        self.showToast(toast)
                    }
                }
            } catch {
                await MainActor.run {
                    self.lastError = error.localizedDescription
                    self.isBusy = false
                }
            }
        }
    }

    private func showToast(_ text: String) {
        copiedToast = text
        Task {
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            if self.copiedToast == text {
                self.copiedToast = nil
            }
        }
    }
}
