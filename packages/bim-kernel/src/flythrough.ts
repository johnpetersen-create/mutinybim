import { z } from "zod";
import {
  cameraKeyframeSchema,
  cameraPathDurationSec,
  sampleCameraPath,
  type CameraKeyframe,
  type CameraPath,
  type SampledCameraPose,
} from "./camera-path";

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

/** One shot: a camera keyframe, plus how long the camera pauses there and the caption shown from it. */
export const flythroughShotSchema = z
  .object({
    ...cameraKeyframeSchema.shape,
    /** Seconds the camera pauses on this shot after arriving, before moving on (0–60). */
    holdSec: z.number().finite().min(0).max(60).optional(),
    /** Caption burned into the video from this shot until the next one. */
    caption: z.string().trim().min(1).max(FLYTHROUGH_CAPTION_MAX_CHARS).optional(),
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
}

/** The storyboard turned into one timeline: sample it once per frame. */
export interface FlythroughSampler {
  readonly durationSec: number;
  readonly fps: number;
  readonly segments: readonly FlythroughSegment[];
  sample(timeSec: number): FlythroughFrameSample;
}

type FlythroughLike = Pick<Flythrough, "shots"> & { readonly titleCards?: readonly FlythroughTitleCard[] | undefined; readonly fps?: number };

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

/**
 * Turn a storyboard into its video timeline. Title cards play in list order
 * before their shot; a shot's hold follows its arrival; then the camera moves
 * to the next shot. A caption shows from its shot's arrival until the next
 * shot (or a title card) takes over, fading in and out.
 */
export function createFlythroughSampler(f: FlythroughLike): FlythroughSampler {
  const segments = buildSegments(f);
  const durationSec = segments.at(-1)?.endSec ?? 0;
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
      return {
        timeSec: t,
        pose: shotPose(seg.shotIndex, t),
        shotIndex: seg.shotIndex,
        titleCard: {
          title: seg.card.title,
          ...(seg.card.subtitle !== undefined ? { subtitle: seg.card.subtitle } : {}),
          opacity: fade(t, seg.startSec, seg.endSec, !isFirst, !isLast),
        },
      };
    }
    if (seg.kind === "move" && t === durationSec) {
      const shotIndex = path.keyframes.length - 1;
      return { timeSec: t, shotIndex, pose: shotPose(shotIndex, t) };
    }
    const pose = seg.kind === "hold" || t === seg.startSec
      ? shotPose(seg.shotIndex, t)
      : sampleCameraPath(path, seg.pathFromSec + (t - seg.startSec));
    const text = f.shots[seg.shotIndex]?.caption;
    const run = captionRun.get(seg.shotIndex);
    return {
      timeSec: t,
      pose: { ...pose, timeSec: t },
      shotIndex: seg.shotIndex,
      ...(text && run ? { caption: { text, opacity: fade(t, run.start, run.end, true, run.end < durationSec - 1e-9) } } : {}),
    };
  }

  return { durationSec, fps: f.fps ?? 30, segments, sample };
}

/** What a flythrough's video shows at `timeSec` (builds the timeline each call; use `createFlythroughSampler` per frame). */
export function sampleFlythrough(f: FlythroughLike, timeSec: number): FlythroughFrameSample {
  return createFlythroughSampler(f).sample(timeSec);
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
