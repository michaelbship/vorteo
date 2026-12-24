import { test, expect } from "@playwright/test";
import {
  readColdReloadBudget,
  startColdReloadSession,
  summarizeColdReloads,
  type ColdReloadRun,
} from "./helpers/cold-reload-performance";

/**
 * Opt-in cold hard-reload budget. Run against a signed-in web app or prepared local fixture
 * with a composer on the measured page:
 *
 *   PASEO_RUN_COLD_RELOAD=1 \
 *   PASEO_PROFILE_APP_URL=https://lab.example \
 *   PASEO_COLD_RELOAD_STORAGE_STATE=/path/to/private-storage-state.json \
 *   PASEO_COLD_RELOAD_PATH=/ \
 *     npx playwright test --config playwright.profile.config.ts cold-reload-performance.spec.ts
 *
 * Keep any authenticated storage-state JSON outside Git. Every budget and the run count are
 * environment variables; see readColdReloadBudget.
 */
const storageStatePath = process.env.PASEO_COLD_RELOAD_STORAGE_STATE?.trim();
if (storageStatePath) {
  test.use({ storageState: storageStatePath });
}

test("a cold hard reload stays within its wire, main-thread, socket and composer budgets", async ({
  page,
}, testInfo) => {
  test.skip(
    process.env.PASEO_RUN_COLD_RELOAD !== "1",
    "Opt-in cold-reload budget spec; set PASEO_RUN_COLD_RELOAD=1 and PASEO_PROFILE_APP_URL to run.",
  );
  const budget = readColdReloadBudget();
  test.setTimeout(90_000 * (budget.runs + budget.warmupRuns));
  const session = await startColdReloadSession(page, budget);
  const runs: ColdReloadRun[] = [];

  await test.step("warm the server without counting the run", async () => {
    for (let index = 0; index < budget.warmupRuns; index += 1) await session.measure();
  });

  await test.step("measure cold reloads with the HTTP cache disabled", async () => {
    for (let index = 0; index < budget.runs; index += 1) {
      const run = await session.measure();
      runs.push(run);
      await testInfo.attach(`cold-reload-${index + 1}`, {
        body: JSON.stringify(run, null, 2),
        contentType: "application/json",
      });
    }
  });

  const summary = summarizeColdReloads(runs);
  await testInfo.attach("cold-reload-performance", {
    body: JSON.stringify({ appUrl: testInfo.project.use.baseURL, budget, summary }, null, 2),
    contentType: "application/json",
  });
  console.log(`[perf] Cold reload: ${JSON.stringify(summary)}`);

  // Soft assertions report every exceeded budget from one run.
  expect
    .soft(summary.scriptWireBytes.max, "compressed JavaScript bytes")
    .toBeLessThanOrEqual(budget.maxScriptWireBytes);
  expect
    .soft(summary.stylesheetWireBytes.max, "compressed CSS bytes")
    .toBeLessThanOrEqual(budget.maxStylesheetWireBytes);
  expect
    .soft(summary.blockingStylesheets.max, "render-blocking stylesheets")
    .toBeLessThanOrEqual(budget.maxBlockingStylesheets);
  expect
    .soft(summary.totalBlockingTimeMs.p50, "total blocking time p50")
    .toBeLessThanOrEqual(budget.maxTotalBlockingTimeP50Ms);
  expect
    .soft(summary.totalBlockingTimeMs.p95, "total blocking time p95")
    .toBeLessThanOrEqual(budget.maxTotalBlockingTimeP95Ms);
  expect
    .soft(
      summary.bootSocketMessages,
      "daemon WebSocket connection identified (set PASEO_COLD_RELOAD_DAEMON_WS_URLS if page lacks bootstrap globals)",
    )
    .not.toBeNull();
  if (summary.bootSocketMessages !== null) {
    expect
      .soft(summary.bootSocketMessages.max, "boot WebSocket messages")
      .toBeLessThanOrEqual(budget.maxBootSocketMessages);
  }
  expect
    .soft(summary.composerInteractiveMs.p50, "time to interactive composer p50")
    .toBeLessThanOrEqual(budget.maxComposerInteractiveP50Ms);
  expect
    .soft(summary.composerInteractiveMs.p95, "time to interactive composer p95")
    .toBeLessThanOrEqual(budget.maxComposerInteractiveP95Ms);
});
