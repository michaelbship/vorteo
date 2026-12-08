import { View } from "react-native";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useSidebarListReach } from "./list-reach";

/** Rows of the sidebar footer block that follow the global sections, in display order. */
export type SidebarFooterRow = "demo" | "rows" | "maintenance" | "identity";
const ROW_ORDER: readonly SidebarFooterRow[] = ["demo", "rows", "maintenance", "identity"];

interface FooterRules {
  sectionsShown: boolean;
  setSectionsShown: (shown: boolean) => void;
  sectionsEndRuleShown: boolean;
  setSectionsEndRuleShown: (shown: boolean) => void;
  visible: ReadonlySet<SidebarFooterRow>;
  setVisible: (row: SidebarFooterRow, visible: boolean) => void;
}

const FooterRulesContext = createContext<FooterRules | null>(null);

/**
 * Owns the rules between the footer block's sections and the rows below them. The sections draw
 * the rule after themselves while their last section is open or followed by an update row, so the
 * first visible row below them skips its own rule unless it is a maintenance row without an
 * adjacent section end rule above it.
 */
export function SidebarFooterBlock({ children }: { children: ReactNode }) {
  const [sectionsShown, setSectionsShown] = useState(false);
  const [sectionsEndRuleShown, setSectionsEndRuleShown] = useState(false);
  const [visible, setVisibleState] = useState<ReadonlySet<SidebarFooterRow>>(
    () => new Set(["identity"]),
  );
  const setVisible = useCallback((row: SidebarFooterRow, shown: boolean) => {
    setVisibleState((current) => {
      if (current.has(row) === shown) return current;
      const next = new Set(current);
      if (shown) next.add(row);
      else next.delete(row);
      return next;
    });
  }, []);
  const value = useMemo(
    () => ({
      sectionsShown,
      setSectionsShown,
      sectionsEndRuleShown,
      setSectionsEndRuleShown,
      visible,
      setVisible,
    }),
    [sectionsEndRuleShown, sectionsShown, setVisible, visible],
  );
  return (
    <FooterRulesContext.Provider value={value}>
      <View style={footerContainerStyle}>{children}</View>
    </FooterRulesContext.Provider>
  );
}

/**
 * Registers `row` as rendering while `shown`, and returns whether it draws a rule above itself.
 * Outside a footer block, every row keeps its rule.
 */
export function useFooterLeadingRule(row: SidebarFooterRow, shown = true): boolean {
  const rules = useContext(FooterRulesContext);
  const listReaches = useSidebarListReach((state) => state.reaches);
  const setVisible = rules?.setVisible;
  useLayoutEffect(() => {
    if (!setVisible || row === "identity") return;
    setVisible(row, shown);
    return () => setVisible(row, false);
  }, [row, setVisible, shown]);
  if (!rules) return true;
  const first = ROW_ORDER.find((candidate) => rules.visible.has(candidate));
  if (row !== first) return true;
  // Maintenance status rows always keep a leading divider unless the sections already drew one
  // directly above them.
  if (row === "maintenance") return !rules.sectionsEndRuleShown;
  // The block's top rule separates it from the list only where the list reaches it.
  return !rules.sectionsShown && listReaches;
}

/** The global sections report whether any of them is showing. */
export function useReportSectionsShown(): ((shown: boolean) => void) | null {
  return useContext(FooterRulesContext)?.setSectionsShown ?? null;
}

/** The global sections report whether they drew a trailing divider directly below themselves. */
export function useReportSectionsEndRuleShown(): ((shown: boolean) => void) | null {
  return useContext(FooterRulesContext)?.setSectionsEndRuleShown ?? null;
}

const footerContainerStyle = { flexShrink: 1, minHeight: 0 };
