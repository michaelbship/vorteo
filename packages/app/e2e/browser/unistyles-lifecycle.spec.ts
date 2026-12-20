import path from "node:path";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";

// Exercise the real installed styling runtime in Chromium. This deliberately
// separates render-time class creation from commit-time ref attachment.
const sourceRoot = path.resolve(
  path.dirname(require.resolve("react-native-unistyles")),
  "../../src",
);
let runtimeScript: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import { getClassName } from ${JSON.stringify(path.join(sourceRoot, "core/getClassname.ts"))};
        import { createUnistylesRef } from ${JSON.stringify(path.join(sourceRoot, "web/utils/createUnistylesRef.ts"))};
        import { services } from ${JSON.stringify(path.join(sourceRoot, "web/services.ts"))};
        import { create } from ${JSON.stringify(path.join(sourceRoot, "web/create.ts"))};
        window.checkPendingStyle = async (changeWhilePending) => {
          services.state.init({ themes: { test: { color: 'rgb(245, 245, 247)', fontSize: 14 } }, settings: { initialTheme: 'test', CSSVars: false } });
          // Theme dependency metadata normally comes from the Unistyles Babel plugin.
          const stylesheet = create(theme => ({ label: { color: theme.color, fontSize: theme.fontSize, uni__dependencies: [0] } }));
          const style = stylesheet.label;
          const mountedStyles = getClassName(style);
          const oldNode = document.createElement('span');
          oldNode.className = mountedStyles[0].hash;
          document.body.append(oldNode);
          const oldRef = createUnistylesRef(mountedStyles);
          oldRef(oldNode);

          const pendingStyles = getClassName(style);
          const pendingRef = createUnistylesRef(pendingStyles, undefined, () => getClassName(style));
          oldNode.remove();
          oldRef(null);
          await Promise.resolve();
          if (changeWhilePending) services.runtime.updateTheme('test', () => ({ color: 'rgb(42, 31, 23)', fontSize: 18 }));

          const nextNode = document.createElement('span');
          nextNode.className = pendingStyles[0].hash;
          nextNode.textContent = 'Latest';
          document.body.append(nextNode);
          pendingRef(nextNode);
          const painted = getComputedStyle(nextNode);
          const result = { color: painted.color, fontSize: painted.fontSize };
          await Promise.resolve();
          await Promise.resolve();
          services.runtime.updateTheme('test', () => ({ color: 'rgb(200, 210, 220)', fontSize: 20 }));
          result.updatedColor = getComputedStyle(nextNode).color;
          result.updatedFontSize = getComputedStyle(nextNode).fontSize;
          nextNode.remove();
          pendingRef(null);
          // Read the sheet as the next painted frame sees it. Removal and the flush that
          // drops the rule both run in microtasks, so their exact count is not the contract.
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const styleTag = document.getElementById('unistyles-web');
          result.rulesAfterUnmount = styleTag.textContent + Array.from(styleTag.sheet?.cssRules ?? []).map((rule) => rule.cssText).join('');
          return result;
        };
        window.checkIncrementalMount = async () => {
          services.state.init({
            themes: {
              dark: { surface: 'rgb(17, 24, 39)', ink: 'rgb(248, 250, 252)' },
              light: { surface: 'rgb(248, 250, 252)', ink: 'rgb(17, 24, 39)' },
            },
            breakpoints: { xs: 0, md: 768 },
            settings: { initialTheme: 'dark', CSSVars: true },
          });
          document.documentElement.classList.add('dark');
          const styleTag = document.getElementById('unistyles-web');
          let textMutations = 0;
          const observer = new MutationObserver((records) => {
            textMutations += records.length;
          });
          observer.observe(styleTag, { childList: true, subtree: true, characterData: true });

          const styles = create((theme) => {
            const entries = {
              probe: {
                width: 1,
                height: 1,
                backgroundColor: theme.surface,
                color: { xs: 'rgb(255, 0, 0)', md: 'rgb(0, 128, 0)' },
                uni__dependencies: [0],
              },
            };
            for (let i = 0; i < 200; i += 1) {
              entries['row_' + i] = { paddingTop: i + 1 };
            }
            return entries;
          });

          const startMs = performance.now();
          for (let i = 0; i < 200; i += 1) {
            getClassName(styles['row_' + i]);
          }
          const mountMs = performance.now() - startMs;

          const probeStyles = getClassName(styles.probe);
          const probe = document.createElement('div');
          probe.className = probeStyles[0].hash;
          document.body.append(probe);
          const ref = createUnistylesRef(probeStyles);
          ref(probe);

          const initial = getComputedStyle(probe);
          const result = {
            mountMs,
            width: initial.width,
            height: initial.height,
            bg: initial.backgroundColor,
            color: initial.color,
          };

          services.runtime.updateTheme('dark', (t) => ({ ...t, surface: 'rgb(30, 41, 59)' }));
          result.updatedBg = getComputedStyle(probe).backgroundColor;

          styleTag.setAttribute('media', 'not all');
          result.heldWidth = getComputedStyle(probe).width;
          styleTag.removeAttribute('media');
          result.releasedWidth = getComputedStyle(probe).width;

          probe.remove();
          ref(null);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          observer.disconnect();
          result.textMutations = textMutations;
          result.textContentLength = styleTag.textContent.length;
          result.probeRemaining = Array.from(styleTag.sheet?.cssRules ?? []).some((rule) =>
            rule.cssText.includes(probeStyles[0].hash),
          );
          return result;
        };
        window.checkCascadeAndScopedTheme = async () => {
          services.state.init({
            themes: {
              dark: { fontSize: 15, color: 'rgb(240, 240, 240)' },
              light: { fontSize: 18, color: 'rgb(20, 20, 20)' },
            },
            breakpoints: { xs: 0, sm: 600, md: 768 },
            settings: { initialTheme: 'dark', CSSVars: true },
          });
          document.documentElement.classList.add('dark');

          // 1) Media-before-plain cascade: { padding: { md: 20 }, paddingLeft: 4 } -> 4px at 1024px.
          const padStyles = create(() => ({
            box: { padding: { md: 20 }, paddingLeft: 4 },
          }));
          const padCls = getClassName(padStyles.box);
          const padNode = document.createElement('div');
          padNode.className = padCls[0].hash;
          document.body.append(padNode);
          const padLeft = getComputedStyle(padNode).paddingLeft;

          // 2) Overlapping media buckets: insert A1, B1, then A2; A2 stays inside A ahead of B1,
          // so B1 wins over A2 when both classes are on the same element.
          const overlapStyles = create(() => ({
            a1: { marginTop: { md: 10 } },
            b1: { color: { sm: 'rgb(0, 128, 0)' } },
            a2: { color: { md: 'rgb(0, 0, 255)' } },
          }));
          getClassName(overlapStyles.a1);
          const b1Cls = getClassName(overlapStyles.b1);
          const a2Cls = getClassName(overlapStyles.a2);
          const overlapNode = document.createElement('div');
          overlapNode.className = a2Cls[0].hash + ' ' + b1Cls[0].hash;
          document.body.append(overlapNode);
          const overlapWinner = getComputedStyle(overlapNode).color;

          // 3) Same-tick remove + re-add moves the first class after the second class.
          services.registry.css.add('compete_first', { color: 'rgb(255, 0, 0)' });
          services.registry.css.add('compete_second', { color: 'rgb(0, 128, 0)' });
          const competeNode = document.createElement('div');
          competeNode.className = 'compete_first compete_second';
          document.body.append(competeNode);
          const competeBefore = getComputedStyle(competeNode).color;
          services.registry.css.remove('compete_first');
          services.registry.css.add('compete_first', { color: 'rgb(0, 0, 255)' });
          await Promise.resolve();
          const competeAfter = getComputedStyle(competeNode).color;

          // 4) Mounted scoped theme updates even after setScopedTheme(undefined) while global is dark.
          const scopedStyles = create((theme) => ({
            label: { fontSize: theme.fontSize, uni__dependencies: [0] },
          }));
          services.shadowRegistry.setScopedTheme('light');
          const scopedCls = getClassName(scopedStyles.label);
          services.shadowRegistry.setScopedTheme(undefined);
          const scopedNode = document.createElement('span');
          scopedNode.className = scopedCls[0].hash;
          document.body.append(scopedNode);
          const scopedRef = createUnistylesRef(scopedCls);
          scopedRef(scopedNode);
          const scopedBefore = getComputedStyle(scopedNode).fontSize;
          services.runtime.updateTheme('light', (t) => ({ ...t, fontSize: 24 }));
          const scopedAfter = getComputedStyle(scopedNode).fontSize;

          scopedNode.remove();
          scopedRef(null);
          return {
            padLeft,
            overlapWinner,
            competeBefore,
            competeAfter,
            scopedBefore,
            scopedAfter,
          };
        };
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "browser",
    alias: { "react-native": "react-native-web" },
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
  });
  runtimeScript = result.outputFiles[0].text;
});

for (const changeWhilePending of [false, true]) {
  test(`restores a pending view's released CSS rule${changeWhilePending ? " with updated styles" : ""}`, async ({
    page,
  }) => {
    await page.goto("about:blank");
    await page.addScriptTag({ content: runtimeScript });
    const result = await page.evaluate(async (changed) => {
      const runtime = window as unknown as {
        checkPendingStyle(change: boolean): Promise<{
          color: string;
          fontSize: string;
          updatedColor: string;
          updatedFontSize: string;
          rulesAfterUnmount: string;
        }>;
      };
      return runtime.checkPendingStyle(changed);
    }, changeWhilePending);
    expect(result.color).toBe(changeWhilePending ? "rgb(42, 31, 23)" : "rgb(245, 245, 247)");
    expect(result.fontSize).toBe(changeWhilePending ? "18px" : "14px");
    expect(result.updatedColor).toBe("rgb(200, 210, 220)");
    expect(result.updatedFontSize).toBe("20px");
    expect(result.rulesAfterUnmount).not.toContain("unistyles_");
  });
}

test("inserts rules incrementally into CSSOM without rewriting stylesheet textContent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("about:blank");
  await page.addScriptTag({ content: runtimeScript });
  const result = await page.evaluate(async () => {
    const runtime = window as unknown as {
      checkIncrementalMount(): Promise<{
        mountMs: number;
        width: string;
        height: string;
        bg: string;
        color: string;
        updatedBg: string;
        heldWidth: string;
        releasedWidth: string;
        textMutations: number;
        textContentLength: number;
        probeRemaining: boolean;
      }>;
    };
    return runtime.checkIncrementalMount();
  });
  expect(result.width).toBe("1px");
  expect(result.height).toBe("1px");
  expect(result.bg).toBe("rgb(17, 24, 39)");
  expect(result.color).toBe("rgb(0, 128, 0)");
  expect(result.updatedBg).toBe("rgb(30, 41, 59)");
  expect(result.heldWidth).not.toBe("1px");
  expect(result.releasedWidth).toBe("1px");
  expect(result.textMutations).toBe(0);
  expect(result.textContentLength).toBe(0);
  expect(result.probeRemaining).toBe(false);
});

test("preserves exact cascade order and updates mounted scoped themes in Chromium", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("about:blank");
  await page.addScriptTag({ content: runtimeScript });
  const result = await page.evaluate(async () => {
    const runtime = window as unknown as {
      checkCascadeAndScopedTheme(): Promise<{
        padLeft: string;
        overlapWinner: string;
        competeBefore: string;
        competeAfter: string;
        scopedBefore: string;
        scopedAfter: string;
      }>;
    };
    return runtime.checkCascadeAndScopedTheme();
  });
  expect(result.padLeft).toBe("4px");
  expect(result.overlapWinner).toBe("rgb(0, 128, 0)");
  expect(result.competeBefore).toBe("rgb(0, 128, 0)");
  expect(result.competeAfter).toBe("rgb(0, 0, 255)");
  expect(result.scopedBefore).toBe("18px");
  expect(result.scopedAfter).toBe("24px");
});
