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
    @Published var tailscaleHost: String?

    private let launchAgent = LaunchAgentController()
    private let client: UnixHTTPClient
    private var timer: Timer?

    init() {
        self.client = UnixHTTPClient(socketPath: launchAgent.controlSocketPath)
        launchAgent.ensureMenuBarDefaultAutoStart()
        self.workerAutoStart = launchAgent.workerAutoStartEnabled()
        self.menuBarAutoStart = launchAgent.menuBarAutoStartEnabled()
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
                await MainActor.run {
                    self.status = decoded
                    self.isReachable = true
                    self.lastError = nil
                    self.workerAutoStart = autoStart
                    self.menuBarAutoStart = mbAutoStart
                }
            } catch {
                let autoStart = launchAgent.workerAutoStartEnabled()
                let mbAutoStart = launchAgent.menuBarAutoStartEnabled()
                await MainActor.run {
                    self.isReachable = false
                    self.status = nil
                    self.lastError = error.localizedDescription
                    self.workerAutoStart = autoStart
                    self.menuBarAutoStart = mbAutoStart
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

    func confirmAndQuitAll() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Quit Vorteo Worker?"
        alert.informativeText = "This will shut down both the menu bar monitor and the background Vorteo Worker daemon. Connected Hosts will not be able to run jobs on this machine until you start Vorteo Worker again."
        alert.addButton(withTitle: "Quit Worker & Monitor")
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
                await MainActor.run {
                    self.workerAutoStart = launchAgent.workerAutoStartEnabled()
                    self.lastError = nil
                    self.isBusy = false
                    self.refresh()
                }
            } catch {
                await MainActor.run {
                    self.lastError = error.localizedDescription
                    self.workerAutoStart = launchAgent.workerAutoStartEnabled()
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
                await MainActor.run {
                    self.menuBarAutoStart = launchAgent.menuBarAutoStartEnabled()
                    self.lastError = nil
                }
            } catch {
                await MainActor.run {
                    self.lastError = error.localizedDescription
                    self.menuBarAutoStart = launchAgent.menuBarAutoStartEnabled()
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
        showToast("Copied endpoint")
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

    private func performControlPost(path: String, payload: [String: Any]) {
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
