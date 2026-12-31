import { z } from "zod";
import {
  cameraKeyframeSchema,
  cameraPathDurationSec,
  sampleCameraPath,
  type CameraKeyframe,
  type CameraPath,
  type CameraPathEasing,
  type SampledCameraPose,
} from "./camera-path";
import { VISUAL_STYLES, type VisualStyle } from "./documents";
import type { BimElement } from "./types";
import { cropBox3dSchema, type CropBox3d } from "./view3d";

/**
 * A saved presentation flythrough: a storyboard of camera shots stored on a
 * 3D view (`ViewProps.flythrough`).
 *
 * The camera moves along the shots with the same Catmull-Rom path as
 * `CameraPath` (`sampleCameraPath`). On top of it a flythrough adds what a
 * presentation video needs: a pause on a shot (`holdSec`), a caption shown
 * from a shot until the next one, full-frame title cards played before a
 * shot or at the end, and an optional soundtrack reference mixed into the
 * exported video by the viewer.
 *
 * Everything here is pure and deterministic: `createFlythroughSampler`
 * turns the stored storyboard into one video timeline (title cards, holds and
 * moves in order) so the editor's preview, its video export and a script all
 * agree on what shows at every second.
 */

/** Peers that store and read `ViewProps.flythrough` (an older peer's strict view schema refuses the field). */
export const VIEW_FLYTHROUGH_FEATURE = "views:flythrough";
/** Peers that store and read `Flythrough.presentationTheme` (an older peer's strict flythrough schema refuses the field). */
export const VIEW_FLYTHROUGH_THEME_FEATURE = "views:flythrough-theme";
/** Peers that store and read per-shot reveal and state-comparison fields (`visualStyle`, `cropBox3d`, `finishReveal`, `stateBadge`). */
export const VIEW_FLYTHROUGH_REVEAL_FEATURE = "views:flythrough-reveal";

/** Explicit comparison role for state-comparison storyboard shots. */
export const FLYTHROUGH_STATE_ROLES = ["before", "after", "reference"] as const;
export type FlythroughStateRole = (typeof FLYTHROUGH_STATE_ROLES)[number];

/** Explicit before/after/reference state badge carried on a comparison shot. */
export const flythroughStateBadgeSchema = z
  .object({
    /** Comparison role shown on the state badge (`"before"`, `"after"`, or `"reference"`). */
    role: z.enum(FLYTHROUGH_STATE_ROLES),
    /** Visible human-readable label for the shown state (e.g. "Before — Open Plan" or "Option B"). */
    label: z.string().trim().min(1).max(80),
    /** Saved state reference shown alongside the label (e.g. "Rev 12", branch name, or saved view id). */
    stateRef: z.string().trim().min(1).max(120),
    /** Optional numeric model revision when referencing a concrete saved revision. */
    revision: z.number().int().min(0).optional(),
    /** Optional branch name when comparing saved model branches. */
    branchName: z.string().trim().min(1).max(120).optional(),
    /** Optional saved 3D view id whose framing this state shot matches. */
    viewId: z.string().trim().min(1).max(120).optional(),
    /** Optional shared viewpoint group id confirming paired shots share matched framing. */
    viewpointId: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export type FlythroughStateBadge = z.infer<typeof flythroughStateBadgeSchema>;

/** Named presentation theme presets for storyboard overlays and title cards. */
export const FLYTHROUGH_THEME_PRESETS = ["editorial_light", "editorial_dark", "blueprint_minimal"] as const;
export type FlythroughThemePreset = (typeof FLYTHROUGH_THEME_PRESETS)[number];

/** Restrained typographic family tokens for storyboard overlays. */
export const FLYTHROUGH_FONT_FAMILIES = ["sans", "serif", "mono"] as const;
export type FlythroughFontFamily = (typeof FLYTHROUGH_FONT_FAMILIES)[number];

/** Title card layout placement presets. */
export const FLYTHROUGH_TITLE_PLACEMENTS = ["center", "bottom_left", "top_left"] as const;
export type FlythroughTitlePlacement = (typeof FLYTHROUGH_TITLE_PLACEMENTS)[number];

/** Caption overlay placement presets. */
export const FLYTHROUGH_CAPTION_PLACEMENTS = ["bottom_center", "bottom_left", "top_left"] as const;
export type FlythroughCaptionPlacement = (typeof FLYTHROUGH_CAPTION_PLACEMENTS)[number];

/** Reduced-motion transition behavior for storyboard playback and export. */
export const FLYTHROUGH_REDUCED_MOTION_MODES = ["auto", "prefer_cuts", "full"] as const;
export type FlythroughReducedMotionMode = (typeof FLYTHROUGH_REDUCED_MOTION_MODES)[number];

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const hexColorSchema = z.string().regex(HEX_COLOR_RE, "Colour must be a 6-digit hex code such as #FAF8F4.");

/** Optional presentation theme stored on a storyboard: restrained typography, colour palette, placement, safe margins and motion behavior. */
export const flythroughPresentationThemeSchema = z
  .object({
    /** Named base palette & layout preset. Absent when overriding defaults directly: resolves as `editorial_light`. */
    preset: z.enum(FLYTHROUGH_THEME_PRESETS).optional(),
    /** Typographic voice for titles and captions. */
    fontFamily: z.enum(FLYTHROUGH_FONT_FAMILIES).optional(),
    /** Restrained typography scale multiplier (0.75–1.4). */
    textScale: z.number().finite().min(0.75).max(1.4).optional(),
    /** Surface colour for title cards and caption bands (`#RRGGBB`). */
    backgroundColor: hexColorSchema.optional(),
    /** Primary text colour (`#RRGGBB`). */
    foregroundColor: hexColorSchema.optional(),
    /** Accent rule / divider colour (`#RRGGBB`). */
    accentColor: hexColorSchema.optional(),
    /** Title card text alignment and placement preset. */
    titlePlacement: z.enum(FLYTHROUGH_TITLE_PLACEMENTS).optional(),
    /** Caption band placement preset. */
    captionPlacement: z.enum(FLYTHROUGH_CAPTION_PLACEMENTS).optional(),
    /** Inset safe margin as a fraction of frame dimensions (0.03–0.15). */
    safeMarginRatio: z.number().finite().min(0.03).max(0.15).optional(),
    /** Transition preference: `"auto"` follows viewer/OS preference, `"prefer_cuts"` uses calm cut transitions, `"full"` uses continuous camera moves and fades. */
    reducedMotion: z.enum(FLYTHROUGH_REDUCED_MOTION_MODES).optional(),
  })
  .strict();

export type FlythroughPresentationTheme = z.infer<typeof flythroughPresentationThemeSchema>;

/** Concrete RGB colour tuple (0–255). */
export type RgbColor = readonly [number, number, number];

/** Fully resolved presentation theme with concrete tokens and RGB values for preview and export. */
export interface ResolvedFlythroughPresentationTheme {
  readonly preset: FlythroughThemePreset;
  readonly fontFamily: FlythroughFontFamily;
  readonly textScale: number;
  readonly backgroundColor: string;
  readonly foregroundColor: string;
  readonly accentColor: string;
  readonly backgroundRgb: RgbColor;
  readonly foregroundRgb: RgbColor;
  readonly accentRgb: RgbColor;
  readonly titlePlacement: FlythroughTitlePlacement;
  readonly captionPlacement: FlythroughCaptionPlacement;
  readonly safeMarginRatio: number;
  readonly reducedMotion: FlythroughReducedMotionMode;
}

function parseHexRgb(hex: string): RgbColor {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ] as const;
}

/** Built-in presentation theme presets (trade-neutral typography, colour and safe-margin tokens). */
export const PRESENTATION_THEME_PRESETS: Readonly<Record<FlythroughThemePreset, Omit<ResolvedFlythroughPresentationTheme, "backgroundRgb" | "foregroundRgb" | "accentRgb">>> = {
  editorial_light: {
    preset: "editorial_light",
    fontFamily: "serif",
    textScale: 1,
    backgroundColor: "#FAF8F4",
    foregroundColor: "#1A1A1D",
    accentColor: "#7C5D3B",
    titlePlacement: "bottom_left",
    captionPlacement: "bottom_left",
    safeMarginRatio: 0.07,
    reducedMotion: "auto",
  },
  editorial_dark: {
    preset: "editorial_dark",
    fontFamily: "serif",
    textScale: 1,
    backgroundColor: "#141518",
    foregroundColor: "#F5F3EE",
    accentColor: "#C8A878",
    titlePlacement: "bottom_left",
    captionPlacement: "bottom_left",
    safeMarginRatio: 0.07,
    reducedMotion: "auto",
  },
  blueprint_minimal: {
    preset: "blueprint_minimal",
    fontFamily: "sans",
    textScale: 0.96,
    backgroundColor: "#F4F7FA",
    foregroundColor: "#11243D",
    accentColor: "#1F5FA8",
    titlePlacement: "center",
    captionPlacement: "bottom_center",
    safeMarginRatio: 0.06,
    reducedMotion: "auto",
  },
};

/** Resolve an optional presentation theme into concrete typography, colour, placement and motion tokens. */
export function resolveFlythroughPresentationTheme(theme: FlythroughPresentationTheme): ResolvedFlythroughPresentationTheme {
  const base = PRESENTATION_THEME_PRESETS[theme.preset ?? "editorial_light"];
  const backgroundColor = (theme.backgroundColor ?? base.backgroundColor).toUpperCase();
  const foregroundColor = (theme.foregroundColor ?? base.foregroundColor).toUpperCase();
  const accentColor = (theme.accentColor ?? base.accentColor).toUpperCase();
  return {
    preset: base.preset,
    fontFamily: theme.fontFamily ?? base.fontFamily,
    textScale: theme.textScale ?? base.textScale,
    backgroundColor,
    foregroundColor,
    accentColor,
    backgroundRgb: parseHexRgb(backgroundColor),
    foregroundRgb: parseHexRgb(foregroundColor),
    accentRgb: parseHexRgb(accentColor),
    titlePlacement: theme.titlePlacement ?? base.titlePlacement,
    captionPlacement: theme.captionPlacement ?? base.captionPlacement,
    safeMarginRatio: theme.safeMarginRatio ?? base.safeMarginRatio,
    reducedMotion: theme.reducedMotion ?? base.reducedMotion,
  };
}

/** A peer from before `views:flythrough-theme` reads the same storyboard using default classic overlay styling. */
export function lowerFlythroughThemeForOlderPeer(el: BimElement): BimElement {
  if (el.kind !== "view" || el.props?.flythrough?.presentationTheme === undefined) return el;
  const { presentationTheme: _theme, ...flythrough } = el.props.flythrough;
  return { ...el, props: { ...el.props, flythrough } };
}

interface RevealShotLike {
  readonly visualStyle?: unknown;
  readonly cropBox3d?: unknown;
  readonly finishReveal?: unknown;
  readonly stateBadge?: unknown;
}

/** True when any shot on the storyboard carries reveal or state-comparison fields (`visualStyle`, `cropBox3d`, `finishReveal`, `stateBadge`). */
export function flythroughHasRevealFields(flythrough: { readonly shots?: readonly RevealShotLike[] } | undefined | null): boolean {
  const shots = flythrough?.shots;
  if (!shots) return false;
  return shots.some(
    (s) =>
      s.visualStyle !== undefined ||
      s.cropBox3d !== undefined ||
      s.finishReveal !== undefined ||
      s.stateBadge !== undefined,
  );
}

/** Extract only the reveal/comparison fields from shots so write guards can detect changes cleanly. */
export function flythroughRevealSnapshot(
  flythrough: { readonly shots?: readonly RevealShotLike[] } | undefined | null,
): readonly Record<string, unknown>[] {
  const shots = flythrough?.shots;
  if (!shots) return [];
  return shots.map((s) => ({
    visualStyle: s.visualStyle ?? null,
    cropBox3d: s.cropBox3d ?? null,
    finishReveal: s.finishReveal ?? null,
    stateBadge: s.stateBadge ?? null,
  }));
}

/** A peer from before `views:flythrough-reveal` reads the same storyboard without per-shot cut, reveal, or state-badge fields. */
export function lowerFlythroughRevealForOlderPeer(el: BimElement): BimElement {
  if (el.kind !== "view" || !el.props?.flythrough || !flythroughHasRevealFields(el.props.flythrough)) return el;
  const shots = el.props.flythrough.shots.map((shot) => {
    const { visualStyle: _vs, cropBox3d: _cb, finishReveal: _fr, stateBadge: _sb, ...rest } = shot;
    return rest;
  });
  return { ...el, props: { ...el.props, flythrough: { ...el.props.flythrough, shots } } };
}

/** Longest storyboard video, title cards and holds included (30 minutes). */
export const FLYTHROUGH_MAX_DURATION_SEC = 1800;
/** Most title cards one flythrough carries. */
export const FLYTHROUGH_MAX_TITLE_CARDS = 12;
/** Longest caption, in characters. */
export const FLYTHROUGH_CAPTION_MAX_CHARS = 200;
/** Seconds a caption or title card takes to fade in or out. */
export const FLYTHROUGH_FADE_SEC = 0.5;

/** https:// or a site-relative path (`/media/theme.mp3`), never `//host`, `data:`, `blob:` or `javascript:`. */
function validSoundtrackUri(uri: string): boolean {
  // URL parsers treat a backslash like a slash for HTTP(S) origins.
  if (/[\s\\]/.test(uri)) return false;
  if (uri.startsWith("/")) return !uri.startsWith("//");
  if (!/^https:\/\/[^/]/i.test(uri)) return false;
  try {
    const url = new URL(uri);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** One shot: a camera keyframe, plus how long the camera pauses there, caption, and optional cut/finish reveal or state badge metadata. */
export const flythroughShotSchema = z
  .object({
    ...cameraKeyframeSchema.shape,
    /** Seconds the camera pauses on this shot after arriving, before moving on (0–60). */
    holdSec: z.number().finite().min(0).max(60).optional(),
    /** Caption burned into the video from this shot until the next one. */
    caption: z.string().trim().min(1).max(FLYTHROUGH_CAPTION_MAX_CHARS).optional(),
    /** Optional native 3D visual style applied during this shot (e.g. `"hidden_line"` -> `"shaded_edges"` -> `"realistic"`). */
    visualStyle: z.enum(VISUAL_STYLES).optional(),
    /** Optional native 3D section/crop box applied during this shot (smoothly interpolated between adjacent shots carrying `cropBox3d`). */
    cropBox3d: cropBox3dSchema.optional(),
    /** Optional material finish reveal factor in `[0, 1]` (0 = clean linework drawing, 0.5 = shaded 3D geometry, 1 = full physical finishes). */
    finishReveal: z.number().finite().min(0).max(1).optional(),
    /** Optional explicit before/after/reference state badge for revision or option comparison storyboards. */
    stateBadge: flythroughStateBadgeSchema.optional(),
  })
  .strict();

export type FlythroughShot = z.infer<typeof flythroughShotSchema>;

/** A full-frame title card: a title and optional subtitle over a neutral paper-like card. */
export const flythroughTitleCardSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    subtitle: z.string().trim().min(1).max(200).optional(),
    /** Seconds the card shows (0.5–30). */
    durationSec: z.number().finite().min(0.5).max(30),
    /** Plays before this shot (0 = the opening card); the number of shots plays it at the end. */
    atShot: z.number().int().min(0).max(120),
  })
  .strict();

export type FlythroughTitleCard = z.infer<typeof flythroughTitleCardSchema>;

/** A soundtrack reference mixed under the exported video. The model stores the address only, never the audio. */
export const flythroughSoundtrackSchema = z
  .object({
    /** https:// address or site-relative path of an audio file the browser can play (mp3, m4a, ogg, wav). */
    uri: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine(validSoundtrackUri, "The soundtrack must be an https:// address or a site-relative /path."),
    /** Track title, for the credits and the export dialog. */
    title: z.string().trim().min(1).max(120).optional(),
    /** Licence or attribution text for the track. */
    credit: z.string().trim().min(1).max(200).optional(),
    /** Playback volume, 0–1. Absent: 0.8. */
    volume: z.number().finite().min(0).max(1).optional(),
    /** Start this many seconds into the track. Absent: 0. */
    startOffsetSec: z.number().finite().min(0).max(3600).optional(),
    /** Fade-in at the start of the video, seconds. Absent: 1. */
    fadeInSec: z.number().finite().min(0).max(10).optional(),
    /** Fade-out at the end of the video, seconds. Absent: 2. */
    fadeOutSec: z.number().finite().min(0).max(10).optional(),
  })
  .strict();

export type FlythroughSoundtrack = z.infer<typeof flythroughSoundtrackSchema>;

/** The storyboard a 3D view saves as `ViewProps.flythrough`. The view's name is the flythrough's name. */
export const flythroughSchema = z
  .object({
    /** Frame rate for playback and export (10–60 fps). */
    fps: z.number().int().min(10).max(60),
    /** Two or more shots with non-decreasing `timeSec` (path time; holds and title cards add to it). */
    shots: z.array(flythroughShotSchema).min(2).max(120),
    titleCards: z.array(flythroughTitleCardSchema).max(FLYTHROUGH_MAX_TITLE_CARDS).optional(),
    soundtrack: flythroughSoundtrackSchema.optional(),
    /** Optional presentation theme for title cards, captions, safe margins and reduced-motion transitions. Omit to preserve classic styling. */
    presentationTheme: flythroughPresentationThemeSchema.optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    for (const [i, shot] of f.shots.entries()) {
      const before = f.shots[i - 1];
      if (before && shot.timeSec < before.timeSec) {
        ctx.addIssue({ code: "custom", path: ["shots", i, "timeSec"], message: "Shot times must not go backwards." });
      }
    }
    const first = f.shots[0], last = f.shots.at(-1);
    if (f.shots.length >= 2 && first && last && last.timeSec <= first.timeSec) {
      ctx.addIssue({ code: "custom", path: ["shots"], message: "The camera must move: the last shot's time must be after the first's." });
    }
    for (const [i, card] of (f.titleCards ?? []).entries()) {
      if (card.atShot > f.shots.length) {
        ctx.addIssue({ code: "custom", path: ["titleCards", i, "atShot"], message: `A title card plays before a shot (0–${f.shots.length - 1}) or at the end (${f.shots.length}).` });
      }
    }
    if (flythroughDurationSec(f) > FLYTHROUGH_MAX_DURATION_SEC) {
      ctx.addIssue({ code: "custom", path: ["shots"], message: `A flythrough runs at most ${FLYTHROUGH_MAX_DURATION_SEC / 60} minutes, title cards and holds included.` });
    }
  });

export type Flythrough = z.infer<typeof flythroughSchema>;

/** One stretch of the video timeline. */
export type FlythroughSegment =
  | { readonly kind: "card"; readonly startSec: number; readonly endSec: number; readonly shotIndex: number; readonly card: FlythroughTitleCard }
  | { readonly kind: "hold"; readonly startSec: number; readonly endSec: number; readonly shotIndex: number }
  | { readonly kind: "move"; readonly startSec: number; readonly endSec: number; readonly shotIndex: number; readonly pathFromSec: number };

/** What the video shows at one moment. */
export interface FlythroughFrameSample {
  /** Video time, seconds from the start. */
  readonly timeSec: number;
  readonly pose: SampledCameraPose;
  /** The shot the camera is on or leaving. */
  readonly shotIndex: number;
  /** Caption burned in at this moment, with its fade (0–1). */
  readonly caption?: { readonly text: string; readonly opacity: number };
  /** Title card covering the frame at this moment, with its fade (0–1). */
  readonly titleCard?: { readonly title: string; readonly subtitle?: string; readonly opacity: number };
  /** Optional native 3D visual style active for this frame. */
  readonly visualStyle?: VisualStyle;
  /** Optional native 3D section/crop box active for this frame. */
  readonly cropBox3d?: CropBox3d;
  /** Optional interpolated finish reveal progress in `[0, 1]` for drawing-to-building reveals. */
  readonly finishReveal?: number;
  /** Optional explicit before/after/reference state badge for comparison storyboards. */
  readonly stateBadge?: FlythroughStateBadge;
}

/** The storyboard turned into one timeline: sample it once per frame. */
export interface FlythroughSampler {
  readonly durationSec: number;
  readonly fps: number;
  readonly segments: readonly FlythroughSegment[];
  sample(timeSec: number): FlythroughFrameSample;
}

/** Options controlling storyboard timeline sampling (such as reduced-motion preference). */
export interface FlythroughSamplerOptions {
  /** Viewer/OS reduced-motion preference (`prefers-reduced-motion: reduce`). Applied when theme `reducedMotion` is `"auto"` or omitted. */
  readonly reducedMotion?: boolean;
}

/** Resolve whether reduced-motion transitions are active for a storyboard given a viewer/OS preference. */
export function isFlythroughReducedMotion(
  theme: FlythroughPresentationTheme | undefined,
  viewerReducedMotion = false,
): boolean {
  if (theme?.reducedMotion === "prefer_cuts") return true;
  if (theme?.reducedMotion === "full") return false;
  return Boolean(viewerReducedMotion);
}

type FlythroughLike = Pick<Flythrough, "shots"> & {
  readonly titleCards?: readonly FlythroughTitleCard[] | undefined;
  readonly fps?: number;
  readonly presentationTheme?: FlythroughPresentationTheme | undefined;
};

function buildSegments(f: FlythroughLike): FlythroughSegment[] {
  const shots = f.shots;
  const cards = f.titleCards ?? [];
  const out: FlythroughSegment[] = [];
  let t = 0;
  const pushCards = (at: number) => {
    for (const card of cards) {
      if (Math.min(card.atShot, shots.length) !== at) continue;
      out.push({ kind: "card", startSec: t, endSec: t + card.durationSec, shotIndex: Math.min(at, shots.length - 1), card });
      t += card.durationSec;
    }
  };
  for (const [i, shot] of shots.entries()) {
    pushCards(i);
    const hold = shot.holdSec ?? 0;
    if (hold > 0) {
      out.push({ kind: "hold", startSec: t, endSec: t + hold, shotIndex: i });
      t += hold;
    }
    const next = shots[i + 1];
    if (next) {
      const span = next.timeSec - shot.timeSec;
      if (span > 0) {
        out.push({ kind: "move", startSec: t, endSec: t + span, shotIndex: i, pathFromSec: shot.timeSec });
        t += span;
      }
    }
  }
  pushCards(shots.length);
  return out;
}

/** Total video length in seconds: the camera path plus every hold and title card. */
export function flythroughDurationSec(f: FlythroughLike): number {
  return buildSegments(f).at(-1)?.endSec ?? 0;
}

/** The camera path the shots describe (holds, captions and cards left out), for viewers that play a plain `CameraPath`. */
export function flythroughCameraPath(f: Pick<Flythrough, "shots"> & { readonly fps?: number }, opts: { readonly id: string; readonly name: string }): CameraPath {
  const keyframes: CameraKeyframe[] = f.shots.map((s) => ({
    timeSec: s.timeSec,
    eyeMm: s.eyeMm,
    targetMm: s.targetMm,
    fovDeg: s.fovDeg,
    ...(s.easing !== undefined ? { easing: s.easing } : {}),
    ...(s.label !== undefined ? { label: s.label } : {}),
    ...(s.atmosphere !== undefined ? { atmosphere: s.atmosphere } : {}),
  }));
  return { id: opts.id, name: opts.name, fps: f.fps ?? 30, loop: false, keyframes };
}

function fade(t: number, start: number, end: number, fadeIn: boolean, fadeOut: boolean): number {
  let o = 1;
  if (fadeIn) o = Math.min(o, (t - start) / FLYTHROUGH_FADE_SEC);
  if (fadeOut) o = Math.min(o, (end - t) / FLYTHROUGH_FADE_SEC);
  return Math.max(0, Math.min(1, o));
}

function applyShotEasing(u: number, easing: CameraPathEasing | undefined): number {
  const t = Math.max(0, Math.min(1, u));
  if (easing === "smoothstep") return t * t * (3 - 2 * t);
  if (easing === "ease_in_out") return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  return t;
}

function lerpNum(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function lerpAngleDeg(a: number, b: number, u: number): number {
  let delta = ((b - a + 540) % 360) - 180;
  if (delta < -180) delta += 360;
  return Math.round((a + delta * u) * 1000) / 1000;
}

function interpolateCropBox3d(a: CropBox3d, b: CropBox3d, u: number): CropBox3d {
  return {
    center: {
      x: Math.round(lerpNum(a.center.x, b.center.x, u) * 10) / 10,
      y: Math.round(lerpNum(a.center.y, b.center.y, u) * 10) / 10,
      z: Math.round(lerpNum(a.center.z, b.center.z, u) * 10) / 10,
    },
    halfSize: {
      x: Math.round(lerpNum(a.halfSize.x, b.halfSize.x, u) * 10) / 10,
      y: Math.round(lerpNum(a.halfSize.y, b.halfSize.y, u) * 10) / 10,
      z: Math.round(lerpNum(a.halfSize.z, b.halfSize.z, u) * 10) / 10,
    },
    rotationDeg: lerpAngleDeg(a.rotationDeg, b.rotationDeg, u),
  };
}

function styleForFinishReveal(reveal: number): VisualStyle {
  if (reveal < 0.25) return "hidden_line";
  if (reveal < 0.75) return "shaded_edges";
  return "realistic";
}

function sameCameraPose(a: FlythroughShot, b: FlythroughShot): boolean {
  return (
    Math.abs(a.eyeMm.x - b.eyeMm.x) <= 1e-3 &&
    Math.abs(a.eyeMm.y - b.eyeMm.y) <= 1e-3 &&
    Math.abs(a.eyeMm.z - b.eyeMm.z) <= 1e-3 &&
    Math.abs(a.targetMm.x - b.targetMm.x) <= 1e-3 &&
    Math.abs(a.targetMm.y - b.targetMm.y) <= 1e-3 &&
    Math.abs(a.targetMm.z - b.targetMm.z) <= 1e-3 &&
    Math.abs(a.fovDeg - b.fovDeg) <= 1e-3
  );
}

function shotRevealFields(
  shot: FlythroughShot | undefined,
  includeStateBadge: boolean,
): Pick<FlythroughFrameSample, "visualStyle" | "cropBox3d" | "finishReveal" | "stateBadge"> {
  if (!shot) return {};
  const visualStyle = shot.visualStyle ?? (shot.finishReveal !== undefined ? styleForFinishReveal(shot.finishReveal) : undefined);
  return {
    ...(visualStyle !== undefined ? { visualStyle } : {}),
    ...(shot.cropBox3d !== undefined ? { cropBox3d: shot.cropBox3d } : {}),
    ...(shot.finishReveal !== undefined ? { finishReveal: shot.finishReveal } : {}),
    ...(includeStateBadge && shot.stateBadge !== undefined ? { stateBadge: shot.stateBadge } : {}),
  };
}

/**
 * Turn a storyboard into its video timeline. Title cards play in list order
 * before their shot; a shot's hold follows its arrival; then the camera moves
 * to the next shot. A caption shows from its shot's arrival until the next
 * shot (or a title card) takes over, fading in and out.
 */
export function createFlythroughSampler(f: FlythroughLike, options?: FlythroughSamplerOptions): FlythroughSampler {
  const segments = buildSegments(f);
  const durationSec = segments.at(-1)?.endSec ?? 0;
  const reducedMotion = isFlythroughReducedMotion(f.presentationTheme, options?.reducedMotion ?? false);
  const path = flythroughCameraPath(f, { id: "flythrough", name: "Flythrough" });
  // Adjacent shots can cut instantly at one path time. A card or hold
  // belongs to its exact shot, and progress uses video time throughout.
  function shotPose(i: number, timeSec: number): SampledCameraPose {
    const shot = path.keyframes[i];
    if (!shot) throw new Error("This flythrough has no shot to show. Add a shot first.");
    const { eyeMm, targetMm, fovDeg, atmosphere } = shot;
    return { timeSec, eyeMm, targetMm, fovDeg, ...(atmosphere ? { atmosphere } : {}) };
  }

  // A caption's run: the shot's hold and move segments that follow each other without a card between.
  const captionRun = new Map<number, { start: number; end: number }>();
  for (const seg of segments) {
    if (seg.kind === "card") continue;
    const run = captionRun.get(seg.shotIndex);
    if (run && Math.abs(run.end - seg.startSec) < 1e-9) run.end = seg.endSec;
    else if (!run) captionRun.set(seg.shotIndex, { start: seg.startSec, end: seg.endSec });
  }

  function sample(timeSec: number): FlythroughFrameSample {
    const t = Math.max(0, Math.min(durationSec, Number.isFinite(timeSec) ? timeSec : 0));
    let seg = segments[segments.length - 1];
    for (const s of segments) {
      if (t < s.endSec) {
        seg = s;
        break;
      }
    }
    if (!seg) return { timeSec: t, pose: shotPose(0, t), shotIndex: 0 };
    if (seg.kind === "card") {
      const isFirst = seg.startSec <= 1e-9;
      const isLast = seg.endSec >= durationSec - 1e-9;
      const shot = f.shots[seg.shotIndex];
      return {
        timeSec: t,
        pose: shotPose(seg.shotIndex, t),
        shotIndex: seg.shotIndex,
        ...shotRevealFields(shot, false),
        titleCard: {
          title: seg.card.title,
          ...(seg.card.subtitle !== undefined ? { subtitle: seg.card.subtitle } : {}),
          opacity: reducedMotion ? 1 : fade(t, seg.startSec, seg.endSec, !isFirst, !isLast),
        },
      };
    }
    if (seg.kind === "move" && t === durationSec) {
      const shotIndex = path.keyframes.length - 1;
      return {
        timeSec: t,
        shotIndex,
        pose: shotPose(shotIndex, t),
        ...shotRevealFields(f.shots[shotIndex], true),
      };
    }
    const fromShot = f.shots[seg.shotIndex];
    const nextIdx = Math.min(seg.shotIndex + 1, path.keyframes.length - 1);
    const toShot = f.shots[nextIdx];
    let pose: SampledCameraPose;
    let activeShotIndex = seg.shotIndex;
    let reveal: Pick<FlythroughFrameSample, "visualStyle" | "cropBox3d" | "finishReveal" | "stateBadge">;

    if (seg.kind === "hold" || t === seg.startSec) {
      pose = shotPose(seg.shotIndex, t);
      reveal = shotRevealFields(fromShot, true);
    } else if (reducedMotion) {
      // Reduced-motion mode avoids continuous sweeping motion or moving cut planes by stepping cleanly at midpoint.
      const midpoint = (seg.startSec + seg.endSec) / 2;
      activeShotIndex = t < midpoint ? seg.shotIndex : nextIdx;
      pose = shotPose(activeShotIndex, t);
      reveal = shotRevealFields(f.shots[activeShotIndex], true);
    } else {
      const rawU = (t - seg.startSec) / Math.max(1e-9, seg.endSec - seg.startSec);
      const u = applyShotEasing(rawU, fromShot?.easing);
      // Matched comparison viewpoints with identical coordinates stay strictly locked (no Catmull-Rom overshoot).
      pose =
        fromShot && toShot && sameCameraPose(fromShot, toShot)
          ? shotPose(seg.shotIndex, t)
          : sampleCameraPath(path, seg.pathFromSec + (t - seg.startSec));

      const cropBox3d =
        fromShot?.cropBox3d && toShot?.cropBox3d
          ? interpolateCropBox3d(fromShot.cropBox3d, toShot.cropBox3d, u)
          : fromShot?.cropBox3d;
      const finishReveal =
        fromShot?.finishReveal !== undefined || toShot?.finishReveal !== undefined
          ? Math.round(lerpNum(fromShot?.finishReveal ?? (toShot?.finishReveal ?? 1), toShot?.finishReveal ?? (fromShot?.finishReveal ?? 1), u) * 1000) / 1000
          : undefined;
      let visualStyle: VisualStyle | undefined;
      if (finishReveal !== undefined) {
        visualStyle = styleForFinishReveal(finishReveal);
      } else if (fromShot?.visualStyle !== undefined || toShot?.visualStyle !== undefined) {
        visualStyle = u < 0.5 ? (fromShot?.visualStyle ?? toShot?.visualStyle) : (toShot?.visualStyle ?? fromShot?.visualStyle);
      }
      const stateBadge =
        fromShot?.stateBadge && toShot?.stateBadge && sameCameraPose(fromShot, toShot) && u >= 0.5
          ? toShot.stateBadge
          : (fromShot?.stateBadge ?? (u >= 0.5 ? toShot?.stateBadge : undefined));

      reveal = {
        ...(visualStyle !== undefined ? { visualStyle } : {}),
        ...(cropBox3d !== undefined ? { cropBox3d } : {}),
        ...(finishReveal !== undefined ? { finishReveal } : {}),
        ...(stateBadge !== undefined ? { stateBadge } : {}),
      };
    }

    const text = f.shots[seg.shotIndex]?.caption;
    const run = captionRun.get(seg.shotIndex);
    return {
      timeSec: t,
      pose: { ...pose, timeSec: t },
      shotIndex: activeShotIndex,
      ...reveal,
      ...(text && run
        ? {
            caption: {
              text,
              opacity: reducedMotion ? 1 : fade(t, run.start, run.end, true, run.end < durationSec - 1e-9),
            },
          }
        : {}),
    };
  }

  return { durationSec, fps: f.fps ?? 30, segments, sample };
}

/** What a flythrough's video shows at `timeSec` (builds the timeline each call; use `createFlythroughSampler` per frame). */
export function sampleFlythrough(f: FlythroughLike, timeSec: number, options?: FlythroughSamplerOptions): FlythroughFrameSample {
  return createFlythroughSampler(f, options).sample(timeSec);
}

/** Soundtrack gain (0–1) at `timeSec` of a `durationSec` video: the volume with its fade-in and fade-out. */
export function flythroughSoundtrackGain(soundtrack: FlythroughSoundtrack, timeSec: number, durationSec: number): number {
  const volume = soundtrack.volume ?? 0.8;
  const fadeIn = soundtrack.fadeInSec ?? 1;
  const fadeOut = soundtrack.fadeOutSec ?? 2;
  let g = volume;
  if (fadeIn > 0) g = Math.min(g, volume * (timeSec / fadeIn));
  if (fadeOut > 0) g = Math.min(g, volume * ((durationSec - timeSec) / fadeOut));
  return Math.max(0, Math.min(volume, g));
}

/** The timeline's total, for a cheap readout: `cameraPathDurationSec` of the shots plus holds and cards. */
export function flythroughSummary(f: FlythroughLike): { readonly durationSec: number; readonly pathSec: number; readonly shots: number; readonly titleCards: number; readonly captions: number } {
  const path = flythroughCameraPath(f, { id: "flythrough", name: "Flythrough" });
  return {
    durationSec: flythroughDurationSec(f),
    pathSec: cameraPathDurationSec(path),
    shots: f.shots.length,
    titleCards: f.titleCards?.length ?? 0,
    captions: f.shots.filter((s) => s.caption).length,
  };
}
