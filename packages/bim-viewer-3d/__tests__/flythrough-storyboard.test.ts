/** @jest-environment node */
import {
  FLYTHROUGH_THEME_PRESETS,
  createFlythroughSampler,
  flythroughSchema,
  type CropBox3d,
  type Flythrough,
  type FlythroughPresentationTheme,
  type VisualStyle,
} from "@permitzip/bim-kernel";
import {
  computeFlythroughOverlayLayout,
  drawFlythroughOverlay,
  flythroughTimeline,
  loadFlythroughSoundtrack,
  recordFlythroughStoryboard,
} from "../src/flythrough-storyboard";

/** A 2D context stand-in that records what the overlay paints. */
function recordingContext() {
  const texts: string[] = [];
  const fills: { style: string; rect: [number, number, number, number] }[] = [];
  const ctx = {
    font: "",
    fillStyle: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    measureText: (s: string) => ({ width: s.length * 10 }),
    fillText(s: string) {
      texts.push(s);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ style: String(ctx.fillStyle), rect: [x, y, w, h] });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, fills };
}

const flythrough: Flythrough = flythroughSchema.parse({
  fps: 24,
  shots: [
    { timeSec: 0, eyeMm: { x: 0, y: -40000, z: 30000 }, targetMm: { x: 0, y: 0, z: 0 }, holdSec: 1, caption: "Aerial approach" },
    { timeSec: 4, eyeMm: { x: 0, y: -10000, z: 5000 }, targetMm: { x: 0, y: 0, z: 3000 }, caption: "Fitness overlooks the pool deck" },
  ],
  titleCards: [
    { title: "Riverside Commons", subtitle: "Synthetic presentation", durationSec: 2, atShot: 0 },
    { title: "Thank you", durationSec: 2, atShot: 2 },
  ],
});

describe("flythrough storyboard overlay", () => {
  it("paints the opening title card on a full-frame paper card", () => {
    const sampler = createFlythroughSampler(flythrough);
    const { ctx, texts, fills } = recordingContext();
    drawFlythroughOverlay(ctx, sampler.sample(0.5), 1920, 1080);
    expect(texts).toEqual(["Riverside Commons", "Synthetic presentation"]);
    expect(fills[0]).toEqual({ style: "rgba(250, 249, 246, 1)", rect: [0, 0, 1920, 1080] });
  });

  it("paints the caption as a lower-third band once the camera arrives", () => {
    const sampler = createFlythroughSampler(flythrough);
    const { ctx, texts, fills } = recordingContext();
    const frame = sampler.sample(2.5);
    expect(frame.titleCard).toBeUndefined();
    drawFlythroughOverlay(ctx, frame, 1920, 1080);
    expect(texts).toEqual(["Aerial approach"]);
    const band = fills[0]!;
    expect(band.rect[1]).toBeGreaterThan(1080 / 2);
    expect(band.style.startsWith("rgba(250, 249, 246,")).toBe(true);
  });

  it("wraps a long caption to two lines with an ellipsis", () => {
    const { ctx, texts } = recordingContext();
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    drawFlythroughOverlay(ctx, { timeSec: 0, shotIndex: 0, pose: { eye: [0, 0, 1], target: [0, 1, 1], fovDeg: 50 }, caption: { text: long, opacity: 1 } } as never, 1280, 720);
    expect(texts).toHaveLength(2);
    expect(texts[1]!.endsWith("…")).toBe(true);
  });

  it("bounds long identifiers and marks truncated single-line subtitles", () => {
    const { ctx, texts } = recordingContext();
    const frame = createFlythroughSampler(flythrough).sample(0.5);
    const title = "X".repeat(120);
    drawFlythroughOverlay(ctx, { ...frame, titleCard: { title, subtitle: "room ".repeat(40), opacity: 1 } }, 800, 450);
    expect(texts.slice(0, 2).join("")).toBe(title);
    expect(texts[2]).toMatch(/…$/);
    expect(texts.every((text) => ctx.measureText(text).width <= 640)).toBe(true);
  });

  it("times the video to the storyboard, cards and holds included", () => {
    const timeline = flythroughTimeline(flythrough);
    expect(timeline.fps).toBe(24);
    expect(timeline.durationSec).toBe(2 + 1 + 4 + 2);
  });

  it("reports a soundtrack problem in words when the browser has no Web Audio", async () => {
    const result = await loadFlythroughSoundtrack({ uri: "https://media.example.com/theme.ogg" });
    expect("problem" in result && result.problem).toMatch(/exported without its soundtrack/);
  });

  it("keeps themed caption and title layouts strictly inside safe margins at landscape (16:9 / 1440x900) and portrait (9:16)", () => {
    const sizes: readonly [number, number][] = [
      [1920, 1080],
      [1440, 900],
      [1080, 1920],
      [720, 1280],
    ];
    for (const preset of FLYTHROUGH_THEME_PRESETS) {
      const theme: FlythroughPresentationTheme = { preset, safeMarginRatio: 0.07 };
      for (const [w, h] of sizes) {
        const layout = computeFlythroughOverlayLayout(w, h, theme);
        expect(layout.isPortrait).toBe(h > w);
        expect(layout.safeRect.x).toBeGreaterThanOrEqual(12);
        expect(layout.safeRect.y).toBeGreaterThanOrEqual(12);
        expect(layout.safeRect.x + layout.safeRect.width).toBeLessThanOrEqual(w - 12);
        expect(layout.safeRect.y + layout.safeRect.height).toBeLessThanOrEqual(h - 12);

        // Title card frame
        const sampler = createFlythroughSampler({ ...flythrough, presentationTheme: theme });
        const titleRec = recordingContext();
        drawFlythroughOverlay(titleRec.ctx, sampler.sample(0.5), w, h, { theme });
        expect(titleRec.texts).toContain("Riverside Commons");
        // Full-frame background + accent rule strictly inside safeRect
        expect(titleRec.fills[0]!.rect).toEqual([0, 0, w, h]);
        const ruleRect = titleRec.fills[1]!.rect;
        expect(ruleRect[0]).toBeGreaterThanOrEqual(layout.safeRect.x);
        expect(ruleRect[0] + ruleRect[2]).toBeLessThanOrEqual(layout.safeRect.x + layout.safeRect.width);
        expect(ruleRect[1]).toBeGreaterThanOrEqual(layout.safeRect.y);
        expect(ruleRect[1] + ruleRect[3]).toBeLessThanOrEqual(layout.safeRect.y + layout.safeRect.height);

        // Caption frame
        const capRec = recordingContext();
        drawFlythroughOverlay(capRec.ctx, sampler.sample(2.5), w, h, { theme });
        expect(capRec.texts).toEqual(["Aerial approach"]);
        const bandRect = capRec.fills[0]!.rect;
        expect(bandRect[0]).toBeGreaterThanOrEqual(layout.safeRect.x);
        expect(bandRect[0] + bandRect[2]).toBeLessThanOrEqual(layout.safeRect.x + layout.safeRect.width);
        expect(bandRect[1]).toBeGreaterThanOrEqual(layout.safeRect.y);
        expect(bandRect[1] + bandRect[3]).toBeLessThanOrEqual(layout.safeRect.y + layout.safeRect.height);
      }
    }
  });

  it("draws identical overlay commands for live preview and exported frames with reducedMotion", () => {
    const theme: FlythroughPresentationTheme = {
      preset: "editorial_dark",
      titlePlacement: "top_left",
      captionPlacement: "top_left",
      reducedMotion: "prefer_cuts",
    };
    const themed: Flythrough = { ...flythrough, presentationTheme: theme };
    const previewSampler = createFlythroughSampler(themed, { reducedMotion: false });
    const exportTimeline = flythroughTimeline(themed, { reducedMotion: false });

    for (const t of [0.5, 2.5, 5.0]) {
      const a = recordingContext();
      const b = recordingContext();
      const pFrame = previewSampler.sample(t);
      const eFrame = exportTimeline.sample(t);
      expect(eFrame).toEqual(pFrame);
      drawFlythroughOverlay(a.ctx, pFrame, 1280, 720, { theme });
      drawFlythroughOverlay(b.ctx, eFrame, 1280, 720, { theme });
      expect(b.texts).toEqual(a.texts);
      expect(b.fills).toEqual(a.fills);
    }
  });

  it("paints stateBadge and finishReveal badges strictly inside safe margins at landscape and portrait sizes", () => {
    const sizes: readonly [number, number][] = [
      [1920, 1080],
      [1440, 900],
      [720, 1280],
    ];
    const theme: FlythroughPresentationTheme = { preset: "editorial_dark", safeMarginRatio: 0.07 };
    const cmpBoard: Flythrough = flythroughSchema.parse({
      fps: 24,
      presentationTheme: theme,
      shots: [
        {
          timeSec: 0,
          eyeMm: { x: 0, y: -12000, z: 5000 },
          targetMm: { x: 0, y: 0, z: 1600 },
          holdSec: 2,
          caption: "Before — Open Living (Main · Rev 12)",
          stateBadge: { role: "before", label: "Open Living", stateRef: "Main · Rev 12", revision: 12, viewpointId: "vp-1" },
        },
        {
          timeSec: 0.5,
          eyeMm: { x: 0, y: -12000, z: 5000 },
          targetMm: { x: 0, y: 0, z: 1600 },
          holdSec: 2,
          caption: "After — Home Office (option-office · Rev 15)",
          stateBadge: { role: "after", label: "Home Office", stateRef: "option-office · Rev 15", revision: 15, viewpointId: "vp-1" },
        },
      ],
    });
    const sampler = createFlythroughSampler(cmpBoard);
    for (const [w, h] of sizes) {
      const layout = computeFlythroughOverlayLayout(w, h, theme);
      const beforeRec = recordingContext();
      drawFlythroughOverlay(beforeRec.ctx, sampler.sample(1.0), w, h, { theme });
      expect(beforeRec.texts).toContain("BEFORE");
      expect(beforeRec.texts.some((t) => t.includes("Open Living"))).toBe(true);
      const badgeRect = beforeRec.fills[0]!.rect;
      expect(badgeRect[0]).toBeGreaterThanOrEqual(layout.safeRect.x);
      expect(badgeRect[0] + badgeRect[2]).toBeLessThanOrEqual(layout.safeRect.x + layout.safeRect.width);
      expect(badgeRect[1]).toBeGreaterThanOrEqual(layout.safeRect.y);

      const afterRec = recordingContext();
      drawFlythroughOverlay(afterRec.ctx, sampler.sample(3.5), w, h, { theme });
      expect(afterRec.texts).toContain("AFTER");
      expect(afterRec.texts.some((t) => t.includes("Home Office"))).toBe(true);

      // Finish reveal stage pill
      const revealRec = recordingContext();
      drawFlythroughOverlay(
        revealRec.ctx,
        { timeSec: 1, shotIndex: 0, pose: sampler.sample(1).pose, finishReveal: 0.4, visualStyle: "shaded_edges" },
        w,
        h,
        { theme },
      );
      expect(revealRec.texts).toContain("3D GEOMETRY");
      expect(revealRec.texts).toContain("Finish 40%");
    }
  });

  it("drives host applyVisualStyle and applyCropBox during reveal recording and restores original state", async () => {
    const cutBox: CropBox3d = { center: { x: 5000, y: 4000, z: 600 }, halfSize: { x: 5500, y: 4500, z: 800 }, rotationDeg: 0 };
    const fullBox: CropBox3d = { center: { x: 5000, y: 4000, z: 1600 }, halfSize: { x: 5500, y: 4500, z: 2100 }, rotationDeg: 0 };
    const revealBoard: Flythrough = flythroughSchema.parse({
      fps: 10,
      shots: [
        { timeSec: 0, eyeMm: { x: 5000, y: 3500, z: 18000 }, targetMm: { x: 5000, y: 4000, z: 0 }, visualStyle: "hidden_line", cropBox3d: cutBox, finishReveal: 0 },
        { timeSec: 0.2, eyeMm: { x: -8000, y: -8000, z: 8000 }, targetMm: { x: 5000, y: 4000, z: 1500 }, visualStyle: "shaded_edges", cropBox3d: fullBox, finishReveal: 0.5 },
        { timeSec: 0.4, eyeMm: { x: -6000, y: -10000, z: 3000 }, targetMm: { x: 5000, y: 4000, z: 1500 }, visualStyle: "realistic", finishReveal: 1 },
      ],
    });
    const appliedStyles: (VisualStyle | undefined)[] = [];
    const appliedBoxes: (CropBox3d | null)[] = [];
    let currentStyle: VisualStyle = "shaded";
    const origCrop = { box: null as CropBox3d | null, crop: false, show: false };
    let currentCrop = origCrop;

    const result = await recordFlythroughStoryboard(
      {
        getCanvas: () => ({ toDataURL: () => "data:image/png;base64,AA==" } as unknown as HTMLCanvasElement),
        applyCameraPose() {},
        renderFrame() {},
        getVisualStyle: () => currentStyle,
        applyVisualStyle(style) {
          appliedStyles.push(style);
          if (style) currentStyle = style;
        },
        getCropBox: () => currentCrop,
        applyCropBox(box, opts) {
          appliedBoxes.push(box);
          currentCrop = { box, crop: opts?.crop ?? false, show: opts?.show ?? false };
        },
      },
      revealBoard,
      { mode: "frames" },
    );

    expect(result.mode).toBe("frames");
    expect(appliedStyles).toContain("hidden_line");
    expect(appliedStyles).toContain("shaded_edges");
    expect(appliedStyles).toContain("realistic");
    // Final restore puts original visualStyle & cropBox back
    expect(currentStyle).toBe("shaded");
    expect(currentCrop).toEqual(origCrop);
    // Saw clipped cut box during reveal and unclipped null on final realistic shot
    expect(appliedBoxes.some((b) => b !== null && b.halfSize.z < 2000)).toBe(true);
    expect(appliedBoxes.some((b) => b === null)).toBe(true);
  });
});

it("exports silent video with a warning if audio playback is refused after loading", async () => {
  const tracks: MediaStreamTrack[] = [];
  const stream = { addTrack: (t: MediaStreamTrack) => tracks.push(t), getTracks: () => tracks, getAudioTracks: () => tracks };
  let mime = "";
  class Recorder {
    static isTypeSupported() { return true; }
    state = "inactive";
    onstop?: () => void;
    constructor(_stream: MediaStream, opts: MediaRecorderOptions) { mime = opts.mimeType ?? ""; }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; this.onstop?.(); }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: Recorder });
  const stop = jest.fn();
  try {
    const base = { ...flythrough, fps: 10, titleCards: [], shots: [{ ...flythrough.shots[0]!, holdSec: 0 }, { ...flythrough.shots[1]!, timeSec: 0.2 }] };
    const result = await recordFlythroughStoryboard({
      getCanvas: () => ({ captureStream: () => stream } as unknown as HTMLCanvasElement),
      applyCameraPose() {}, renderFrame() {},
    }, { ...base, soundtrack: { uri: "/theme.ogg" } }, {
      loadSoundtrack: async () => ({
        tracks: [{ stop() {} } as MediaStreamTrack],
        start() { throw new Error("playback disabled"); },
        stop,
      }),
    });
    expect(result.mode).toBe("video");
    expect(result.soundtrackProblem).toMatch(/without sound/i);
    expect(result.audioTrackCount).toBe(0);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mime).toContain("opus");
  } finally {
    if (previous) Object.defineProperty(globalThis, "MediaRecorder", previous);
    else Reflect.deleteProperty(globalThis, "MediaRecorder");
  }
});
