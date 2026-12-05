import { expect, test } from "../support/fixtures";
import { allowPermission, waitForPermissionPrompt } from "../support/helpers/permissions";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

test.describe("Codex plan approval", () => {
  test("shows a single actionable plan panel and removes it after implementation starts", async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const session = await seedMockAgentWorkspace({
      repoPrefix: "codex-plan-approval-",
      title: "Codex plan approval e2e",
      initialPrompt: "Emit synthetic plan approval.",
    });

    try {
      await openAgentRoute(page, session);

      await waitForPermissionPrompt(page, 120_000);

      await expect(page.getByTestId("permission-plan-card")).toHaveCount(1);
      await expect(page.getByTestId("timeline-plan-card")).toHaveCount(0);

      // An approval stops the thread. On a wide window it stays with the conversation, where a
      // full card column cannot squeeze its actions out of view.
      await page.setViewportSize({ width: 1900, height: 700 });
      const cardColumn = page
        .locator('[data-testid="thread-cards-column"], [data-testid="workspace-supporting-cards"]')
        .filter({ visible: true });
      await expect(cardColumn).toBeVisible();
      await expect(cardColumn.getByTestId("permission-plan-card")).toHaveCount(0);
      await expect(
        page.getByTestId("thread-text-column").getByTestId("permission-plan-card"),
      ).toHaveCount(1);

      await allowPermission(page);

      await expect(page.getByTestId("permission-plan-card")).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(page.getByTestId("timeline-plan-card")).toHaveCount(0);
    } finally {
      await session.cleanup();
    }
  });
});
