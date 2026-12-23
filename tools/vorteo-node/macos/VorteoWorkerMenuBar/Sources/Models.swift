import Foundation

struct PowerStatus: Codable, Equatable {
    let hasBattery: Bool
    let onBattery: Bool
    let batteryPercent: Int
}

struct SystemPowerPolicy: Codable, Equatable {
    let acSleepDisabled: Bool
    let acSleepMinutes: Int
    let powerNapOnAC: Bool?
    let externalAwakeHolders: Int?
    let externalAwakeHolderNames: [String]?
    let sleepDisabled: Bool?
    let assertionVerified: Bool
}

struct ResourceCaps: Codable, Equatable {
    let memoryCapMiB: Int64
    let memoryUsedMiB: Int64
    let cpuCapCores: Double
    let cpuUsedCores: Double
    let cpuThrottledJobs: Int
    let diskTotalBytes: Int64
    let diskCapBytes: Int64
}

struct LocalJobSummary: Codable, Equatable, Identifiable {
    let jobId: String
    let title: String?
    let state: String
    let priority: String
    let command: String
    let hostId: String?
    let rssMiB: Int64
    let cpuTimeSec: Double
    let createdAt: Int64
    let startedAt: Int64?

    var id: String { jobId }
}

struct LocalPeerSummary: Codable, Equatable, Identifiable {
    let hostId: String
    let label: String
    let connected: Bool
    let lastSeenAt: Int64
    let lastSeenAgoSec: Int64

    var id: String { hostId }
}

struct LocalStatusResponse: Codable, Equatable {
    let ok: Bool
    let nodeId: String
    let name: String
    let version: String
    let profile: String
    let fingerprint: String
    let listenAddr: String
    let endpoint: String?
    let stateDir: String
    let pid: Int
    let activePeers: Int
    let peers: [LocalPeerSummary]?
    let draining: Bool
    let localPaused: Bool?
    let canCancelRunning: Bool?
    var runningJobIDs: [String] {
        jobs.filter { $0.state == "running" || $0.state == "paused" }.map(\.jobId)
    }
    let batteryPaused: Bool
    let pauseOnBattery: Bool
    let keepAwakeOnAC: Bool?
    let awakeAssertionActive: Bool?
    let systemPowerPolicy: SystemPowerPolicy?
    let allowHostUpdates: Bool?
    let canFollowHostRelease: Bool?
    let followHostRelease: Bool?
    let updateState: String?
    let updateError: String?
    let power: PowerStatus

    var isLocallyPaused: Bool { localPaused ?? false }
    var isKeepAwakeOnAC: Bool { keepAwakeOnAC ?? false }
    var isAwakeAssertionActive: Bool { awakeAssertionActive ?? false }
    var linkedPeers: [LocalPeerSummary] { peers ?? [] }
    var isUpdating: Bool {
        updateState == "checking" || updateState == "draining" || updateState == "applying"
    }
    let activeJobs: Int
    let queuedJobs: Int
    let pausedJobs: Int
    let workerRssMiB: Int64
    let cpuCores: Int
    let load1: Double
    let load5: Double
    let totalMemoryMiB: Int64
    let freeMemoryMiB: Int64
    let diskFreeBytes: Int64
    let minFreeDiskBytes: Int64
    // Absent on Node daemons older than the percentage caps.
    let maxMemoryPercent: Int?
    let maxCpuPercent: Int?
    let maxDiskPercent: Int?
    let resourceCaps: ResourceCaps?
    let pressure: String
    let ladderRung: Int
    let governor: String
    let jobs: [LocalJobSummary]
    let observedAt: Int64
}
