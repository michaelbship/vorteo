import { Text } from "react-native";
import { forwardRef, useContext, useMemo, type ComponentProps } from "react";
import type {
  CodeBlockRendererProps,
  LinkRendererProps,
  MarkdownRenderers,
} from "react-native-enriched-markdown";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { clipMime } from "@getpaseo/protocol/agent-questions";
import { WorkspaceClip } from "@/components/workspace-clip";
import { useFileLink, useAssistantFileLinkEnvironment } from "@/assistant-file-links";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import { CAN_HOVER } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { useReplyCommand } from "@/composer/reply-command";
import { MermaidFence } from "./fence/mermaid";
import { MarkdownGalleryContext } from "./image-gallery-context";
import { ImageGallery } from "./image-gallery.web";
import { isImageFileLink } from "./image-galleries";
import { markdownLinkSource } from "./source";

const ThemedCodeBlock = withUnistyles(HighlightedCodeBlock);
const codeStyle = (theme: Theme) => ({
  inheritedStyles: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  textStyle: { backgroundColor: theme.colors.surface2, padding: 12, borderRadius: 8 },
});
function WebCodeBlock({ code, language }: CodeBlockRendererProps) {
  // The block's own text from the reply, as the parser read it: what Run asks about.
  const run = useReplyCommand(language, code);
  if (language?.toLowerCase() === "mermaid") return <MermaidFence code={code} />;
  return <ThemedCodeBlock code={code} language={language} run={run} uniProps={codeStyle} />;
}

// Browser-owned hover underline, so a link that reflows out from under a resting cursor drops it.
// The library sets `textDecoration` inline, so the rule needs `!important` to outrank it.
const LINK_HOVER_CLASS = "vorteo-markdown-link";
const LINK_HOVER_STYLE_ID = "vorteo-markdown-link-hover";
const LINK_HOVER_CSS = `.${LINK_HOVER_CLASS}:hover { text-decoration: underline !important; }`;
function ensureLinkHoverRule() {
  if (!CAN_HOVER || typeof document === "undefined") return;
  if (document.getElementById(LINK_HOVER_STYLE_ID)) return;
  const styleElement = document.createElement("style");
  styleElement.id = LINK_HOVER_STYLE_ID;
  styleElement.textContent = LINK_HOVER_CSS;
  document.head.appendChild(styleElement);
}
ensureLinkHoverRule();

function WebLink(props: LinkRendererProps) {
  const context = useContext(MarkdownGalleryContext);
  const { link } = props;
  const images = useMemo(() => {
    if (!context || context.noImages) return;
    const gallery = context.galleries.get(link.url);
    if (gallery) return gallery;
    if (link.sourceType === "text" && isImageFileLink(link.url))
      return [{ source: link.url, caption: "", start: 0 }];
  }, [context, link.url, link.sourceType]);
  if (images && context) return <ImageGallery images={images} context={context} />;
  return <StandardLink {...props} />;
}

function StandardLink({ link, anchorProps, children }: LinkRendererProps) {
  const noImages = useContext(MarkdownGalleryContext)?.noImages === true;
  const forgeShorthand = useForgeShorthand();
  // A forge reference like `#12` carries its web URL so hover, copy and new-tab opens work.
  const forgeUrl = link.sourceType === "text" ? forgeShorthand?.resolve(link.url) : null;
  const environment = useAssistantFileLinkEnvironment();
  const { tooltipPath, target, onHoverIn } = useFileLink(
    forgeUrl ? markdownLinkSource(forgeUrl) : markdownLinkSource(link.url, link.sourceType),
  );
  const tooltip = forgeUrl ?? tooltipPath;
  const anchorStyle = useMemo(
    () => ({ ...anchorProps.style, overflowWrap: "anywhere" as const }),
    [anchorProps.style],
  );
  const anchor = (
    <a
      {...anchorProps}
      href={forgeUrl ?? anchorProps.href}
      className={LINK_HOVER_CLASS}
      style={anchorStyle}
    >
      {children}
    </a>
  );
  const mime = target && clipMime(target.path);
  if (mime && target && environment.serverId && !noImages)
    return (
      <WorkspaceClip
        key={target.path}
        path={target.path}
        root={environment.workspaceRoot}
        serverId={environment.serverId}
        mime={mime}
        title={children}
      />
    );
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild onHoverIn={onHoverIn}>
        <InlineLinkTrigger>{anchor}</InlineLinkTrigger>
      </TooltipTrigger>
      {tooltip ? (
        <TooltipContent side="top" align="start" maxWidth={520}>
          <Text selectable={false} style={styles.tooltipPath}>
            {tooltip}
          </Text>
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
// TooltipTrigger also supplies native Pressable handlers; forward only DOM events.
// A View renders a div, which is invalid inside the library's prose paragraphs.
const InlineLinkTrigger = forwardRef<HTMLSpanElement, ComponentProps<"span">>(
  function InlineLinkTrigger({ children, onMouseEnter, onMouseLeave, onFocus, onBlur }, ref) {
    return (
      <span
        ref={ref}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {children}
      </span>
    );
  },
);
const styles = StyleSheet.create((theme) => ({
  tooltipPath: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
}));

export const WEB_RENDERERS: MarkdownRenderers = { codeBlock: WebCodeBlock, link: WebLink };
