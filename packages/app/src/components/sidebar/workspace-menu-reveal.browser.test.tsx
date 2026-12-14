import { useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { applyVortonWeb } from "@/appearance/vorton-web.web";
import { MenuRoot } from "@/components/ui/menu/menu-root";
import { sidebarIndent, SIDEBAR_INDENT_UNIT } from "./indent";
import {
  resolveWorkspaceRowBudget,
  SidebarWorkspaceBudgetContext,
  workspaceRowDepthLimit,
  workspaceRowRestingMenuWidth,
} from "./workspace-row-budget";
import { SIDEBAR_WORKSPACE_HOVER_GROUP, SidebarRowToneContext } from "./row-tone";
import { SidebarWidthContext } from "./sidebar-width";
import {
  SidebarWorkspaceMenuReveal,
  SidebarWorkspaceMenuTrigger,
  SidebarWorkspaceTrailingActionSlot,
  SidebarWorkspaceTrailingMarks,
} from "./workspace-menu-reveal";

const rowStyle = {
  minHeight: 32,
  flexDirection: "row",
  alignItems: "center",
  paddingRight: 12,
  backgroundColor: "#ededef",
} as const;
const markStyle = {
  width: 20,
  flexShrink: 0,
  height: 24,
  justifyContent: "center",
  alignItems: "center",
} as const;
const menuStyle = { ...markStyle, width: 24 };
const titleStyle = { flexGrow: 1, flexShrink: 1, flexBasis: "auto" } as const;
const actionsStyle = { flexDirection: "row", flexShrink: 1000, minWidth: "auto" } as const;
const statusStyle = { width: 16, flexShrink: 0, color: "#20527c" } as const;
const labelStyle = { flexShrink: 0, backgroundColor: "#ddd5ed" } as const;
const canvasStyle = { padding: 16, backgroundColor: "white" } as const;
// At these widths the floating panel uses a 1px border and a 2px inner inset per side.
const panelInset = 3;
const rowHoverGroupClass = `vorteo-hover-${SIDEBAR_WORKSPACE_HOVER_GROUP}`;

const PIN_MARK = (
  <Text style={markStyle} accessibilityLabel="Pinned workspace">
    ▾
  </Text>
);
const LABEL = (
  <Text style={labelStyle} numberOfLines={1}>
    Release coordination
  </Text>
);
const FACTORY_MARK = (
  <Text style={markStyle} accessibilityLabel="Factory review">
    ●
  </Text>
);
const HOST_MARK = (
  <Text style={markStyle} accessibilityLabel="Host workspace">
    ▣
  </Text>
);
const PROTECTION_MARK = (
  <Text style={markStyle} accessibilityLabel="Protected workspace">
    ◆
  </Text>
);
const OPTIONAL_MARKS = (
  <>
    <Text style={markStyle} accessibilityLabel="Local service">
      ◎
    </Text>
    <View
      style={markStyle}
      accessibilityRole="progressbar"
      accessibilityLabel="Checklist progress"
      tabIndex={0}
    >
      <Text>✿</Text>
    </View>
  </>
);

function FixtureWorkspaceActions({
  info,
  touch,
  open,
  setOpen,
  onSchedule,
}: {
  info: ReturnType<typeof resolveWorkspaceRowBudget>["info"];
  touch: boolean;
  open: boolean;
  setOpen: (value: boolean) => void;
  onSchedule: () => void;
}) {
  return (
    <View style={actionsStyle}>
      <SidebarWorkspaceTrailingActionSlot>
        <SidebarWorkspaceTrailingMarks
          leading={info.pin ? PIN_MARK : null}
          labels={LABEL}
          trailing={info.factoryReview ? FACTORY_MARK : null}
          optionalTrailing={OPTIONAL_MARKS}
        >
          {info.host ? HOST_MARK : null}
          {info.protection ? PROTECTION_MARK : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Schedules"
            style={markStyle}
            onPress={onSchedule}
          >
            <Text>◷</Text>
          </Pressable>
        </SidebarWorkspaceTrailingMarks>
        {!touch ? (
          <SidebarWorkspaceMenuReveal visible pinned={open} backdrop="surfaceSidebar">
            <MenuRoot open={open} onOpenChange={setOpen}>
              <SidebarWorkspaceMenuTrigger accessibilityLabel="Workspace actions" style={menuStyle}>
                <Text>⋮</Text>
              </SidebarWorkspaceMenuTrigger>
            </MenuRoot>
          </SidebarWorkspaceMenuReveal>
        ) : null}
      </SidebarWorkspaceTrailingActionSlot>
    </View>
  );
}

function CrowdedWorkspaceRow({
  width,
  rootLevel,
  workspaceLevel,
  fontSize = 14,
  touch = false,
  onSchedule,
}: {
  width: number;
  rootLevel: number;
  workspaceLevel: number;
  fontSize?: number;
  touch?: boolean;
  onSchedule: () => void;
}) {
  const [open, setOpen] = useState(false);
  const mode = touch ? "touch-web" : "pointer";
  const budget = useMemo(() => {
    const layout = resolveWorkspaceRowBudget({
      width,
      fontSize,
      depth: rootLevel + workspaceLevel,
      mode,
      scheduled: true,
      info: { pin: true, protection: true, host: true, factoryReview: true },
      optionalWidth: width >= 280 ? 48 : 0,
    });
    return { layout, hiddenLabels: [], checklistProgress: null };
  }, [fontSize, mode, rootLevel, width, workspaceLevel]);
  const { layout } = budget;
  const outerLevel = Math.min(rootLevel, workspaceRowDepthLimit(width, fontSize, mode));
  const indent = sidebarIndent(layout.depth - outerLevel, layout.rowInset);
  const outerIndent = outerLevel * SIDEBAR_INDENT_UNIT;
  const clippingStyle = useMemo(
    () => ({
      width: width - panelInset * 2 - outerIndent,
      marginLeft: panelInset + outerIndent,
      marginRight: panelInset,
      overflow: "clip" as const,
    }),
    [outerIndent, width],
  );
  const row = (
    <div className={rowHoverGroupClass} style={clippingStyle}>
      <View style={[rowStyle, { paddingLeft: indent, gap: layout.titleGap }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityRole="button"
          accessibilityLabel="Willow workspace"
        />
        <Text style={statusStyle} accessible={false}>
          ●
        </Text>
        <Text
          testID="workspace-title"
          style={[titleStyle, { minWidth: layout.titleWidth, fontSize }]}
          numberOfLines={1}
        >
          Willow workspace
        </Text>
        <FixtureWorkspaceActions
          info={layout.info}
          touch={touch}
          open={open}
          setOpen={setOpen}
          onSchedule={onSchedule}
        />
      </View>
    </div>
  );
  return (
    <SidebarWidthContext.Provider value={width}>
      <SidebarWorkspaceBudgetContext.Provider value={budget}>
        <SidebarRowToneContext.Provider value="lit">
          <View style={[canvasStyle, { width: width + 32 }]} testID="sidebar-fixture">
            {row}
            {open ? <Text accessibilityRole="menu">Workspace actions open</Text> : null}
          </View>
        </SidebarRowToneContext.Provider>
      </SidebarWorkspaceBudgetContext.Provider>
    </SidebarWidthContext.Provider>
  );
}

describe("a crowded workspace row", () => {
  let root: Root;
  let container: HTMLDivElement;
  let stopWebStyles: () => void;

  beforeEach(async () => {
    await page.viewport(900, 600);
    stopWebStyles = applyVortonWeb(false);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    stopWebStyles();
  });

  const cases = [
    { width: 161, rootLevel: 2, workspaceLevel: 2, optionalMarks: false },
    { width: 175, rootLevel: 1, workspaceLevel: 1, optionalMarks: false },
    {
      width: workspaceRowRestingMenuWidth(14) - 1,
      rootLevel: 0,
      workspaceLevel: 1,
      optionalMarks: false,
    },
    {
      width: workspaceRowRestingMenuWidth(14),
      rootLevel: 0,
      workspaceLevel: 1,
      optionalMarks: false,
    },
    { width: 200, rootLevel: 0, workspaceLevel: 1, optionalMarks: false },
    { width: 279, rootLevel: 2, workspaceLevel: 2, optionalMarks: false },
    { width: 280, rootLevel: 0, workspaceLevel: 1, optionalMarks: true },
    { width: 161, rootLevel: 2, workspaceLevel: 2, optionalMarks: false, fontSize: 21 },
  ];

  it.each(cases)(
    "keeps the title and actions reachable at $width pixels (case %#)",
    async (scenario) => {
      const pressSchedule = vi.fn();
      flushSync(() =>
        root.render(<CrowdedWorkspaceRow {...scenario} onSchedule={pressSchedule} />),
      );

      const schedules = page.getByRole("button", { name: "Schedules" });
      const menu = page.getByRole("button", { name: "Workspace actions" });
      // The button stays in the accessibility tree when its ancestor is visually transparent.
      const menuPainted = () =>
        menu.element().checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const revealsOnInteraction =
        scenario.width < workspaceRowRestingMenuWidth(scenario.fontSize ?? 14);
      const title = page.getByTestId("workspace-title").element();
      const nameText = title.firstChild;
      if (!(nameText instanceof globalThis.Text)) throw new Error("Expected a workspace title");
      const readablePrefix = document.createRange();
      readablePrefix.setStart(nameText, 0);
      readablePrefix.setEnd(nameText, 6);
      const titleEnd = title.getBoundingClientRect().right;
      const titleText = document.createRange();
      titleText.selectNodeContents(title);
      const clipped = titleText.getBoundingClientRect().right > titleEnd;
      const font = getComputedStyle(title);
      const measurement = document.createElement("canvas").getContext("2d");
      if (!measurement) throw new Error("Expected a canvas text measurement context");
      measurement.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
      const ellipsisWidth = clipped ? measurement.measureText("…").width : 0;
      expect(readablePrefix.getBoundingClientRect().right + ellipsisWidth <= titleEnd).toBe(true);

      const service = page.getByLabelText("Local service");
      const checklist = page.getByRole("progressbar");
      if (scenario.optionalMarks) {
        await expect.element(service).toBeVisible();
        await expect.element(checklist).toBeVisible();
      } else {
        await expect.element(service).not.toBeInTheDocument();
        await expect.element(checklist).not.toBeInTheDocument();
        if (revealsOnInteraction) {
          await userEvent.unhover(page.getByTestId("sidebar-fixture"));
          await expect.poll(menuPainted).toBe(false);
        } else {
          await expect.poll(menuPainted).toBe(true);
        }
        await userEvent.tab();
        await expect.element(page.getByRole("button", { name: "Willow workspace" })).toHaveFocus();
        await expect.poll(menuPainted).toBe(true);
        await userEvent.tab();
        await expect.element(schedules).toHaveFocus();
        await userEvent.keyboard("{Enter}");
        expect(pressSchedule).toHaveBeenCalledTimes(1);
        pressSchedule.mockClear();
        await userEvent.tab();
        await expect.element(menu).toHaveFocus();
        await userEvent.keyboard("{Enter}");
        await expect.element(page.getByRole("menu")).toBeVisible();
        await userEvent.keyboard(" ");
        await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
      }
      if (revealsOnInteraction) {
        (menu.element() as HTMLElement).blur();
        await expect.poll(menuPainted).toBe(false);
      }
      await userEvent.hover(schedules);
      await expect.poll(menuPainted).toBe(true);
      await userEvent.click(schedules);
      expect(pressSchedule).toHaveBeenCalledTimes(1);
      await userEvent.click(menu);
      await expect.element(page.getByRole("menu")).toBeVisible();
    },
  );

  it("keeps the far edge of Schedules pressable in a deeply nested touch-web row", async () => {
    stopWebStyles();
    stopWebStyles = applyVortonWeb(true);
    const pressSchedule = vi.fn();
    flushSync(() =>
      root.render(
        <CrowdedWorkspaceRow
          width={256}
          rootLevel={6}
          workspaceLevel={5}
          touch
          onSchedule={pressSchedule}
        />,
      ),
    );
    const schedules = page.getByRole("button", { name: "Schedules" });
    await expect
      .element(page.getByRole("button", { name: "Workspace actions" }))
      .not.toBeInTheDocument();
    const target = schedules.element() as HTMLElement;
    await userEvent.click(schedules, {
      position: { x: target.clientWidth - 1, y: target.clientHeight / 2 },
    });
    expect(pressSchedule).toHaveBeenCalledTimes(1);
  });
});
