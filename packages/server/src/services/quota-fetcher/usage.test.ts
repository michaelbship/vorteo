import { describe, expect, it } from "vitest";
import {
  balanceToneFromRemaining,
  paceForecast,
  paceProjection,
  toneFromUsedPct,
  usedPctOf,
  windowFromUsedPct,
} from "./usage.js";

describe("toneFromUsedPct", () => {
  // Thresholds must match deriveTone in the app's provider-usage/tone.ts, which is what
  // the client applies when a window arrives without a tone.
  it.each([
    [69.9, "ok"],
    [70, "warning"],
    [90, "warning"],
    [90.1, "danger"],
  ])("%s%% used is %s", (usedPct, expected) => {
    expect(toneFromUsedPct(usedPct)).toBe(expected);
  });

  it("is neutral when the percentage is unknown", () => {
    expect(toneFromUsedPct(null)).toBe("default");
    expect(toneFromUsedPct(undefined)).toBe("default");
  });
});

describe("usedPctOf", () => {
  it("computes a percentage of the limit", () => {
    expect(usedPctOf(15.79, 42.5)).toBeCloseTo(37.15, 2);
  });

  it("is unknown when either side is missing", () => {
    expect(usedPctOf(null, 100)).toBeNull();
    expect(usedPctOf(50, null)).toBeNull();
  });

  // A zero limit would divide to Infinity and render as a full red bar.
  it("is unknown when the limit is zero or negative", () => {
    expect(usedPctOf(50, 0)).toBeNull();
    expect(usedPctOf(50, -1)).toBeNull();
  });
});

describe("balanceToneFromRemaining", () => {
  // Kept for balances with no limit, where no percentage can be computed. It only
  // escalates at exhaustion, which is why anything with a limit should use
  // toneFromUsedPct instead.
  it("stays ok until nothing is left", () => {
    expect(balanceToneFromRemaining(0.01)).toBe("ok");
    expect(balanceToneFromRemaining(0)).toBe("danger");
    expect(balanceToneFromRemaining(null)).toBe("default");
  });
});

describe("paceProjection", () => {
  const HOUR = 60 * 60_000;
  const now = Date.parse("2026-10-22T12:00:00.000Z");
  const resetIn = (ms: number) => new Date(now + ms).toISOString();

  it("projects when a 5-hour window runs out ahead of its reset", () => {
    // Two hours in, 60% used: 30% an hour, so the last 40% lasts 80 minutes.
    expect(
      paceProjection({ usedPct: 60, resetsAt: resetIn(3 * HOUR), windowMs: 5 * HOUR, now }),
    ).toEqual({ runsOutAt: new Date(now + 80 * 60_000).toISOString(), shortfallPct: 50 });
  });

  it("stays quiet when the window lasts until its reset", () => {
    expect(
      paceProjection({ usedPct: 30, resetsAt: resetIn(3 * HOUR), windowMs: 5 * HOUR, now }),
    ).toBeNull();
  });

  it("waits until enough of the window has elapsed to trust the rate", () => {
    expect(
      paceProjection({ usedPct: 20, resetsAt: resetIn(4.75 * HOUR), windowMs: 5 * HOUR, now }),
    ).toBeNull();
  });

  it("skips exhausted, idle, unknown or inconsistent windows", () => {
    const resetsAt = resetIn(2 * HOUR);
    expect(paceProjection({ usedPct: 100, resetsAt, windowMs: 5 * HOUR, now })).toBeNull();
    expect(paceProjection({ usedPct: 0, resetsAt, windowMs: 5 * HOUR, now })).toBeNull();
    expect(paceProjection({ usedPct: 80, resetsAt, windowMs: null, now })).toBeNull();
    expect(paceProjection({ usedPct: 80, resetsAt: null, windowMs: 5 * HOUR, now })).toBeNull();
    // A reset further away than the window is long means the length is wrong.
    expect(
      paceProjection({ usedPct: 80, resetsAt: resetIn(6 * HOUR), windowMs: 5 * HOUR, now }),
    ).toBeNull();
  });

  it("adds the projection to a window built from its used percent", () => {
    const window = windowFromUsedPct({
      id: "session",
      label: "5-hour",
      utilizationPct: 60,
      resetsAt: resetIn(3 * HOUR),
      windowMs: 5 * HOUR,
      now,
    });
    expect(window).toMatchObject({ remainingPct: 40, shortfallPct: 50 });
    expect(window.runsOutAt).toBe(new Date(now + 80 * 60_000).toISOString());
  });
});

describe("paceForecast", () => {
  const HOUR = 60 * 60_000;
  const WEEK = 168 * HOUR;
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  const iso = (hours: number) => new Date(now + hours * HOUR).toISOString();
  /** Hourly readings from `hoursAgo` ago up to now, oldest first. */
  const hourly = (hoursAgo: number, used: (hour: number) => number): [number, number][] =>
    Array.from({ length: hoursAgo + 1 }, (_, index) => {
      const hour = index - hoursAgo;
      return [now + hour * HOUR, used(hour)];
    });

  it("keeps a steady pace and says when it runs out", () => {
    // 30% an hour since a five-hour window opened two hours ago: the last 40% lasts 80
    // minutes, as the average since the window opened also says.
    const history: [number, number][] = Array.from({ length: 25 }, (_, index) => {
      const minute = index * 5 - 120;
      return [now + minute * 60_000, (minute + 120) / 2];
    });
    const forecast = paceForecast({
      usedPct: 60,
      resetsAt: iso(3),
      lengthMs: 5 * HOUR,
      history,
      now,
    });
    expect(forecast).toEqual({
      pctPerHour: 30,
      runsOutAt: new Date(now + 80 * 60_000).toISOString(),
      shortfallPct: 50,
    });
  });

  it("lasts to the reset at a steady pace that leaves some over", () => {
    const history = hourly(168, (hour) => (hour < -100 ? (hour + 168) / 2 : (hour + 100) / 2));
    const forecast = paceForecast({ usedPct: 50, resetsAt: iso(68), lengthMs: WEEK, history, now });
    expect(forecast?.pctPerHour).toBeCloseTo(0.5, 2);
    expect(forecast).toMatchObject({ runsOutAt: null, shortfallPct: null });
  });

  it("warns of a burst after a quiet stretch that the week's average hides", () => {
    // Last week ended at 30%. This week used 20% early, nothing for days, then 60% in five hours.
    const used = (hour: number) => {
      if (hour < -144) return 30;
      if (hour < -136) return ((hour + 144) * 20) / 8;
      if (hour < -5) return 20;
      return 20 + (hour + 5) * 12;
    };
    const input = {
      usedPct: 80,
      resetsAt: iso(24),
      lengthMs: WEEK,
      history: hourly(168, used),
      now,
    };
    // The average since the window opened lasts to the reset.
    expect(paceProjection({ ...input, windowMs: WEEK })).toBeNull();
    // The last 42 hours, a quarter of the week, burned 60 points: the last 20 last 14 hours.
    const forecast = paceForecast(input);
    expect(forecast?.pctPerHour).toBeCloseTo(60 / 42, 3);
    expect(forecast?.runsOutAt).toBe(iso(14));
  });

  it("does not let a recording gap with a reset inside it hide the pace", () => {
    // 60% to 90% in the hour before recording stopped four hours ago. The window reset while
    // nothing was recorded and reads 25% now, four hours before its next reset.
    const history: [number, number][] = [
      ...Array.from({ length: 13 }, (_, index): [number, number] => [
        now - 5 * HOUR + index * 5 * 60_000,
        60 + index * 2.5,
      ]),
      [now, 25],
    ];
    const forecast = paceForecast({
      usedPct: 25,
      resetsAt: iso(4),
      lengthMs: 5 * HOUR,
      history,
      now,
    });
    // Too little is recorded since, so it reads the window's average since it opened an hour ago.
    expect(forecast).toMatchObject({ pctPerHour: 25, runsOutAt: iso(3), shortfallPct: 25 });
  });

  it("carries the usual pace into a window that has just opened", () => {
    // Half a percent an hour all last week; the window reset ten minutes ago.
    const history: [number, number][] = [
      ...hourly(168, (hour) => (hour + 168) / 2).slice(0, -1),
      [now - 10 * 60_000, 0],
      [now, 0],
    ];
    const input = { usedPct: 0, resetsAt: iso(168 - 1 / 6), lengthMs: WEEK, history, now };
    expect(paceProjection({ ...input, windowMs: WEEK })).toBeNull();
    const forecast = paceForecast(input);
    expect(forecast?.pctPerHour).toBeGreaterThan(0.45);
    expect(forecast?.pctPerHour).toBeLessThan(0.55);
    expect(forecast?.runsOutAt).toBeNull();
  });

  it("falls back to the average since the window opened until enough is recorded", () => {
    // Two hours into a five-hour window with 60% used, as paceProjection reads it.
    const forecast = paceForecast({
      usedPct: 60,
      resetsAt: iso(3),
      lengthMs: 5 * HOUR,
      history: [[now, 60]],
      now,
    });
    expect(forecast).toEqual({
      pctPerHour: 30,
      runsOutAt: new Date(now + 80 * 60_000).toISOString(),
      shortfallPct: 50,
    });
    // Ten minutes into a window with nothing recorded is too early for any pace.
    expect(
      paceForecast({ usedPct: 5, resetsAt: iso(5 - 1 / 6), lengthMs: 5 * HOUR, history: [], now }),
    ).toBeNull();
  });

  it("has nothing to say without a reading, a reset or a known length", () => {
    const history = hourly(48, () => 10);
    const known = { usedPct: 10, resetsAt: iso(24), lengthMs: WEEK, history, now };
    expect(paceForecast(known)).toMatchObject({ pctPerHour: 0, runsOutAt: null });
    expect(paceForecast({ ...known, usedPct: null })).toBeNull();
    expect(paceForecast({ ...known, resetsAt: null })).toBeNull();
    expect(paceForecast({ ...known, lengthMs: null })).toBeNull();
  });
});
