"""GTK companion embedded in the Linux tray. Only the parent controls the Node."""
import base64
import json
import math
import os
from pathlib import Path
import subprocess
import shutil
import sys
import tempfile
import threading
import time

import cairo
import gi

gi.require_foreign("cairo")
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk, Pango

if not Gtk.init_check()[0]:
    sys.exit(1)
if sys.argv[1] == "--probe":
    sys.exit(0)

STATE = Path(sys.argv[1]).absolute()
UNIT = sys.argv[2]
AUDIT = STATE / "audit" / "events.jsonl"
PREFS = STATE / "tray-sections.json"
WIDTH = 416
SECTIONS = ("Stats", "Jobs", "History", "Preferences")

CSS = b"""
#monitor, #monitor * {
  font-family: "Inter", "Cantarell", "DejaVu Sans", sans-serif; font-size: 12px;
  color: #f3efed; text-shadow:none; box-shadow:none; min-height:0; min-width:0;
}
#monitor { background: #262323; border: 1px solid #4c4847; border-radius:16px; }
#monitor .card { background:#322f2e; border-radius:12px; }
#monitor .tile { background:#403c3a; border-radius:8px; padding:9px; }
#monitor .title { font-size:15px; font-weight:800; }
#monitor .name { font-size:14px; font-weight:700; }
#monitor .muted { color:#bcb4b1; font-size:11px; }
#monitor .tiny { color:#c5bcb8; font-weight:bold; font-size:9px; }
#monitor .bold { font-weight:bold; font-size:11px; }
#monitor .mono { font-family:monospace; font-size:10px; }
#monitor .cmd { font-family:monospace; font-weight:bold; font-size:11px; }
#monitor .pill { border-radius:14px; background:#474140; padding:3px 7px; color:#d0c8c4; font-weight:bold; font-size:11px; }
#monitor .green { color:#51df83; }
#monitor .blue { color:#4ab2ff; }
#monitor .amber { color:#ffad52; }
#monitor .red { color:#ff7775; }
#monitor .pill.green { background:#334736; }
#monitor .pill.blue { background:#2b4052; }
#monitor .pill.amber { background:#51412f; }
#monitor .pill.red { background:#53312f; }
#monitor button { padding:5px 8px; background:#393534; border:0; border-radius:7px; }
#monitor button label { font-weight:600; font-size:11px; }
#monitor button.clear { padding:0; background:transparent; }
#monitor button.section { padding:0 12px; background:transparent; border-radius:12px; }
#monitor button:hover { background:rgba(255,255,255,.08); }
#monitor button:disabled { opacity:.48; }
#monitor button.pause { background:#ba5917; padding:8px 12px; }
#monitor button.resume { background:#24834d; padding:8px 5px; }
#monitor button.stop-jobs { background:#c42e30; padding:8px 5px; }
#monitor button.resume label, #monitor button.stop-jobs label { font-size:12px; font-weight:bold; color:#fff; }
#monitor button.pause label { font-size:13px; font-weight:bold; color:#fff; }
#monitor button.pause:hover, #monitor button.resume:hover, #monitor button.stop-jobs:hover { opacity:.88; }
#monitor separator { background:#544f4c; min-height:1px; min-width:1px; }
#monitor progressbar trough, #monitor progressbar progress { min-height:4px; background:#514d4b; border:0; border-radius:4px; }
#monitor progressbar progress { background:#279ff4; }
#monitor progressbar.amber progress { background:#ffa33d; }
#monitor progressbar.red progress { background:#ff6562; }
#monitor switch { background:#5b5654; border-radius:13px; padding:2px; }
#monitor switch:checked { background:#157de1; }
#monitor switch slider { background:#fff; border-radius:50%; min-width:15px; min-height:15px; }
#monitor .setting { min-width:24px; padding:2px; }
#monitor scrollbar slider { background:#706966; min-width:4px; }
"""


def send(action, **fields):
    print(json.dumps(dict(Action=action, **fields)), flush=True)


def style(widget, classes):
    if "pill" in classes.split():
        widget.set_valign(Gtk.Align.CENTER)
    for name in classes.split():
        widget.get_style_context().add_class(name)
    return widget


def box(vertical=False, gap=6, classes=""):
    return style(Gtk.Box(orientation=Gtk.Orientation.VERTICAL if vertical else Gtk.Orientation.HORIZONTAL,
                         spacing=gap), classes)


def put(parent, child, expand=False):
    parent.pack_start(child, expand, expand, 0)
    return child


def inset(widget, x, y):
    widget.set_margin_start(x)
    widget.set_margin_end(x)
    widget.set_margin_top(y)
    widget.set_margin_bottom(y)
    return widget


def label(text, classes="", clip=False):
    item = style(Gtk.Label(label=str(text), xalign=0), classes)
    if clip:
        item.set_ellipsize(Pango.EllipsizeMode.END)
        item.set_tooltip_text(str(text))
    return item


def chip(text, color=""):
    return label(text, "pill " + color)


def button(text, action, classes="", enabled=True):
    b = style(Gtk.Button(label=text, sensitive=enabled), classes)
    b.connect("clicked", lambda *_: action())
    return b


def clear(parent):
    for child in parent.get_children():
        child.destroy()


def scroll(child, limit):
    view = Gtk.ScrolledWindow()
    view.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
    view.set_propagate_natural_height(True)
    view.set_max_content_height(limit)
    view.add(child)
    return view


def age(seconds):
    seconds = max(0, int(seconds))
    if seconds < 60:
        return f"{seconds}s"
    if seconds < 3600:
        return f"{seconds // 60}m {seconds % 60}s"
    if seconds < 86400:
        return f"{seconds // 3600}h {seconds // 60 % 60}m"
    return f"{seconds // 86400}d"


def disk_size(n):
    if n >= 1e12:
        return f"{n / 1e12:.1f} TB"
    if n >= 1e9:
        return f"{n / 1e9:.0f} GB"
    return f"{n // 1000000} MB"


def memory(n):
    return f"{n / 1024:.1f} GiB" if n >= 1024 else f"{n} MiB"


def color(fraction):
    return "red" if fraction >= .90 else "amber" if fraction >= .75 else "blue"


def dial(title, fraction):
    def draw(widget, cr):
        cr.translate(widget.get_allocated_width() / 2, 14)
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        cr.set_line_width(2.5)
        cr.set_source_rgb(.35, .32, .31)
        cr.arc(0, 0, 12, math.pi, 2 * math.pi)
        cr.stroke()
        angle = math.pi * (1 + max(0, min(1, fraction)))
        cr.set_source_rgb(*{"blue": (.09, .62, 1), "amber": (1, .62, .21),
                           "red": (1, .32, .3)}[color(fraction)])
        cr.arc(0, 0, 12, math.pi, angle)
        cr.stroke()
        cr.set_source_rgb(.95, .93, .92)
        cr.set_line_width(1.5)
        cr.move_to(0, 0)
        cr.line_to(8 * math.cos(angle), 8 * math.sin(angle))
        cr.stroke()

    gauge = box(True, 1)
    gauge.set_valign(Gtk.Align.CENTER)
    canvas = put(gauge, Gtk.DrawingArea())
    canvas.set_size_request(32, 16)
    canvas.connect("draw", draw)
    put(gauge, label(title, "tiny")).set_xalign(.5)
    gauge.set_tooltip_text(f"{title} {fraction:.0%}")
    gauge.get_accessible().set_name(gauge.get_tooltip_text())
    return gauge


def reverse_lines(file):
    # Only scan back through the submission of the oldest visible job.
    end = file.seek(0, os.SEEK_END)
    rest = b""
    while end:
        size = min(end, 65536)
        end -= size
        file.seek(end)
        lines = (file.read(size) + rest).split(b"\n")
        rest = lines.pop(0)
        yield from reversed(lines)
    if rest:
        yield rest


def recent_jobs():
    exits, pending, submissions = [], set(), {}
    with AUDIT.open("rb") as file:
        for line in reverse_lines(file):
            if not line:
                continue
            record = json.loads(line)["record"]
            event = record["event"]
            job = event.get("jobId")
            if not job:
                continue
            action = event["action"]
            cancelled = event.get("metadata", {}).get("state") == "cancelled"
            if len(exits) < 20 and job not in pending and (
                    action == "exec.exit" or action == "exec.cancel" and cancelled):
                exits.append((record, cancelled))
                pending.add(job)
            elif action == "exec.submit" and job in pending and event["decision"] == "allowed":
                submissions[job] = record
                pending.remove(job)
            if len(exits) == 20 and not pending:
                break
    rows = []
    for record, cancelled in exits:
        event = record["event"]
        job = event["jobId"]
        submit = submissions.get(job, {})
        start = submit.get("event", {})
        success = event.get("exitCode") == 0 and event["decision"] == "allowed"
        result = "Cancelled" if cancelled else f"Exit {event['exitCode']}" if "exitCode" in event else "Failed"
        tint = "amber" if cancelled else "green" if success else "red"
        ms = event.get("metadata", {}).get("durationMs")
        duration = ""
        if ms and ms.isdecimal():
            duration = f"{ms} ms" if int(ms) < 1000 else f"{int(ms)/1000:.1f} s"
        elif "ts" in submit and submit["ts"] <= record["ts"]:
            duration = age((record["ts"] - submit["ts"]) / 1e9) + " elapsed"
        host = event.get("hostId") or start.get("hostId", "Unknown Host")
        rows.append((start.get("commandSummary") or job, result, tint, duration, host, record["ts"] / 1e9))
    return rows


def read_audit():
    # Verify exactly the bytes displayed, including when a job completes during verification.
    data = AUDIT.read_bytes()
    rows = []
    valid = True
    for line in data.splitlines():
        raw = line.decode("utf-8", errors="replace")
        try:
            record = json.loads(line)["record"]
            event = record["event"]
            stamp = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(record["ts"] / 1e9))
            summary = next((event[key] for key in ("commandSummary", "path", "reason", "jobId", "hostId")
                            if event.get(key)), "")
            rows.append((stamp, event["action"], event["decision"], str(summary), raw))
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError, OSError):
            valid = False
            rows.append(("", "Unreadable entry", "", "", raw))
    message = "Could not verify signatures or checkpoint"
    if rows and valid:
        try:
            with tempfile.TemporaryDirectory() as folder:
                snapshot = Path(folder) / "events.jsonl"
                snapshot.write_bytes(data)
                result = subprocess.run([STATE / "current", "audit", "verify", "--log", snapshot,
                                         "--cert", STATE / "node.crt", "--checkpoint", AUDIT.with_name("head.json")],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
                if AUDIT.read_bytes() != data:
                    message = "Log changed. Refresh to verify the new records."
                elif result.returncode == 0:
                    message = "Signatures and checkpoint verified"
        except (OSError, subprocess.TimeoutExpired):
            message = "Node verifier unavailable"
    return message, rows


def read_log():
    if not UNIT:
        raise ValueError("Invalid systemd unit name")
    if not shutil.which("journalctl"):
        return "Install the systemd journal tools to read the Node service log."
    result = subprocess.run(["journalctl", "--user", "-u", UNIT, "-n", "1000", "--no-pager"],
                            timeout=8, capture_output=True, text=True, errors="replace")
    return result.stdout or result.stderr or "No journal entries"


def background(read, deliver):
    def run():
        try:
            value = read()
        except (OSError, ValueError, TypeError, AttributeError, KeyError, OverflowError, subprocess.TimeoutExpired) as error:
            value = error
        GLib.idle_add(deliver, value)
    threading.Thread(target=run, daemon=True).start()


def viewer(parent, audit):
    window = Gtk.Dialog(title="Vorteo Node Audit" if audit else "Vorteo Node Log",
                        transient_for=parent, modal=True)
    window.set_default_size(780, 520)
    body = window.get_content_area()
    body.set_spacing(8)
    body.set_border_width(12)
    top = put(body, box())
    message = put(top, label("", clip=True), True)
    refresh = put(top, button("Refresh", lambda: load()))
    text = Gtk.TextView(editable=False, monospace=True, wrap_mode=Gtk.WrapMode.CHAR)
    if audit:
        query = put(body, Gtk.SearchEntry(placeholder_text="Search all audit records"))
        store = Gtk.ListStore(str, str, str, str, str)
        filtered = store.filter_new()
        filtered.set_visible_func(lambda model, it, *_: query.get_text().casefold() in model[it][4].casefold())
        query.connect("search-changed", lambda *_: filtered.refilter())
        table = Gtk.TreeView(model=filtered)
        for index, title in enumerate(["Time", "Action", "Decision", "Details"]):
            cell = Gtk.CellRendererText(ellipsize=Pango.EllipsizeMode.END)
            column = Gtk.TreeViewColumn(title, cell, text=index)
            column.set_min_width((160, 130, 90, 150)[index])
            column.set_expand(index == 3)
            table.append_column(column)

        def select(selection):
            model, it = selection.get_selected()
            text.get_buffer().set_text(model[it][4] if it else "")
        table.get_selection().connect("changed", select)
        put(body, scroll(table, 280), True)
    put(body, scroll(text, 140 if audit else 430), True)

    def display(value):
        if not window.get_visible():
            return
        refresh.set_sensitive(True)
        if isinstance(value, Exception):
            message.set_text(str(value))
        elif audit:
            status, rows = value
            message.set_text(f"{status} · {len(rows)} records")
            for row in reversed(rows):
                store.append(row)
            table.get_selection().select_path(0)
        else:
            message.set_text(UNIT)
            text.get_buffer().set_text(value)

    def load():
        refresh.set_sensitive(False)
        text.get_buffer().set_text("")
        if audit:
            store.clear()
        message.set_text("Verifying…" if audit else "Loading…")
        background(read_audit if audit else read_log, display)

    window.show_all()
    load()
    window.run()
    window.destroy()


def tile(title, value, detail, fraction=None, tint="blue"):
    cell = box(True, 4, "tile")
    put(cell, label(title, "muted"))
    put(cell, label(value, "name", True))
    if fraction is not None:
        bar = put(cell, style(Gtk.ProgressBar(), tint))
        bar.set_fraction(max(0, min(1, fraction)))
    put(cell, label(detail, "muted", True), True).set_valign(Gtk.Align.END)
    return cell


def stats(snapshot, summary, content):
    s = snapshot["Status"]
    power = s["power"]
    on_battery = power["onBattery"]
    battery = "BAT" if on_battery else "AC"
    if power["hasBattery"] and power["batteryPercent"] >= 0:
        battery += f" {power['batteryPercent']}%"
    mem = 1 - s["freeMemoryMiB"] / max(1, s["totalMemoryMiB"])
    load = s["load1"] / max(1, s["cpuCores"])
    total = snapshot["DiskTotal"]
    free = s["diskFreeBytes"]
    disk = 1 - free / total if total > 0 else None
    if content is None:
        put(summary, dial("RAM", mem))
        put(summary, dial("CPU", load))
        put(summary, dial("DISK", disk) if disk is not None else chip(disk_size(free) + " free"))
        put(summary, chip(battery, "amber" if on_battery else "green"))
        return
    grid = put(content, Gtk.Grid(row_spacing=8, column_spacing=8, column_homogeneous=True))
    pressure = {"critical": "red", "degraded": "amber"}.get(s["pressure"], "blue")
    grid.attach(tile("Memory", memory(s["freeMemoryMiB"]) + " free",
                     "of " + memory(s["totalMemoryMiB"]), mem, pressure), 0, 0, 1, 1)
    grid.attach(tile("System Load", f"{s['load1']:.2f}", f"{s['cpuCores']} cores · 5m {s['load5']:.2f}",
                     load, color(load)), 1, 0, 1, 1)
    low = s["minFreeDiskBytes"] > 0 and free <= s["minFreeDiskBytes"]
    storage = tile("Disk", disk_size(free) + " free", "of " + disk_size(total) if total else "Capacity unavailable",
                   disk, "red" if low else color(disk or 0))
    if s["minFreeDiskBytes"]:
        storage.set_tooltip_text("Minimum free space: " + disk_size(s["minFreeDiskBytes"]))
    grid.attach(storage, 0, 1, 1, 1)
    detail = "Pauses on battery" if s["pauseOnBattery"] else "Runs on battery & AC"
    if s["batteryPaused"]:
        detail = "Queue on hold"
    elif snapshot["Awake"]:
        detail = "Idle sleep inhibited"
    elif s.get("keepAwakeOnAC") and not on_battery:
        detail = "Idle lock unavailable"
    grid.attach(tile("Power", battery, detail), 1, 1, 1, 1)


def job_row(command, details, elapsed, tint, name=None):
    line = box(gap=8)
    put(line, label("●", tint))
    body = put(line, box(True, 3), True)
    title = put(body, box())
    # Live jobs lead with their short title; the command moves to its own row.
    put(title, label(command if name is None else name, "cmd" if name is None else "bold", True), True)
    put(title, label(elapsed, "mono " + tint))
    if name is not None:
        put(body, label(command, "cmd", True))
    put(body, label(details, "muted", True))
    return inset(line, 3, 8)


def job_list(rows, max_height):
    listing = box(True, 0)
    for row in rows:
        put(listing, row)
        put(listing, Gtk.Separator())
    return scroll(listing, max_height)


def live_job(job, hosts, now):
    running = job["state"] == "running"
    tint = "green" if running else "amber"
    start = job.get("startedAt") if running else job["createdAt"]
    elapsed = ("" if running else "Wait ") + age(now - start) if start else ""
    details = [job["state"].capitalize()]
    if job["priority"] not in ("", "normal"):
        details.append(job["priority"])
    if job["rssMiB"]:
        details.append(memory(job["rssMiB"]))
    if job["cpuTimeSec"] >= .1:
        details.append(f"{job['cpuTimeSec']:.1f}s CPU")
    if job.get("hostId"):
        details.append(hosts.get(job["hostId"], job["hostId"]))
    return job_row(job["command"] or job["jobId"], " · ".join(details), elapsed, tint,
                   job.get("title") or "Untitled job")


def jobs(s, summary, content, monitor):
    running, queued = s["activeJobs"], s["queuedJobs"]
    paused = s["localPaused"] or s["batteryPaused"] or s["draining"]
    put(summary, chip(f"{running} running", "blue" if running else ""))
    put(summary, chip(f"{queued} queued", "amber" if queued else ""))
    put(summary, chip("Paused" if paused else "Active", "amber" if paused else "green"))
    if content is None:
        return
    resume = s["localPaused"]
    if resume:
        actions = put(content, box(gap=8))
        actions.set_homogeneous(True)
        put(actions, button("▶  Resume Job Queue", lambda: send("pause", Enabled=False), "resume"), True)
        ids = [job["jobId"] for job in s.get("jobs", []) if job["state"] in ("running", "paused")]
        enabled = bool(s.get("canCancelRunning") and ids and len(ids) == running)
        stop = put(actions, button("■  Cancel Running Jobs",
                                  lambda: monitor.modal(lambda: monitor.cancel_running(ids)),
                                  "stop-jobs", enabled), True)
        if not s.get("canCancelRunning"):
            stop.set_tooltip_text("Update Vorteo Node to cancel running jobs")
    else:
        pause = put(content, button("Ⅱ   Pause Job Queue", lambda: send("pause", Enabled=True), "pause"))
        pause.get_child().set_xalign(0)
    if s["batteryPaused"] or s["draining"]:
        put(content, label("Held on battery" if s["batteryPaused"] else "Draining for the Host", "muted"))
    if s.get("jobs"):
        hosts = {p["hostId"]: p["label"] for p in s.get("peers", [])}
        put(content, job_list([live_job(job, hosts, s["observedAt"]) for job in s["jobs"]], 150))
    text = "No active or queued jobs"
    if running or queued or s.get("jobs"):
        text = f"Node RAM {memory(s['workerRssMiB'])}" if s["workerRssMiB"] else ""
    meta = put(content, inset(box(), 3, 2))
    put(meta, label(text, "muted"), True)
    put(meta, Gtk.Image.new_from_icon_name("avatar-default-symbolic", Gtk.IconSize.MENU))
    put(meta, label(s["profile"], "muted", True))


def cap_estimates(s):
    caps = s["resourceCaps"]
    cores, total = s["cpuCores"], caps["diskTotalBytes"]
    used = max(0, total - s["diskFreeBytes"])

    def ram(pct):
        cap = min(caps["memoryCapMiB"], s["totalMemoryMiB"] * pct // 100)
        return f"About {memory(cap)} of {memory(s['totalMemoryMiB'])} · jobs hold {memory(caps['memoryUsedMiB'])} now"

    def cpu(pct):
        slowed = f" · {caps['cpuThrottledJobs']} slowed" if caps["cpuThrottledJobs"] else ""
        return f"About {cores * pct / 100:.1f} of {cores} cores · jobs use {caps['cpuUsedCores']:.1f} now" + slowed

    def disk(pct):
        if not total:
            return "Disk size unavailable"
        limit = total // 100 * pct
        if pct < 100 and used >= limit:
            return f"Disk is {used / total:.0%} full, past this cap: jobs are refused until space is freed"
        room = "No cap" if pct >= 100 else "Jobs stop at " + disk_size(limit)
        return f"{room} of {disk_size(total)} · {used / total:.0%} full now"

    return [("maxMemoryPercent", "Max RAM for jobs", 10, ram),
            ("maxCpuPercent", "Max CPU for jobs", 10, cpu),
            ("maxDiskPercent", "Max disk fullness", 50, disk)]


def cap_sliders(s, content):
    for key, text, low, estimate in cap_estimates(s):
        value = s.get(key) or 100
        row = put(content, inset(box(True, 2), 2, 2))
        head = put(row, box())
        put(head, label(text, "bold"), True)
        shown = put(head, label("", "bold"))
        detail = label("", "muted", True)
        scale = put(row, Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, low, 100, 5))
        scale.set_draw_value(False)
        scale.set_value(value)
        scale.get_accessible().set_name(text)
        put(row, detail)

        def show(control, shown=shown, detail=detail, estimate=estimate):
            pct = int(control.get_value())
            shown.set_text("No cap" if pct >= 100 else f"{pct}%")
            detail.set_text(estimate(pct))
            detail.set_tooltip_text(detail.get_text())

        def commit(control, _event, key=key, value=value):
            # Send once, when the drag or key press ends.
            if int(control.get_value()) != value:
                send(key, Percent=int(control.get_value()))

        show(scale)
        scale.connect("value-changed", show)
        scale.connect("button-release-event", commit)
        scale.connect("key-release-event", commit)


def preferences(snapshot, summary, content):
    s = snapshot["Status"] or {}
    if content is not None and s.get("resourceCaps"):
        cap_sliders(s, content)
    updating = s.get("updateState") in ("checking", "draining", "applying")
    follow = "Check the Host’s signed version. Install locally on Linux."
    if not s.get("canFollowHostRelease"):
        follow = "Disabled by Node policy or a custom update source"
    elif s.get("followHostRelease") and s.get("hostReleaseAvailable"):
        follow = "Verified " + s["hostReleaseAvailable"] + " · Install locally"
    awake = "Inhibit idle sleep while the tray runs on AC power"
    if s.get("keepAwakeOnAC"):
        awake = ("On battery" if s["power"]["onBattery"] else
                 "Idle sleep inhibited" if snapshot["Awake"] else "Idle lock unavailable")
    options = [
        ("follow", "view-refresh-symbolic", "Follow Host release", follow, s.get("followHostRelease"),
         s.get("canFollowHostRelease") and not updating),
        ("battery", "battery-good-symbolic", "Pause jobs on battery power",
         "Running jobs finish. Queued jobs wait for AC.", s.get("pauseOnBattery"), True),
        ("awake", "display-brightness-symbolic", "Keep machine awake on AC power",
         awake, s.get("keepAwakeOnAC"), True),
        ("autostart", "system-shutdown-symbolic", "Auto-start & keep Node running",
         "Start the systemd user service at login", snapshot["SystemdAutoStart"], bool(UNIT)),
        ("login", "preferences-desktop-display-symbolic", "Open tray monitor at login",
         "Start the monitor with your desktop session", snapshot["TrayAutoStart"], True),
    ]
    for action, icon, text, detail, on, enabled in options:
        if on is None:
            continue
        if content is None:
            badge = Gtk.Image.new_from_icon_name(icon, Gtk.IconSize.MENU)
            badge.set_tooltip_text(text + (" · On" if on else " · Off"))
            put(summary, style(badge, "setting pill" + (" green" if on else "")))
        else:
            row = put(content, inset(box(), 2, 2))
            lines = put(row, box(True, 2), True)
            put(lines, label(text, "bold"))
            put(lines, label(detail, "muted", True))
            switch = put(row, Gtk.Switch(active=on, sensitive=bool(enabled), valign=Gtk.Align.CENTER))
            switch.get_accessible().set_name(text)
            switch.connect("notify::active", lambda control, _, key=action: send(key, Enabled=control.get_active()))


def host_card(peer):
    active = peer["connected"]
    seen = peer["lastSeenAgoSec"]
    state = "Connected" if active else "Idle" if seen >= 0 else "Waiting"
    tint = "green" if active else "amber" if seen >= 0 else "muted"
    card = box(classes="card")
    row = put(card, inset(box(gap=8), 12, 13), True)
    put(row, label("●", tint))
    put(row, label("Connected Host" if active else "Linked Host", "title"))
    put(row, Gtk.Separator(orientation=Gtk.Orientation.VERTICAL))
    right = put(row, box(True, 4), True)
    title = put(right, label(peer["label"] or peer["hostId"], "bold"))
    title.set_line_wrap(True)
    title.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR)
    title.set_max_width_chars(32)
    title.set_lines(2)
    title.set_ellipsize(Pango.EllipsizeMode.END)
    title.set_tooltip_text(title.get_text())
    bottom = put(right, box(gap=3))
    ping = f"Last ping {age(seen)} ago" if seen >= 0 else "No ping yet"
    put(bottom, label(ping, "mono muted", True), True)
    put(bottom, chip(state, tint))
    return card


def read_sections():
    try:
        saved = json.loads(PREFS.read_text())
        if isinstance(saved, list):
            return {key for key in SECTIONS if key in saved}
    except (ValueError, OSError):
        pass
    return {"Jobs"}


def save_sections(sections):
    with tempfile.TemporaryDirectory(dir=STATE) as folder:
        draft = Path(folder) / "sections.json"
        draft.write_text(json.dumps(sorted(sections)))
        draft.replace(PREFS)


def node_status(s):
    if not s:
        return "Stopped", "muted"
    if s.get("updateState") in ("checking", "draining", "applying"):
        return "Updating", "blue"
    if s["localPaused"]:
        return "Paused", "amber"
    if s["draining"]:
        return "Draining", "amber"
    if s["batteryPaused"]:
        return "Battery pause", "amber"
    return ("Working", "green") if s["activeJobs"] else ("Ready", "blue")


class Monitor(Gtk.Window):
    def __init__(self, x, y, logo):
        super().__init__(title="Vorteo Node", decorated=False, resizable=False)
        self.set_name("monitor")
        self.set_type_hint(Gdk.WindowTypeHint.UTILITY)
        self.set_skip_taskbar_hint(True)
        self.set_skip_pager_hint(True)
        self.set_keep_above(True)
        visual = self.get_screen().get_rgba_visual()
        if visual:
            self.set_visual(visual)
            if self.get_screen().is_composited():
                self.set_app_paintable(True)
                self.connect("draw", self.paint)
        display = self.get_display()
        if (x, y) in ((-1, -1), (0, 0)):
            _, x, y = display.get_default_seat().get_pointer().get_position()
        work = display.get_monitor_at_point(x, y).get_workarea()
        self.left = max(work.x + 4, min(x - WIDTH // 2, work.x + work.width - WIDTH - 4))
        self.bottom = y > work.y + work.height / 2
        self.edge = work.y + work.height - 4 if self.bottom else work.y + 4
        self.limit = work.height - 12
        self.sections = read_sections()
        self.logo = logo
        self.snapshot = {}
        self.history = []
        self.history_stamp = None
        self.dialog_open = False
        self.stack = inset(box(True, 9), 13, 13)
        self.view = scroll(self.stack, self.limit)
        self.view.set_overlay_scrolling(True)
        self.add(self.view)
        self.header = put(self.stack, box(True, 12))
        self.groups = {}
        self.last_contents = {}
        for name in SECTIONS:
            card = put(self.stack, box(True, 0, "card"))
            control = put(card, style(Gtk.Button(), "section"))
            control.set_size_request(-1, 44)
            control.get_accessible().set_name(name)
            control.connect("clicked", lambda _, key=name: self.toggle(key))
            line = box(gap=6)
            control.add(line)
            arrow = put(line, Gtk.Image())
            put(line, label(name, "title"), True)
            summary = put(line, box(gap=5))
            body = put(card, inset(box(True, 8), 11, 0))
            body.set_margin_bottom(12)
            body.set_margin_top(2)
            self.groups[name] = card, arrow, summary, body
        self.footer = put(self.stack, box(True))
        self.connect("destroy", lambda *_: Gtk.main_quit())
        self.connect("key-press-event", self.key)
        self.connect("focus-out-event", self.blur)
        self.connect("size-allocate", self.round_corners)

    def key(self, widget, event):
        if event.keyval == Gdk.KEY_Escape:
            self.close()
            return True
        return False

    def blur(self, *_):
        if not self.dialog_open:
            self.close()

    def modal(self, action):
        self.dialog_open = True
        try:
            action()
        finally:
            self.present()
            self.dialog_open = False

    def paint(self, widget, cr):
        cr.save()
        cr.set_operator(cairo.OPERATOR_CLEAR)
        cr.paint()
        cr.restore()
        w, h = self.get_allocated_width(), self.get_allocated_height()
        Gtk.render_background(self.get_style_context(), cr, 0, 0, w, h)
        Gtk.render_frame(self.get_style_context(), cr, 0, 0, w, h)
        return False

    def round_corners(self, widget, rect):
        # Give non-compositing X11 desktops the same silhouette and hit region.
        if self.get_screen().is_composited():
            return
        if not self.get_window() or (rect.width, rect.height) == getattr(self, "mask_size", None):
            return
        self.mask_size = (rect.width, rect.height)
        surface = cairo.ImageSurface(cairo.FORMAT_A1, rect.width, rect.height)
        cr = cairo.Context(surface)
        for index, (x, y) in enumerate(((rect.width-16, 16), (rect.width-16, rect.height-16),
                                        (16, rect.height-16), (16, 16))):
            cr.arc(x, y, 16, (index-1)*math.pi/2, index*math.pi/2)
        cr.fill()
        self.shape_combine_region(Gdk.cairo_region_create_from_surface(surface))

    def toggle(self, key):
        self.sections.symmetric_difference_update({key})
        try:
            save_sections(self.sections)
        except OSError as error:
            self.snapshot["ActionError"] = str(error)
        self.render()

    def rename(self):
        dialog = Gtk.Dialog(title="Rename Node", transient_for=self, modal=True)
        dialog.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Save", Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.OK)
        name = Gtk.Entry(text=self.snapshot["Status"]["name"], max_length=64, activates_default=True)
        dialog.get_content_area().add(inset(name, 16, 16))
        dialog.show_all()
        if dialog.run() == Gtk.ResponseType.OK and name.get_text().strip():
            send("name", Name=name.get_text().strip())
        dialog.destroy()

    def cancel_running(self, ids):
        noun = "job" if len(ids) == 1 else "jobs"
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.WARNING,
                                   text=f"Cancel {len(ids)} running {noun}?")
        dialog.format_secondary_text("Unfinished work may be lost. The queue will stay paused and queued jobs will be kept.")
        dialog.add_button("Keep Running", Gtk.ResponseType.CANCEL)
        stop = dialog.add_button("Cancel Running Jobs", Gtk.ResponseType.OK)
        stop.get_style_context().add_class("destructive-action")
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        approved = dialog.run() == Gtk.ResponseType.OK
        dialog.destroy()
        if approved:
            send("cancel-running", JobIDs=ids)

    def confirm(self, action):
        s = self.snapshot["Status"]
        count = s["activeJobs"] + s["queuedJobs"]
        title = "Restart" if action == "restart" else "Quit"
        if count or action == "quit":
            dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.WARNING,
                                       text=title + " Vorteo Node?")
            detail = "This stops the Node and its tray monitor." if action == "quit" else ""
            if count:
                detail = (f"{s['activeJobs']} running jobs would continue without supervision or results. "
                          f"{s['queuedJobs']} queued jobs would be dropped.")
            dialog.format_secondary_text(detail)
            dialog.add_buttons("Cancel", Gtk.ResponseType.CANCEL, title, Gtk.ResponseType.OK)
            dialog.set_default_response(Gtk.ResponseType.CANCEL)
            approved = dialog.run() == Gtk.ResponseType.OK
            dialog.destroy()
            if not approved:
                return
        send(action, ConfirmedJobs={"Active": s["activeJobs"], "Queued": s["queuedJobs"]})

    def copy(self, b):
        clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        clipboard.set_text(self.snapshot["Hostname"], -1)
        clipboard.store()
        # Preserve clipboard ownership on desktops without a clipboard manager.
        if any(shutil.which(tool) for tool in ("wl-copy", "xclip", "xsel")):
            send("copy")
        b.set_label("Copied")

    def render_header(self, s):
        clear(self.header)
        head = put(self.header, box(gap=9))
        put(head, Gtk.Image.new_from_pixbuf(self.logo))
        names = put(head, box(True, 2), True)
        title = put(names, box())
        put(title, label(s.get("name") or "Vorteo Node", "name", True), True)
        if s:
            edit = put(title, button("✎", lambda: self.modal(self.rename), "clear"))
            edit.set_tooltip_text("Rename Node")
        put(head, chip(*node_status(s)))
        if not s:
            put(names, label("Daemon offline", "muted"))
            put(self.header, button("Start Node", lambda: send("start"), "resume", bool(UNIT)))
            return
        endpoint = s.get("endpoint") or s["listenAddr"]
        put(names, label(f"v{s['version']} · {endpoint}", "muted", True))
        for peer in s.get("peers", []):
            put(self.header, host_card(peer))
        if not s.get("peers"):
            put(self.header, inset(label("No Host linked · Pair from Settings > System > Nodes", "muted"), 6, 8))

    def render_history(self, summary, content):
        if not self.history:
            put(summary, chip("No completed jobs" if self.history == [] else "Unavailable"))
        else:
            for tint, word in (("green", "ok"), ("red", "failed"), ("amber", "stopped")):
                count = sum(row[2] == tint for row in self.history)
                if count or tint != "amber":
                    put(summary, chip(f"{count} {word}", tint))
            elapsed = int(time.time() - self.history[0][-1])
            put(summary, chip("Now" if elapsed < 60 else age(elapsed).split()[0] + " ago"))
        if content is not None:
            if self.history:
                rows = []
                for command, result, tint, duration, host, finished in self.history:
                    details = " · ".join(filter(None, (duration, host, age(time.time()-finished) + " ago")))
                    rows.append(job_row(command, details, result, tint))
                put(content, job_list(rows, 194))
            put(content, button("Open full audit log", lambda: self.modal(lambda: viewer(self, True))))

    def render_footer(self, s):
        clear(self.footer)
        error = self.snapshot["ActionError"] or s.get("updateError")
        if error:
            put(self.footer, label(error, "red", True))
        line = put(self.footer, box(gap=5))
        repo = put(line, button("↗", lambda: Gtk.show_uri_on_window(self, "https://github.com/terran-labs/vorteo", 0)))
        repo.set_tooltip_text("Vorteo on GitHub")
        copy = put(line, Gtk.Button(label="Copy hostname", sensitive=bool(self.snapshot["Hostname"])))
        copy.connect("clicked", self.copy)
        put(line, button("Log", lambda: self.modal(lambda: viewer(self, False)), enabled=bool(UNIT)))
        can_stop = bool(UNIT) and s.get("updateState") not in ("checking", "draining", "applying")
        if s:
            put(line, button("Restart", lambda: self.modal(lambda: self.confirm("restart")), enabled=can_stop))
        put(line, box(), True)
        if s and can_stop:
            put(line, button("Quit", lambda: self.modal(lambda: self.confirm("quit")), "clear"))
        else:
            put(line, button("Quit tray", lambda: send("tray-quit"), "clear"))

    def render(self):
        s = self.snapshot["Status"] or {}
        self.render_header(s)
        for name, (card, arrow, summary, body) in self.groups.items():
            expanded = name in self.sections
            # Preserve keyboard focus and scroll position when a poll only changes telemetry.
            if name == "Preferences":
                state = (expanded, self.snapshot["SystemdAutoStart"], self.snapshot["TrayAutoStart"],
                         self.snapshot["Awake"], s.get("power"), s.get("updateState"), s.get("pauseOnBattery"),
                         s.get("keepAwakeOnAC"), s.get("canFollowHostRelease"), s.get("followHostRelease"),
                         s.get("hostReleaseAvailable"), s.get("maxMemoryPercent"), s.get("maxCpuPercent"),
                         s.get("maxDiskPercent"))
                if self.last_contents.get(name) == state and not self.snapshot["ActionError"]:
                    continue
                self.last_contents[name] = state
            scrolls = [child for child in body if isinstance(child, Gtk.ScrolledWindow)]
            offset = scrolls[0].get_vadjustment().get_value() if scrolls else 0
            clear(summary)
            clear(body)
            arrow.set_from_icon_name("go-down-symbolic" if expanded else "go-next-symbolic", Gtk.IconSize.MENU)
            content = body if expanded else None
            if name == "Stats" and s:
                stats(self.snapshot, summary, content)
            elif name == "Jobs" and s:
                jobs(s, summary, content, self)
            elif name == "History":
                self.render_history(summary, content)
            elif name == "Preferences":
                preferences(self.snapshot, summary, content)
            card.show_all()
            if offset:
                for child in body:
                    if isinstance(child, Gtk.ScrolledWindow):
                        GLib.idle_add(child.get_vadjustment().set_value, offset)
            body.set_visible(expanded)
            card.set_visible(bool(s) or name in ("History", "Preferences"))
        self.render_footer(s)
        self.header.show_all()
        self.footer.show_all()
        self.stack.show()
        self.view.get_child().show()
        self.view.show()
        height = min(self.limit, self.stack.get_preferred_height_for_width(WIDTH - 2)[1] + 2)
        self.view.set_size_request(WIDTH, height)
        self.resize(WIDTH, height)
        self.move(self.left, self.edge - height if self.bottom else self.edge)
        if not self.get_visible():
            self.show()
            self.present()

    def receive(self, snapshot):
        if self.dialog_open:
            return
        self.snapshot = snapshot
        try:
            info = AUDIT.stat()
            stamp = (info.st_ino, info.st_size, info.st_mtime_ns)
        except OSError:
            self.history = None
            self.history_stamp = None
        else:
            if stamp != self.history_stamp:
                self.history_stamp = stamp

                def update(value):
                    if self.history_stamp == stamp:
                        self.history = None if isinstance(value, Exception) else value
                        self.render()
                background(recent_jobs, update)
        self.render()


def main():
    css = Gtk.CssProvider()
    css.load_from_data(CSS)
    Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    loader = GdkPixbuf.PixbufLoader.new_with_type("png")
    loader.write(base64.b64decode(sys.argv[5]))
    loader.close()
    panel = Monitor(int(sys.argv[3]), int(sys.argv[4]), loader.get_pixbuf().scale_simple(24, 24, GdkPixbuf.InterpType.BILINEAR))

    def listen():
        for line in sys.stdin:
            GLib.idle_add(panel.receive, json.loads(line))
        GLib.idle_add(Gtk.main_quit)

    threading.Thread(target=listen, daemon=True).start()
    Gtk.main()


if __name__ == "__main__":
    main()
