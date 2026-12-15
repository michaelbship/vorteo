import Foundation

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

    func workerAutoStartEnabled() -> Bool {
        guard let dict = readPlist(at: workerPlistPath) else { return false }
        let runAtLoad = (dict["RunAtLoad"] as? Bool) ?? false
        let keepAlive = (dict["KeepAlive"] as? Bool) ?? false
        return runAtLoad && keepAlive
    }

    func setWorkerAutoStart(_ enabled: Bool) throws {
        var dict = readPlist(at: workerPlistPath) ?? defaultWorkerPlist()
        dict["RunAtLoad"] = enabled
        dict["KeepAlive"] = enabled
        try writePlist(dict, to: workerPlistPath)
        reloadWorkerLaunchAgent(startNow: enabled)
    }

    func startOrRestartWorker() throws {
        if !FileManager.default.fileExists(atPath: workerPlistPath) {
            try writePlist(defaultWorkerPlist(), to: workerPlistPath)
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
        return (dict["RunAtLoad"] as? Bool) ?? false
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
            let uid = getuid()
            _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.legacyMenuBarLabel)"])
            try? FileManager.default.removeItem(
                atPath: (launchAgentsDir as NSString).appendingPathComponent("\(Self.legacyMenuBarLabel).plist")
            )
            _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.menuBarLabel)"])
            _ = run("/bin/launchctl", ["bootstrap", "gui/\(uid)", menuBarPlistPath])
        } else {
            let uid = getuid()
            _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.legacyMenuBarLabel)"])
            _ = run("/bin/launchctl", ["bootout", "gui/\(uid)/\(Self.menuBarLabel)"])
            try? FileManager.default.removeItem(atPath: menuBarPlistPath)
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
        proc.standardError = Pipe()
        do {
            try proc.run()
            proc.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            return (proc.terminationStatus, String(data: data, encoding: .utf8) ?? "")
        } catch {
            return (-1, "")
        }
    }
}
