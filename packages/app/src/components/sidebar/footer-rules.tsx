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

/** Rows of the sidebar footer block that follow the global sections, in display order. */
export type SidebarFooterRow = "demo" | "rows" | "maintenance" | "identity";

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
 * Owns the footer block below the sidebar's scrollable list. Scroll edge fade gradients denote
 * scrolling boundaries above, so no horizontal rule is drawn above the footer block.
 */
export function SidebarFooterBlock({
  topScrollRule: _topScrollRule,
  children,
}: {
  /** Retained for caller compatibility; scroll gradients replace horizontal footer rules. */
  topScrollRule?: boolean;
  children: ReactNode;
}) {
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
 * Registers `row` as rendering while `shown`. Non-scrolling footer rows never draw static
 * horizontal rules above themselves; any scrolling region above owns its own cut line.
 */
export function useFooterLeadingRule(row: SidebarFooterRow, shown = true): boolean {
  const rules = useContext(FooterRulesContext);
  const setVisible = rules?.setVisible;
  useLayoutEffect(() => {
    if (!setVisible || row === "identity") return;
    setVisible(row, shown);
    return () => setVisible(row, false);
  }, [row, setVisible, shown]);
  return false;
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
