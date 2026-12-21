import type { Theme } from "@/styles/theme";
import type { StatusMarkTone } from "@/utils/sidebar-agent-state";

/**
 * The colour a status mark's tone paints, and the one place the statusDot* band is read. Marks
 * sit louder than the check icons and host badges on the same row (see the band's note in
 * theme.ts), so going through the status family instead would put a row's state below its
 * metadata.
 *
 * Only an outcome or a request is coloured. Working, waiting and idle ask nothing of the owner,
 * so they take the quiet text colour; what tells Working apart is that its ring turns.
 */
export function statusMarkColor(theme: Theme, tone: StatusMarkTone): string {
  switch (tone) {
    case "needs_you":
      return theme.colors.statusDotWarning;
    case "failed":
      return theme.colors.statusDotDanger;
    case "went_well":
      return theme.colors.statusDotSuccess;
    // Held at a usage limit: the warning amber until themes carry a held colour of their own.
    case "held":
      return theme.colors.statusDotWarning;
    // The muted text grey: as strong as the icon a mark sits on, never louder than a title.
    case "quiet":
      return theme.colors.foregroundMuted;
    // Idle holds a place without reporting anything; StatusMark draws it well below this.
    case "faint":
      return theme.colors.foregroundExtraMuted;
  }
}
