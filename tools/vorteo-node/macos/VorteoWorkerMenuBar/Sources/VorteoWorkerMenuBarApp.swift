import AppKit
import SwiftUI

enum BrandAssets {
    /// Loads the monochrome Vorteo logo as a macOS template NSImage for the menu bar
    /// so it adapts automatically to light and dark menu bars.
    static func menuBarLogo(size: CGFloat = 17) -> NSImage? {
        guard let url = Bundle.main.url(forResource: "vorteo-dark", withExtension: "png"),
              let src = NSImage(contentsOf: url)
        else {
            return nil
        }
        let resized = NSImage(size: NSSize(width: size, height: size))
        resized.lockFocus()
        NSGraphicsContext.current?.imageInterpolation = .high
        src.draw(
            in: NSRect(x: 0, y: 0, width: size, height: size),
            from: NSRect(origin: .zero, size: src.size),
            operation: .sourceOver,
            fraction: 1.0
        )
        resized.unlockFocus()
        resized.isTemplate = true
        return resized
    }

    /// Loads the full-color Vorteo logo for the popover header.
    static func colorLogo() -> NSImage? {
        guard let url = Bundle.main.url(forResource: "vorteo-color", withExtension: "png") else {
            return nil
        }
        return NSImage(contentsOf: url)
    }
}

@main
struct VorteoWorkerMenuBarApp: App {
    @NSApplicationDelegateAdaptor(MenuBarController.self) private var controller

    init() {
        // Single-instance guard: prevent duplicate menu bar icons if launched again manually or via LaunchAgent.
        let myPID = ProcessInfo.processInfo.processIdentifier
        if let bundleID = Bundle.main.bundleIdentifier {
            let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
                .filter { $0.processIdentifier != myPID }
            if !others.isEmpty {
                exit(0)
            }
        }
    }

    var body: some Scene {
        Settings { EmptyView() }
    }
}

@MainActor
final class MenuBarController: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private lazy var vm = WorkerViewModel()
    private var item: NSStatusItem?
    private var panel: MonitorPanel?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let item = NSStatusBar.system.statusItem(withLength: 36)
        self.item = item
        guard let button = item.button else { return }
        button.target = self
        button.action = #selector(toggleMonitor)
        button.setAccessibilityLabel("Vorteo Node")
        let label = StatusLabelView(rootView: StatusLabel(vm: vm) { [weak item] width in
            item?.length = ceil(width) + 18
        })
        button.addSubview(label)
        label.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: button.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: button.centerYAnchor)
        ])
    }

    @objc private func toggleMonitor() {
        if let panel {
            panel.close()
            return
        }
        guard let button = item?.button, let window = button.window,
              let screen = window.screen else { return }
        let anchor = window.convertToScreen(button.convert(button.bounds, to: nil))
        let panel = MonitorPanel(vm: vm, anchor: anchor, visibleFrame: screen.visibleFrame)
        self.panel = panel
        panel.delegate = self
        panel.makeKeyAndOrderFront(nil)
    }

    func windowDidResignKey(_ notification: Notification) {
        panel?.close()
    }

    func windowWillClose(_ notification: Notification) {
        panel = nil
    }
}

// Let the status button receive clicks across the logo and the live badges.
private final class StatusLabelView: NSHostingView<StatusLabel> {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private struct StatusLabel: View {
    @ObservedObject var vm: WorkerViewModel
    let onWidth: (CGFloat) -> Void
    private let templateLogo = BrandAssets.menuBarLogo()

    var body: some View {
        HStack(spacing: 3) {
            if let logo = templateLogo {
                Image(nsImage: logo)
                    .opacity(vm.isReachable ? 1.0 : 0.45)
            } else {
                Image(systemName: vm.menuBarIconName)
            }

            if !vm.isReachable {
                Image(systemName: "slash.circle")
                    .font(.system(size: 10, weight: .semibold))
            } else if let st = vm.status, st.isLocallyPaused || st.draining {
                Image(systemName: "pause.fill")
                    .font(.system(size: 9, weight: .bold))
            } else if let st = vm.status, st.batteryPaused {
                Image(systemName: "battery.50percent")
                    .font(.system(size: 10, weight: .semibold))
            }

            if let badge = vm.menuBarBadgeText {
                Text(badge)
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .monospacedDigit()
            }
        }
        .fixedSize()
        .background(GeometryReader { proxy in
            Color.clear
                .onAppear { onWidth(proxy.size.width) }
                .onChange(of: proxy.size.width, perform: onWidth)
        })
    }
}

// Own the frame instead of letting MenuBarExtra resize around its old center.
// AppKit's origin is the lower left, so every height change must also move y.
final class MonitorPanel: NSPanel {
    private let top: CGFloat
    private let availableHeight: CGFloat

    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { close() }

    init(vm: WorkerViewModel, anchor: NSRect, visibleFrame: NSRect) {
        let width: CGFloat = 416
        top = min(anchor.minY, visibleFrame.maxY) - 4
        availableHeight = max(1, top - visibleFrame.minY - 8)
        let x = max(visibleFrame.minX + 4, min(anchor.midX - width / 2, visibleFrame.maxX - width - 4))
        let height = min(440, availableHeight)
        super.init(contentRect: NSRect(x: x, y: top - height, width: width, height: height),
                   styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        animationBehavior = .none
        level = .popUpMenu
        collectionBehavior = [.transient, .moveToActiveSpace, .fullScreenAuxiliary]

        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let content = WorkerPopoverView(vm: vm) { [weak self] height in
            DispatchQueue.main.async { self?.fitContent(height) }
        }
        .background(.regularMaterial, in: shape)
        .clipShape(shape)
        .overlay(shape.strokeBorder(.primary.opacity(0.16), lineWidth: 0.5))
        let hosting = NSHostingView(rootView: content)
        hosting.sizingOptions = []
        contentView = hosting
    }

    private func fitContent(_ height: CGFloat) {
        guard height > 0 else { return }
        var next = frame
        next.size.height = min(ceil(height), availableHeight)
        next.origin.y = top - next.height
        guard next != frame else { return }
        setFrame(next, display: true, animate: false)
        invalidateShadow()
    }
}

struct WorkerPopoverView: View {
    @ObservedObject var vm: WorkerViewModel
    @State private var isEditingName = false
    @State private var draftName = ""
    @AppStorage("vorteo.monitor.stats") private var statsExpanded = false
    @AppStorage("vorteo.monitor.jobs") private var jobsExpanded = true
    @AppStorage("vorteo.monitor.history") private var historyExpanded = false
    @AppStorage("vorteo.monitor.preferences") private var preferencesExpanded = false
    @FocusState private var isNameFieldFocused: Bool
    @StateObject private var history = AuditHistory()
    let onHeight: (CGFloat) -> Void
    private let headerLogo = BrandAssets.colorLogo()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 9) {
                headerSection.padding(.bottom, 4)
                if let st = vm.status, vm.isReachable {
                    hostConnectionSection(st).padding(.bottom, 3)
                    accordion("Stats", expanded: $statsExpanded) {
                        if !statsExpanded { statsSummary(st) }
                    } content: {
                        telemetryGrid(st)
                    }
                    accordion("Jobs", expanded: $jobsExpanded) {
                        let paused = st.isLocallyPaused || st.batteryPaused || st.draining
                        chip("\(st.activeJobs) running", st.activeJobs > 0 ? .blue : .secondary)
                        chip("\(st.queuedJobs) queued", st.queuedJobs > 0 ? .orange : .secondary)
                        chip(paused ? "Paused" : "Active", paused ? .orange : .green)
                    } content: {
                        queueControlSection(st)
                        queueDetails(st)
                    }
                } else {
                    offlineSection
                }
                accordion("History", expanded: $historyExpanded) {
                    historySummary
                } content: {
                    historyRows
                }
                accordion("Preferences", expanded: $preferencesExpanded) {
                    if !preferencesExpanded {
                        if vm.isReachable {
                            if let follows = vm.status?.followHostRelease {
                                settingIcon("arrow.triangle.2.circlepath", "Follow Host release", follows)
                            }
                            settingIcon("battery.75percent", "Pause on battery", vm.status?.pauseOnBattery == true)
                            settingIcon("cup.and.saucer.fill", "Keep awake", vm.status?.isKeepAwakeOnAC == true)
                        }
                        settingIcon("power", "Auto-start Node", vm.workerAutoStart)
                        settingIcon("menubar.rectangle", "Open monitor at login", vm.menuBarAutoStart)
                    }
                } content: {
                    preferenceRows
                }
                footerSection.padding(.top, 4)
            }
            .padding(14)
            .background(GeometryReader { proxy in
                Color.clear
                    .onAppear { onHeight(proxy.size.height) }
                    .onChange(of: proxy.size.height, perform: onHeight)
            })
        }
        .task(id: vm.status?.observedAt) { await history.refresh() }
    }

    private func accordion<Summary: View, Content: View>(
        _ title: String, expanded: Binding<Bool>,
        @ViewBuilder summary: () -> Summary, @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { expanded.wrappedValue.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: expanded.wrappedValue ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .bold)).foregroundStyle(.secondary).frame(width: 12)
                    Text(title).font(.system(size: 15, weight: .bold, design: .rounded))
                    Spacer(minLength: 2)
                    summary()
                }
                .padding(.horizontal, 12)
                .frame(height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(expanded.wrappedValue ? "Collapse section" : "Expand section")
            if expanded.wrappedValue {
                VStack(alignment: .leading, spacing: 9) { content() }
                    .padding(.horizontal, 11).padding(.bottom, 12)
            }
        }
        .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func chip(_ title: String, _ tint: Color) -> some View {
        Text(title).font(.system(size: 11, weight: .semibold, design: .rounded)).monospacedDigit()
            .lineLimit(1).minimumScaleFactor(0.85).foregroundStyle(tint)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(tint.opacity(0.14), in: Capsule())
    }

    private func settingIcon(_ symbol: String, _ title: String, _ enabled: Bool) -> some View {
        let tint: Color = enabled ? .green : .secondary
        let description = title + (enabled ? " on" : " off")
        return Image(systemName: symbol).font(.system(size: 12, weight: .semibold))
            .foregroundStyle(tint).frame(width: 30, height: 22)
            .background(tint.opacity(enabled ? 0.15 : 0.06), in: Capsule())
            .help(description).accessibilityLabel(description)
    }

    @ViewBuilder
    private func statsSummary(_ st: LocalStatusResponse) -> some View {
        let disk = DiskUsage(st)
        dial("RAM", 1 - Double(st.freeMemoryMiB) / Double(max(1, st.totalMemoryMiB)), "Memory used")
        dial("CPU", st.load1 / Double(max(1, st.cpuCores)), "One-minute load per core")
        if let used = disk.used {
            dial("DISK", used, "Disk used")
        } else {
            chip(disk.free, .secondary)
        }
        let p = st.power
        chip(p.hasBattery ? "\(p.onBattery ? "BAT" : "AC") \(p.batteryPercent)%" : "AC", p.onBattery ? .orange : .green)
    }

    private func dial(_ label: String, _ fraction: Double, _ description: String) -> some View {
        let value = max(0, min(1, fraction))
        let tint: Color = value >= 0.9 ? .red : (value >= 0.75 ? .orange : .blue)
        let details = "\(description) \(Int(fraction * 100))%"
        return VStack(spacing: 2) {
            ZStack(alignment: .top) {
                Circle().trim(from: 0.5, to: 1)
                    .stroke(.secondary.opacity(0.23), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                Circle().trim(from: 0.5, to: 0.5 + value * 0.5)
                    .stroke(tint, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                Capsule().fill(.primary).frame(width: 1.5, height: 9)
                    .rotationEffect(.degrees(180 * value - 90), anchor: .bottom).offset(y: 3)
            }
            .frame(width: 24, height: 24).frame(height: 14, alignment: .top)
            Text(label).font(.system(size: 8, weight: .bold)).foregroundStyle(.secondary)
        }
        .frame(width: 34).accessibilityElement(children: .ignore).accessibilityLabel(details).help(details)
    }

    private func age(_ date: Date) -> String {
        let seconds = max(0, Int(-date.timeIntervalSinceNow))
        if seconds < 60 { return "just now" }
        if seconds < 3600 { return "\(seconds / 60)m ago" }
        if seconds < 86400 { return "\(seconds / 3600)h ago" }
        return "\(seconds / 86400)d ago"
    }

    @ViewBuilder private var historySummary: some View {
        if let latest = history.jobs.first {
            let ok = history.jobs.filter(\.succeeded).count
            let cancelled = history.jobs.filter(\.cancelled).count
            chip("\(ok) ok", .green)
            chip("\(history.jobs.count - ok - cancelled) failed", .red)
            if cancelled > 0 { chip("\(cancelled) stopped", .orange) }
            chip(age(latest.finished), .secondary)
        } else {
            chip(history.unavailable ? "Unavailable" : "No completed jobs", .secondary)
        }
    }

    private var historyRows: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(history.jobs) { job in
                let host = vm.status?.linkedPeers.first(where: { $0.hostId == job.host })?.label ?? job.host
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: job.cancelled ? "minus.circle" : (job.succeeded ? "checkmark" : "xmark"))
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(job.cancelled ? Color.orange : (job.succeeded ? .green : .red))
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: job.command).font(.system(size: 12, design: .monospaced))
                            .lineLimit(2).textSelection(.enabled).help(job.command)
                        HStack(spacing: 5) {
                            Text([job.result, job.duration].filter { !$0.isEmpty }.joined(separator: " · "))
                            Text("·")
                            Text(verbatim: host).lineLimit(1).truncationMode(.middle).help(host).layoutPriority(-1)
                            Spacer(minLength: 0)
                            Text(age(job.finished)).help(job.finished.formatted())
                        }
                        .font(.system(size: 11)).foregroundStyle(.secondary)
                    }
                }
                Divider()
            }
            Button(action: history.openAudit) {
                Label("Open full audit log", systemImage: "checkmark.shield")
            }
            .buttonStyle(.link)
        }
    }

    // MARK: - Header & Configurable Node Nickname

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                if let logo = headerLogo {
                    Image(nsImage: logo)
                        .resizable()
                        .interpolation(.high)
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 30, height: 30)
                        .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                        .opacity(vm.isReachable ? 1.0 : 0.5)
                } else {
                    ZStack {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(statusColor.opacity(0.16))
                            .frame(width: 30, height: 30)
                        Image(systemName: vm.menuBarIconName)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(statusColor)
                    }
                }

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(vm.status?.name ?? "Vorteo Node")
                            .font(.system(size: 13.5, weight: .semibold))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if vm.isReachable {
                            Button(action: {
                                draftName = vm.status?.name ?? ""
                                isEditingName.toggle()
                                if isEditingName {
                                    NSApp.activate(ignoringOtherApps: true)
                                    isNameFieldFocused = true
                                }
                            }) {
                                Image(systemName: isEditingName ? "xmark.circle.fill" : "pencil")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                            .help("Set a nickname for this machine")
                        }
                    }
                    Text(subtitleText)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 6)

                Text(statusLabel)
                    .font(.system(size: 11, weight: .semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(statusColor.opacity(0.18))
                    .foregroundStyle(statusColor)
                    .clipShape(Capsule())
            }

            if isEditingName && vm.isReachable {
                HStack(spacing: 6) {
                    TextField("Nickname for this machine", text: $draftName)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12))
                        .focused($isNameFieldFocused)
                        .onSubmit {
                            saveDraftName()
                        }

                    Button("Save") {
                        saveDraftName()
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .disabled(
                        vm.isBusy || draftName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )

                    Button("Cancel") {
                        isEditingName = false
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
    }

    private func saveDraftName() {
        let trimmed = draftName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        vm.setNodeName(trimmed)
        isEditingName = false
    }

    // MARK: - Host Connection Status & Last Ping

    private func hostConnectionSection(_ st: LocalStatusResponse) -> some View {
        VStack(spacing: 6) {
            if st.linkedPeers.isEmpty {
                hostRow("No Host linked", tint: .secondary) {
                    Text("Pair from Settings > System > Nodes")
                        .font(.system(size: 11)).foregroundStyle(.secondary)
                }
            }
            ForEach(st.linkedPeers) { peer in
                let seen = peer.lastSeenAgoSec >= 0
                let tint: Color = peer.connected ? .green : (seen ? .orange : .secondary)
                let state = peer.connected ? "Connected" : (seen ? "Idle" : "Waiting")
                hostRow(peer.connected ? "Connected Host" : "Linked Host", tint: tint) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(peer.label)
                            .font(.system(size: 11, weight: .semibold))
                            .lineLimit(1).minimumScaleFactor(0.87).help(peer.label)
                        HStack(spacing: 4) {
                            Text(seen ? "Last ping \(WorkerViewModel.formatElapsedPing(peer.lastSeenAgoSec))" : "No ping yet")
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                            Text(state)
                                .font(.system(size: 9.5, weight: .semibold))
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(tint.opacity(0.16), in: Capsule())
                                .foregroundStyle(tint).fixedSize()
                        }
                    }
                }
            }
        }
    }

    private func hostRow<Detail: View>(_ title: String, tint: Color, @ViewBuilder detail: () -> Detail) -> some View {
        HStack(spacing: 9) {
            HStack(spacing: 7) {
                Circle().fill(tint).frame(width: 7, height: 7)
                Text(title).font(.system(size: 15, weight: .bold, design: .rounded))
                    .lineLimit(1).minimumScaleFactor(0.9)
            }
            .frame(width: 130, alignment: .leading)
            Divider()
            detail().frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: 36)
        .padding(.horizontal, 12).padding(.vertical, 14)
        .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    // MARK: - Upper 2x2 Telemetry Cards (Memory / System Load, Disk / Power)

    private func telemetryGrid(_ st: LocalStatusResponse) -> some View {
        let disk = DiskUsage(st)
        let usedMiB = max(0, st.totalMemoryMiB - st.freeMemoryMiB)
        let memFraction = st.totalMemoryMiB > 0 ? Double(usedMiB) / Double(st.totalMemoryMiB) : 0
        let loadFraction = st.cpuCores > 0 ? min(1.0, st.load1 / Double(st.cpuCores)) : 0

        return VStack(spacing: 8) {
            HStack(spacing: 8) {
                MetricTile(
                    title: "Memory",
                    value: "\(formatMiB(st.freeMemoryMiB)) free",
                    detail: "of \(formatMiB(st.totalMemoryMiB))",
                    accent: st.pressure == "critical" ? .red : (st.pressure == "degraded" ? .orange : .blue),
                    progress: memFraction
                )

                MetricTile(
                    title: "System Load",
                    value: String(format: "%.2f", st.load1),
                    detail: "\(st.cpuCores) cores · 5m \(String(format: "%.2f", st.load5))",
                    accent: loadFraction > 0.85 ? .red : (loadFraction > 0.55 ? .orange : .blue),
                    progress: loadFraction
                )
            }
            .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 8) {
                MetricTile(
                    title: "Disk",
                    value: disk.free,
                    detail: disk.capacity,
                    accent: disk.tint,
                    progress: disk.used
                )
                .help(disk.hint)

                MetricTile(
                    title: "Power",
                    value: powerTitle(st.power),
                    detail: powerDetail(st),
                    accent: st.batteryPaused ? .orange : (st.power.onBattery ? .yellow : .green)
                )
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - Jobs

    private func queueDetails(_ st: LocalStatusResponse) -> some View {
        VStack(spacing: 0) {
            if st.jobs.count > 3 {
                ScrollView { jobRows(st) }.frame(height: 200)
            } else if !st.jobs.isEmpty {
                jobRows(st)
            }
            HStack(spacing: 4) {
                if st.jobs.isEmpty {
                    Text("No active or queued jobs")
                } else if st.workerRssMiB > 0 {
                    Text("Node RAM \(formatMiB(st.workerRssMiB))")
                }
                Spacer()
                Image(systemName: "person")
                Text(st.profile).lineLimit(1)
            }
            .font(.system(size: 10.5))
            .foregroundStyle(.secondary)
            .padding(.top, st.jobs.isEmpty ? 4 : 9)
        }
        .padding(.horizontal, 3)
    }

    private func jobRows(_ st: LocalStatusResponse) -> some View {
        let peerLabels = Dictionary(uniqueKeysWithValues: st.linkedPeers.map { ($0.hostId, $0.label) })
        let nowSec = max(st.observedAt, Int64(Date().timeIntervalSince1970))
        return VStack(spacing: 0) {
            ForEach(st.jobs) { job in
                jobRow(job, nowSec: nowSec, peerLabels: peerLabels)
                Divider()
            }
        }
    }

    private func jobRow(
        _ job: LocalJobSummary,
        nowSec: Int64,
        peerLabels: [String: String]
    ) -> some View {
        let dotColor: Color = {
            switch job.state {
            case "running": return .green
            case "paused": return .yellow
            default: return .orange
            }
        }()
        let durationText: String = {
            if job.state == "running", let started = job.startedAt, started > 0 {
                return formatJobDuration(max(0, nowSec - started))
            }
            if job.createdAt > 0 {
                return "Wait \(formatJobDuration(max(0, nowSec - job.createdAt)))"
            }
            return job.state
        }()
        let details: String = {
            var parts: [String] = [job.state.capitalized]
            if !job.priority.isEmpty && job.priority != "normal" {
                parts.append(job.priority)
            }
            if job.rssMiB > 0 {
                parts.append(formatMiB(job.rssMiB))
            }
            if job.cpuTimeSec >= 0.1 {
                parts.append(String(format: "%.1fs CPU", job.cpuTimeSec))
            }
            if let hostId = job.hostId, let label = peerLabels[hostId], !label.isEmpty {
                parts.append(label)
            }
            return parts.joined(separator: " · ")
        }()

        return HStack(alignment: .center, spacing: 8) {
            Circle()
                .fill(dotColor)
                .frame(width: 7, height: 7)

            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(job.title?.isEmpty == false ? job.title! : "Untitled job")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(job.title?.isEmpty == false ? .primary : .secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)

                    Spacer(minLength: 4)

                    Text(durationText).fixedSize()
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(dotColor)
                }

                Text(job.command.isEmpty ? job.jobId : job.command)
                    .font(.system(size: 10, design: .monospaced))
                    .lineLimit(1)
                    .truncationMode(.middle)

                Text(details)
                    .font(.system(size: 9.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .padding(.vertical, 9)
    }

    private func formatJobDuration(_ seconds: Int64) -> String {
        if seconds < 60 { return "\(seconds)s" }
        let mins = seconds / 60
        let remSec = seconds % 60
        if mins < 60 { return "\(mins)m \(remSec)s" }
        let hours = mins / 60
        let remMin = mins % 60
        return "\(hours)h \(remMin)m"
    }

    // MARK: - Queue Controls (high-contrast readable action button)

    private func queueButton(_ title: String, icon: String, color: Color,
                             compact: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: compact ? 5 : 8) {
                Image(systemName: icon).font(.system(size: compact ? 10 : 12, weight: .bold))
                Text(title).font(.system(size: compact ? 12 : 12.5, weight: .semibold))
                    .lineLimit(1).minimumScaleFactor(0.85)
                if !compact {
                    Spacer()
                    if vm.isBusy { ProgressView().controlSize(.small).tint(.white) }
                }
            }
            .foregroundStyle(.white)
            .padding(.horizontal, compact ? 6 : 12)
            .frame(maxWidth: .infinity, minHeight: 31)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(color))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.5))
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
    }

    private func queueControlSection(_ st: LocalStatusResponse) -> some View {
        let isPaused = st.isLocallyPaused
        let bgColor = isPaused
            ? Color(red: 0.13, green: 0.54, blue: 0.31)
            : Color(red: 0.72, green: 0.35, blue: 0.08)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                queueButton(isPaused ? "Resume Job Queue" : "Pause Job Queue",
                            icon: isPaused ? "play.fill" : "pause.fill", color: bgColor,
                            compact: isPaused, action: vm.toggleManualPause)
                if isPaused {
                    let ids = st.runningJobIDs
                    queueButton("Cancel Running Jobs", icon: "stop.fill",
                                color: Color(red: 0.77, green: 0.18, blue: 0.19), compact: true) {
                        vm.confirmCancelRunningJobs(ids)
                    }
                    .disabled(st.canCancelRunning != true || ids.isEmpty || ids.count != st.activeJobs)
                    .help(st.canCancelRunning == true ? "Cancel running jobs and leave queued jobs paused" : "Update Vorteo Node to cancel running jobs")
                }
            }
            .disabled(vm.isBusy)

            if st.draining {
                HStack(spacing: 6) {
                    Image(systemName: "network.slash")
                        .foregroundStyle(.orange)
                    Text("Drained remotely by a linked Host.")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
            }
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
            Text("The background Vorteo Node daemon is stopped or has not opened its local control socket yet.")
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Button(action: { vm.startOrRestartWorker() }) {
                HStack(spacing: 8) {
                    Image(systemName: "play.circle.fill")
                        .font(.system(size: 13, weight: .semibold))
                    Text("Start Node Daemon")
                        .font(.system(size: 12.5, weight: .semibold))
                    Spacer()
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Color(red: 0.13, green: 0.45, blue: 0.78))
                )
            }
            .buttonStyle(.plain)
            .disabled(vm.isBusy)
        }
    }

    // MARK: - Preferences (flush right-aligned switches)

    @ViewBuilder
    private var resourceCapRows: some View {
        if let st = vm.status, let caps = st.resourceCaps,
           let ram = st.maxMemoryPercent, let cpu = st.maxCpuPercent, let disk = st.maxDiskPercent {
            let disabled = !vm.isReachable || vm.isBusy
            PreferenceSliderRow(
                title: "Max RAM for jobs", percent: ram, range: 10...100, disabled: disabled,
                estimate: { pct in
                    let cap = pct >= 100 ? caps.memoryCapMiB : min(caps.memoryCapMiB, st.totalMemoryMiB * Int64(pct) / 100)
                    let allowed = pct >= 100 && ram < 100 ? "No cap" : "About \(formatMiB(cap))"
                    return "\(allowed) of \(formatMiB(st.totalMemoryMiB)) · jobs hold \(formatMiB(caps.memoryUsedMiB)) now"
                },
                commit: { vm.setResourceCap("maxMemoryPercent", percent: $0) }
            )
            PreferenceSliderRow(
                title: "Max CPU for jobs", percent: cpu, range: 10...100, disabled: disabled,
                estimate: { pct in
                    let cores = Double(st.cpuCores) * Double(pct) / 100
                    let slowed = caps.cpuThrottledJobs > 0 ? " · \(caps.cpuThrottledJobs) slowed" : ""
                    return String(format: "About %.1f of %d cores · jobs use %.1f now", cores, st.cpuCores, caps.cpuUsedCores) + slowed
                },
                commit: { vm.setResourceCap("maxCpuPercent", percent: $0) }
            )
            PreferenceSliderRow(
                title: "Max disk fullness", percent: disk, range: 50...100, disabled: disabled,
                estimate: { pct in
                    let total = caps.diskTotalBytes
                    guard total > 0 else { return "Disk size unavailable" }
                    let used = max(0, total - st.diskFreeBytes)
                    let usedPct = Int((Double(used) / Double(total) * 100).rounded())
                    let limit = total / 100 * Int64(pct)
                    if pct < 100 && used >= limit {
                        return "Disk is \(usedPct)% full, past this cap: jobs are refused until space is freed"
                    }
                    let room = pct >= 100 ? "No cap" : "Jobs stop at \(DiskUsage.size(limit))"
                    return "\(room) of \(DiskUsage.size(total)) · \(usedPct)% full now"
                },
                commit: { vm.setResourceCap("maxDiskPercent", percent: $0) }
            )
        }
    }

    @ViewBuilder
    private var preferenceRows: some View {
        resourceCapRows
        Group {
            PreferenceSwitchRow(
                title: "Pause jobs on battery power",
                subtitle: "Holds queued jobs when unplugged (running jobs finish)",
                isOn: Binding(
                    get: { vm.status?.pauseOnBattery ?? false },
                    set: { vm.setPauseOnBattery($0) }
                ),
                disabled: !vm.isReachable || vm.isBusy
            )

            PreferenceSwitchRow(
                title: "Keep machine awake on AC power",
                subtitle: keepAwakeSubtitle,
                isOn: Binding(
                    get: { vm.status?.isKeepAwakeOnAC ?? false },
                    set: { vm.setKeepAwakeOnAC($0) }
                ),
                disabled: !vm.isReachable || vm.isBusy
            )

            if let status = vm.status, status.followHostRelease != nil {
                PreferenceSwitchRow(
                    title: "Follow Host release",
                    subtitle: status.canFollowHostRelease == true
                        ? "Install the Host’s signed Node release when idle"
                        : "Node policy or a custom update source prevents following",
                    isOn: Binding(
                        get: { vm.status?.followHostRelease ?? false },
                        set: { vm.setFollowHostRelease($0) }
                    ),
                    disabled: !vm.isReachable || vm.isBusy || status.isUpdating || status.canFollowHostRelease != true
                )
            }

            PreferenceSwitchRow(
                title: "Auto-start & keep Node running",
                subtitle: workerAutoStartSubtitle,
                isOn: Binding(
                    get: { vm.workerAutoStart },
                    set: { vm.setWorkerAutoStart($0) }
                ),
                disabled: vm.isBusy
            )

            PreferenceSwitchRow(
                title: "Open menu bar monitor at login",
                subtitle: vm.menuBarDisabledInSystemSettings
                    ? "Disabled in launchd (launchctl disable)"
                    : "LaunchAgent RunAtLoad on login",
                isOn: Binding(
                    get: { vm.menuBarAutoStart },
                    set: { vm.setMenuBarAutoStart($0) }
                ),
                disabled: false
            )
        }
    }

    private var workerAutoStartSubtitle: String {
        if vm.workerDisabledInSystemSettings { return "Disabled in launchd (launchctl disable)" }
        switch vm.workerAutoStartPending {
        case .turnsOn:
            return "Takes effect at next login, or after Restart in this menu"
        case .turnsOff:
            return "Still kept running until next login, or after Restart in this menu"
        case .none:
            return "LaunchAgent RunAtLoad & KeepAlive on login"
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

            HStack(spacing: 6) {
                FooterGitHubButton()

                FooterTextButton(title: "Copy hostname", disabled: false) {
                    vm.copyHostname()
                }

                FooterTextButton(title: "Log", disabled: false) {
                    vm.openDaemonLog()
                }

                FooterTextButton(title: "Restart", disabled: vm.isBusy) {
                    vm.confirmAndRestartWorker()
                }

                Spacer()

                FooterTextButton(title: "Quit", disabled: false, plain: true) {
                    vm.confirmAndQuitAll()
                }
            }
        }
    }

    // MARK: - Helpers

    private var statusColor: Color {
        guard vm.isReachable, let st = vm.status else { return .secondary }
        if st.isUpdating { return .purple }
        if st.isLocallyPaused || st.draining || st.batteryPaused { return .orange }
        if st.activeJobs > 0 { return .green }
        return .blue
    }

    private var statusLabel: String {
        guard vm.isReachable, let st = vm.status else { return "Stopped" }
        if st.isUpdating { return "Updating" }
        if st.isLocallyPaused { return "Paused" }
        if st.draining { return "Remote Drain" }
        if st.batteryPaused { return "Battery Pause" }
        if st.activeJobs > 0 { return "Working" }
        return "Ready"
    }

    private var subtitleText: String {
        guard let st = vm.status else { return "Daemon offline" }
        let gov = st.governor != "none" ? " · \(st.governor)" : ""
        return "v\(st.version) · \(vm.displayEndpoint)\(gov)"
    }

    private func powerTitle(_ p: PowerStatus) -> String {
        if !p.hasBattery { return "AC Power" }
        if p.onBattery {
            return p.batteryPercent >= 0 ? "Battery \(p.batteryPercent)%" : "On Battery"
        }
        return p.batteryPercent >= 0 ? "AC (\(p.batteryPercent)%)" : "AC Power"
    }

    /// Reasons the Mac would stay awake on AC regardless of this node's own assertion, read from
    /// `pmset -g`, `pmset -g custom` and `pmset -g assertions` by the daemon.
    private func otherAwakeReasons(_ pol: SystemPowerPolicy?) -> [String] {
        guard let pol else { return [] }
        var reasons: [String] = []
        if pol.sleepDisabled == true { reasons.append("system sleep disabled") }
        if pol.acSleepDisabled { reasons.append("AC sleep set to never") }
        if let n = pol.externalAwakeHolders, n > 0 {
            let names = (pol.externalAwakeHolderNames ?? []).prefix(2).joined(separator: ", ")
            let label = n == 1 ? "1 other app preventing sleep" : "\(n) other apps preventing sleep"
            reasons.append(names.isEmpty ? label : "\(label) (\(names)\(n > 2 ? ", …" : ""))")
        }
        return reasons
    }

    /// States two separate facts: whether this node's own assertion is held and verified in
    /// `pmset -g assertions`, and whether macOS would stay awake anyway and why.
    private var keepAwakeSubtitle: String {
        guard let st = vm.status else {
            return "Holds a PreventSystemSleep assertion while on AC power"
        }
        let verified = st.systemPowerPolicy?.assertionVerified == true
        let others = otherAwakeReasons(st.systemPowerPolicy)
        // Two lines at most: the first reason is enough to say the Mac would stay awake anyway.
        let anyway = others.first.map { " Awake anyway: \($0)." } ?? ""
        let lidNote = " Not with the lid closed and no display."
        if st.isKeepAwakeOnAC {
            if st.power.onBattery {
                return "Released on battery; re-engages on AC power."
            }
            if verified {
                return "Assertion held (verified)." + anyway + lidNote
            }
            return "Assertion not verified yet." + anyway
        }
        if !others.isEmpty {
            return "Off. Awake on AC anyway: \(others[0])."
        }
        return "Off. Turn on to hold PreventSystemSleep on AC." + lidNote
    }

    private func powerDetail(_ st: LocalStatusResponse) -> String {
        let osAcOff = st.systemPowerPolicy?.acSleepDisabled == true
        let verified = st.systemPowerPolicy?.assertionVerified == true
        if st.batteryPaused { return "Auto-paused on battery" }
        if st.isAwakeAssertionActive && verified {
            // Short enough for the card: the Keep awake toggle below carries the detail.
            return "Kept awake (verified)"
        }
        if !st.power.onBattery && osAcOff {
            return "macOS sleep off on AC"
        }
        if st.pauseOnBattery { return "Pauses on battery" }
        return "Runs on battery & AC"
    }

    private func formatMiB(_ mib: Int64) -> String {
        if mib >= 1024 {
            return String(format: "%.1f GiB", Double(mib) / 1024.0)
        }
        return "\(mib) MiB"
    }

}

// The Node reports free bytes on its state volume. Read capacity from that same
// volume and use decimal units like Finder, including on multi-terabyte drives.
struct DiskUsage {
    let free: String
    let capacity: String
    let used: Double?
    let tint: Color
    let hint: String

    init(_ st: LocalStatusResponse) {
        let attributes = try? FileManager.default.attributesOfFileSystem(forPath: st.stateDir)
        let total = (attributes?[.systemSize] as? NSNumber)?.int64Value ?? 0
        free = Self.size(st.diskFreeBytes) + " free"
        capacity = total > 0 ? "of " + Self.size(total) : "Capacity unavailable"
        used = total > 0 ? max(0, min(1, 1 - Double(st.diskFreeBytes) / Double(total))) : nil
        let low = st.minFreeDiskBytes > 0 && st.diskFreeBytes <= st.minFreeDiskBytes
        tint = low || (used ?? 0) >= 0.9 ? .red : ((used ?? 0) >= 0.75 ? .orange : .blue)
        hint = st.minFreeDiskBytes > 0 ? "Minimum free space: " + Self.size(st.minFreeDiskBytes) : free + " " + capacity
    }

    static func size(_ bytes: Int64) -> String {
        if bytes >= 1_000_000_000_000 { return String(format: "%.1f TB", Double(bytes) / 1e12) }
        if bytes >= 1_000_000_000 { return String(format: "%.0f GB", Double(bytes) / 1e9) }
        return "\(bytes / 1_000_000) MB"
    }
}

/// A percentage cap with a live estimate of what it allows on this machine.
/// The value is sent once, when the drag ends.
private struct PreferenceSliderRow: View {
    let title: String
    let percent: Int
    let range: ClosedRange<Double>
    let disabled: Bool
    let estimate: (Int) -> String
    let commit: (Int) -> Void
    @State private var draft: Double?

    var body: some View {
        let shown = Int(draft ?? Double(percent))
        VStack(alignment: .leading, spacing: 1) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                    .font(.system(size: 12, weight: .medium))
                Spacer(minLength: 8)
                Text(shown >= 100 ? "No cap" : "\(shown)%")
                    .font(.system(size: 12, weight: .semibold))
                    .monospacedDigit()
            }
            Slider(
                value: Binding(get: { draft ?? Double(percent) }, set: { draft = $0 }),
                in: range,
                step: 5,
                onEditingChanged: { editing in
                    if !editing, let value = draft, Int(value) != percent {
                        commit(Int(value))
                    } else if !editing {
                        draft = nil
                    }
                }
            )
            .controlSize(.small)
            .disabled(disabled)
            .accessibilityLabel(title)
            Text(estimate(shown))
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onChange(of: percent) { _ in draft = nil }
    }
}

private struct PreferenceSwitchRow: View {
    let title: String
    let subtitle: String
    @Binding var isOn: Bool
    let disabled: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.system(size: 12, weight: .medium))
                Text(subtitle)
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Toggle("", isOn: $isOn)
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.small)
                .disabled(disabled)
        }
    }
}

private struct FooterTextButton: View {
    let title: String
    let disabled: Bool
    /// Text only, without the filled background (used for Quit).
    var plain: Bool = false
    let action: () -> Void
    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            if plain {
                label.foregroundStyle(isHovered && !disabled ? .primary : .secondary)
                    .frame(height: 24)
                    .contentShape(Rectangle())
            } else {
                label.foregroundStyle(.secondary)
                    .footerButtonChrome(hovered: isHovered && !disabled)
            }
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1.0)
        .onHover { hovering in
            isHovered = hovering
        }
    }

    private var label: some View {
        Text(title)
            .font(.system(size: 11.5, weight: .medium))
            .lineLimit(1)
            .fixedSize()
    }
}

private extension View {
    /// Solid muted footer button: the same fill as the telemetry and job cards, slightly
    /// stronger on hover.
    func footerButtonChrome(hovered: Bool) -> some View {
        self
            .padding(.horizontal, 8)
            .frame(height: 24)
            .background(Color.primary.opacity(hovered ? 0.10 : 0.05))
            .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}

private struct FooterGitHubButton: View {
    private static let repoURL = URL(string: "https://github.com/terran-labs/vorteo")!
    @State private var isHovered = false

    var body: some View {
        Button(action: {
            NSWorkspace.shared.open(Self.repoURL)
        }) {
            // A solid glyph reads darker than text at the same colour, so it is drawn a step
            // brighter than the muted labels to look equally bright.
            GitHubMarkShape()
                .fill(Color.primary.opacity(0.72))
                .frame(width: 14, height: 14)
                .footerButtonChrome(hovered: isHovered)
        }
        .buttonStyle(.plain)
        .help("Open terran-labs/vorteo on GitHub")
        .onHover { hovering in
            isHovered = hovering
        }
    }
}

/// Official GitHub Octocat mark normalized to a 24x24 viewBox.
private struct GitHubMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24.0
        let sy = rect.height / 24.0
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }

        var path = Path()
        path.move(to: pt(12, 0.5))
        path.addCurve(to: pt(0.5, 12.1), control1: pt(5.6, 0.5), control2: pt(0.5, 5.7))
        path.addCurve(to: pt(8.4, 23.1), control1: pt(0.5, 17.2), control2: pt(3.8, 21.6))
        path.addCurve(to: pt(9.2, 22.4), control1: pt(9.0, 23.2), control2: pt(9.2, 22.8))
        path.addLine(to: pt(9.2, 20.1))
        path.addCurve(to: pt(5.3, 18.7), control1: pt(6.0, 20.8), control2: pt(5.3, 18.7))
        path.addCurve(to: pt(3.9, 17.0), control1: pt(4.8, 17.4), control2: pt(4.0, 17.0))
        path.addCurve(to: pt(4.0, 16.5), control1: pt(2.8, 16.3), control2: pt(4.0, 16.3))
        path.addCurve(to: pt(5.8, 17.7), control1: pt(5.2, 16.6), control2: pt(5.8, 17.7))
        path.addCurve(to: pt(9.3, 18.8), control1: pt(6.8, 19.5), control2: pt(8.5, 19.0))
        path.addCurve(to: pt(10.0, 17.3), control1: pt(9.4, 18.0), control2: pt(9.7, 17.5))
        path.addCurve(to: pt(5.0, 11.7), control1: pt(7.4, 17.0), control2: pt(5.0, 16.0))
        path.addCurve(to: pt(6.2, 8.6), control1: pt(5.0, 10.5), control2: pt(5.4, 9.5))
        path.addCurve(to: pt(6.3, 5.5), control1: pt(6.1, 8.3), control2: pt(5.7, 7.1))
        path.addCurve(to: pt(9.5, 6.7), control1: pt(6.3, 5.5), control2: pt(7.3, 5.2))
        path.addCurve(to: pt(12.0, 6.4), control1: pt(10.3, 6.5), control2: pt(11.2, 6.4))
        path.addCurve(to: pt(14.5, 6.7), control1: pt(12.8, 6.4), control2: pt(13.7, 6.5))
        path.addCurve(to: pt(17.7, 5.5), control1: pt(16.7, 5.2), control2: pt(17.7, 5.5))
        path.addCurve(to: pt(17.8, 8.6), control1: pt(18.3, 7.1), control2: pt(17.9, 8.3))
        path.addCurve(to: pt(19.0, 11.7), control1: pt(18.6, 9.5), control2: pt(19.0, 10.5))
        path.addCurve(to: pt(14.0, 17.3), control1: pt(19.0, 16.0), control2: pt(16.6, 17.0))
        path.addCurve(to: pt(14.8, 19.4), control1: pt(14.4, 17.7), control2: pt(14.8, 18.4))
        path.addLine(to: pt(14.8, 22.4))
        path.addCurve(to: pt(15.6, 23.1), control1: pt(14.8, 22.8), control2: pt(15.0, 23.2))
        path.addCurve(to: pt(23.5, 12.1), control1: pt(20.2, 21.6), control2: pt(23.5, 17.2))
        path.addCurve(to: pt(12, 0.5), control1: pt(23.5, 5.7), control2: pt(18.4, 0.5))
        path.closeSubpath()
        return path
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
            Spacer(minLength: 0)
            Text(detail)
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(Color.primary.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}
