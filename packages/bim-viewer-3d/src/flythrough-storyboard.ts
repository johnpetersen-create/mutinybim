import {
  createFlythroughSampler,
  flythroughSoundtrackGain,
  resolveFlythroughPresentationTheme,
  type Flythrough,
  type FlythroughFontFamily,
  type FlythroughFrameSample,
  type FlythroughPresentationTheme,
  type FlythroughSamplerOptions,
  type FlythroughSoundtrack,
  type FlythroughStateBadge,
  type ResolvedFlythroughPresentationTheme,
  type RgbColor,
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

const FONT_STACKS: Readonly<Record<FlythroughFontFamily, string>> = {
  sans: '"Inter", "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  mono: '"JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace',
};

function rgba(rgb: RgbColor, alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function finishRevealStageLabel(reveal: number): string {
  if (reveal < 0.25) return "Drawing";
  if (reveal < 0.75) return "3D Geometry";
  return "Material Finishes";
}

function stateRoleTag(role: FlythroughStateBadge["role"]): string {
  if (role === "before") return "BEFORE";
  if (role === "after") return "AFTER";
  return "STATE";
}

function drawTopRightStatusBadge(
  ctx: CanvasRenderingContext2D,
  opts: {
    readonly tag: string;
    readonly text: string;
    readonly safeRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    readonly unit: number;
    readonly fontStack: string;
    readonly textScale: number;
    readonly bgStyle: string;
    readonly fgStyle: string;
    readonly accentStyle: string;
    readonly accentTextStyle: string;
  },
): void {
  const { tag, text, safeRect, unit, fontStack, textScale, bgStyle, fgStyle, accentStyle, accentTextStyle } = opts;
  const fontPx = Math.max(11, Math.round(24 * unit * textScale));
  const tagFontPx = Math.max(10, Math.round(20 * unit * textScale));
  const padX = Math.max(8, Math.round(18 * unit));
  const padY = Math.max(6, Math.round(11 * unit));
  const gap = Math.max(6, Math.round(12 * unit));
  const tagPadX = Math.max(6, Math.round(12 * unit));

  ctx.save();
  ctx.font = `700 ${tagFontPx}px ${fontStack}`;
  const tagW = Math.round(ctx.measureText(tag).width + tagPadX * 2);
  ctx.font = `500 ${fontPx}px ${fontStack}`;
  const maxTextW = Math.max(40, safeRect.width - tagW - padX * 2 - gap);
  const labelLine = wrapLines(ctx, text, maxTextW, 1)[0] ?? "";
  const labelW = Math.round(ctx.measureText(labelLine).width);
  const boxW = Math.min(safeRect.width, tagW + gap + labelW + padX * 2);
  const boxH = Math.max(fontPx, tagFontPx) + padY * 2;
  const x = Math.max(safeRect.x, Math.round(safeRect.x + safeRect.width - boxW));
  const y = safeRect.y;

  ctx.fillStyle = bgStyle;
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = accentStyle;
  ctx.fillRect(x, y, tagW, boxH);

  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.font = `700 ${tagFontPx}px ${fontStack}`;
  ctx.fillStyle = accentTextStyle;
  ctx.fillText(tag, x + tagW / 2, y + boxH / 2);

  ctx.textAlign = "left";
  ctx.font = `500 ${fontPx}px ${fontStack}`;
  ctx.fillStyle = fgStyle;
  ctx.fillText(labelLine, x + tagW + gap, y + boxH / 2);
  ctx.restore();
}

/** Optional overlay styling arguments shared by live preview and exported frames. */
export interface FlythroughOverlayOptions {
  /** Storyboard presentation theme. Omit to preserve classic paper-and-ink overlay styling. */
  readonly theme?: FlythroughPresentationTheme;
}

/** Pure deterministic overlay safe-margin and typography metrics for one frame size and theme. */
export interface FlythroughOverlayLayout {
  readonly width: number;
  readonly height: number;
  readonly isPortrait: boolean;
  readonly unit: number;
  readonly safeRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly fontStack: string;
  readonly captionFontPx: number;
  readonly titleFontPx: number;
  readonly subtitleFontPx: number;
  readonly captionMaxWidth: number;
  readonly titleMaxWidth: number;
  readonly captionMaxLines: number;
  readonly titleMaxLines: number;
  readonly subtitleMaxLines: number;
  readonly padX: number;
  readonly padY: number;
  readonly accentBarWidth: number;
  readonly theme: ResolvedFlythroughPresentationTheme;
}

/**
 * Compute deterministic safe-margin and typography layout for a themed
 * storyboard overlay at any landscape or portrait frame size.
 */
export function computeFlythroughOverlayLayout(
  width: number,
  height: number,
  theme: FlythroughPresentationTheme,
): FlythroughOverlayLayout {
  const resolved = resolveFlythroughPresentationTheme(theme);
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const isPortrait = safeH > safeW;
  const unit = Math.max(0.25, Math.min(safeW, safeH) / 1080);
  const marginX = Math.min(Math.floor(safeW * 0.25), Math.max(12, Math.round(safeW * resolved.safeMarginRatio)));
  const marginY = Math.min(Math.floor(safeH * 0.25), Math.max(12, Math.round(safeH * resolved.safeMarginRatio)));
  const innerW = Math.max(60, safeW - marginX * 2);
  const innerH = Math.max(60, safeH - marginY * 2);
  const padX = Math.round(32 * unit);
  const padY = Math.round(18 * unit);
  const captionFontPx = Math.max(12, Math.round((isPortrait ? 38 : 34) * unit * resolved.textScale));
  const titleFontPx = Math.max(18, Math.round((isPortrait ? 70 : 76) * unit * resolved.textScale));
  const subtitleFontPx = Math.max(12, Math.round((isPortrait ? 34 : 36) * unit * resolved.textScale));
  const captionMaxWidth = Math.max(40, Math.min(innerW - padX * 2, isPortrait ? innerW - padX * 2 : Math.round(safeW * 0.72) - padX * 2));
  return {
    width: safeW,
    height: safeH,
    isPortrait,
    unit,
    safeRect: { x: marginX, y: marginY, width: innerW, height: innerH },
    fontStack: FONT_STACKS[resolved.fontFamily],
    captionFontPx,
    titleFontPx,
    subtitleFontPx,
    captionMaxWidth,
    titleMaxWidth: innerW,
    captionMaxLines: isPortrait ? 3 : 2,
    titleMaxLines: isPortrait ? 3 : 2,
    subtitleMaxLines: isPortrait ? 2 : 1,
    padX,
    padY,
    accentBarWidth: Math.max(2, Math.round(6 * unit)),
    theme: resolved,
  };
}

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

/** Draw a frame's caption and title card over the rendered image (used identically by live preview and export). */
export function drawFlythroughOverlay(
  ctx: CanvasRenderingContext2D,
  frame: FlythroughFrameSample,
  width: number,
  height: number,
  opts?: FlythroughOverlayOptions,
): void {
  if (opts?.theme) {
    drawThemedFlythroughOverlay(ctx, frame, computeFlythroughOverlayLayout(width, height, opts.theme));
    return;
  }
  const unit = Math.max(0.25, Math.min(width, height) / 1080);
  const titleOpaque = (frame.titleCard?.opacity ?? 0) >= 0.98;
  if (!titleOpaque && (frame.stateBadge || frame.finishReveal !== undefined)) {
    const marginX = Math.min(Math.floor(width * 0.25), Math.max(12, Math.round(width * 0.06)));
    const marginY = Math.min(Math.floor(height * 0.25), Math.max(12, Math.round(height * 0.06)));
    const safeRect = { x: marginX, y: marginY, width: Math.max(60, width - marginX * 2), height: Math.max(60, height - marginY * 2) };
    if (frame.stateBadge) {
      drawTopRightStatusBadge(ctx, {
        tag: stateRoleTag(frame.stateBadge.role),
        text: `${frame.stateBadge.label} · ${frame.stateBadge.stateRef}`,
        safeRect,
        unit,
        fontStack: FONT_STACK,
        textScale: 1,
        bgStyle: `${PAPER}0.92)`,
        fgStyle: `${INK}1)`,
        accentStyle: frame.stateBadge.role === "after" ? "rgba(31, 95, 168, 0.95)" : `${RULE}0.9)`,
        accentTextStyle: `${PAPER}1)`,
      });
    } else if (frame.finishReveal !== undefined) {
      const pct = Math.round(Math.max(0, Math.min(1, frame.finishReveal)) * 100);
      drawTopRightStatusBadge(ctx, {
        tag: finishRevealStageLabel(frame.finishReveal).toUpperCase(),
        text: `Finish ${pct}%`,
        safeRect,
        unit,
        fontStack: FONT_STACK,
        textScale: 1,
        bgStyle: `${PAPER}0.92)`,
        fgStyle: `${INK}1)`,
        accentStyle: `${RULE}0.88)`,
        accentTextStyle: `${PAPER}1)`,
      });
    }
  }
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

function drawThemedFlythroughOverlay(
  ctx: CanvasRenderingContext2D,
  frame: FlythroughFrameSample,
  layout: FlythroughOverlayLayout,
): void {
  const { width, height, unit, safeRect, fontStack, theme } = layout;
  const titleOpaque = (frame.titleCard?.opacity ?? 0) >= 0.98;

  if (!titleOpaque && (frame.stateBadge || frame.finishReveal !== undefined)) {
    const isAfter = frame.stateBadge?.role === "after";
    const accentStyle = isAfter ? rgba(theme.accentRgb, 0.96) : rgba(theme.foregroundRgb, 0.9);
    const accentTextStyle = rgba(theme.backgroundRgb, 1);
    if (frame.stateBadge) {
      drawTopRightStatusBadge(ctx, {
        tag: stateRoleTag(frame.stateBadge.role),
        text: `${frame.stateBadge.label} · ${frame.stateBadge.stateRef}`,
        safeRect,
        unit,
        fontStack,
        textScale: theme.textScale,
        bgStyle: rgba(theme.backgroundRgb, 0.93),
        fgStyle: rgba(theme.foregroundRgb, 1),
        accentStyle,
        accentTextStyle,
      });
    } else if (frame.finishReveal !== undefined) {
      const pct = Math.round(Math.max(0, Math.min(1, frame.finishReveal)) * 100);
      drawTopRightStatusBadge(ctx, {
        tag: finishRevealStageLabel(frame.finishReveal).toUpperCase(),
        text: `Finish ${pct}%`,
        safeRect,
        unit,
        fontStack,
        textScale: theme.textScale,
        bgStyle: rgba(theme.backgroundRgb, 0.93),
        fgStyle: rgba(theme.foregroundRgb, 1),
        accentStyle: rgba(theme.accentRgb, 0.95),
        accentTextStyle,
      });
    }
  }

  if (frame.caption && frame.caption.opacity > 0) {
    const o = frame.caption.opacity;
    const fontPx = layout.captionFontPx;
    ctx.save();
    ctx.font = `500 ${fontPx}px ${fontStack}`;
    const lineH = Math.round(fontPx * 1.32);
    const lines = wrapLines(ctx, frame.caption.text, layout.captionMaxWidth, layout.captionMaxLines);
    const textW = lines.length > 0 ? Math.max(...lines.map((l) => ctx.measureText(l).width)) : 0;
    const boxW = Math.min(safeRect.width, Math.round(textW + layout.padX * 2));
    const boxH = Math.min(safeRect.height, lines.length * lineH + layout.padY * 2);
    let x = safeRect.x;
    let y = Math.round(safeRect.y + safeRect.height - boxH);
    if (theme.captionPlacement === "bottom_center") {
      x = Math.round(safeRect.x + (safeRect.width - boxW) / 2);
    } else if (theme.captionPlacement === "top_left") {
      x = safeRect.x;
      y = safeRect.y;
    }
    ctx.fillStyle = rgba(theme.backgroundRgb, 0.93 * o);
    ctx.fillRect(x, y, boxW, boxH);
    ctx.fillStyle = rgba(theme.accentRgb, 0.95 * o);
    ctx.fillRect(x, y, layout.accentBarWidth, boxH);
    ctx.fillStyle = rgba(theme.foregroundRgb, o);
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    lines.forEach((l, i) => ctx.fillText(l, x + layout.padX, y + layout.padY + i * lineH + (lineH - fontPx) / 2));
    ctx.restore();
  }

  if (frame.titleCard && frame.titleCard.opacity > 0) {
    const o = frame.titleCard.opacity;
    const titlePx = layout.titleFontPx;
    const subPx = layout.subtitleFontPx;
    const titleLineH = Math.round(titlePx * 1.18);
    const subLineH = Math.round(subPx * 1.35);
    const ruleH = Math.max(2, Math.round(3 * unit));
    const ruleW = Math.min(safeRect.width, Math.round(120 * unit));
    const ruleGap = Math.round(22 * unit);

    ctx.save();
    ctx.fillStyle = rgba(theme.backgroundRgb, o);
    ctx.fillRect(0, 0, width, height);

    ctx.font = `600 ${titlePx}px ${fontStack}`;
    const titleLines = wrapLines(ctx, frame.titleCard.title, layout.titleMaxWidth, layout.titleMaxLines);
    ctx.font = `400 ${subPx}px ${fontStack}`;
    const subLines = frame.titleCard.subtitle
      ? wrapLines(ctx, frame.titleCard.subtitle, layout.titleMaxWidth, layout.subtitleMaxLines)
      : [];

    const totalH =
      titleLines.length * titleLineH +
      ruleGap +
      ruleH +
      (subLines.length > 0 ? ruleGap + subLines.length * subLineH : 0);

    const centered = theme.titlePlacement === "center";
    const anchorX = centered ? Math.round(safeRect.x + safeRect.width / 2) : safeRect.x;
    let cursorY: number;
    if (centered) {
      cursorY = Math.max(safeRect.y, Math.round(safeRect.y + (safeRect.height - totalH) / 2));
    } else if (theme.titlePlacement === "bottom_left") {
      cursorY = Math.max(safeRect.y, Math.round(safeRect.y + safeRect.height - totalH));
    } else {
      cursorY = safeRect.y;
    }

    ctx.textAlign = centered ? "center" : "left";
    ctx.textBaseline = "top";
    ctx.font = `600 ${titlePx}px ${fontStack}`;
    ctx.fillStyle = rgba(theme.foregroundRgb, o);
    for (const line of titleLines) {
      ctx.fillText(line, anchorX, cursorY);
      cursorY += titleLineH;
    }

    cursorY += Math.round(ruleGap * 0.65);
    const ruleX = centered ? Math.round(anchorX - ruleW / 2) : safeRect.x;
    ctx.fillStyle = rgba(theme.accentRgb, 0.9 * o);
    ctx.fillRect(ruleX, cursorY, ruleW, ruleH);
    cursorY += ruleH + Math.round(ruleGap * 0.85);

    if (subLines.length > 0) {
      ctx.font = `400 ${subPx}px ${fontStack}`;
      ctx.fillStyle = rgba(theme.foregroundRgb, 0.78 * o);
      for (const line of subLines) {
        ctx.fillText(line, anchorX, cursorY);
        cursorY += subLineH;
      }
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
export function flythroughTimeline(
  flythrough: Flythrough,
  opts?: FlythroughSamplerOptions,
): FlythroughTimeline<FlythroughFrameSample> {
  const sampler = createFlythroughSampler(flythrough, opts);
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
    readonly reducedMotion?: boolean;
  },
): Promise<FlythroughStoryboardResult> {
  const timeline = flythroughTimeline(flythrough, opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : undefined);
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
  const overlayOpts: FlythroughOverlayOptions | undefined = flythrough.presentationTheme
    ? { theme: flythrough.presentationTheme }
    : undefined;
  try {
    const result = await recordFlythroughTimeline(host, timeline, {
      ...opts,
      drawOverlay: (ctx, frame, width, height) => drawFlythroughOverlay(ctx, frame, width, height, overlayOpts),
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
