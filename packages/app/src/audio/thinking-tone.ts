import { Buffer } from "buffer";
import type { AudioPlaybackSource } from "./audio-engine-types";

/** How long the thinking cue plays; voice mode repeats it while the agent works. */
export const THINKING_TONE_DURATION_MS = 2980;
/** The decoded cue: 16 kHz mono PCM16 for `THINKING_TONE_DURATION_MS`. */
export const THINKING_TONE_BYTES = 95_360;

let pending: Promise<Uint8Array<ArrayBuffer>> | null = null;

/**
 * Decodes the thinking cue on first use. The encoded clip is about 125 KB, so it stays off
 * the startup path: on web it downloads as its own chunk. A failed load is forgotten, so the
 * next play tries again.
 */
export function loadThinkingTone(): Promise<Uint8Array<ArrayBuffer>> {
  if (!pending) {
    const attempt = import("@/utils/thinking-tone.native-pcm").then((module) =>
      Uint8Array.from(Buffer.from(module.THINKING_TONE_NATIVE_PCM_BASE64, "base64")),
    );
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    pending = attempt;
  }
  return pending;
}

/** The cue as a playback source. Each read returns its own copy of the samples. */
export const thinkingToneSource: AudioPlaybackSource = {
  type: "audio/pcm;rate=16000;bits=16",
  size: THINKING_TONE_BYTES,
  async arrayBuffer() {
    const pcm = await loadThinkingTone();
    return pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength);
  },
};
