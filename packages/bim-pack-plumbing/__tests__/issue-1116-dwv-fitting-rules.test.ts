/**
 * @jest-environment node
 *
 * Issue #1116 — three drain-waste-vent fitting rules that blocked standard details:
 * 1. A short trap-arm stub: small pipe may be as short as a close nipple and its fittings allow.
 * 2. A 45° wye side branch on a sloped 3" sanitary trunk, drawn or asked for with `angleDeg: 45`.
 * 3. Resizing a trunk whose hosted branch fittings end up too close: the refusal names the
 *    fitting, the direction and the distance, and `slideHosted` slides it the least it needs.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  builtinPartType,
  canonicalJson,
  draftElements,
  executeCommand,
  hostedPipeLayout,
  hostedSlidePlan,
  lengthText,
  planCommit,
  shortestStraightMm,
  straightPiece,
  validateModel,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type RunFitting,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { installFirstPartyPacks } from "@permitzip/bim-kernel/packs";
import { PLUMBING_GAS_PACK } from "../src";

const IN = 25.4;
const FT = 304.8;
const NOW = () => "2026-12-16T00:00:00.000Z";
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary 1" };
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });

let seq = 0;
class Model {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(id = "issue-1116") {
    this.head = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }
  submit(command: Command) {
    seq += 1;
    const base = this.head.revision;
    const req: CommandRequest = { idempotencyKey: `i1116-${seq}`, baseRevision: base, actor: { id: "engineer", name: "Engineer", kind: "human" }, command, clientSessionId: "issue-1116" };
    return planCommit(this.head, this.log.filter((cs) => cs.revision > base), req, NOW, this.log);
  }
  ok(command: Command): Changeset {
    const d = this.submit(command);
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }
  /** The refusal, with the model left exactly as it was. */
  refused(command: Command): { code: string; message: string; elementIds: readonly string[] } {
    const before = this.head;
    const d = this.submit(command);
    if (d.ok) throw new Error(`expected ${command.type} to be refused`);
    expect(this.head).toBe(before);
    return { code: d.error.code, message: d.error.message, elementIds: d.error.elementIds ?? [] };
  }
  seg(id: string): RunSegment {
    const el = this.head.elements[id];
    if (el?.kind !== "run_segment") throw new Error(`${id} is not a run segment`);
    return el;
  }
  fit(id: string): RunFitting {
    const el = this.head.elements[id];
    if (el?.kind !== "run_fitting") throw new Error(`${id} is not a fitting`);
    return el;
  }
}

beforeAll(() => {
  installFirstPartyPacks([PLUMBING_GAS_PACK]);
});

describe("#1116 (1) a short trap-arm stub is as short as the pipe and its fittings allow", () => {
  /** A level stub of `legMm`, then a turn straight down: the trap arm turning down inside a furring wall. */
  const stub = (size: ReturnType<typeof pvc>, legMm: number): Command => ({
    type: "route_run",
    idPrefix: "arm",
    levelId: "lvl-1",
    domain: "pipe",
    size,
    system: SAN,
    elevationMm: 600,
    points: [{ x: 0, y: 0 }, { x: legMm, y: 0 }, { x: legMm, y: 0, elevationMm: 100 }],
  });

  it("the shortest piece follows the pipe's size and never exceeds the model's setting", () => {
    // 1-1/2" PVC is 1.900" outside diameter: a close nipple seats one diameter, 48.26 mm.
    expect(shortestStraightMm(DEFAULT_SETTINGS, pvc(1.5))).toBeCloseTo(1.9 * IN, 2);
    expect(shortestStraightMm(DEFAULT_SETTINGS, pvc(3))).toBeCloseTo(3.5 * IN, 2);
    // 6" pipe (6.625" outside diameter) and larger keep the setting, as does every duct.
    expect(shortestStraightMm(DEFAULT_SETTINGS, pvc(6))).toBe(DEFAULT_SETTINGS.minStraightMm);
    expect(shortestStraightMm(DEFAULT_SETTINGS, { shape: "round", diameter: 4 * IN })).toBe(DEFAULT_SETTINGS.minStraightMm);
    expect(shortestStraightMm({ minStraightMm: 40 }, pvc(3))).toBe(40);
  });

  it("routes a 3 1/2 in. stub of 1-1/2 in. pipe into its elbow, with the fittings fitting", () => {
    const m = new Model("stub-ok");
    m.ok(stub(pvc(1.5), 90));
    const arm = m.seg("arm-s1");
    expect(Math.hypot(arm.end.x - arm.start.x, arm.end.y - arm.start.y)).toBeCloseTo(90, 0);
    expect(arm.end.x).toBeCloseTo(90, 3);
    // The elbow's take-out comes out of the stub and still leaves pipe.
    const piece = straightPiece(m.head.elements, arm);
    expect(piece.cutEnd).toBeGreaterThan(0);
    expect(piece.lengthMm).toBeGreaterThan(0);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("the 1-1/2 in. PVC stub must clear the elbow as well as the diameter minimum", () => {
    const m = new Model("stub-takeout");
    const r = m.refused(stub(pvc(1.5), 2 * IN));
    expect(r.code).toBe("min_straight_length");
    expect(r.message).toMatch(/the elbow there needs/);
  });

  it("still refuses a stub too short for its elbow, in the fitting's own numbers", () => {
    const m = new Model("stub-elbow");
    // Longer than a 2" close nipple (2.375"), shorter than the elbow's take-out.
    const elbow = (() => {
      const probe = new Model("stub-elbow-probe");
      probe.ok(stub(pvc(2), 150));
      return straightPiece(probe.head.elements, probe.seg("arm-s1")).cutEnd;
    })();
    const legMm = Math.max(61, Math.floor(elbow) - 2);
    expect(legMm).toBeLessThan(elbow);
    const r = m.refused(stub(pvc(2), legMm));
    expect(r.code).toBe("min_straight_length");
    expect(r.message).toMatch(/Leg 1 is .* long, but the elbow there needs /);
  });

  it("still refuses a piece shorter than a close nipple of its size, and larger pipe keeps its limit", () => {
    const small = new Model("stub-nipple").refused(stub(pvc(1.5), 40));
    expect(small.code).toBe("min_straight_length");
    expect(small.message).toMatch(/Leg 1 would be 0'-1 9\/16"; the shortest straight piece is 0'-1 15\/16"/);
    // 3" pipe can't do what 1-1/2" pipe can: the same 60 mm stub is under its 3 1/2" diameter.
    const three = new Model("stub-3in").refused(stub(pvc(3), 60));
    expect(three.code).toBe("min_straight_length");
    expect(three.message).toMatch(/the shortest straight piece is 0'-3 1\/2"/);
  });

  it("leaves duct at the model's shortest straight piece", () => {
    const r = new Model("duct-short").refused({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 4 * IN }, system: SA, elevationMm: 3000, points: [{ x: 0, y: 0 }, { x: 120, y: 0 }] });
    expect(r.code).toBe("min_straight_length");
    expect(r.message).toMatch(/the shortest straight piece is 0'-5 15\/16"/);
  });
});

describe("#1116 (2) a 45° wye side branch on a sloped 3 in. sanitary trunk", () => {
  /** 3" PVC falling at 1/4" per ft along +X; the water runs toward x = 5000. */
  const trunk = (): Model => {
    const m = new Model("wye-3in");
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: SAN, elevationMm: 1000, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] });
    expect(m.seg("main-s1").start.z).toBeGreaterThan(m.seg("main-s1").end.z);
    return m;
  };
  const lateral = (next: { x: number; y: number }, angleDeg?: number): Command => ({
    type: "route_run",
    idPrefix: "tub",
    levelId: "lvl-1",
    domain: "pipe",
    size: pvc(2),
    system: SAN,
    from: { kind: "run_branch", segmentId: "main-s1", ...(angleDeg !== undefined ? { angleDeg } : {}) },
    points: [{ x: 2500, y: 0 }, next],
  });

  it.each([
    ["asked for with angleDeg: 45", 45],
    ["drawn at 45° with no angle given", undefined],
  ])("places a dwv.wye at 45° in plan when %s", (_name, angleDeg) => {
    const m = trunk();
    m.ok(lateral({ x: 1500, y: 1000 }, angleDeg));
    const wye = m.fit(m.seg("main-s1").branches[0] ?? "");
    expect(wye.family).toBe("dwv.wye");
    expect(wye.host?.angleDeg).toBe(45);
    // The branch port points back upstream at 45°, so the wye enters the trunk pointing downstream.
    expect(wye.ports[0]?.direction.x).toBeCloseTo(-Math.SQRT1_2, 3);
    expect(wye.ports[0]?.direction.y).toBeCloseTo(Math.SQRT1_2, 3);
    const leg = m.seg("tub-s1");
    const plan = Math.hypot(leg.end.x - leg.start.x, leg.end.y - leg.start.y);
    expect((leg.end.x - leg.start.x) / plan).toBeCloseTo(-Math.SQRT1_2, 3);
    expect((leg.end.y - leg.start.y) / plan).toBeCloseTo(Math.SQRT1_2, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("a square branch with no angle still takes the combination wye", () => {
    const m = trunk();
    m.ok(lateral({ x: 2500, y: 1000 }));
    expect(m.fit(m.seg("main-s1").branches[0] ?? "").family).toBe("dwv.combo_wye_eighth");
  });

  // Three feet out from the branch point (2500, 0), back upstream at 45°: (1853.4, 646.6) mm, in the model's units.
  const AIM = `x ${lengthText(2500 - 914.4 * Math.SQRT1_2, "imperial")}, y ${lengthText(914.4 * Math.SQRT1_2, "imperial")}`;

  it("prints the aim point in feet and inches, not raw millimetres", () => {
    expect(AIM).toBe(`x 6'-1", y 2'-1 7/16"`);
  });

  it("refuses a 45° leg heading downstream and says which way to draw it", () => {
    const m = trunk();
    const drawn = m.refused(lateral({ x: 3500, y: 1000 }));
    expect(drawn.code).toBe("unsupported_geometry");
    expect(drawn.message).toMatch(/has to leave 3" PVC sanitary pipe straight out of it\. This leg heads downstream at 45°.*has to head upstream/);
    const asked = m.refused(lateral({ x: 3500, y: 1000 }, 45));
    expect(asked.message).toMatch(/A 45° branch enters the trunk pointing downstream/);
    expect(asked.message).toContain(`put the next point toward ${AIM}`);
  });

  it("prints both target coordinates in the model units for either end of the branch", () => {
    const m = trunk();
    m.head = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
    const outgoing = lateral({ x: 2500, y: 1000 }, 45);
    if (outgoing.type !== "route_run") throw new Error("expected a route");
    const { from, ...route } = outgoing;
    const incoming: Command = { ...route, to: from, points: [...route.points].reverse() };
    expect(m.refused(outgoing).message).toContain("put the next point toward x 1 793 mm, y 707 mm");
    expect(m.refused(incoming).message).toContain("come in from the direction of x 1 793 mm, y 707 mm");
  });

  it("refuses angleDeg: 45 with a square first leg instead of placing a square fitting", () => {
    const m = trunk();
    const r = m.refused(lateral({ x: 2500, y: 1000 }, 45));
    expect(r.code).toBe("unsupported_geometry");
    expect(r.message).toContain(`put the next point toward ${AIM} (3'-0" out from the trunk)`);
    expect(r.message).toMatch(/or leave out angleDeg for a square branch$/);
  });
});

describe("#1116 (3) resizing a trunk with hosted branch fittings close to its end", () => {
  /**
   * A 3" trunk east then north (an elbow at x = 3000), with a 2" branch 450 mm
   * short of the elbow that turns west after 1500 mm and ends open.
   */
  const fixture = (): Model => {
    const m = new Model("resize-near-branch");
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: SAN, elevationMm: 1000, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }] });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2550, y: 0 }, { x: 2550, y: 1500 }, { x: 1000, y: 1500 }] });
    expect(validateModel(m.head)).toEqual([]);
    return m;
  };
  /** The branch fitting a route put on the trunk (its elbows take the lower numbers). */
  const takeoff = (m: Model, prefix: string): string => m.seg("main-s1").branches.find((id) => id.startsWith(`${prefix}-`)) ?? "";
  const resize = (inches: number, slideHosted?: boolean): Command => ({ type: "resize_stretch", idPrefix: `rz${inches}`, segmentIds: ["main-s1", "main-s2"], size: pvc(inches), ...(slideHosted !== undefined ? { slideHosted } : {}) });

  it("the refusal names the fitting, the direction and the distance, and the option that slides it", () => {
    const m = fixture();
    const id = takeoff(m, "br");
    const r = m.refused(resize(6));
    expect(r.code).toBe("outside_host");
    expect(r.elementIds).toEqual(expect.arrayContaining(["main-s1", id]));
    expect(r.message).toContain(`(${id})`);
    expect(r.message).toMatch(/Slide the Combination wye & 1\/8 bend \(2" PVC\) \([\w-]+\) at least \d+'-\d+[ \d/]*" toward the start of the pipe \(to \d+'-\d+[ \d/]*" from its start\)/);
    expect(r.message).toMatch(/^The 3" PVC sanitary pipe can't be 6" PVC with its fittings where they are/);
    expect(r.message).toMatch(/Or resize with slideHosted: true to slide it for you/);
  });

  it("slideHosted slides the fitting the least it needs, and its branch follows", () => {
    const m = fixture();
    const id = takeoff(m, "br");
    const before = m.fit(id);
    const legBefore = m.seg("br-s1");
    const tailBefore = m.seg("br-s2");
    const preview = executeCommand(m.head, resize(6, true));
    const summary = preview.ok ? (preview.summary ?? []).join(" ") : "";
    m.ok(resize(6, true));
    const after = m.fit(id);
    const host = m.seg("main-s1");
    expect(host.size).toEqual(pvc(6));

    // Exactly clear of the elbow at the end, no further: the slide plan now asks for nothing.
    const layout = hostedPipeLayout(m.head.elements, host);
    const span = layout.spans.find((s) => s.id === id)!;
    expect(span.s + span.half).toBeCloseTo(layout.hi, 2);
    expect(hostedSlidePlan(layout)).toEqual({ ok: true, slides: [] });
    const slid = (before.host?.s ?? 0) - (after.host?.s ?? 0);
    expect(slid).toBeGreaterThan(0);

    // The branch leg moved with its fitting along the trunk and kept its direction; the leg past its elbow took up the difference.
    const leg = m.seg("br-s1");
    expect(legBefore.start.x - leg.start.x).toBeCloseTo(slid, 1);
    expect(leg.end.x).toBeCloseTo(leg.start.x, 3);
    const tail = m.seg("br-s2");
    expect(tail.end.x).toBeCloseTo(tailBefore.end.x, 3);
    expect(tail.end.y).toBeCloseTo(tailBefore.end.y, 3);
    expect(validateModel(m.head)).toEqual([]);
    expect(summary).toMatch(/Slid the Combination wye & 1\/8 bend \(2" PVC\) \([\w-]+\) .* toward the start of the 6" PVC sanitary pipe/);
    expect(summary).toContain(`(${id})`);
  });

  it("slideHosted moves nothing when the fittings already fit the new size", () => {
    const m = fixture();
    const before = m.fit(takeoff(m, "br")).host?.s;
    m.ok(resize(4, true));
    expect(m.fit(takeoff(m, "br")).host?.s).toBe(before);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("slideHosted keeps two fittings in order and clear of each other", () => {
    const m = fixture();
    m.ok({ type: "route_run", idPrefix: "b2", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2300, y: 0 }, { x: 2300, y: -1500 }, { x: 1000, y: -1500 }] });
    m.ok(resize(6, true));
    const layout = hostedPipeLayout(m.head.elements, m.seg("main-s1"));
    expect(layout.spans.map((s) => s.id)).toEqual([takeoff(m, "b2"), takeoff(m, "br")]);
    const [a, b] = layout.spans;
    expect(a!.s + a!.half).toBeLessThanOrEqual(b!.s - b!.half + 0.5);
    expect(b!.s + b!.half).toBeLessThanOrEqual(layout.hi + 0.5);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("slideHosted refuses, naming the fixture, when sliding would pull the branch off it", () => {
    const WC = builtinPartType("builtin:water-closet-floor@1");
    if (!WC) throw new Error("starter library");
    const m = new Model("resize-fixture");
    // The closet's waste drops and runs straight into the trunk 550 mm short of the trunk's elbow.
    m.ok({ type: "place_part", partId: "wc", typeId: WC.id, partType: WC.definition, levelId: "lvl-1", position: { x: 2450 + 150, y: 2 * FT }, offsetMm: 0, mark: "WC-1" });
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(4), system: SAN, elevationMm: -2 * FT, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: -3000 }] });
    m.ok({ type: "route_run", idPrefix: "wcb", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: SAN, elevationMm: -2 * FT, points: [{ x: 2450, y: 2 * FT }, { x: 2450, y: 0 }], from: { kind: "part", partId: "wc", connectorId: "waste" }, to: { kind: "run_branch", segmentId: "main-s1" } });
    const branchId = m.seg("main-s1").branches[0] ?? "";
    const original = canonicalJson(m.head);
    const part = m.head.elements["wc"];
    const r = m.refused({ type: "resize_stretch", idPrefix: "rz", segmentIds: ["main-s1", "main-s2"], size: pvc(8), slideHosted: true });
    expect(r.code).toBe("anchored_would_move");
    expect(r.message).toMatch(new RegExp(`\\(${branchId}\\) would have to slide .* toward the start of the pipe .*its branch can't follow\\. WC-1.* stays where it is`));
    expect(r.elementIds).toEqual(expect.arrayContaining(["main-s1", branchId, "wc"]));
    expect(m.head.elements["wc"]).toBe(part);
    expect(canonicalJson(m.head)).toBe(original);
  });

  describe("the slide plan moves as little as it can", () => {
    const span = (id: string, s: number) => ({ id: id as RunFitting["id"], s, half: 100, name: id });
    const moves = (plan: ReturnType<typeof hostedSlidePlan>) => (plan.ok ? plan.slides.map((x) => [x.id, x.toS]) : "no room");

    it("moves one fitting, not two, when one move clears the overlap", () => {
      // 300 and 450 overlap by 50; 650 is clear. Sliding the first back 50 is the only move needed.
      expect(moves(hostedSlidePlan({ spans: [span("a", 300), span("b", 450), span("c", 650)], lo: 0, hi: 1000 }))).toEqual([["a", 250]]);
      // The mirror: only the last moves.
      expect(moves(hostedSlidePlan({ spans: [span("a", 350), span("b", 550), span("c", 700)], lo: 0, hi: 1000 }))).toEqual([["c", 750]]);
    });

    it("checks tolerances across each gap, not each individual slide", () => {
      // These two 0.4 mm corrections are each below the check's 0.5 mm
      // tolerance. Omitting both would leave 0.8 mm of overlap.
      const spans = [span("a", 100.4), span("b", 299.6)];
      expect(moves(hostedSlidePlan({ spans, lo: 0, hi: 400 }))).toEqual([["a", 100], ["b", 300]]);
      const clear = [span("a", 100.2), span("b", 299.8)];
      expect(moves(hostedSlidePlan({ spans: clear, lo: 0, hi: 400 }))).toEqual([]);
    });

    it("leaves a fixed branch where it is when the others can make the room", () => {
      const layout = { spans: [span("a", 300), span("b", 450), span("c", 650)], lo: 0, hi: 1000 };
      expect(moves(hostedSlidePlan(layout, new Set(["c"])))).toEqual([["a", 250]]);
      // The first is fixed: the second moves on, and the third only as far as that pushes it.
      expect(moves(hostedSlidePlan(layout, new Set(["a"])))).toEqual([["b", 500], ["c", 700]]);
      const mirror = { spans: [span("a", 350), span("b", 550), span("c", 700)], lo: 0, hi: 1000 };
      expect(moves(hostedSlidePlan(mirror, new Set(["a"])))).toEqual([["c", 750]]);
      expect(moves(hostedSlidePlan(mirror, new Set(["c"])))).toEqual([["a", 300], ["b", 500]]);
    });

    it("keeps every result clear and in order, moves nothing that fits, and says when there is no room", () => {
      const layout = { spans: [span("a", 50), span("b", 180), span("c", 960)], lo: 0, hi: 1000 };
      const plan = hostedSlidePlan(layout);
      if (!plan.ok) throw new Error("expected a plan");
      const at = layout.spans.map((sp) => plan.slides.find((x) => x.id === sp.id)?.toS ?? sp.s);
      expect(at[0]! - 100).toBeGreaterThanOrEqual(0);
      expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(200);
      expect(at[2]! - at[1]!).toBeGreaterThanOrEqual(200);
      expect(at[2]! + 100).toBeLessThanOrEqual(1000);
      expect(moves(hostedSlidePlan({ spans: [span("a", 100), span("b", 300), span("c", 900)], lo: 0, hi: 1000 }))).toEqual([]);
      expect(hostedSlidePlan({ spans: [span("a", 100), span("b", 300)], lo: 0, hi: 350 })).toEqual({ ok: false, needMm: 400, haveMm: 350 });
    });
  });

  it("slideHosted slides the free branch and leaves the one on a fixture where it is; undo puts it all back", () => {
    const WC = builtinPartType("builtin:water-closet-floor@1");
    if (!WC) throw new Error("starter library");
    const m = new Model("resize-fixed-and-free");
    m.ok({ type: "place_part", partId: "wc", typeId: WC.id, partType: WC.definition, levelId: "lvl-1", position: { x: 2000 + 150, y: 2 * FT }, offsetMm: 0, mark: "WC-1" });
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(4), system: SAN, elevationMm: -2 * FT, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: -3000 }] });
    // Nearer the start: the closet's 3" waste, straight in, which can't slide. 260 mm on: a 2" branch that ends open and can.
    m.ok({ type: "route_run", idPrefix: "wcb", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: SAN, elevationMm: -2 * FT, points: [{ x: 2000, y: 2 * FT }, { x: 2000, y: 0 }], from: { kind: "part", partId: "wc", connectorId: "waste" }, to: { kind: "run_branch", segmentId: "main-s1" } });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2260, y: 0 }, { x: 2260, y: -1500 }, { x: 1000, y: -1500 }] });
    expect(validateModel(m.head)).toEqual([]);
    const fixedId = takeoff(m, "wcb");
    const freeId = takeoff(m, "br");
    const shape = () => canonicalJson(["wc", fixedId, freeId, "main-s1", "br-s1", "br-s2", "wcb-s1"].map((id) => {
      const el = m.head.elements[id];
      if (el?.kind === "run_segment") return [el.start, el.end, el.size, el.links];
      if (el?.kind === "run_fitting") return [el.host, el.position, el.ports];
      return el?.kind === "part" ? el.position : null;
    }));
    const before = shape();
    const fixedS = m.fit(fixedId).host?.s ?? 0;
    const freeS = m.fit(freeId).host?.s ?? 0;

    const cs = m.ok({ type: "resize_stretch", idPrefix: "rz", segmentIds: ["main-s1", "main-s2"], size: pvc(8), slideHosted: true });
    expect(m.fit(fixedId).host?.s).toBe(fixedS);
    expect(m.fit(freeId).host?.s ?? 0).toBeGreaterThan(freeS);
    // Clear of each other by their real lengths, and still joined to their branches.
    const layout = hostedPipeLayout(m.head.elements, m.seg("main-s1"));
    const [a, b] = layout.spans;
    expect(layout.spans.map((sp) => sp.id)).toEqual([fixedId, freeId]);
    expect(b!.s - b!.half).toBeCloseTo(a!.s + a!.half, 2);
    const leg = m.seg("br-s1");
    expect(leg.links.start).toEqual({ elementId: freeId, port: m.fit(freeId).ports[0]!.id });
    expect(leg.start).toEqual(m.fit(freeId).ports[0]!.position);
    expect(validateModel(m.head)).toEqual([]);

    m.ok({ type: "undo", revision: cs.revision });
    expect(shape()).toBe(before);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("a slide along the pitched trunk leaves its pitched branch falling the same way at the same slope", () => {
    const m = fixture();
    /** Inches of fall per foot of plan length, positive when the piece falls from its start to its end. */
    const fall = (id: string) => {
      const piece = m.seg(id);
      return ((piece.start.z - piece.end.z) / Math.hypot(piece.end.x - piece.start.x, piece.end.y - piece.start.y)) * 12;
    };
    // The trunk falls 1/4" per ft toward its end; both branch pieces rise away from it at the 2" minimum, 1/4" per ft.
    expect(fall("main-s1")).toBeCloseTo(0.25, 4);
    const before = [fall("br-s1"), fall("br-s2")];
    expect(before[0]).toBeCloseTo(-0.25, 4);
    expect(before[1]).toBeCloseTo(-0.25, 4);
    const heightBefore = m.fit(takeoff(m, "br")).position.z;

    m.ok(resize(6, true));
    // The fitting moved up the trunk's slope with its station: about 181 mm at 1/4" per ft is 3.8 mm higher.
    const slid = m.fit(takeoff(m, "br"));
    expect(slid.position.z - heightBefore).toBeGreaterThan(3);
    expect(slid.position.z - heightBefore).toBeLessThan(4.5);
    // Neither piece is flatter than it was, and neither reversed.
    expect(fall("br-s1")).toBeCloseTo(before[0]!, 4);
    expect(fall("br-s2")).toBeCloseTo(before[1]!, 4);
    expect(fall("br-s2")).toBeLessThanOrEqual(-0.25);
    expect(fall("main-s1")).toBeCloseTo(0.25, 4);
    expect(validateModel(m.head)).toEqual([]);
  });

  describe("fittings that were already too close before the resize", () => {
    /** The fixture with its branch fitting pushed 150 mm toward the elbow, as an older model might hold it: an open issue. */
    const overlapped = (): ModelState => {
      const m = fixture();
      const id = takeoff(m, "br");
      const f = m.fit(id);
      const elements = draftElements(m.head.elements);
      elements[id] = { ...f, host: { ...f.host!, s: f.host!.s + 150 } };
      const model = { ...m.head, elements };
      expect(validateModel(model).map((issue) => issue.code)).toEqual(["outside_host"]);
      return model;
    };

    it("without slideHosted, a resize that needs a longer slide than the model already did is refused", () => {
      const r = executeCommand(overlapped(), resize(4));
      if (r.ok) throw new Error("expected the resize to be refused");
      expect(r.error.code).toBe("outside_host");
      expect(r.error.message).toMatch(/^The 3" PVC sanitary pipe can't be 4" PVC with its fittings where they are.*Slide the Combination wye & 1\/8 bend \(2" PVC\) \([\w-]+\) at least 0'-5 5\/8" toward the start of the pipe/);
    });

    it("without slideHosted, a resize that leaves them no worse off still goes ahead", () => {
      const r = executeCommand(overlapped(), resize(2));
      expect(r.ok).toBe(true);
    });

    it("with slideHosted, the same resize slides the fitting clear and closes the issue", () => {
      const r = executeCommand(overlapped(), resize(4, true));
      if (!r.ok) throw new Error(r.error.message);
      expect(validateModel(r.model)).toEqual([]);
    });
  });

  describe("a host already too short for its fitting at any station", () => {
    const shortHost = (): Model => {
      const m = new Model("resize-short-host");
      const base = { type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, system: SAN };
      m.ok({ ...base, idPrefix: "main", size: pvc(3), elevationMm: 1000, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 240, y: 0 }] });
      m.ok({ ...base, idPrefix: "br", size: pvc(2), from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 120, y: 0 }, { x: 120, y: 1500 }] });
      // An older model with the open end cut back along the same 1:48 slope.
      const host = m.seg("main-s1");
      const elements = draftElements(m.head.elements);
      elements[host.id] = { ...host, end: { x: 140, y: 0, z: host.start.z - 140 / 48 } };
      m.head = { ...m.head, elements };
      expect(validateModel(m.head).map((issue) => issue.code)).toEqual(["outside_host"]);
      const plan = hostedSlidePlan(hostedPipeLayout(elements, m.seg(host.id)));
      if (plan.ok) throw new Error("expected no room even after sliding");
      expect(plan.haveMm).toBeCloseTo(140, 0);
      expect(plan.needMm).toBeCloseTo(174, 0);
      return m;
    };
    const command = (size: RunSegment["size"], slideHosted?: boolean): Command => ({
      type: "resize_stretch", idPrefix: "rz", segmentIds: ["main-s1"], size, ...(slideHosted !== undefined ? { slideHosted } : {}),
    });

    it("gives the resize refusal when a larger fitting increases the shortfall", () => {
      const m = shortHost();
      const before = canonicalJson(m.head);
      const r = m.refused(command(pvc(4)));
      expect(r.code).toBe("outside_host");
      expect(r.message).toMatch(/^The 3" PVC sanitary pipe can't be 4" PVC: .*between its end fittings/);
      expect(r.elementIds).toEqual(["main-s1", takeoff(m, "br")]);
      expect(canonicalJson(m.head)).toBe(before);
    });

    it("leaves an equal or smaller shortfall to the existing open-issue check", () => {
      const m = shortHost();
      // ABS has the same OD. Even the 2" PVC combination still needs about 146 mm.
      for (const size of [{ ...pvc(3), material: "abs" as const }, pvc(2)]) {
        const r = m.refused(command(size));
        expect(r.code).toBe("outside_host");
        expect(r.message).toMatch(/^This edit changes an element with an open issue/);
      }
      expect(m.refused(command(pvc(2), true)).message).toMatch(/^The 3" PVC sanitary pipe can't be 2" PVC: .*between its end fittings/);
    });
  });

  it("slideHosted refuses when the pipe is too short for its fittings at the new size", () => {
    const m = new Model("resize-no-room");
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: SAN, elevationMm: 1000, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 3000 }] });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 550, y: 0 }, { x: 550, y: 1500 }, { x: -800, y: 1500 }] });
    m.ok({ type: "route_run", idPrefix: "b2", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 250, y: 0 }, { x: 250, y: -1500 }, { x: -800, y: -1500 }] });
    const r = m.refused({ type: "resize_stretch", idPrefix: "rz", segmentIds: ["main-s1", "main-s2"], size: pvc(8), slideHosted: true });
    expect(r.code).toBe("outside_host");
    expect(r.message).toMatch(/its 2 hosted fittings need .* of straight pipe and it has .* between its end fittings/);
  });
  it.each([
    { mirror: false, fixed: 2 },
    { mirror: true, fixed: 2 },
    { mirror: false, fixed: 0 },
    { mirror: true, fixed: 0 },
  ])("respects a fixed branch at index $fixed (mirrored: $mirror), keeps connections and undoes the entire resize", ({ mirror, fixed }) => {
    const wc = builtinPartType("builtin:water-closet-floor@1");
    if (!wc) throw new Error("starter library");
    const m = new Model("resized-between-branches");
    const stations = [460, 755, 1100].map((x) => mirror ? 2000 - x : x);
    const elevationMm = -2 * FT;
    const base = { type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, size: pvc(3), system: SAN, elevationMm };
    m.ok({ ...base, idPrefix: "main", size: pvc(4), points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }] });
    const trunk = { kind: "run_branch" as const, segmentId: "main-s1" };
    stations.forEach((x, i) => {
      const idPrefix = "b" + i;
      if (i === fixed) {
        m.ok({ type: "place_part", partId: "wc", typeId: wc.id, partType: wc.definition, levelId: "lvl-1", position: { x: x + 150, y: 2 * FT }, offsetMm: 0, mark: "WC-1" });
        m.ok({ ...base, idPrefix, points: [{ x, y: 2 * FT }, { x, y: 0 }], from: { kind: "part", partId: "wc", connectorId: "waste" }, to: trunk });
      } else {
        m.ok({ ...base, idPrefix, points: [{ x, y: 0 }, { x, y: -1500 }], from: trunk });
      }
    });
    const before = m.head;
    const layout = () => hostedPipeLayout(m.head.elements, m.seg("main-s1"));
    const original = layout();
    const command = { type: "resize_stretch" as const, idPrefix: "rz", segmentIds: ["main-s1"], size: pvc(8) };
    const unchanged = canonicalJson(before);
    const hint = m.refused(command);
    expect(canonicalJson(m.head)).toBe(unchanged);
    const ids = stations.map((_, i) => takeoff(m, "b" + i));
    const change = m.ok({ ...command, slideHosted: true });
    // The expanded combination fittings need 344.8 mm centre to centre.
    // If #0 is fixed, both neighbours must shift instead of the single shorter move.
    const after = layout();
    expect(after.spans.map((s) => s.id)).toEqual(original.spans.map((s) => s.id));
    for (const [i, span] of after.spans.entries()) {
      const prior = after.spans[i - 1];
      expect(span.s - span.half).toBeGreaterThanOrEqual((prior ? prior.s + prior.half : after.lo) - 0.001);
      expect(span.s + span.half).toBeLessThanOrEqual(after.hi + 0.001);
    }
    ids.forEach((id, i) => {
      const f = m.fit(id);
      const shouldMove = fixed === 0 ? i !== 0 : i === 0;
      expect(f.host?.s !== original.spans.find((s) => s.id === id)?.s).toBe(shouldMove);
      expect(hint.elementIds.includes(id)).toBe(shouldMove);
      expect(f.ports[0]?.link?.elementId).toBe("b" + i + (i === fixed ? "-s2" : "-s1"));
      if (i !== fixed) expect(m.seg("b" + i + "-s1").start).toEqual(f.ports[0]?.position);
    });
    expect(m.head.elements["wc"]).toEqual(before.elements["wc"]);
    expect(validateModel(m.head)).toEqual([]);
    m.ok({ type: "undo", revision: change.revision });
    expect(layout()).toEqual(original);
    expect(m.seg("main-s1").size).toEqual(pvc(4));
    // Undo advances version metadata, but every point, connector and station is restored.
    for (const el of Object.values(before.elements)) {
      if (el.kind === "run_segment") {
        expect(m.seg(el.id)).toMatchObject({ start: el.start, end: el.end, size: el.size, links: el.links, branches: el.branches });
      } else if (el.kind === "run_fitting") {
        const restored = m.fit(el.id);
        expect(restored.position).toEqual(el.position);
        expect(restored.host).toEqual(el.host);
        expect(restored.ports).toEqual(el.ports);
      }
    }
    expect(m.head.connections).toEqual(before.connections);
    expect(validateModel(m.head)).toEqual([]);
  });
});
