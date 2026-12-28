import {
  createFlythroughSampler,
  flythroughSoundtrackGain,
  type Flythrough,
  type FlythroughFrameSample,
  type FlythroughSoundtrack,
} from "@permitzip/bim-kernel";
import {
  recordFlythroughTimeline,
  type FlythroughHost,
  type FlythroughResult,
  type FlythroughTimeline,
  type RecordFlythroughOptions,
} from "./camera-path";

declare global {
  interface Window {
    /** Older Safari's name for `AudioContext`. */
    readonly webkitAudioContext?: typeof AudioContext;
  }
}

/**
 * Presentation flythrough recording: a saved storyboard (`ViewProps.flythrough`)
 * played through `recordFlythroughTimeline`, with its captions and title cards
 * burned into every frame and its soundtrack mixed into the WebM.
 *
 * The overlay is drawn on a 2D copy of the rendered frame, never on the live
 * viewport. It is printed matter, not editor chrome: a neutral paper-like
 * band and card with near-black type, the same in light and dark themes.
 */

/** Paper-like overlay colours: fixed, like printed sheets, so a video reads the same whatever the editor theme. */
const PAPER = "rgba(250, 249, 246, ";
const INK = "rgba(24, 24, 27, ";
const RULE = "rgba(24, 24, 27, ";
const FONT_STACK = '"Inter", "Helvetica Neue", Arial, sans-serif';

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  let remaining = text.trim().replace(/\s+/g, " ");
  while (remaining) {
    if (ctx.measureText(remaining).width <= maxWidth) {
      lines.push(remaining);
      break;
    }
    // Include the ellipsis in the measured width. Long IDs or CJK
    // captions need a break even when there are no spaces.
    const last = lines.length === maxLines - 1;
    const suffix = last ? "…" : "";
    const chars = Array.from(remaining);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(chars.slice(0, mid).join("") + suffix).width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    const space = chars.lastIndexOf(" ", lo);
    const cut = space > 0 ? space : lo;
    lines.push(chars.slice(0, cut).join("") + suffix);
    if (last || !cut) break;
    remaining = chars.slice(cut).join("").trimStart();
  }
  return lines;
}

/** Draw a frame's caption (lower-third band) and title card (full frame) over the rendered image. */
export function drawFlythroughOverlay(ctx: CanvasRenderingContext2D, frame: FlythroughFrameSample, width: number, height: number): void {
  const unit = Math.max(0.25, Math.min(width, height) / 1080);
  if (frame.caption && frame.caption.opacity > 0) {
    const o = frame.caption.opacity;
    const fontPx = Math.round(34 * unit);
    ctx.save();
    ctx.font = `500 ${fontPx}px ${FONT_STACK}`;
    const padX = Math.round(36 * unit);
    const padY = Math.round(20 * unit);
    const lineH = Math.round(fontPx * 1.3);
    const lines = wrapLines(ctx, frame.caption.text, width * 0.7, 2);
    const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const boxW = Math.min(width * 0.8, textW + padX * 2);
    const boxH = lines.length * lineH + padY * 2;
    const x = Math.round((width - boxW) / 2);
    const y = Math.round(height - boxH - height * 0.07);
    ctx.fillStyle = `${PAPER}${0.92 * o})`;
    ctx.fillRect(x, y, boxW, boxH);
    ctx.fillStyle = `${RULE}${0.85 * o})`;
    ctx.fillRect(x, y, Math.max(2, Math.round(6 * unit)), boxH);
    ctx.fillStyle = `${INK}${o})`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    lines.forEach((l, i) => ctx.fillText(l, x + padX, y + padY + i * lineH + (lineH - fontPx) / 2));
    ctx.restore();
  }
  if (frame.titleCard && frame.titleCard.opacity > 0) {
    const o = frame.titleCard.opacity;
    ctx.save();
    ctx.fillStyle = `${PAPER}${o})`;
    ctx.fillRect(0, 0, width, height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const titlePx = Math.round(76 * unit);
    const subPx = Math.round(36 * unit);
    ctx.font = `600 ${titlePx}px ${FONT_STACK}`;
    ctx.fillStyle = `${INK}${o})`;
    const titleLines = wrapLines(ctx, frame.titleCard.title, width * 0.8, 2);
    const blockH = titleLines.length * titlePx * 1.15 + (frame.titleCard.subtitle ? subPx * 2 : 0);
    let y = height / 2 - blockH / 2 + titlePx * 0.575;
    for (const l of titleLines) {
      ctx.fillText(l, width / 2, y);
      y += titlePx * 1.15;
    }
    ctx.fillStyle = `${RULE}${0.7 * o})`;
    ctx.fillRect(width / 2 - 60 * unit, y - titlePx * 0.35, 120 * unit, Math.max(2, 3 * unit));
    if (frame.titleCard.subtitle) {
      ctx.font = `400 ${subPx}px ${FONT_STACK}`;
      ctx.fillStyle = `${INK}${0.78 * o})`;
      ctx.fillText(wrapLines(ctx, frame.titleCard.subtitle, width * 0.8, 1)[0] ?? "", width / 2, y + subPx * 0.9);
    }
    ctx.restore();
  }
}

/** A loaded soundtrack, routed to a silent MediaStream for the recorder. */
export interface FlythroughSoundtrackHandle {
  readonly tracks: readonly MediaStreamTrack[];
  /** Start playback with its fades, timed to a `durationSec` video. */
  start(durationSec: number): void | Promise<void>;
  /** Stop playback and release the audio context. */
  stop(): void;
}

/** Why a soundtrack could not be used; the video records without sound. */
export interface FlythroughSoundtrackProblem {
  readonly problem: string;
}

/**
 * Load a soundtrack for recording. The audio is fetched by the browser from
 * its stored address (https:// or a site path) with CORS; nothing is uploaded
 * and nothing plays out loud. Resolves to a problem in words when the browser
 * has no Web Audio, the file can't be loaded, or the host refuses cross-origin
 * playback — the caller then records without sound.
 */
export async function loadFlythroughSoundtrack(
  soundtrack: FlythroughSoundtrack,
  opts?: { readonly timeoutMs?: number; readonly baseUrl?: string },
): Promise<FlythroughSoundtrackHandle | FlythroughSoundtrackProblem> {
  const AudioCtx: typeof AudioContext | undefined =
    typeof window !== "undefined" ? (window.AudioContext ?? window.webkitAudioContext) : undefined;
  if (!AudioCtx || typeof Audio === "undefined") {
    return { problem: "This browser can't mix audio into a recording, so the video was exported without its soundtrack." };
  }
  const audio = new Audio();
  audio.crossOrigin = "anonymous";
  audio.preload = "auto";
  try {
    audio.src = opts?.baseUrl ? new URL(soundtrack.uri, opts.baseUrl).href : soundtrack.uri;
  } catch {
    return { problem: `The soundtrack address "${soundtrack.uri}" isn't a valid address, so the video was exported without sound.` };
  }
  const loaded = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), opts?.timeoutMs ?? 15_000);
    audio.addEventListener("canplaythrough", () => { clearTimeout(timer); resolve(true); }, { once: true });
    audio.addEventListener("error", () => { clearTimeout(timer); resolve(false); }, { once: true });
    audio.load();
  });
  if (!loaded) {
    return {
      problem: `The soundtrack couldn't be loaded from ${soundtrack.uri}. Check the address, and that its host allows playback from this site (CORS). The video was exported without sound.`,
    };
  }
  if (Number.isFinite(audio.duration) && (soundtrack.startOffsetSec ?? 0) >= audio.duration) {
    return { problem: "The soundtrack starts beyond the end of the audio file. The video was exported without sound." };
  }
  let audioCtx: AudioContext;
  try {
    audioCtx = new AudioCtx();
  } catch {
    return { problem: "This browser refused to start audio, so the video was exported without its soundtrack." };
  }
  const source = audioCtx.createMediaElementSource(audio);
  const gain = audioCtx.createGain();
  gain.gain.value = 0;
  const dest = audioCtx.createMediaStreamDestination();
  source.connect(gain);
  gain.connect(dest);
  return {
    tracks: dest.stream.getAudioTracks(),
    async start(durationSec: number) {
      const now = audioCtx.currentTime;
      const volume = soundtrack.volume ?? 0.8;
      const fadeIn = Math.min(soundtrack.fadeInSec ?? 1, durationSec / 2);
      const fadeOut = Math.min(soundtrack.fadeOutSec ?? 2, durationSec / 2);
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(flythroughSoundtrackGain(soundtrack, 0, durationSec), now);
      if (fadeIn > 0) gain.gain.linearRampToValueAtTime(volume, now + fadeIn);
      else gain.gain.setValueAtTime(volume, now);
      if (fadeOut > 0) {
        gain.gain.setValueAtTime(volume, now + Math.max(fadeIn, durationSec - fadeOut));
        gain.gain.linearRampToValueAtTime(0, now + durationSec);
      }
      audio.currentTime = soundtrack.startOffsetSec ?? 0;
      await Promise.all([audioCtx.resume(), audio.play()]);
    },
    stop() {
      audio.pause();
      void audioCtx.close().catch(() => undefined);
    },
  };
}

/** Result of recording a storyboard: the recording, plus any soundtrack problem said in words. */
export interface FlythroughStoryboardResult extends FlythroughResult {
  readonly soundtrackProblem?: string;
}

/** The storyboard's video timeline, ready for `recordFlythroughTimeline` or a live preview. */
export function flythroughTimeline(flythrough: Flythrough): FlythroughTimeline<FlythroughFrameSample> {
  const sampler = createFlythroughSampler(flythrough);
  return { durationSec: sampler.durationSec, fps: sampler.fps, sample: (t) => sampler.sample(t) };
}

/**
 * Record a saved flythrough: camera moves, holds, captions and title cards
 * burned in, soundtrack mixed in when it loads (else recorded silent with a
 * problem in words). PNG frames carry the overlay too; they never carry sound.
 */
export async function recordFlythroughStoryboard(
  host: FlythroughHost,
  flythrough: Flythrough,
  opts?: Omit<RecordFlythroughOptions<FlythroughFrameSample>, "drawOverlay" | "audioTracks" | "onRecordingStart"> & {
    readonly soundtrackBaseUrl?: string;
    readonly loadSoundtrack?: typeof loadFlythroughSoundtrack;
  },
): Promise<FlythroughStoryboardResult> {
  const timeline = flythroughTimeline(flythrough);
  let soundtrack: FlythroughSoundtrackHandle | null = null;
  let soundtrackProblem: string | undefined;
  if (flythrough.soundtrack && opts?.mode !== "frames") {
    try {
      const loaded = await (opts?.loadSoundtrack ?? loadFlythroughSoundtrack)(flythrough.soundtrack, opts?.soundtrackBaseUrl ? { baseUrl: opts.soundtrackBaseUrl } : undefined);
      if ("problem" in loaded) soundtrackProblem = loaded.problem;
      else soundtrack = loaded;
    } catch {
      soundtrackProblem = "Audio setup failed. The video was exported without sound.";
    }
  }
  try {
    const result = await recordFlythroughTimeline(host, timeline, {
      ...opts,
      drawOverlay: drawFlythroughOverlay,
      ...(soundtrack ? {
        audioTracks: soundtrack.tracks,
        onRecordingStart: () => {
          // A media stream track exists even when autoplay is blocked.
          // Never wait for user activation while recording silent frames.
          soundtrackProblem = "The soundtrack did not start. The video was exported without sound.";
          void Promise.resolve().then(() => soundtrack?.start(timeline.durationSec)).then(
            () => { soundtrackProblem = undefined; },
            () => { soundtrackProblem = "The browser refused to play the soundtrack. The video was exported without sound."; },
          );
        },
      } : {}),
    });
    if (soundtrack && result.mode === "video" && (result.audioTrackCount ?? 0) === 0) {
      soundtrackProblem ??= "The recorder left the soundtrack out, so the video was exported without sound.";
    }
    return { ...result, ...(soundtrackProblem ? { soundtrackProblem, audioTrackCount: 0 } : {}) };
  } finally {
    soundtrack?.stop();
  }
}
