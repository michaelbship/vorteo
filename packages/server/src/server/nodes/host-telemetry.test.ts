import { describe, expect, it } from "vitest";
import {
  collectHostTelemetry,
  parseDarwinVmStatAvailableBytes,
  parseLinuxMemAvailableBytes,
} from "./host-telemetry.js";

describe("host-telemetry", () => {
  it("parses macOS vm_stat output into available memory bytes", () => {
    const sample = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               100000.",
      "Pages active:                             500000.",
      "Pages inactive:                           200000.",
      "Pages speculative:                         10000.",
      "Pages purgeable:                           40000.",
    ].join("\n");
    expect(parseDarwinVmStatAvailableBytes(sample)).toBe((100000 + 200000 + 10000 + 40000) * 16384);
    expect(parseDarwinVmStatAvailableBytes("unrelated")).toBeNull();
  });

  it("parses Linux /proc/meminfo MemAvailable bytes", () => {
    const sample =
      "MemTotal:       65536000 kB\nMemFree:        1000000 kB\nMemAvailable:   48000000 kB\n";
    expect(parseLinuxMemAvailableBytes(sample)).toBe(48000000 * 1024);
    expect(parseLinuxMemAvailableBytes("MemTotal: 1024 kB\n")).toBeNull();
  });

  it("collects live Host RAM, disk, and processor load", async () => {
    const telemetry = await collectHostTelemetry({ bypassCache: true });
    expect(telemetry.cpuCores).toBeGreaterThanOrEqual(1);
    expect(telemetry.totalMemoryMiB).toBeGreaterThan(0);
    expect(telemetry.availableMemoryMiB).toBeGreaterThanOrEqual(0);
    expect(telemetry.availableMemoryMiB).toBeLessThanOrEqual(telemetry.totalMemoryMiB);
    expect(telemetry.diskFreeBytes).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(telemetry.load1)).toBe(true);
    expect(Number.isFinite(telemetry.load5)).toBe(true);
  });
});
