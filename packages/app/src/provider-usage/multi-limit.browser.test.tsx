import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { QuotaAccount } from "./global-quota";
import { deriveAccountMultiLimit } from "./multi-limit";
import { MultiLimitBadges } from "./multi-limit-badges";
import { accountRunway } from "./runway";

const NOW = Date.parse("2026-12-15T20:00:00Z");
const IN_2H = new Date(NOW + 2 * 60 * 60 * 1000).toISOString();
const IN_4D = new Date(NOW + 4 * 24 * 60 * 60 * 1000).toISOString();

const SHOP_ACCOUNT: QuotaAccount = {
  providerId: "claude-shop",
  name: "Shop",
  plan: "Max 20x",
  source: null,
  running: 1,
  windows: [
    {
      id: "five_hour",
      label: "5-hour",
      remaining: 12,
      resetsAt: IN_2H,
      runsOutAt: null,
      pace: 0,
      separate: false,
      limiting: true,
      tone: null,
      history: [],
    },
    {
      id: "seven_day",
      label: "Weekly",
      remaining: 82,
      resetsAt: IN_4D,
      runsOutAt: null,
      pace: 0,
      separate: false,
      limiting: false,
      tone: null,
      history: [],
    },
    {
      id: "seven_day_fable",
      label: "Weekly · Fable",
      remaining: 6,
      resetsAt: IN_4D,
      runsOutAt: IN_2H,
      pace: 6 / (2 * 60 * 60 * 1000),
      separate: false,
      modelFamily: "fable",
      limiting: false,
      tone: null,
      history: [],
    },
  ],
  balances: [],
  details: [],
  remaining: 12,
  resetsAt: IN_2H,
  credits: null,
  observed: false,
  status: null,
  failing: false,
  disconnected: false,
  fetchedAt: new Date(NOW).toISOString(),
  attention: true,
};

const GATEWAY_ACCOUNT: QuotaAccount = {
  ...SHOP_ACCOUNT,
  providerId: "gateway-redwood",
  name: "Redwood Gateway",
  windows: [],
  balances: [
    {
      id: "cycle-usd",
      label: "Cycle budget",
      unit: "usd",
      remaining: 142,
      limit: 200,
      resetsAt: IN_4D,
    },
  ],
  remaining: 71,
  attention: false,
};

const HARNESS_STYLE = { width: 340, padding: 8, gap: 8 } as const;

function Harness() {
  const shopReading = deriveAccountMultiLimit(SHOP_ACCOUNT, accountRunway(SHOP_ACCOUNT, NOW), NOW, {
    timeZone: "UTC",
  });
  const creditsReading = deriveAccountMultiLimit(
    GATEWAY_ACCOUNT,
    accountRunway(GATEWAY_ACCOUNT, NOW),
    NOW,
    { timeZone: "UTC" },
  );
  return (
    <View style={HARNESS_STYLE}>
      <MultiLimitBadges reading={shopReading} testIDPrefix="shop" />
      <MultiLimitBadges reading={creditsReading} testIDPrefix="gateway-redwood" />
    </View>
  );
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
});

test.each([
  [390, 844],
  [1280, 800],
])(
  "renders the Brain model-cap icon, separate 5-hour and weekly badges and credits at %ipx without overflow",
  async (width, height) => {
    await page.viewport(width, height);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<Harness />);
    });

    expect(container.querySelector('[data-testid="shop-burst"]')?.textContent).toBe("12%");
    expect(container.querySelector('[data-testid="shop-weekly"]')?.textContent).toBe("82%");
    expect(container.querySelector('[data-testid="shop-model-fable"]')?.textContent).toBe(
      "Fable 6%",
    );
    expect(container.querySelector('[data-testid="shop-model-fable-icon-brain"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="gateway-redwood-credits"]')?.textContent).toBe(
      "$142/$200",
    );
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  },
);
