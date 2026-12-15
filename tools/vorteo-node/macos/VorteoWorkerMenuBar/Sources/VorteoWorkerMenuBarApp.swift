import AppKit
import SwiftUI

@main
struct VorteoWorkerMenuBarApp: App {
    @StateObject private var vm = WorkerViewModel()

    var body: some Scene {
        MenuBarExtra {
            WorkerPopoverView(vm: vm)
                .frame(width: 344)
        } label: {
            HStack(spacing: 3) {
                Image(systemName: vm.menuBarIconName)
                if let badge = vm.menuBarBadgeText {
                    Text(badge)
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                }
            }
        }
        .menuBarExtraStyle(.window)
    }
}

struct WorkerPopoverView: View {
    @ObservedObject var vm: WorkerViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerSection

            Divider()

            if let st = vm.status, vm.isReachable {
                telemetryGrid(st)

                if !st.jobs.isEmpty {
                    jobsSection(st.jobs)
                }

                queueControlSection(st)
            } else {
                offlineSection
            }

            Divider()

            preferencesSection

            Divider()

            footerSection
        }
        .padding(14)
    }

    // MARK: - Header

    private var headerSection: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(statusColor.opacity(0.16))
                    .frame(width: 32, height: 32)
                Image(systemName: vm.menuBarIconName)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(statusColor)
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(vm.status?.name ?? "Vorteo Worker")
                        .font(.system(size: 13.5, weight: .semibold))
                        .lineLimit(1)
                    if let ver = vm.status?.version {
                        Text("v\(ver)")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                    }
                }
                Text(subtitleText)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer()

            Text(statusLabel)
                .font(.system(size: 11, weight: .medium))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(statusColor.opacity(0.15))
                .foregroundStyle(statusColor)
                .clipShape(Capsule())
        }
    }

    // MARK: - Telemetry Grid

    private func telemetryGrid(_ st: LocalStatusResponse) -> some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                MetricTile(
                    title: "Active / Queued",
                    value: "\(st.activeJobs) / \(st.queuedJobs)",
                    detail: st.workerRssMiB > 0
                        ? "Worker RAM \(formatMiB(st.workerRssMiB))"
                        : "\(st.activePeers) linked \(st.activePeers == 1 ? "Host" : "Hosts")",
                    accent: st.activeJobs > 0 ? .green : (st.queuedJobs > 0 ? .orange : .secondary)
                )

                let loadFraction = st.cpuCores > 0 ? min(1.0, st.load1 / Double(st.cpuCores)) : 0
                MetricTile(
                    title: "System Load",
                    value: String(format: "%.2f", st.load1),
                    detail: "\(st.cpuCores) cores · 5m \(String(format: "%.2f", st.load5))",
                    accent: loadFraction > 0.85 ? .red : (loadFraction > 0.55 ? .orange : .blue),
                    progress: loadFraction
                )
            }

            HStack(spacing: 8) {
                let usedMiB = max(0, st.totalMemoryMiB - st.freeMemoryMiB)
                let memFraction = st.totalMemoryMiB > 0 ? Double(usedMiB) / Double(st.totalMemoryMiB) : 0
                MetricTile(
                    title: "Memory & Disk",
                    value: "\(formatMiB(st.freeMemoryMiB)) free",
                    detail: "Disk \(formatBytes(st.diskFreeBytes)) free",
                    accent: st.pressure == "critical" ? .red : (st.pressure == "degraded" ? .orange : .secondary),
                    progress: memFraction
                )

                MetricTile(
                    title: "Power",
                    value: powerTitle(st.power),
                    detail: powerDetail(st),
                    accent: st.batteryPaused ? .orange : (st.power.onBattery ? .yellow : .green)
                )
            }
        }
    }

    // MARK: - Active & Queued Jobs

    private func jobsSection(_ jobs: [LocalJobSummary]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("JOBS")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.secondary)

            VStack(spacing: 5) {
                ForEach(jobs.prefix(4)) { job in
                    HStack(spacing: 8) {
                        Circle()
                            .fill(job.state == "running" ? Color.green : Color.orange)
                            .frame(width: 7, height: 7)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(job.command.isEmpty ? job.jobId : job.command)
                                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                .lineLimit(1)
                            Text("\(job.state) · \(job.priority)")
                                .font(.system(size: 10))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        if job.rssMiB > 0 {
                            Text(formatMiB(job.rssMiB))
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(Color.primary.opacity(0.04))
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
            }
        }
    }

    // MARK: - Queue Controls

    private func queueControlSection(_ st: LocalStatusResponse) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(action: { vm.toggleManualPause() }) {
                HStack {
                    Image(systemName: st.draining ? "play.fill" : "pause.fill")
                    Text(st.draining ? "Resume Job Queue" : "Pause Job Queue")
                        .font(.system(size: 12.5, weight: .semibold))
                    Spacer()
                    if vm.isBusy {
                        ProgressView().controlSize(.small)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(st.draining ? .green : .orange)
            .disabled(vm.isBusy)

            if st.batteryPaused {
                HStack(spacing: 6) {
                    Image(systemName: "battery.50percent")
                        .foregroundStyle(.orange)
                    Text("Queue auto-paused while on battery power.")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    // MARK: - Offline

    private var offlineSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("The background Worker daemon is not running or has not opened its local control socket yet.")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Button(action: { vm.startOrRestartWorker() }) {
                HStack {
                    Image(systemName: "play.circle.fill")
                    Text("Start Worker Daemon")
                        .font(.system(size: 12.5, weight: .semibold))
                    Spacer()
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(vm.isBusy)
        }
    }

    // MARK: - Preferences

    private var preferencesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("PREFERENCES")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.secondary)

            Toggle(
                isOn: Binding(
                    get: { vm.status?.pauseOnBattery ?? false },
                    set: { vm.setPauseOnBattery($0) }
                )
            ) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Pause jobs on battery power")
                        .font(.system(size: 12))
                    Text("Hold queued jobs when unplugged; resume on AC")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
            }
            .toggleStyle(.switch)
            .controlSize(.small)
            .disabled(!vm.isReachable || vm.isBusy)

            Toggle(
                isOn: Binding(
                    get: { vm.workerAutoStart },
                    set: { vm.setWorkerAutoStart($0) }
                )
            ) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Auto-start & keep Worker running")
                        .font(.system(size: 12))
                    Text("LaunchAgent RunAtLoad & KeepAlive on login")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
            }
            .toggleStyle(.switch)
            .controlSize(.small)
            .disabled(vm.isBusy)

            Toggle(
                isOn: Binding(
                    get: { vm.menuBarAutoStart },
                    set: { vm.setMenuBarAutoStart($0) }
                )
            ) {
                Text("Open menu bar icon at login")
                    .font(.system(size: 12))
            }
            .toggleStyle(.switch)
            .controlSize(.small)
        }
    }

    // MARK: - Footer

    private var footerSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let toast = vm.copiedToast {
                Text(toast)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.green)
            } else if let err = vm.lastError, vm.isReachable {
                Text(err)
                    .font(.system(size: 10.5))
                    .foregroundStyle(.red)
                    .lineLimit(2)
            }

            HStack(spacing: 8) {
                Button("Copy Endpoint") { vm.copyEndpoint() }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                Button("Log") { vm.openDaemonLog() }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                Button("Restart") { vm.startOrRestartWorker() }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(vm.isBusy)

                Spacer()

                Button("Quit") { NSApplication.shared.terminate(nil) }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: - Helpers

    private var statusColor: Color {
        guard vm.isReachable, let st = vm.status else { return .secondary }
        if st.draining || st.batteryPaused { return .orange }
        if st.activeJobs > 0 { return .green }
        return .blue
    }

    private var statusLabel: String {
        guard vm.isReachable, let st = vm.status else { return "Stopped" }
        if st.draining { return "Paused" }
        if st.batteryPaused { return "Battery Pause" }
        if st.activeJobs > 0 { return "Working" }
        return "Ready"
    }

    private var subtitleText: String {
        guard let st = vm.status else { return "Daemon offline" }
        let gov = st.governor != "none" ? " · \(st.governor)" : ""
        return "\(vm.displayEndpoint) · \(st.profile)\(gov)"
    }

    private func powerTitle(_ p: PowerStatus) -> String {
        if !p.hasBattery { return "AC Power" }
        if p.onBattery {
            return p.batteryPercent >= 0 ? "Battery \(p.batteryPercent)%" : "On Battery"
        }
        return p.batteryPercent >= 0 ? "AC (\(p.batteryPercent)%)" : "AC Power"
    }

    private func powerDetail(_ st: LocalStatusResponse) -> String {
        if st.batteryPaused { return "Auto-paused on battery" }
        if st.pauseOnBattery { return "Pauses when unplugged" }
        return "Runs on battery & AC"
    }

    private func formatMiB(_ mib: Int64) -> String {
        if mib >= 1024 {
            return String(format: "%.1f GiB", Double(mib) / 1024.0)
        }
        return "\(mib) MiB"
    }

    private func formatBytes(_ bytes: Int64) -> String {
        let gib = Double(bytes) / (1024.0 * 1024.0 * 1024.0)
        if gib >= 1024 {
            return String(format: "%.1f TiB", gib / 1024.0)
        }
        if gib >= 1 {
            return String(format: "%.0f GiB", gib)
        }
        return "\(bytes / (1024 * 1024)) MiB"
    }
}

private struct MetricTile: View {
    let title: String
    let value: String
    let detail: String
    let accent: Color
    var progress: Double? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: 13.5, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .lineLimit(1)
            if let p = progress {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.primary.opacity(0.08))
                        Capsule().fill(accent.opacity(0.85))
                            .frame(width: max(2, geo.size.width * min(1, max(0, p))))
                    }
                }
                .frame(height: 4)
            }
            Text(detail)
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.04))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}
