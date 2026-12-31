/**
 * @jest-environment node
 *
 * A saved presentation flythrough (`ViewProps.flythrough`): the storyboard
 * schema, its video timeline (title cards, holds, moves, captions, fades),
 * and persistence on a 3D view through planCommit — gated on
 * `views:flythrough`, refused on other views and templates, cleared with
 * null, and put back exactly by restore_document_elements (undo).
 */
import {
  DEFAULT_SETTINGS,
  FLYTHROUGH_FADE_SEC,
  FLYTHROUGH_THEME_PRESETS,
  PRESENTATION_THEME_PRESETS,
  VIEW_FLYTHROUGH_FEATURE,
  VIEW_FLYTHROUGH_THEME_FEATURE,
  VIEW_TEMPLATES_FEATURE,
  asElementId,
  asRevision,
  buildPresentationTemplateStoryboard,
  canonicalJson,
  commandSchema,
  createFlythroughSampler,
  flythroughCameraPath,
  flythroughDurationSec,
  flythroughPresentationThemeSchema,
  flythroughSchema,
  flythroughSoundtrackGain,
  isFlythroughReducedMotion,
  lowerFlythroughThemeForOlderPeer,
  planCommit,
  resolveFlythroughPresentationTheme,
  toDocumentRecord,
  withUpgradePolicy,
  type CommandRequest,
  type Flythrough,
  type FlythroughPresentationTheme,
  type ModelState,
  type ViewElement,
} from "../src";

const NOW = () => "2026-12-17T00:00:00.000Z";
const ACTOR = { id: "tester", name: "Tester", kind: "human" as const };
let seq = 0;

function emptyModel(): ModelState {
  return { modelId: "m-fly", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function attempt(head: ModelState, raw: Record<string, unknown>, features: readonly string[] = [VIEW_FLYTHROUGH_FEATURE]) {
  seq += 1;
  const req: CommandRequest = { idempotencyKey: `fly-${seq}`, baseRevision: head.revision, actor: ACTOR, command: commandSchema.parse(raw) };
  return withUpgradePolicy((f) => features.includes(f), () => planCommit(head, [], req, NOW));
}

function commit(head: ModelState, raw: Record<string, unknown>, features?: readonly string[]): ModelState {
  const d = attempt(head, raw, features);
  if (!d.ok) throw new Error(`${String(raw.type)} refused: ${d.error.message}`);
  return d.model;
}

function refusal(head: ModelState, raw: Record<string, unknown>, features?: readonly string[]): string {
  const d = attempt(head, raw, features);
  if (d.ok) throw new Error(`${String(raw.type)} was accepted`);
  return d.error.message;
}

const p = (x: number, y: number, z: number) => ({ x, y, z });

/** Opening card 3 s · shot 0 (hold 2) · move 4 s · shot 1 · move 6 s · shot 2 (hold 1) · end card 2 s. */
const STORYBOARD: Flythrough = flythroughSchema.parse({
  fps: 30,
  shots: [
    { timeSec: 0, eyeMm: p(60000, -40000, 30000), targetMm: p(0, 0, 6000), holdSec: 2, caption: "Riverside Commons: 196 homes over shops", label: "Aerial" },
    { timeSec: 4, eyeMm: p(20000, -12000, 9000), targetMm: p(4000, 2000, 6000), caption: "Unit mix: 1BR 52% / 2BR 40% / 3BR 8%", label: "Unit mix" },
    { timeSec: 10, eyeMm: p(6000, 1000, 7600), targetMm: p(12000, 6000, 4000), holdSec: 1, caption: "Fitness overlooks the pool deck", label: "Fitness" },
  ],
  titleCards: [
    { title: "Riverside Commons", subtitle: "Mixed-use presentation", durationSec: 3, atShot: 0 },
    { title: "Thank you", durationSec: 2, atShot: 3 },
  ],
  soundtrack: { uri: "https://media.example.com/score/riverside-theme.mp3", title: "Riverside theme", volume: 0.6, fadeInSec: 1, fadeOutSec: 2 },
});

describe("flythrough storyboard schema", () => {
  test("parses a storyboard and fills keyframe defaults", () => {
    expect(STORYBOARD.shots[0]!.fovDeg).toBe(45);
    expect(STORYBOARD.titleCards).toHaveLength(2);
  });

  test.each([
    ["a javascript: soundtrack", { soundtrack: { uri: "javascript:alert(1)" } }, "https:// address"],
    ["a protocol-relative soundtrack", { soundtrack: { uri: "//evil.example/track.mp3" } }, "https:// address"],
    ["a backslash host escape", { soundtrack: { uri: "/\\example.org/track.ogg" } }, "https:// address"],
    ["an address without a host", { soundtrack: { uri: "https://?x" } }, "https:// address"],
    ["an http soundtrack", { soundtrack: { uri: "http://media.example.com/a.mp3" } }, "https:// address"],
    ["a card after the end", { titleCards: [{ title: "Late", durationSec: 2, atShot: 4 }] }, "at the end (3)"],
    ["an unknown field", { music: "loud" }, ""],
  ])("refuses %s", (_label, patch, message) => {
    const r = flythroughSchema.safeParse({ ...STORYBOARD, ...patch });
    expect(r.success).toBe(false);
    if (!r.success && message) expect(r.error.issues.map((i) => i.message).join(" ")).toContain(message);
  });

  test("refuses shot times that go backwards, a camera that never moves and a video past 30 minutes", () => {
    const shots = STORYBOARD.shots;
    expect(flythroughSchema.safeParse({ ...STORYBOARD, shots: [shots[0], { ...shots[1], timeSec: 0 }] }).success).toBe(false);
    expect(flythroughSchema.safeParse({ ...STORYBOARD, shots: [shots[1], shots[0]] }).success).toBe(false);
    const long = { fps: 30, shots: [shots[0], { ...shots[1], timeSec: 1900 }] };
    expect(flythroughSchema.safeParse(long).error?.issues[0]?.message).toContain("at most 30 minutes");
  });

  test("accepts a site-relative soundtrack path", () => {
    expect(flythroughSchema.safeParse({ ...STORYBOARD, soundtrack: { uri: "/media/theme.mp3" } }).success).toBe(true);
  });
});

describe("flythrough video timeline", () => {
  const s = createFlythroughSampler(STORYBOARD);

  test("lays out cards, holds and moves in order", () => {
    // 3 card + 2 hold + 4 move + 6 move + 1 hold + 2 card = 18 s
    expect(s.durationSec).toBe(18);
    expect(flythroughDurationSec(STORYBOARD)).toBe(18);
    expect(s.segments.map((g) => `${g.kind}@${g.startSec}-${g.endSec}`)).toEqual([
      "card@0-3",
      "hold@3-5",
      "move@5-9",
      "move@9-15",
      "hold@15-16",
      "card@16-18",
    ]);
  });

  test("the opening card starts fully opaque over the first shot; the end card ends opaque", () => {
    const open = s.sample(0);
    expect(open.titleCard).toEqual({ title: "Riverside Commons", subtitle: "Mixed-use presentation", opacity: 1 });
    expect(open.pose.eyeMm).toEqual(STORYBOARD.shots[0]!.eyeMm);
    expect(open.caption).toBeUndefined();
    expect(s.sample(2.9).titleCard?.opacity).toBeCloseTo(0.2, 5);
    expect(s.sample(16).titleCard?.opacity).toBe(0);
    expect(s.sample(18).titleCard).toMatchObject({ title: "Thank you", opacity: 1 });
  });

  test("a caption shows from its shot until the next, fading in and out", () => {
    expect(s.sample(3).caption).toEqual({ text: "Riverside Commons: 196 homes over shops", opacity: 0 });
    expect(s.sample(3 + FLYTHROUGH_FADE_SEC).caption?.opacity).toBe(1);
    expect(s.sample(7).caption?.text).toBe("Riverside Commons: 196 homes over shops");
    expect(s.sample(8.75).caption?.opacity).toBeCloseTo(0.5, 5);
    expect(s.sample(9.6).caption).toMatchObject({ text: "Unit mix: 1BR 52% / 2BR 40% / 3BR 8%", opacity: 1 });
    expect(s.sample(15.5).caption?.text).toBe("Fitness overlooks the pool deck");
  });

  test("a hold keeps the camera still; a move follows the camera path", () => {
    expect(s.sample(3.5).pose.eyeMm).toEqual(s.sample(4.9).pose.eyeMm);
    expect(s.sample(9).pose.eyeMm.x).toBeCloseTo(20000, 3);
    const mid = s.sample(12).pose.eyeMm;
    expect(mid.x).toBeLessThan(20000);
    expect(mid.x).toBeGreaterThan(6000);
    expect(s.sample(15.2).pose.eyeMm).toEqual(STORYBOARD.shots[2]!.eyeMm);
  });

  test("uses video time for title cards and respects a cut between shots at the same path time", () => {
    expect(s.sample(17).pose.timeSec).toBe(17);
    const [a, b, c] = STORYBOARD.shots;
    const tour = createFlythroughSampler({ shots: [a!, { ...b!, holdSec: 1 }, { ...c!, timeSec: 4, holdSec: 2 }] });
    expect(tour.sample(6.5).pose.eyeMm).toEqual(b!.eyeMm);
    expect(tour.sample(7.5).pose.eyeMm).toEqual(c!.eyeMm);
    expect(tour.sample(7.5).shotIndex).toBe(2);
  });

  test("a storyboard with no shots says so when a frame is asked for", () => {
    const sampler = createFlythroughSampler({ shots: [] });
    expect(sampler.durationSec).toBe(0);
    expect(() => sampler.sample(0)).toThrow("This flythrough has no shot to show. Add a shot first.");
  });

  test("the plain camera path leaves out holds, captions and cards", () => {
    const path = flythroughCameraPath(STORYBOARD, { id: "v", name: "Tour" });
    expect(path.keyframes).toHaveLength(3);
    expect(path.keyframes[2]).not.toHaveProperty("caption");
    expect(path.keyframes[0]).not.toHaveProperty("holdSec");
  });

  test("soundtrack gain fades in and out around the volume", () => {
    const st = STORYBOARD.soundtrack!;
    expect(flythroughSoundtrackGain(st, 0, 18)).toBe(0);
    expect(flythroughSoundtrackGain(st, 0.5, 18)).toBeCloseTo(0.3, 5);
    expect(flythroughSoundtrackGain(st, 9, 18)).toBe(0.6);
    expect(flythroughSoundtrackGain(st, 17, 18)).toBeCloseTo(0.3, 5);
    expect(flythroughSoundtrackGain(st, 18, 18)).toBe(0);
  });
});

describe("ViewProps.flythrough persistence", () => {
  const createFly = { type: "create_view", viewId: "v-fly", name: "Riverside Commons — Presentation", viewType: "three_d", props: { visualStyle: "realistic", flythrough: STORYBOARD } };

  test("create_view stores it; set_view_properties replaces and clears it", () => {
    let m = commit(emptyModel(), createFly);
    const v = m.elements[asElementId("v-fly")] as ViewElement;
    expect(v.props?.flythrough).toEqual(STORYBOARD);
    const shorter = { ...STORYBOARD, titleCards: undefined, soundtrack: undefined };
    delete (shorter as { titleCards?: unknown }).titleCards;
    delete (shorter as { soundtrack?: unknown }).soundtrack;
    m = commit(m, { type: "set_view_properties", viewId: "v-fly", props: { flythrough: shorter } });
    expect((m.elements[asElementId("v-fly")] as ViewElement).props?.flythrough).toEqual(shorter);
    m = commit(m, { type: "set_view_properties", viewId: "v-fly", props: { flythrough: null } }, []);
    expect((m.elements[asElementId("v-fly")] as ViewElement).props).not.toHaveProperty("flythrough");
  });

  test("an older model server: writing one is refused in words, other view edits still save", () => {
    expect(refusal(emptyModel(), createFly, [])).toContain("Flythroughs can't be saved yet");
    const m = commit(emptyModel(), createFly);
    expect(() => commit(m, { type: "rename_view", viewId: "v-fly", name: "Tour B" }, [])).not.toThrow();
    expect(refusal(m, { type: "duplicate_view", viewId: "v-fly", newViewId: "v-fly-2" }, [])).toContain("Flythroughs can't be saved yet");
  });

  test("only 3D views carry one, never a template", () => {
    let m = commit(emptyModel(), { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "create_view", viewId: "v-plan", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1" } });
    expect(refusal(m, { type: "set_view_properties", viewId: "v-plan", props: { flythrough: STORYBOARD } })).toBe("Only 3D views can carry a flythrough.");
    expect(refusal(m, { type: "create_view_template", viewTemplateId: "t-1", name: "Look", locks: [], props: { flythrough: STORYBOARD } }, [VIEW_FLYTHROUGH_FEATURE, VIEW_TEMPLATES_FEATURE])).toContain("A view template can't carry a flythrough");
  });

  test("restore_document_elements (undo) puts the flythrough back exactly", () => {
    const m0 = commit(emptyModel(), createFly);
    const before = m0.elements[asElementId("v-fly")]!;
    const m1 = commit(m0, { type: "set_view_properties", viewId: "v-fly", props: { flythrough: null } }, []);
    const current = m1.elements[asElementId("v-fly")]!;
    expect(refusal(m1, { type: "restore_document_elements", items: [{ elementId: "v-fly", before: toDocumentRecord(before), expectedVersion: current.version }] }, [])).toContain("Flythroughs can't be saved yet");
    const undone = commit(m1, { type: "restore_document_elements", items: [{ elementId: "v-fly", before: toDocumentRecord(before), expectedVersion: current.version }] });
    expect((undone.elements[asElementId("v-fly")] as ViewElement).props?.flythrough).toEqual(STORYBOARD);
  });
});

describe("presentationTheme & reduced-motion support", () => {
  const THEME: FlythroughPresentationTheme = {
    preset: "editorial_dark",
    fontFamily: "serif",
    textScale: 1.1,
    accentColor: "#D4A373",
    titlePlacement: "bottom_left",
    captionPlacement: "bottom_left",
    safeMarginRatio: 0.08,
    reducedMotion: "prefer_cuts",
  };
  const THEMED_STORYBOARD: Flythrough = flythroughSchema.parse({
    ...STORYBOARD,
    presentationTheme: THEME,
  });

  test("omitting presentationTheme preserves classic storyboards with no theme injected", () => {
    const parsed = flythroughSchema.parse(STORYBOARD);
    expect(parsed.presentationTheme).toBeUndefined();
    expect("presentationTheme" in parsed).toBe(false);
  });

  test("resolves all built-in presets and explicit overrides deterministically", () => {
    for (const preset of FLYTHROUGH_THEME_PRESETS) {
      const resolved = resolveFlythroughPresentationTheme({ preset });
      expect(resolved.preset).toBe(preset);
      expect(resolved.backgroundColor).toBe(PRESENTATION_THEME_PRESETS[preset].backgroundColor);
      expect(resolved.backgroundRgb).toHaveLength(3);
      expect(resolved.foregroundRgb).toHaveLength(3);
      expect(resolved.accentRgb).toHaveLength(3);
    }
    const custom = resolveFlythroughPresentationTheme(THEME);
    expect(custom.accentColor).toBe("#D4A373");
    expect(custom.accentRgb).toEqual([212, 163, 115]);
    expect(custom.safeMarginRatio).toBe(0.08);
    expect(custom.reducedMotion).toBe("prefer_cuts");
  });

  test.each([
    ["bad hex color", { backgroundColor: "white" }],
    ["short hex color", { foregroundColor: "#fff" }],
    ["textScale too large", { textScale: 3 }],
    ["safeMarginRatio too small", { safeMarginRatio: 0.01 }],
    ["safeMarginRatio too large", { safeMarginRatio: 0.5 }],
    ["unknown preset", { preset: "neon_cyber" }],
    ["unknown key", { extra: true }],
  ])("refuses invalid presentationTheme (%s)", (_label, raw) => {
    expect(flythroughPresentationThemeSchema.safeParse(raw).success).toBe(false);
  });

  test("reduced-motion prefer_cuts and auto+viewer preference eliminate sweeping spline motion and fade ramps", () => {
    expect(isFlythroughReducedMotion(undefined, false)).toBe(false);
    expect(isFlythroughReducedMotion(undefined, true)).toBe(true);
    expect(isFlythroughReducedMotion({ reducedMotion: "prefer_cuts" }, false)).toBe(true);
    expect(isFlythroughReducedMotion({ reducedMotion: "full" }, true)).toBe(false);

    const cutSampler = createFlythroughSampler(THEMED_STORYBOARD);
    expect(cutSampler.durationSec).toBe(18);
    // Title card stays opaque (no fade ramp)
    expect(cutSampler.sample(2.9).titleCard?.opacity).toBe(1);
    // Caption starts fully opaque (no fade-in ramp)
    expect(cutSampler.sample(3.01).caption?.opacity).toBe(1);
    // During move segment [5..9] (midpoint 7): first half holds shot 0, second half steps cleanly to shot 1
    expect(cutSampler.sample(6).pose.eyeMm).toEqual(STORYBOARD.shots[0]!.eyeMm);
    expect(cutSampler.sample(8).pose.eyeMm).toEqual(STORYBOARD.shots[1]!.eyeMm);

    // Classic storyboard with viewer reducedMotion=true also respects OS reduced motion
    const osReduced = createFlythroughSampler(STORYBOARD, { reducedMotion: true });
    expect(osReduced.sample(6).pose.eyeMm).toEqual(STORYBOARD.shots[0]!.eyeMm);
    expect(osReduced.sample(8).pose.eyeMm).toEqual(STORYBOARD.shots[1]!.eyeMm);
  });

  test("round-trips presentationTheme through JSON, planCommit, undo/redo and gates older peers", () => {
    const both = [VIEW_FLYTHROUGH_FEATURE, VIEW_FLYTHROUGH_THEME_FEATURE];
    const createThemed = {
      type: "create_view",
      viewId: "v-themed",
      name: "Themed Tour",
      viewType: "three_d",
      props: { visualStyle: "realistic", flythrough: THEMED_STORYBOARD },
    };
    // Refused when peer lacks views:flythrough-theme
    expect(refusal(emptyModel(), createThemed, [VIEW_FLYTHROUGH_FEATURE])).toContain("Presentation themes on flythroughs can't be saved yet");
    // Accepted when peer supports both
    const m1 = commit(emptyModel(), createThemed, both);
    const saved = m1.elements[asElementId("v-themed")] as ViewElement;
    expect(saved.props?.flythrough?.presentationTheme).toEqual(THEME);
    // JSON round-trip
    const roundTripped = flythroughSchema.parse(JSON.parse(JSON.stringify(saved.props?.flythrough)));
    expect(roundTripped).toEqual(THEMED_STORYBOARD);
    // Lowering for older peers strips presentationTheme while preserving shots/cards/soundtrack
    const lowered = lowerFlythroughThemeForOlderPeer(saved) as ViewElement;
    expect(lowered.props?.flythrough?.presentationTheme).toBeUndefined();
    expect(lowered.props?.flythrough?.shots).toEqual(THEMED_STORYBOARD.shots);
    expect(lowered.props?.flythrough?.titleCards).toEqual(THEMED_STORYBOARD.titleCards);

    // Undo / redo via restore_document_elements
    const m2 = commit(m1, { type: "set_view_properties", viewId: "v-themed", props: { flythrough: STORYBOARD } }, both);
    expect((m2.elements[asElementId("v-themed")] as ViewElement).props?.flythrough?.presentationTheme).toBeUndefined();
    const cur = m2.elements[asElementId("v-themed")]!;
    const m3 = commit(
      m2,
      { type: "restore_document_elements", items: [{ elementId: "v-themed", before: toDocumentRecord(saved), expectedVersion: cur.version }] },
      both,
    );
    expect((m3.elements[asElementId("v-themed")] as ViewElement).props?.flythrough?.presentationTheme).toEqual(THEME);
  });
});

describe("buildPresentationTemplateStoryboard", () => {
  function syntheticHouse(): ModelState {
    const base = { version: 1, authoredRev: {}, createdBy: "tester", updatedAt: NOW() };
    const part = { level: "lvl-1", zone: "*", discipline: "general" as const };
    const lvlId = asElementId("lvl-1");
    const wallS = asElementId("w-s");
    const wallE = asElementId("w-e");
    const wallN = asElementId("w-n");
    const wallW = asElementId("w-w");
    const doorId = asElementId("d-entry");
    const slabId = asElementId("slab-1");
    const roomId = asElementId("rm-living");
    return {
      modelId: "m-house",
      revision: asRevision(1),
      settings: DEFAULT_SETTINGS,
      connections: [],
      elements: {
        [lvlId]: { ...base, id: lvlId, kind: "level", name: "Ground Floor", elevationMm: 0 },
        [wallS]: { ...base, id: wallS, kind: "wall", wallType: "exterior", start: { x: 0, y: 0 }, end: { x: 10000, y: 0 }, height: 3200, thickness: 250, partition: part },
        [wallE]: { ...base, id: wallE, kind: "wall", wallType: "exterior", start: { x: 10000, y: 0 }, end: { x: 10000, y: 8000 }, height: 3200, thickness: 250, partition: part },
        [wallN]: { ...base, id: wallN, kind: "wall", wallType: "exterior", start: { x: 10000, y: 8000 }, end: { x: 0, y: 8000 }, height: 3200, thickness: 250, partition: part },
        [wallW]: { ...base, id: wallW, kind: "wall", wallType: "exterior", start: { x: 0, y: 8000 }, end: { x: 0, y: 0 }, height: 3200, thickness: 250, partition: part },
        [doorId]: { ...base, id: doorId, kind: "opening", openingType: "door", mark: "D-1", hostId: wallS, offset: 5000, position: { x: 5000, y: 0 }, width: 1000, height: 2200, partition: part },
        [slabId]: { ...base, id: slabId, kind: "slab", outline: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 8000 }, { x: 0, y: 8000 }], thickness: 200, partition: part },
        [roomId]: { ...base, id: roomId, kind: "room", name: "Living Room", number: "101", areaSqM: 72.96, outline: [{ x: 200, y: 200 }, { x: 9800, y: 200 }, { x: 9800, y: 7800 }, { x: 200, y: 7800 }], partition: part },
      },
    };
  }

  test("generates an editable Arrival storyboard from native bounds, door and room without mutating model elements", () => {
    const house = syntheticHouse();
    const beforeSnapshot = canonicalJson(house.elements);

    const res = buildPresentationTemplateStoryboard(house, {
      template: "arrival",
      title: "Casa Sol",
      presentationTheme: { preset: "editorial_dark" },
    });

    expect(canonicalJson(house.elements)).toBe(beforeSnapshot);
    expect(res.template).toBe("arrival");
    expect(res.targetRoom?.name).toBe("Living Room");
    expect(res.flythrough.shots).toHaveLength(3);
    expect(res.flythrough.presentationTheme).toEqual({ preset: "editorial_dark" });
    expect(res.flythrough.titleCards?.length).toBeGreaterThanOrEqual(1);
    // Shot 1 is elevated exterior, Shot 2 is eye-level exterior approach (-Y from south door), Shot 3 is interior at eye level
    expect(res.flythrough.shots[0]!.eyeMm.z).toBeGreaterThan(5000);
    expect(res.flythrough.shots[1]!.eyeMm.y).toBeLessThan(0);
    expect(res.flythrough.shots[1]!.eyeMm.z).toBeCloseTo(1680, 1);
    expect(res.flythrough.shots[2]!.eyeMm.x).toBeGreaterThan(0);
    expect(res.flythrough.shots[2]!.eyeMm.y).toBeGreaterThan(0);
    expect(res.flythrough.shots[2]!.eyeMm.z).toBeCloseTo(1680, 1);
  });

  test("generates a Plan-to-Room storyboard from native room bounds and honors presentationTheme: null", () => {
    const house = syntheticHouse();
    const res = buildPresentationTemplateStoryboard(house, {
      template: "plan_to_room",
      roomName: "Living Room",
      presentationTheme: null,
    });
    expect(res.template).toBe("plan_to_room");
    expect(res.targetRoom?.id).toBe("rm-living");
    expect(res.flythrough.presentationTheme).toBeUndefined();
    expect(res.flythrough.shots).toHaveLength(3);
    // Descending elevation from overhead plan -> focus -> eye level
    expect(res.flythrough.shots[0]!.eyeMm.z).toBeGreaterThan(res.flythrough.shots[1]!.eyeMm.z);
    expect(res.flythrough.shots[1]!.eyeMm.z).toBeGreaterThan(res.flythrough.shots[2]!.eyeMm.z);
    expect(res.flythrough.shots[2]!.eyeMm.z).toBeCloseTo(1680, 1);
  });

  test("refuses empty models and unknown room targets in plain words", () => {
    expect(() => buildPresentationTemplateStoryboard(emptyModel(), { template: "arrival" })).toThrow(/empty model/i);
    const house = syntheticHouse();
    expect(() => buildPresentationTemplateStoryboard(house, { template: "plan_to_room", roomName: "Nonexistent Vault" })).toThrow(/Nonexistent Vault/);
  });
});
