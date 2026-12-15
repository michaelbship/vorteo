import Foundation

enum LaunchAgentError: LocalizedError {
    case disabledByOwner

    var errorDescription: String? {
        switch self {
        case .disabledByOwner:
            return "Vorteo Node is disabled in launchd. Turn on \"Auto-start & keep Node running\" to enable it."
        }
    }
}

/// Manages macOS LaunchAgent plists for both the background `vorteo-node` daemon
/// and this menu bar companion app.
struct LaunchAgentController {
    static let workerLabel = "com.terranlabs.vorteo.node"
    static let menuBarLabel = "com.terranlabs.vorteo.node-menubar"
    static let legacyMenuBarLabel = "com.terranlabs.vorteo.worker-menubar"

    let stateDir: String
    let launchAgentsDir: String

    init(stateDir: String? = nil) {
        let home = NSHomeDirectory()
        self.stateDir = stateDir ?? (home as NSString).appendingPathComponent(".vorteo-node")
        self.launchAgentsDir = (home as NSString).appendingPathComponent("Library/LaunchAgents")
    }

    var workerPlistPath: String {
        (launchAgentsDir as NSString).appendingPathComponent("\(Self.workerLabel).plist")
    }

    var menuBarPlistPath: String {
        (launchAgentsDir as NSString).appendingPathComponent("\(Self.menuBarLabel).plist")
    }

    var daemonLogPath: String {
        (stateDir as NSString).appendingPathComponent("daemon.log")
    }

    var controlSocketPath: String {
        (stateDir as NSString).appendingPathComponent("control.sock")
    }

    /// Checks launchd's disabled-services table (`launchctl print-disabled gui/<uid>`), which is
    /// what `launchctl disable` writes. Whether the switch in System Settings > General > Login
    /// Items also lands here has not been verified (on macOS 13 and later that switch belongs to
    /// Background Task Management), so the interface claims only "disabled in launchd".
    func isDisabledInLaunchd(label: String) -> Bool {
        let uid = getuid()
        let (code, out) = run("/bin/launchctl", ["print-disabled", "gui/\(uid)"])
        guard code == 0 else { return false }
        let needle = "\"\(label)\""
        for line in out.split(separator: "\n") {
            let s = String(line)
            if s.contains(needle) && s.contains("=> disabled") {
                return true
            }
        }
        return false
    }

    func isLoadedInLaunchd(label: String) -> Bool {
        let uid = getuid()
        let (code, _) = run("/bin/launchctl", ["print", "gui/\(uid)/\(label)"])
        return code == 0
    }

    func workerDisabledInSystemSettings() -> Bool {
        FileManager.default.fileExists(atPath: workerPlistPath) && isDisabledInLaunchd(label: Self.workerLabel)
    }

    func menuBarDisabledInSystemSettings() -> Bool {
        FileManager.default.fileExists(atPath: menuBarPlistPath) && isDisabledInLaunchd(label: Self.menuBarLabel)
    }

    func workerAutoStartEnabled() -> Bool {
        guard let dict = readPlist(at: workerPlistPath) else { return false }
        let runAtLoad = (dict["RunAtLoad"] as? Bool) ?? false
        let keepAlive = (dict["KeepAlive"] as? Bool) ?? false
        return runAtLoad && keepAlive && !isDisabledInLaunchd(label: Self.workerLabel)
    }

    /// What the auto-start toggle has asked for that the loaded launchd job does not do yet.
    enum PendingAutoStart { case none, turnsOn, turnsOff }

    /// launchd reads a plist only when the job is bootstrapped, so a toggle changes the plist
    /// while the loaded job keeps its old KeepAlive until the next login, or until Restart in
    /// this menu re-bootstraps it. (A Host-initiated update restarts with `kickstart -k`, which
    /// does not re-read the plist.) Re-bootstrapping on toggle would restart the Node.
    func workerAutoStartPending() -> PendingAutoStart {
        guard let dict = readPlist(at: workerPlistPath) else { return .none }
        let wanted = ((dict["RunAtLoad"] as? Bool) ?? false) && ((dict["KeepAlive"] as? Bool) ?? false)
        let uid = getuid()
        let (code, out) = run("/bin/launchctl", ["print", "gui/\(uid)/\(Self.workerLabel)"])
        guard code == 0 else { return .none }
        // `launchctl print` shows e.g. "properties = keepalive | runatload | inferred program".
        guard let properties = out.split(separator: "\n").first(where: {
            $0.trimmingCharacters(in: .whitespaces).hasPrefix("properties =")
        }) else { return .none }
        let loaded = properties.contains("keepalive")
        if wanted == loaded { return .none }
        return wanted ? .turnsOn : .turnsOff
    }

    func setWorkerAutoStart(_ enabled: Bool) throws {
        var dict = readPlist(at: workerPlistPath) ?? defaultWorkerPlist()
        dict["RunAtLoad"] = enabled
        dict["KeepAlive"] = enabled
        try writePlist(dict, to: workerPlistPath)
        let uid = getuid()
        if enabled {
            _ = run("/bin/launchctl", ["enable", "gui/\(uid)/\(Self.workerLabel)"])
            if !isLoadedInLaunchd(label: Self.workerLabel) {
                reloadWorkerLaunchAgent(startNow: true)
            }
        }
        // When disabling auto-start, intentionally leave the currently running daemon alive;
        // launchd reads the updated RunAtLoad=false / KeepAlive=false plist on next login or restart.
    }

    func startOrRestartWorker() throws {
        if !FileManager.default.fileExists(atPath: workerPlistPath) {
            try writePlist(defaultWorkerPlist(), to: workerPlistPath)
        }
        // Start and Restart never re-enable a service the owner disabled; only the explicit
        // Auto-start toggle runs `launchctl enable`.
        if isDisabledInLaunchd(label: Self.workerLabel) {
            throw LaunchAgentError.disabledByOwner
        }
        reloadWorkerLaunchAgent(startNow: true)
    }

    /// Stops the background Vorteo Node LaunchAgent cleanly without KeepAlive respawning it.
    func stopWorkerDaemon() {
        let uid = getuid()
        _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.workerLabel)"])
    }

    func menuBarAutoStartEnabled() -> Bool {
        guard let dict = readPlist(at: menuBarPlistPath) else { return false }
        let runAtLoad = (dict["RunAtLoad"] as? Bool) ?? false
        return runAtLoad && !isDisabledInLaunchd(label: Self.menuBarLabel)
    }

    /// Ensures menu bar login auto-start defaults to ON on first launch unless the user
    /// explicitly opted out previously (migrating the legacy bundle's preference domain once).
    func ensureMenuBarDefaultAutoStart() {
        let defaults = UserDefaults.standard
        let prefKey = "vorteo.menubar.autoStartInitialized"
        guard !defaults.bool(forKey: prefKey) else { return }
        if let legacyDefaults = UserDefaults(suiteName: Self.legacyMenuBarLabel),
           legacyDefaults.object(forKey: prefKey) != nil {
            defaults.set(true, forKey: prefKey)
            return
        }
        defaults.set(true, forKey: prefKey)
        if !FileManager.default.fileExists(atPath: menuBarPlistPath) {
            try? setMenuBarAutoStart(true)
        }
    }

    func setMenuBarAutoStart(_ enabled: Bool) throws {
        let uid = getuid()
        if enabled {
            guard let execPath = Bundle.main.executablePath else { return }
            let dict: [String: Any] = [
                "Label": Self.menuBarLabel,
                "ProgramArguments": [execPath],
                "RunAtLoad": true,
                "KeepAlive": false,
                "ProcessType": "Interactive",
            ]
            try writePlist(dict, to: menuBarPlistPath)
            _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.legacyMenuBarLabel)"])
            try? FileManager.default.removeItem(
                atPath: (launchAgentsDir as NSString).appendingPathComponent("\(Self.legacyMenuBarLabel).plist")
            )
            // Re-enable in launchd without calling `bootstrap`, because `bootstrap` with RunAtLoad=true
            // would immediately spawn a second duplicate menu bar instance while we are already running.
            _ = run("/bin/launchctl", ["enable", "gui/\(uid)/\(Self.menuBarLabel)"])
        } else {
            _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.legacyMenuBarLabel)"])
            try? FileManager.default.removeItem(
                atPath: (launchAgentsDir as NSString).appendingPathComponent("\(Self.legacyMenuBarLabel).plist")
            )
            try? FileManager.default.removeItem(atPath: menuBarPlistPath)
            // Disable in launchd without calling `bootout` on our own label so toggling this off
            // after a login launch never terminates the currently open menu bar popover.
            _ = run("/bin/launchctl", ["disable", "gui/\(uid)/\(Self.menuBarLabel)"])
        }
    }

    /// Prefers Tailscale MagicDNS hostname (e.g. `studio.tailnet.ts.net`), falling back to IPv4.
    func tailscaleHost() -> String? {
        for candidate in ["/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"] {
            guard FileManager.default.isExecutableFile(atPath: candidate) else { continue }
            let (statusCode, statusOut) = run(candidate, ["status", "--json"])
            if statusCode == 0,
               let data = statusOut.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let selfObj = obj["Self"] as? [String: Any],
               let dnsName = selfObj["DNSName"] as? String {
                let cleaned = dnsName.trimmingCharacters(in: CharacterSet(charactersIn: ". \n\r\t"))
                if !cleaned.isEmpty {
                    return cleaned
                }
            }
            let (ipCode, ipOut) = run(candidate, ["ip", "-4"])
            if ipCode == 0,
               let first = ipOut.split(separator: "\n").first.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }),
               !first.isEmpty {
                return first
            }
        }
        return nil
    }

    private func reloadWorkerLaunchAgent(startNow: Bool) {
        let uid = getuid()
        _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.workerLabel)"])
        // Give launchd a moment to finish tearing down the previous instance.
        usleep(250_000)
        _ = run("/bin/launchctl", ["bootstrap", "gui/\(uid)", workerPlistPath])
        if startNow {
            _ = run("/bin/launchctl", ["kickstart", "-k", "gui/\(uid)/\(Self.workerLabel)"])
        }
    }

    private func defaultWorkerPlist() -> [String: Any] {
        let currentBin = (stateDir as NSString).appendingPathComponent("current")
        let home = NSHomeDirectory()
        let tmpDir = ProcessInfo.processInfo.environment["TMPDIR"] ?? NSTemporaryDirectory()
        return [
            "Label": Self.workerLabel,
            "EnvironmentVariables": [
                "HOME": home,
                "TMPDIR": tmpDir,
            ],
            "ProgramArguments": [currentBin, "serve", "--state", stateDir],
            "RunAtLoad": true,
            "KeepAlive": true,
            "ThrottleInterval": 10,
            "ProcessType": "Interactive",
            "Umask": 63,
            "StandardOutPath": daemonLogPath,
            "StandardErrorPath": daemonLogPath,
        ]
    }

    private func readPlist(at path: String) -> [String: Any]? {
        guard let data = FileManager.default.contents(atPath: path) else { return nil }
        return (try? PropertyListSerialization.propertyList(from: data, options: [], format: nil)) as? [String: Any]
    }

    private func writePlist(_ dict: [String: Any], to path: String) throws {
        try FileManager.default.createDirectory(atPath: launchAgentsDir, withIntermediateDirectories: true)
        let data = try PropertyListSerialization.data(fromPropertyList: dict, format: .xml, options: 0)
        try data.write(to: URL(fileURLWithPath: path), options: .atomic)
    }

    @discardableResult
    private func run(_ exe: String, _ args: [String]) -> (Int32, String) {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: exe)
        proc.arguments = args
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            // Drain stdout before waiting: a child that writes more than the 64 KB pipe buffer
            // (for example `tailscale status --json` on a large tailnet) would otherwise block forever.
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            proc.waitUntilExit()
            return (proc.terminationStatus, String(data: data, encoding: .utf8) ?? "")
        } catch {
            return (-1, "")
        }
    }
}
