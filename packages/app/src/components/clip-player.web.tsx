import {
  useId,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ChangeEvent,
} from "react";
import { triggerBrowserDownload } from "@/stores/browser-download";
import { MediaPreviewHeader } from "./media-preview-header.web";
import { addStyleSheet } from "@/utils/add-style-sheet";
import { CLIP_PLAYER_CSS, CLIP_PLAYER_STYLE_ID } from "./clip-player-styles";

addStyleSheet(CLIP_PLAYER_STYLE_ID, CLIP_PLAYER_CSS);

export interface ClipPlayerProps {
  uri: string;
  mime: string;
  label: string;
  title?: ReactNode;
  fileName?: string;
  onDownload?: () => void;
  autoPlay?: boolean;
  waiting?: boolean;
  error?: string;
  onRetry?: () => void;
}

function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

const BAR_COUNT = 80;
const PEAK_BYTES = 8 * 1024 * 1024;
// The timeline remains seekable when a recording is too large to decode for an overview.
async function readPeaks(uri: string, signal: AbortSignal) {
  const response = await fetch(uri, { headers: { Range: "bytes=0-" + PEAK_BYTES }, signal });
  if (!response.ok) return;
  const size = Number(response.headers.get("Content-Length"));
  const total = Number(response.headers.get("Content-Range")?.split("/")[1] ?? size);
  if (!size || !total || total > PEAK_BYTES || size > PEAK_BYTES) {
    await response.body?.cancel();
    return;
  }
  const bytes = await response.arrayBuffer();
  if (signal.aborted || bytes.byteLength !== total) return;
  const decoder = new OfflineAudioContext(1, 1, 8000);
  const audio = await decoder.decodeAudioData(bytes);
  if (signal.aborted) return;
  const peaks = Array<number>(BAR_COUNT).fill(0);
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const samples = audio.getChannelData(ch);
    for (let i = 0; i < samples.length; i++) {
      const bar = Math.floor((i * BAR_COUNT) / samples.length);
      peaks[bar] = Math.max(peaks[bar]!, Math.abs(samples[i]!));
    }
  }
  const max = Math.max(0.001, ...peaks);
  return peaks.map((value) => Math.max(2, Math.round((30 * value) / max)));
}

function SeekTrack({
  peaks,
  progress,
  duration,
  position,
  label,
  seek,
}: {
  peaks?: number[];
  progress: number;
  duration: number;
  position: number;
  label: string;
  seek: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const gradient = useId();
  const bars = useMemo(
    () =>
      peaks
        ?.map((height, i) => "M" + (4 * i + 1.5) + " " + (34 - height) / 2 + "v" + height)
        .join(" "),
    [peaks],
  );
  return (
    <span className="v-clip-track">
      {bars ? (
        <svg
          className="v-clip-wave"
          viewBox="0 0 320 34"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={gradient}>
              <stop offset={progress} className="v-clip-past" />
              <stop offset={progress} className="v-clip-future" />
            </linearGradient>
          </defs>
          <path
            d={bars}
            fill="none"
            stroke={"url(#" + gradient + ")"}
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <progress className="v-clip-progress" value={progress} max={1} />
      )}
      <input
        type="range"
        min="0"
        max={duration || 1}
        step="0.01"
        value={Math.min(position, duration)}
        disabled={!duration}
        aria-label={"Seek " + label}
        aria-valuetext={clock(position) + " of " + clock(duration)}
        onChange={seek}
      />
    </span>
  );
}

function ExpandButton({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="v-clip-expand"
      onClick={onClick}
      aria-label={expanded ? "Exit full screen" : "Full screen video"}
      title={expanded ? "Exit full screen" : "Full screen"}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path
          d={
            expanded ? "M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6" : "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6"
          }
        />
      </svg>
    </button>
  );
}

function ClipHeader({
  uri,
  label,
  title,
  fileName,
  onDownload,
}: Pick<ClipPlayerProps, "uri" | "label" | "title" | "fileName" | "onDownload">) {
  const [original, setOriginal] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    if (fileName || !uri) return;
    const controller = new AbortController();
    async function readName() {
      const response = await fetch(uri, { method: "HEAD", signal: controller.signal });
      const name = response.headers.get("X-Vorteo-Filename");
      if (name && !controller.signal.aborted) setOriginal(decodeURIComponent(name));
    }
    void readName().catch(() => {});
    return () => controller.abort();
  }, [uri, fileName]);
  const name = fileName || original;
  const save = useCallback(async () => {
    if (onDownload) {
      onDownload();
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      await triggerBrowserDownload(uri, name || label);
    } catch {
      setSaveError("Download failed. Try again.");
    } finally {
      setSaving(false);
    }
  }, [onDownload, uri, name, label]);
  return (
    <MediaPreviewHeader
      title={title || label}
      fileName={title || name !== label ? name : undefined}
      downloadName={name || label}
      disabled={!uri && !onDownload}
      saving={saving}
      onDownload={save}
    >
      {saveError && (
        <span role="status" className="v-clip-error">
          {saveError}
        </span>
      )}
    </MediaPreviewHeader>
  );
}

let playing: HTMLMediaElement | null = null;
export function ClipPlayer({
  uri,
  mime,
  label,
  title,
  fileName,
  onDownload,
  autoPlay,
  waiting,
  error,
  onRetry,
}: ClipPlayerProps) {
  const video = mime.startsWith("video/");
  const card = useRef<HTMLSpanElement>(null);
  const media = useRef<HTMLMediaElement | null>(null);
  const mountMedia = useCallback((node: HTMLMediaElement | null) => {
    media.current = node;
  }, []);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [active, setActive] = useState(false);
  const [failure, setFailure] = useState("");
  const [peaks, setPeaks] = useState<number[]>();
  const [expanded, setExpanded] = useState(false);

  const reportTime = useCallback(() => setPosition(media.current?.currentTime || 0), []);
  const reportDuration = useCallback(() => {
    const seconds = media.current?.duration;
    setDuration(seconds && Number.isFinite(seconds) ? seconds : 0);
  }, []);
  const started = useCallback(() => {
    if (playing && playing !== media.current) playing.pause();
    playing = media.current;
    setActive(true);
  }, []);
  const paused = useCallback(() => setActive(false), []);
  const failed = useCallback(() => setFailure("Unable to play this file."), []);
  useEffect(() => {
    if (!uri || video || !duration || duration > 600) return;
    const control = new AbortController();
    void readPeaks(uri, control.signal)
      .then((result) => {
        return result && !control.signal.aborted ? setPeaks(result) : undefined;
      })
      .catch(() => {});
    return () => control.abort();
  }, [uri, duration, video]);
  useEffect(() => {
    const element = media.current;
    return () => {
      if (playing === element) playing = null;
    };
  }, []);
  // Promote the existing player to the browser's top layer, just as an image
  // preview covers the app. The video element keeps playing throughout.
  useEffect(() => {
    const node = card.current;
    if (!expanded || !node) return;
    const previousFocus = document.activeElement;
    if (typeof node.showPopover === "function") {
      node.setAttribute("popover", "manual");
      node.showPopover();
    }
    const close = node.querySelector<HTMLButtonElement>(".v-clip-expand");
    close?.focus();
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
      }
      if (event.key === "Tab") {
        const controls = node?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input:not(:disabled)",
        );
        if (!controls?.length) return;
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        }
        if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("keydown", handleKey, true);
      if (node.hasAttribute("popover")) {
        node.hidePopover();
        node.removeAttribute("popover");
      }
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
        previousFocus.focus({ preventScroll: true });
    };
  }, [expanded]);
  const fullscreen = useCallback(() => setExpanded((value) => !value), []);
  const toggle = useCallback(async () => {
    if (!uri || failure || error) {
      if (onRetry) {
        onRetry();
        return;
      }
      setFailure("");
      media.current?.load();
    }
    if (active) media.current?.pause();
    else
      try {
        await media.current?.play();
      } catch {
        setFailure("Playback interrupted. Try again.");
      }
  }, [active, uri, failure, error, onRetry]);
  const seek = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (media.current && duration) {
        media.current.currentTime = event.currentTarget.valueAsNumber;
        reportTime();
      }
    },
    [duration, reportTime],
  );
  const Tag = video ? "video" : "audio";
  const progress = position / (duration || 1);
  const message = failure || error;
  return (
    <span
      className={"v-clip" + (video ? " v-clip-video" : "") + (expanded ? " v-clip-expanded" : "")}
      ref={card}
      role={expanded ? "dialog" : "group"}
      aria-modal={expanded || undefined}
      aria-label={label}
    >
      <ClipHeader
        uri={uri}
        label={label}
        title={title}
        fileName={fileName}
        onDownload={onDownload}
      />
      {uri && (
        <Tag
          ref={mountMedia}
          src={uri}
          playsInline
          preload="metadata"
          autoPlay={autoPlay}
          aria-label={label}
          onLoadedMetadata={reportDuration}
          onDurationChange={reportDuration}
          onTimeUpdate={reportTime}
          onPlay={started}
          onPause={paused}
          onEnded={paused}
          onError={failed}
          onClick={video ? toggle : undefined}
        />
      )}
      <span className="v-clip-controls">
        <button
          type="button"
          className="v-clip-play"
          onClick={toggle}
          disabled={!uri && !waiting && !error}
          aria-label={(active ? "Pause " : "Play ") + label}
        >
          <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="currentColor">
            <path d={active ? "M6 4h4v16H6zm8 0h4v16h-4z" : "M7 4v16l13-8z"} />
          </svg>
        </button>
        <SeekTrack
          peaks={peaks}
          progress={progress}
          duration={duration}
          position={position}
          label={label}
          seek={seek}
        />
        <span className="v-clip-time">
          {clock(position)}
          <span> / </span>
          {duration ? clock(duration) : "–:––"}
        </span>
        {video && <ExpandButton expanded={expanded} onClick={fullscreen} />}
      </span>
      {message && (
        <span role="status" className="v-clip-error">
          {message}
        </span>
      )}
    </span>
  );
}
