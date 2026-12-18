import { memo, useContext, useMemo, useState } from "react";
import { EnrichedMarkdownText, type LinkPressEvent } from "react-native-enriched-markdown";
import { withUnistyles } from "react-native-unistyles";
import {
  useAssistantFileLinkActions,
  useAssistantFileLinkEnvironment,
} from "@/assistant-file-links";
import { useStableEvent } from "@/hooks/use-stable-event";
import { matchCommandLink, useAgentCommandHints, type CommandHints } from "@/agent-commands";
import { parseArtifactLink } from "@getpaseo/protocol/artifact-link";
import { LiveLinkContext, useArtifactLinkOpener } from "@/previews/artifact-link-context";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  AttachmentLightbox,
  type LightboxImage,
  type ImageLightboxSource,
} from "@/components/attachment-lightbox";
import type { Theme } from "@/styles/theme";
import { isWeb } from "@/constants/platform";
import { density, resolveDensity } from "@/styles/density";
import { MarkdownGalleryContext } from "./image-gallery-context";
import { MarkdownBlockStack } from "./block-stack";
import { WEB_RENDERERS } from "./renderers";
import { createMarkdownStyles } from "./styles";
import { PENDING_MARKDOWN_IMAGE } from "./source";
import { ReplyFencesScope } from "@/composer/reply-command";
import { splitStreamingMarkdown } from "./streaming";
import { useMarkdownSource, type MarkdownImageContext } from "./images";

import { MermaidFence, MermaidStreamingContext, splitMermaidFences } from "./fence/mermaid";

const ThemedMarkdown = withUnistyles(EnrichedMarkdownText);
const MD4C_FLAGS = { latexMath: false, hardSoftBreaks: true, admonitions: true };

// Reading the breakpoint here makes Unistyles restyle the text when the layout crosses it.
const markdownStyle =
  (compact: boolean, muted = false) =>
  (theme: Theme, rt: { breakpoint?: string }) =>
    createMarkdownStyles(theme, {
      compact,
      muted,
      blockGap: resolveDensity(rt, density.blockGap),
    });
const regularStyle = markdownStyle(false);
const compactStyle = markdownStyle(true);
const compactMutedStyle = markdownStyle(true, true);

function pickMarkdownStyle(compact: boolean, muted: boolean) {
  if (!compact) return regularStyle;
  return muted ? compactMutedStyle : compactStyle;
}

export interface MarkdownRendererProps extends MarkdownImageContext {
  text: string;
  compact?: boolean;
  /** Muted text colour. Compact surfaces only. */
  muted?: boolean;
  selectable?: boolean;
  streaming?: boolean;
  onLinkPress?: (url: string) => unknown;
  agentCommands?: boolean;
}

/** All Markdown surfaces share the same engine and source adaptation. */
export const MarkdownRenderer = memo(function MarkdownRenderer(props: MarkdownRendererProps) {
  const streaming = !isWeb && !!props.streaming;
  // Only completed lines affect block closure. Do not run mdast on every reveal frame.
  const completeLines = streaming ? props.text.slice(0, props.text.lastIndexOf("\n") + 1) : "";
  const boundary = useMemo(
    () => splitStreamingMarkdown(completeLines, true).head.length,
    [completeLines],
  );
  const Part = props.agentCommands ? CommandMarkdownPart : MarkdownPart;
  if (!streaming || boundary === 0) return <Part {...props} />;
  return (
    <MarkdownBlockStack>
      <Part {...props} text={props.text.slice(0, boundary)} />
      <Part {...props} text={props.text.slice(boundary)} />
    </MarkdownBlockStack>
  );
});

const CommandMarkdownPart = memo(function CommandMarkdownPart(props: MarkdownRendererProps) {
  const commandHints = useAgentCommandHints();
  return <MarkdownPart {...props} commandHints={commandHints} />;
});

const MarkdownPart = memo(function MarkdownPart({
  text,
  compact = false,
  muted = false,
  selectable = true,
  streaming = false,
  onLinkPress,
  agentCommands: _agentCommands,
  commandHints = null,
  ...imageContext
}: MarkdownRendererProps & { commandHints?: CommandHints | null }) {
  const environment = useAssistantFileLinkEnvironment();
  const actions = useAssistantFileLinkActions();
  const forgeShorthand = useForgeShorthand();
  const resolvedClient = useMemo(
    () =>
      imageContext.client ??
      (environment.client?.readFile
        ? { readFile: environment.client.readFile.bind(environment.client) }
        : undefined),
    [imageContext.client, environment.client],
  );
  const context = {
    workspaceRoot: environment.workspaceRoot,
    serverId: environment.serverId,
    ...imageContext,
    client: resolvedClient,
  };
  const { markdown, imageSources, linkRecognition, linkSource, galleries } = useMarkdownSource(
    text,
    context,
    { commandNames: commandHints?.names, forgeReferencePattern: forgeShorthand?.pattern },
  );
  const [image, setImage] = useState<ImageLightboxSource | null>(null);
  const openLiveLink = useContext(LiveLinkContext);
  const openArtifactLink = useArtifactLinkOpener();
  const pressLink = useStableEvent(({ url, sourceType }: LinkPressEvent) => {
    const command = commandHints && matchCommandLink(url, sourceType, commandHints.names);
    if (command) {
      commandHints.insert(command);
      return;
    }
    const artifactVersionId = openArtifactLink ? parseArtifactLink(url) : null;
    if (artifactVersionId && openArtifactLink) {
      openArtifactLink(artifactVersionId);
      return;
    }
    if (openLiveLink?.(url)) return;
    const forgeUrl = sourceType === "text" ? forgeShorthand?.resolve(url) : null;
    if (forgeUrl) {
      void openExternalUrl(forgeUrl);
      return;
    }
    const source = linkSource(url, sourceType);
    if (onLinkPress && !actions.canResolveFile(source)) onLinkPress(url);
    else actions.open(source, "preferred");
  });
  const pressImage = useStableEvent(({ url }: { url: string }) => {
    if (url !== PENDING_MARKDOWN_IMAGE) setImage({ type: "uri", uri: url });
  });
  const closeImage = useStableEvent(() => setImage(null));
  const expand = useStableEvent((uri: string, gallery: LightboxImage[]) =>
    setImage({ type: "uri", uri, gallery }),
  );
  const openOriginal = useStableEvent((url: string) => pressLink({ url, sourceType: "markdown" }));
  const { workspaceRoot, serverId, filePath } = context;
  const galleryContext = useMemo(
    () => ({
      workspaceRoot,
      serverId,
      filePath,
      client: resolvedClient,
      galleries,
      expand,
      openOriginal,
    }),
    [workspaceRoot, serverId, filePath, resolvedClient, galleries, expand, openOriginal],
  );
  const segments = useMemo(
    () =>
      isWeb ? [{ kind: "markdown", id: "0", source: markdown }] : splitMermaidFences(markdown),
    [markdown],
  );
  return (
    <MermaidStreamingContext.Provider value={streaming}>
      <MarkdownGalleryContext.Provider value={galleryContext}>
        <ReplyFencesScope source={markdown}>
          <MarkdownBlockStack imageSources={imageSources}>
            {segments.map((segment) =>
              segment.kind === "mermaid" ? (
                <MermaidFence key={`${segment.kind}:${segment.id}`} code={segment.source} />
              ) : (
                <ThemedMarkdown
                  key={`${segment.kind}:${segment.id}`}
                  markdown={segment.source}
                  uniProps={pickMarkdownStyle(compact, muted)}
                  flavor="github"
                  selectable={selectable}
                  md4cFlags={MD4C_FLAGS}
                  linkRecognition={linkRecognition}
                  enableTaskListItemToggle={false}
                  enableLinkPreview={false}
                  enableBlockContextMenu={false}
                  // JS reveal owns pacing; native fade animation is a separate experiment.
                  streamingAnimation={false}
                  onLinkPress={pressLink}
                  onImagePress={pressImage}
                  renderers={isWeb ? WEB_RENDERERS : undefined}
                />
              ),
            )}
          </MarkdownBlockStack>
        </ReplyFencesScope>
      </MarkdownGalleryContext.Provider>
      {image ? <AttachmentLightbox source={image} onClose={closeImage} /> : null}
    </MermaidStreamingContext.Provider>
  );
});
