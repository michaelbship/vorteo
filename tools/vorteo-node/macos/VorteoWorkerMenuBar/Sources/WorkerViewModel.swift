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
    /// The auto-start toggle and the loaded launchd job disagree until the job is reloaded.
    @Published var workerAutoStartPending: LaunchAgentController.PendingAutoStart = .none
    /// Only the latest launchd read is applied, so two overlapping reads cannot land out of order.
    private var launchdReadGeneration = 0
    private var keyWindowObserver: NSObjectProtocol?
    @Published var workerDisabledInSystemSettings: Bool = false
    @Published var menuBarDisabledInSystemSettings: Bool = false
    @Published var tailscaleHost: String?

    private let launchAgent = LaunchAgentController()
    private let client: UnixHTTPClient
    private var timer: Timer?

    init() {
        self.client = UnixHTTPClient(socketPath: launchAgent.controlSocketPath)
        launchAgent.ensureMenuBarDefaultAutoStart()
        self.tailscaleHost = launchAgent.tailscaleHost()
        refreshLaunchdState()
        // The popover is this app's window: read launchd state whenever one of its windows
        // becomes key. This backs up the view's onAppear, which may not fire on every open.
        keyWindowObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refreshLaunchdState() }
        }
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

    /// Polls the daemon's local socket. It spawns no processes: launchd state is read by
    /// `refreshLaunchdState()` when the popover opens and after a toggle, not on this timer.
    func refresh() {
        let client = self.client
        Task.detached(priority: .utility) {
            do {
                let data = try client.request(method: "GET", path: "/local/status")
                let decoded = try JSONDecoder().decode(LocalStatusResponse.self, from: data)
                await MainActor.run {
                    self.status = decoded
                    self.isReachable = true
                    self.lastError = nil
                }
            } catch {
                await MainActor.run {
                    self.isReachable = false
                    self.status = nil
                    self.lastError = error.localizedDescription
                }
            }
        }
    }

    /// Reads the login toggles' real state from the LaunchAgent plists and `launchctl`
    /// (four `launchctl` runs). Called at launch, each time the popover opens and after a toggle.
    func refreshLaunchdState() {
        launchdReadGeneration += 1
        let generation = launchdReadGeneration
        let launchAgent = self.launchAgent
        Task.detached(priority: .utility) {
            let autoStart = launchAgent.workerAutoStartEnabled()
            let pending = launchAgent.workerAutoStartPending()
            let mbAutoStart = launchAgent.menuBarAutoStartEnabled()
            let wDis = launchAgent.workerDisabledInSystemSettings()
            let mbDis = launchAgent.menuBarDisabledInSystemSettings()
            await MainActor.run {
                guard generation == self.launchdReadGeneration else { return }
                self.workerAutoStart = autoStart
                self.workerAutoStartPending = pending
                self.menuBarAutoStart = mbAutoStart
                self.workerDisabledInSystemSettings = wDis
                self.menuBarDisabledInSystemSettings = mbDis
            }
        }
    }

    func confirmCancelRunningJobs(_ ids: [String]) {
        guard !isBusy, !ids.isEmpty, status?.isLocallyPaused == true else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = ids.count == 1 ? "Cancel 1 running job?" : "Cancel \(ids.count) running jobs?"
        alert.informativeText = "Unfinished work may be lost. The queue will stay paused and queued jobs will be kept."
        alert.addButton(withTitle: "Keep Running").keyEquivalent = "\r"
        let cancel = alert.addButton(withTitle: "Cancel Running Jobs")
        cancel.hasDestructiveAction = true
        cancel.keyEquivalent = ""
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        performControlPost(path: "/local/cancel-running", payload: ["jobIds": ids])
    }

    func toggleManualPause() {
        guard let current = status else { return }
        let nextPaused = !current.isLocallyPaused
        performControlPost(path: "/local/pause", payload: ["paused": nextPaused])
    }

    func setFollowHostRelease(_ enabled: Bool) {
        performControlPost(path: "/local/preferences", payload: ["followHostRelease": enabled])
    }

    func setPauseOnBattery(_ enabled: Bool) {
        performControlPost(path: "/local/preferences", payload: ["pauseOnBattery": enabled])
    }

    /// key is one of maxMemoryPercent, maxCpuPercent or maxDiskPercent.
    func setResourceCap(_ key: String, percent: Int) {
        performControlPost(path: "/local/preferences", payload: [key: percent])
    }

    func setKeepAwakeOnAC(_ enabled: Bool) {
        performControlPost(path: "/local/preferences", payload: ["keepAwakeOnAC": enabled])
    }

    func setNodeName(_ name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        // Matches the daemon's limit, which counts Unicode code points.
        guard !trimmed.isEmpty, trimmed.unicodeScalars.count <= 64 else {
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
            let failure: String?
            do {
                try launchAgent.setWorkerAutoStart(enabled)
                failure = nil
            } catch {
                failure = error.localizedDescription
            }
            await MainActor.run {
                self.lastError = failure
                self.isBusy = false
                self.refreshLaunchdState()
                self.refresh()
            }
        }
    }

    func setMenuBarAutoStart(_ enabled: Bool) {
        let launchAgent = self.launchAgent
        Task.detached(priority: .userInitiated) {
            let failure: String?
            do {
                try launchAgent.setMenuBarAutoStart(enabled)
                failure = nil
            } catch {
                failure = error.localizedDescription
            }
            await MainActor.run {
                self.lastError = failure
                self.refreshLaunchdState()
            }
        }
    }

    /// Restarting replaces the daemon process. Running jobs are not stopped: they keep running in
    /// their own process groups without supervision, and their results never reach the Host.
    func confirmAndRestartWorker() {
        if let st = status, isReachable, st.activeJobs > 0 {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.alertStyle = .warning
            let noun = st.activeJobs == 1 ? "job is" : "jobs are"
            alert.messageText = "Restart Vorteo Node while \(st.activeJobs) \(noun) running?"
            alert.informativeText = "Restarting does not wait for running jobs. Their processes keep running without supervision, their output and results are not reported to the Host, and queued jobs are dropped. Pause the queue and let them finish first to avoid this."
            alert.addButton(withTitle: "Restart Anyway")
            alert.addButton(withTitle: "Cancel")
            alert.buttons.first?.hasDestructiveAction = true
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        startOrRestartWorker()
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

    func copyHostname() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(copyableHostname, forType: .string)
        showToast("Copied hostname")
    }

    /// Hostname without a port, preferring a DNS name (the daemon's reachable endpoint is the
    /// Tailscale MagicDNS name when Tailscale is up) over an IP address or loopback.
    var copyableHostname: String {
        let candidates = [status?.endpoint, tailscaleHost, status?.listenAddr]
            .compactMap { $0 }
            .map(Self.stripPort)
            .filter { !$0.isEmpty && !Self.isWildcardOrLoopback($0) }
        if let named = candidates.first(where: { !Self.isIPAddress($0) }) {
            return named
        }
        return candidates.first ?? ProcessInfo.processInfo.hostName
    }

    static func stripPort(_ endpoint: String) -> String {
        let trimmed = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("["), let close = trimmed.firstIndex(of: "]") {
            return String(trimmed[trimmed.index(after: trimmed.startIndex)..<close])
        }
        // A bare IPv6 address has several colons and no port to strip.
        if trimmed.filter({ $0 == ":" }).count == 1, let colon = trimmed.lastIndex(of: ":") {
            return String(trimmed[..<colon])
        }
        return trimmed
    }

    static func isIPAddress(_ host: String) -> Bool {
        var v4 = in_addr()
        var v6 = in6_addr()
        return inet_pton(AF_INET, host, &v4) == 1 || inet_pton(AF_INET6, host, &v6) == 1
    }

    static func isWildcardOrLoopback(_ host: String) -> Bool {
        ["0.0.0.0", "::", "localhost", "127.0.0.1", "::1", "none"].contains(host.lowercased())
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
