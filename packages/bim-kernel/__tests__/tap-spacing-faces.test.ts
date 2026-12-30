/**
 * @jest-environment node
 *
 * Issue #1247: the duct branch-spacing check compared takeoff stations along
 * the trunk and never looked at which face each takeoff leaves. Two unit bath
 * exhaust branches leaving a shaft riser north and south at the same ceiling
 * height were refused (`tap_spacing`), though their fittings never touch.
 *
 * Now the spacing applies between takeoffs on the same face, and takeoffs on
 * other faces are refused only where their bodies meet at the trunk's corner.
 * Fails on the old code: the opposed and the clear neighbouring-face pairs
 * below came back `tap_spacing`.
 */
import { DEFAULT_SETTINGS, planCommit, takeoffPairs, takeoffRimFit, validateModel, type Command, type ModelState, type RunSegment, type RunSize } from "../src";

const FT = 304.8;
const IN = 25.4;
const EA = { id: "sys-ea", kind: "exhaust_air" as const, name: "Exhaust Air" };
const R8x8: RunSize = { shape: "rect", width: 8 * IN, height: 8 * IN };
const R6x4: RunSize = { shape: "rect", width: 6 * IN, height: 4 * IN };
const R4x4: RunSize = { shape: "rect", width: 4 * IN, height: 4 * IN };
const R8x4: RunSize = { shape: "rect", width: 8 * IN, height: 4 * IN };
/** Branch height on the riser (8'-6" above the floor). */
const H = 8.5 * FT;

let k = 0;
function submit(model: ModelState, command: Command) {
  return planCommit(model, [], { idempotencyKey: `tsf-${++k}`, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-17T00:00:00.000Z");
}
function ok(model: ModelState, command: Command): ModelState {
  const d = submit(model, command);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}
const riserOf = (m: ModelState): RunSegment => {
  const r = Object.values(m.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("R-") && Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y) < 1);
  if (!r) throw new Error("fixture: no riser");
  return r;
};

/** A plumb 8x8 exhaust riser at the origin, from the floor to 12 ft. */
function riser(): ModelState {
  let m: ModelState = { modelId: "tsf", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = ok(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  return ok(m, { type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: R8x8, elevationMm: 0, system: EA, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 12 * FT }] });
}

function branch(id: string, size: RunSize, toward: { x: number; y: number }, height = H): Command {
  return { type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "duct", size, elevationMm: height, system: EA, from: { kind: "run_branch", segmentId: "R-s1" }, points: [{ x: 0, y: 0 }, { x: toward.x * 3 * FT, y: toward.y * 3 * FT }] };
}

const spacing = (m: ModelState) => validateModel(m).filter((i) => i.code === "tap_spacing");

describe("takeoff fit on a square duct", () => {
  it("narrows a 10×4 branch to the 8-inch face and transitions back to the requested width", () => {
    const wide: RunSize = { shape: "rect", width: 10 * IN, height: 4 * IN };
    const m = ok(riser(), branch("N", wide, { x: 0, y: 1 }));
    const tap = m.elements[riserOf(m).branches[0]!];
    if (tap?.kind !== "run_fitting") throw new Error("fixture: no takeoff");
    expect(takeoffRimFit(m.elements, tap)?.marginMm).toBeCloseTo(0);
    expect(tap.ports[0]?.size).toEqual(R8x4);
    expect(m.elements["N-s2"]).toMatchObject({ size: wide });
    expect(validateModel(m)).toEqual([]);
  });

  it("keeps a 4×10 branch full height along the riser without a transition", () => {
    const tall: RunSize = { shape: "rect", width: 4 * IN, height: 10 * IN };
    const m = ok(riser(), branch("E", tall, { x: 1, y: 0 }));
    expect(m.elements["E-s1"]).toMatchObject({ size: tall });
    expect(m.elements["E-s2"]).toBeUndefined();
    expect(validateModel(m)).toEqual([]);
  });

  it("keeps the width across the riser when resizing the branch or the riser", () => {
    const small = ok(riser(), branch("E", R4x4, { x: 1, y: 0 }));
    const tall: RunSize = { shape: "rect", width: 4 * IN, height: 10 * IN };
    const resized = ok(small, { type: "resize_stretch", idPrefix: "grow", segmentIds: ["E-s1"], size: tall });
    const bigger = ok(resized, { type: "resize_stretch", idPrefix: "host", segmentIds: ["R-s1"], size: { shape: "rect", width: 9 * IN, height: 9 * IN } });
    const tap = bigger.elements[riserOf(bigger).branches[0]!];
    if (tap?.kind !== "run_fitting") throw new Error("fixture: no takeoff");
    expect(tap.ports[0]?.size).toEqual(tall);
    expect(takeoffRimFit(bigger.elements, tap)?.marginMm).toBeGreaterThan(0);
    expect(validateModel(bigger)).toEqual([]);
  });

  it("shrinks a riser and its takeoff together in either selection order, but never past an unselected branch", () => {
    const model = ok(riser(), branch("N", R8x4, { x: 0, y: 1 }));
    const resize = (segmentIds: string[]): Command => ({ type: "resize_stretch", idPrefix: "shrink", segmentIds, size: R4x4 });
    expect(submit(model, resize(["R-s1"]))).toMatchObject({ ok: false, error: { code: "profile_incompatible" } });
    for (const ids of [["R-s1", "N-s1"], ["N-s1", "R-s1"]]) {
      const resized = ok(model, resize(ids));
      expect(resized.elements["N-s1"]).toMatchObject({ size: R4x4 });
      expect(riserOf(resized).size).toEqual(R4x4);
      const tap = resized.elements[riserOf(resized).branches[0]!];
      expect(tap).toMatchObject({ kind: "run_fitting", ports: [{ size: R4x4 }] });
      expect(validateModel(resized)).toEqual([]);
    }
  });

  it("refuses to widen the branch beyond a riser's face by resizing the stretch", () => {
    const small = ok(riser(), branch("E", R4x4, { x: 1, y: 0 }));
    const result = submit(small, { type: "resize_stretch", idPrefix: "wide", segmentIds: ["E-s1"], size: { shape: "rect", width: 10 * IN, height: 4 * IN } });
    expect(result).toMatchObject({ ok: false, error: { code: "profile_incompatible" } });
  });

  it("still checks height for an angled side branch on a level main", () => {
    const base = { type: "route_run", levelId: "lvl-1", domain: "duct", elevationMm: H, system: EA } as const;
    const m = ok(riser(), { ...base, idPrefix: "main", size: R8x8, points: [{ x: 5 * FT, y: 0 }, { x: 15 * FT, y: 0 }] });
    const wide: RunSize = { shape: "rect", width: 10 * IN, height: 4 * IN };
    const routed = ok(m, {
      ...base, idPrefix: "side", size: wide, from: { kind: "run_branch", segmentId: "main-s1", angleDeg: 45 },
      points: [{ x: 10 * FT, y: 0 }, { x: 7 * FT, y: 3 * FT }],
    });
    expect(routed.elements["side-s1"]).toMatchObject({ size: wide });
    expect(validateModel(routed)).toEqual([]);
  });
});

describe("openings on one face of a duct", () => {
  const north = { x: 0, y: 1 };
  const tall: RunSize = { ...R4x4, height: 700 };

  it("refuses intersecting openings beyond the default spacing and accepts a clear gap", () => {
    const m = ok(riser(), branch("N1", tall, north, H - 700));
    const overlap = submit(m, branch("N2", tall, north, H - 50));
    expect(overlap).toMatchObject({ ok: false, error: { code: "tap_spacing", message: expect.stringMatching(/openings.*overlap/) } });
    expect(submit(m, branch("N2", tall, north, H + 1)).ok).toBe(true);
    expect(submit(m, branch("S", tall, { x: 0, y: -1 }, H - 50)).ok).toBe(true);
  });

  it.each([
    { dx: 1, first: 1500, overlap: 1960, clear: 2010 },
    { dx: 2, first: 1000, overlap: 1290, clear: 1320 },
    { dx: 4, first: 500, overlap: 657, clear: 675 },
  ])("checks square taps on a rotated $dx:1 main at stored point and direction precision", ({ dx, first, overlap, clear }) => {
    const base = { type: "route_run", levelId: "lvl-1", domain: "duct", elevationMm: H, system: EA } as const;
    const at = (t: number) => ({ x: 5000 + dx * t, y: t });
    const main = ok(riser(), { ...base, idPrefix: "main", size: R8x8, points: [at(0), at(5000)] });
    const tap = (idPrefix: string, t: number): Command => ({
      ...base, idPrefix, size: { ...R4x4, width: 700 },
      from: { kind: "run_branch", segmentId: "main-s1" },
      points: [at(t), { x: at(t).x - 1000, y: t + 1000 * dx }],
    });
    const gap = (t: number) => Math.hypot(dx, 1) * (t - first);
    expect(gap(overlap)).toBeGreaterThan(600);
    expect(gap(overlap)).toBeLessThan(700);
    expect(gap(clear)).toBeGreaterThan(700);
    const m = ok(main, tap("A", first));
    expect(validateModel(ok(m, tap("B", clear)))).toEqual([]);
    const rejected = submit(m, tap("B", overlap));
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error).toMatchObject({ code: "tap_spacing", message: expect.stringMatching(/openings.*overlap/) });
  });

  it("reports both limits when spacing and aligned openings fail together", () => {
    const model = riser();
    const metric = { ...model, settings: { ...model.settings, unitSystem: "metric" as const, minTapSpacingMm: 600 } };
    const m = ok(metric, branch("N1", tall, north, H - 700));
    const second = (gap: number) => submit(m, branch("N2", tall, north, H - 700 + gap));
    const d = second(500);
    expect(d.ok).toBe(false);
    if (d.ok) return;
    expect(d.error.code).toBe("tap_spacing");
    expect(d.error.message).toMatch(/openings.*overlap/);
    expect(d.error.message).toContain("500 mm apart");
    expect(d.error.message).toContain("600 mm");
    expect(d.error.message).toContain("at least 200 mm");
    expect(second(699).ok).toBe(false);
    expect(second(700).ok).toBe(true);
  });

  it("uses the flared conical rim even when the two 4-inch necks clear", () => {
    const model = riser();
    const round: RunSize = { shape: "round", diameter: 4 * IN };
    const m = ok({ ...model, settings: { ...model.settings, minTapSpacingMm: 100 } }, branch("N1", round, north));
    // A conical tap adds 2 inches to the diameter at the riser.
    expect(submit(m, branch("N2", round, north, H + 5 * IN))).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
    expect(submit(m, branch("N2", round, north, H + 6 * IN + 1)).ok).toBe(true);
  });

  it("checks width on a level main even with an opposite takeoff between the two", () => {
    const base = { type: "route_run", levelId: "lvl-1", domain: "duct", elevationMm: H, system: EA } as const;
    const main = ok(riser(), { ...base, idPrefix: "main", size: R8x8, points: [{ x: 5 * FT, y: 0 }, { x: 20 * FT, y: 0 }] });
    const tap = (idPrefix: string, x: number, y: number): Command => ({
      ...base, idPrefix, size: { shape: "rect", width: 700, height: 4 * IN },
      from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x, y: 0 }, { x, y }],
    });
    const first = ok(main, tap("A", 10 * FT, 4 * FT));
    const m = ok(first, tap("B", 10 * FT + 300, -4 * FT));
    expect(submit(m, tap("C", 10 * FT + 650, 4 * FT))).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
    expect(submit(m, tap("C", 10 * FT + 701, 4 * FT)).ok).toBe(true);
  });

  it("rechecks the opening when a branch grows and leaves the original network clear", () => {
    const first = ok(riser(), branch("N1", tall, north, H - 700));
    const m = ok(first, branch("N2", R4x4, north, H - 50));
    const resized = submit(m, { type: "resize_stretch", idPrefix: "grow", segmentIds: ["N2-s1"], size: tall });
    expect(resized).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
    expect(validateModel(m)).toEqual([]);
  });
});

describe("duct takeoff spacing reads which face each takeoff leaves (#1247)", () => {
  it("accepts two branches leaving opposite faces of a plumb riser at the same height", () => {
    let m = riser();
    m = ok(m, branch("N", R6x4, { x: 0, y: 1 }));
    const d = submit(m, branch("S", R4x4, { x: 0, y: -1 }));
    expect(d.ok ? null : d.error.message).toBeNull();
    if (!d.ok) return;
    expect(spacing(d.model)).toEqual([]);
    expect(validateModel(d.model)).toEqual([]);
    expect(takeoffPairs(d.model.elements, riserOf(d.model), DEFAULT_SETTINGS.minTapSpacingMm)).toEqual([
      expect.objectContaining({ relation: "opposite", gapMm: 0, bodiesOverlap: false }),
    ]);
  });

  it("accepts branches on neighbouring faces whose bodies clear the corner", () => {
    let m = riser();
    m = ok(m, branch("N", R6x4, { x: 0, y: 1 }));
    const d = submit(m, branch("E", R4x4, { x: 1, y: 0 }));
    expect(d.ok ? null : d.error.message).toBeNull();
    if (d.ok) expect(spacing(d.model)).toEqual([]);
  });

  it("still refuses neighbouring-face branches whose bodies meet at the corner", () => {
    let m = riser();
    m = ok(m, branch("N", R8x4, { x: 0, y: 1 }));
    const d = submit(m, branch("E", R8x4, { x: 1, y: 0 }));
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.error.code).toBe("tap_spacing");
      expect(d.error.message).toMatch(/meet at its corner/);
    }
  });

  it.each([-0.25, 0])("refuses corner contact with %s mm axial clearance, even outside the spacing window", (clearanceMm) => {
    const model = riser();
    const m = ok({ ...model, settings: { ...model.settings, minTapSpacingMm: 50 } }, branch("N", R8x4, { x: 0, y: 1 }));
    const d = submit(m, branch("E", R8x4, { x: 1, y: 0 }, H + 4 * IN + clearanceMm));
    expect(d.ok ? null : d.error.code).toBe("tap_spacing");
  });

  it("accepts full-width adjacent openings with a clear axial gap", () => {
    const m = ok(riser(), branch("N", R8x4, { x: 0, y: 1 }));
    expect(submit(m, branch("E", R8x4, { x: 1, y: 0 }, H + 4 * IN + 1)).ok).toBe(true);
  });

  it("does not infer independent faces from the directions of single-line tees", () => {
    const route = { type: "route_run", levelId: "lvl-1", domain: "pipe", elevationMm: H, system: { id: "cw", kind: "domestic_cold_water" } } as const;
    const size: RunSize = { shape: "pipe", nominalMm: IN, material: "copper" };
    let m = ok(riser(), { ...route, idPrefix: "C", size, points: [{ x: 5 * FT, y: 0 }, { x: 15 * FT, y: 0 }] });
    const side = (idPrefix: string, x: number, y: number): Command => ({
      ...route, idPrefix, size, from: { kind: "run_branch", segmentId: "C-s1" }, points: [{ x, y: 0 }, { x, y }],
    });
    m = ok(m, side("CN", 10 * FT, 4 * FT));
    m = ok(m, side("CS", 11 * FT, -4 * FT));
    const trunk = m.elements["C-s1"];
    if (trunk?.kind !== "run_segment") throw new Error("fixture: no trunk");
    expect(takeoffPairs(m.elements, trunk, 2 * FT)).toEqual([expect.objectContaining({ relation: "same_face" })]);
  });

  it("still refuses two branches on the same face closer than the spacing", () => {
    let m = riser();
    m = ok(m, branch("N1", R4x4, { x: 0, y: 1 }));
    const d = submit(m, branch("N2", R4x4, { x: 0, y: 1 }, H + 1 * FT));
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.error.code).toBe("tap_spacing");
      expect(d.error.message).toMatch(/same face/);
      expect(d.error.message).toContain(`1'-0" apart`);
      expect(d.error.message).toContain(`1'-11 5/8"`);
      expect(d.error.message).toContain(`at least 0'-11 5/8"`);
    }
  });

  it("rounds the extra separation up in model units and accepts that move", () => {
    const model = riser();
    const settings = { ...model.settings, unitSystem: "metric" as const, minTapSpacingMm: 450 };
    const m = ok({ ...model, settings }, branch("N1", R4x4, { x: 0, y: 1 }));
    const second = (gap: number) => branch("N2", R4x4, { x: 0, y: 1 }, H + gap);
    const d = submit(m, second(300.75));
    expect(d).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
    if (!d.ok) {
      expect(d.error.message).toContain("301 mm apart");
      expect(d.error.message).toContain("450 mm");
      expect(d.error.message).toContain("at least 150 mm");
    }
    expect(submit(m, second(449.9))).toMatchObject({ ok: false, error: { message: expect.stringContaining("just under 450 mm apart") } });
    expect(submit(m, second(300.75 + 149)).ok).toBe(false);
    expect(submit(m, second(300.75 + 150)).ok).toBe(true);
  });

  it("accepts same-face branches at the spacing, with an opposed branch between them", () => {
    let m = riser();
    m = ok(m, branch("N1", R4x4, { x: 0, y: 1 }, 6 * FT));
    m = ok(m, branch("S", R4x4, { x: 0, y: -1 }, 7 * FT));
    m = ok(m, branch("N2", R4x4, { x: 0, y: 1 }, 6 * FT + DEFAULT_SETTINGS.minTapSpacingMm));
    expect(spacing(m)).toEqual([]);
  });
});
