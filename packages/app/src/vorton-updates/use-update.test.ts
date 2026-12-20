import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { MIN_CHECK_MS, manualUpdateCheck } from "./manual-check";
import { triggerVortonUpdateCheck, vortonUpdateQueryKey } from "./use-update";

describe("sidebar update check deferral", () => {
  it("SidebarIdentityFooter does not mount automatic useVortonUpdate() on boot", () => {
    const footerPath = fileURLToPath(
      new URL("../components/sidebar-identity-footer.tsx", import.meta.url),
    );
    const source = readFileSync(footerPath, "utf8");
    expect(source).not.toContain("useVortonUpdate");
    expect(source).toContain("triggerVortonUpdateCheck");
  });

  it("triggerVortonUpdateCheck populates the shared query cache and feedback store on explicit click", async () => {
    vi.useFakeTimers();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const commit = "a".repeat(40);
    let checks = 0;
    try {
      triggerVortonUpdateCheck(queryClient, {
        commit,
        enabled: true,
        check: async (checkedCommit) => {
          checks += 1;
          expect(checkedCommit).toBe(commit);
          return {
            status: "current",
            incomingCommits: 0,
            latestCommit: commit,
            latestRelease: "26.12.1500",
          };
        },
      });
      await vi.advanceTimersByTimeAsync(MIN_CHECK_MS);
      expect(queryClient.getQueryData(vortonUpdateQueryKey(commit))).toEqual({
        status: "current",
        incomingCommits: 0,
        latestCommit: commit,
        latestRelease: "26.12.1500",
      });
      expect(checks).toBe(1);
      expect(manualUpdateCheck.store.getState().phase).toBe("success");
    } finally {
      vi.useRealTimers();
      queryClient.clear();
    }
  });
});
