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
  VIEW_FLYTHROUGH_FEATURE,
  VIEW_TEMPLATES_FEATURE,
  asElementId,
  asRevision,
  commandSchema,
  createFlythroughSampler,
  flythroughCameraPath,
  flythroughDurationSec,
  flythroughSchema,
  flythroughSoundtrackGain,
  planCommit,
  toDocumentRecord,
  withUpgradePolicy,
  type CommandRequest,
  type Flythrough,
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
