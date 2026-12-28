/**
 * @jest-environment node
 *
 * Showcase S-612: a two-story wood house's lateral load path under stated synthetic story forces and allowables:
 * segments between openings, line forces, overturning, chords stacked through the floor, footing reactions that
 * balance the forces applied, and what goes wrong when a footing, a wall, the code of record or a hold-down is missing,
 * or the forces change after a review.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { buildSheetBaseScene, buildViewScene, commandSchema, executeCommand, playCopy, sheetProof, updatePlayCopy, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { LATERAL_KEYS, LATERAL_SYSTEM_BODY, lateralReviewValues, lateralSheetSpec, lateralSystemOf, readLateralSettings, lateralSettingValues } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { LATERAL_SHOWCASE_GROUP, LATERAL_SHOWCASE_IDS, LATERAL_SHOWCASE_SHEET, showcaseLateralValues } from "../src/seed/showcase-lateral";

const model = guestStudy("showcase-s612", LATERAL_SHOWCASE_GROUP);
const ids = LATERAL_SHOWCASE_IDS;
const LB = 4.4482216152605;
const FT = 304.8;
const el = (m: ModelState, id: string): BimElement => {
  const e = m.elements[id];
  if (!e) throw new Error(`${id} missing`);
  return e;
};
const read = (m: ModelState) => {
  const r = withModelStatePacks(m, () => lateralSystemOf(m.elements, el(m, ids.system)));
  if (!r) throw new Error("no read");
  return r;
};
// As a current model server decides: every gated step may write.
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
/** The system's values rewritten, as structural.lateralSystem does given an id (unused continuation fields cleared). */
const setValues = (m: ModelState, values: Readonly<Record<string, string | null>>) => run(m, { type: "set_element_values", elementIds: [ids.system], values } as Command);
const findings = (m: ModelState) => withModelStatePacks(m, () => {
  const engine = new LintEngine();
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.includes(ids.system));
});
const lb = (n: number) => n / LB;
const errors = (m: ModelState) => read(m).findings.filter((f) => f.severity === "error").map((f) => f.code);

describe("Showcase S-612: lateral load path", () => {
  it("takes every stated story force to the footings: applied = at footings, residual nothing, in every case", () => {
    const r = read(model);
    expect(r.codeOfRecord.ok).toBe(true);
    expect(r.cases.map((c) => c.id)).toEqual(["x-wind", "x-seismic", "y-wind", "y-seismic"]);
    const want: Record<string, number> = { "x-wind": 2400 + 2600, "x-seismic": 1500 + 1700, "y-wind": 3000 + 3200, "y-seismic": 1500 + 1700 };
    for (const e of r.equilibrium) {
      expect(lb(e.applied)).toBeCloseTo(want[e.caseId] ?? NaN, 3);
      expect(lb(e.atFoundations)).toBeCloseTo(want[e.caseId] ?? NaN, 3);
      expect(Math.abs(lb(e.residual))).toBeLessThan(0.01);
      expect(Math.abs(lb(e.across))).toBeLessThan(0.01);
    }
    expect(r.complete).toBe(true);
  });

  it("cuts the lower south wall at its door and window, counting only the 19 ft piece: the door jamb and the pier are too narrow", () => {
    const r = read(model);
    const fa = r.segments.filter((s) => s.lineId === "FA");
    expect(fa.map((s) => Math.round((s.lengthMm / FT) * 10) / 10)).toEqual([2.5, 1.5, 19]);
    expect(fa.map((s) => s.counted)).toEqual([false, false, true]);
    expect(r.findings.filter((f) => f.code === "segment-not-counted")).toHaveLength(2);
    // Flexible, two lines a direction, symmetric: each takes half of its diaphragm, and the lower line takes the upper's too.
    const force = (line: string, c: string) => lb(r.lineResults.find((x) => x.lineId === line && x.caseId === c)?.force ?? NaN);
    expect(force("RA", "x-wind")).toBeCloseTo(1200, 1);
    expect(force("FA", "x-wind")).toBeCloseTo(1300 + 1200, 1);
    const long = fa[2];
    if (!long) throw new Error("no segment");
    const d = r.demands.find((x) => x.segmentId === long.id && x.caseId === "x-wind");
    if (!d) throw new Error("no demand");
    // All of FA's force on its one counted segment: v = 2500 lb / 19 ft.
    expect(d.unitShear * FT / LB).toBeCloseTo(2500 / 19, 1);
    // Moments about the compression chord, 3 in. (0.25 ft) in from the end: T = (V·h − 0.6·w·b·(b/2 − e)) / (b − 2e),
    // w = 12 psf × the wall's height. Worked here in lb and ft.
    const h = long.heightMm / FT;
    const t = (2500 * h - 0.6 * 12 * h * 19 * (19 / 2 - 0.25)) / (19 - 0.5);
    expect(lb(d.tension)).toBeCloseTo(t, 0);
    // The far chord takes the overturning and its half of the factored dead load.
    expect(lb(d.compression)).toBeCloseTo((2500 * h) / 18.5 + (0.6 * 12 * h * 19) / 2, 0);
  });

  it("stacks the upper chords down: four land mid-wall below and need a post and tie, none lands on nothing", () => {
    const r = read(model);
    // The upper window's jambs (10 ft, 14 ft) and the upper wall's east end (27 ft) over the lower south wall's 19 ft
    // piece, and the stepped-in upper east wall's south end over the lower east wall.
    expect(r.findings.filter((f) => f.code === "chord-through-wall")).toHaveLength(4);
    expect(r.chords.some((c) => c.to.kind === "missing")).toBe(false);
    // Every lower segment end that takes tension reaches a footing.
    for (const c of r.chords.filter((x) => x.from.startsWith("F"))) expect(c.to.kind).toBe("foundation");
  });

  it("the checks find no error and no clash, and warn of the chords, the uncounted segments and that nothing is reviewed", () => {
    const f = findings(model);
    expect(f.filter((x) => x.severity === "error").map((x) => x.message)).toEqual([]);
    expect(f.filter((x) => x.rule === "struct.lateral_review" && /post and a continuous tie/.test(x.message))).toHaveLength(4);
    expect(f.some((x) => x.rule === "struct.lateral_coordination")).toBe(false);
  });

  it("a rigid roof with 5% accidental eccentricity: one centre of rigidity, the moment balanced, both ways", () => {
    const m = setValues(model, showcaseLateralValues("rigid"));
    const r = read(m);
    expect(r.cases.filter((c) => c.id.startsWith("x-wind")).map((c) => c.id)).toEqual(["x-wind+e", "x-wind-e"]);
    const ra = (c: string) => lb(r.lineResults.find((x) => x.lineId === "RA" && x.caseId === c)?.force ?? NaN);
    const rb = (c: string) => lb(r.lineResults.find((x) => x.lineId === "RB" && x.caseId === c)?.force ?? NaN);
    for (const c of ["x-wind+e", "x-wind-e"]) expect(ra(c) + rb(c)).toBeCloseTo(2400, 3);
    expect(ra("x-wind+e")).not.toBeCloseTo(ra("x-wind-e"), 0);
    for (const e of r.equilibrium) expect(Math.abs(lb(e.residual))).toBeLessThan(0.01);
    expect(new Set(r.torsion.map((t) => `${Math.round(t.rigidity?.x ?? 0)},${Math.round(t.rigidity?.y ?? 0)}`)).size).toBe(1);
  });

  it("a footing taken away leaves the wall over it, and its chords, on nothing: errors", () => {
    const m = run(model, { type: "delete_elements", ids: [ids.footings[0]], policy: "disconnect" } as Command);
    expect(errors(m)).toEqual(expect.arrayContaining(["line-on-nothing", "chord-discontinuous"]));
    expect(read(m).complete).toBe(false);
    expect(findings(m).some((x) => x.rule === "struct.lateral_load_path" && x.severity === "error")).toBe(true);
  });

  it("a lower wall taken away leaves the chords over it on nothing: an error, never patched", () => {
    const m = run(model, { type: "delete_elements", ids: [ids.lowerWalls[3]], policy: "disconnect" } as Command);
    const e = errors(m);
    expect(e).toEqual(expect.arrayContaining(["wall-unread"]));
    expect(read(m).complete).toBe(false);
  });

  it("with no ASCE 7 Code of Record, compares no capacity and says why", () => {
    const det = Object.values(model.elements).find((x) => x.kind === "determination" && x.determination.key === "code_of_record.structural.asce7");
    if (!det) throw new Error("no ASCE 7 record");
    const m = run(model, { type: "delete_elements", ids: [det.id], policy: "disconnect" } as Command);
    const r = read(m);
    expect(r.codeOfRecord.ok).toBe(false);
    expect(errors(m)).toContain("code-of-record");
    expect(r.capacity.every((c) => c.status === "refused")).toBe(true);
  });

  it("warns of a hold-down needed and none stated, and of demands over a stated capacity", () => {
    const s = readLateralSettings(el(model, ids.system)).settings;
    const sw1 = s.wallTypes.SW1;
    if (!sw1 || !s.basis) throw new Error("no type");
    const { holdDown: _gone, ...noHoldDown } = sw1;
    const v = lateralSettingValues({ basis: s.basis, diaphragms: s.diaphragms, lines: s.lines, options: s.options, wallTypes: { SW1: noHoldDown } });
    if ("refused" in v) throw new Error(v.refused);
    const r = read(setValues(model, v.values));
    expect(r.findings.some((f) => f.code === "hold-down-missing")).toBe(true);
    const tight = lateralSettingValues({ basis: s.basis, diaphragms: s.diaphragms, lines: s.lines, options: s.options, wallTypes: { SW1: { ...sw1, unitShear: { wind: { plf: 100, source: "Synthetic low allowable" } } } } });
    if ("refused" in tight) throw new Error(tight.refused);
    const over = read(setValues(model, tight.values));
    expect(over.capacity.some((c) => c.what === "unit_shear" && c.status === "over")).toBe(true);
    expect(over.findings.some((f) => f.code === "over-capacity" && f.severity === "error")).toBe(true);
  });

  it("a review goes stale when the stated forces change", () => {
    const r = read(model);
    expect(r.review.state).toBe("none");
    const rv = lateralReviewValues({ by: "Synthetic Engineer, PE", date: "2026-12-23", source: "Synthetic package", ...r.signatures }, ["*"]);
    if ("refused" in rv) throw new Error(rv.refused);
    const reviewed = setValues(model, rv.values);
    expect(read(reviewed).review.state).toBe("current");
    const s = readLateralSettings(el(reviewed, ids.system)).settings;
    if (!s.basis) throw new Error("no basis");
    const roof = s.diaphragms[0];
    if (!roof) throw new Error("no roof");
    const changed = lateralSettingValues({ ...s, basis: s.basis, diaphragms: [{ ...roof, forces: { ...roof.forces, x: { wind: { lb: 2800, source: "Synthetic revised wind" } } } }, ...s.diaphragms.slice(1)] });
    if ("refused" in changed) throw new Error(changed.refused);
    const stale = read(setValues(reviewed, changed.values));
    expect(stale.review.state).toBe("stale");
    expect(stale.review.changed).toContain("forces");
    // Its stored lists are split across fields of at most 400 characters, and read back whole.
    expect(Object.keys(changed.values).filter((k) => k.startsWith(LATERAL_KEYS.diaphragms)).length).toBeGreaterThan(1);
    for (const v of Object.values(changed.values)) expect((v ?? "").length).toBeLessThanOrEqual(400);
  });

  it("prints the report: basis, forces, the shear wall, hold-down and foundation schedules, equilibrium", () => {
    withModelStatePacks(model, () => {
      const s = lateralSheetSpec(model, { subjectId: ids.system as never, options: {} });
      if ("refused" in s) throw new Error(s.refused);
      const titles = (s.sections ?? []).map((x) => x.title).join(" | ");
      for (const t of ["Basis", "Stated story forces", "Shear wall schedule", "Hold-downs and chord paths", "Collectors", "Foundation reactions", "Equilibrium", "Capacity checks", "Review"]) expect(titles).toContain(t);
      expect(s.citations.map((c) => c.section)).toContain("Not for construction");
    });
  });

  it("draws the lines, segments and hold-downs on the Level 1 plan, the storey above in halftone", () => {
    const prims = withModelStatePacks(model, () => buildViewScene(model, ids.planL1).scene.primitives);
    const texts = prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const l of ["FA", "FB", "F1", "F2"]) expect(texts.some((t) => t.startsWith(`LINE ${l}: `))).toBe(true);
    for (const l of ["RA", "RB", "R1", "R2"]) expect(texts).toContain(`LINE ${l} above`);
    expect(texts.filter((t) => t.startsWith("HD "))).not.toHaveLength(0);
    expect(texts.filter((t) => t === "POST+TIE")).toHaveLength(4);
  });

  it("is hidden outside its sheet and kept out of the building's wall and footing schedules", () => {
    expect(model.elements[LATERAL_SHOWCASE_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
    const rowsOf = (viewId: string) => {
      const v = model.elements[viewId];
      if (v?.kind !== "view" || !v.props?.scheduleV2) throw new Error(`${viewId} missing`);
      return openScheduleWithFallback(model, v.props.scheduleV2, { viewId: v.id, revision: model.revision }).rows().rowElementIds?.flat() ?? [];
    };
    const walls = rowsOf("view-sched-walls");
    for (const w of [...ids.lowerWalls, ...ids.upperWalls]) expect(walls).not.toContain(w);
    const footings = rowsOf("view-sched-footings");
    for (const f of ids.footings) expect(footings).not.toContain(f);
  });

  it("prints with nothing overlapping or cut off, and no generated feet or pounds once metric", () => {
    const proof = sheetProof(model, LATERAL_SHOWCASE_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "collision").map((f) => f.message)).toEqual([]);
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
    // The proof doesn't measure a calculation block's height: nothing may run past the paper (ARCH D, 610 mm high) or into the next block.
    const ys: number[] = [];
    const walk = (v: unknown): void => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { const o = v as Record<string, unknown>; if (typeof o.x === "number" && typeof o.y === "number") ys.push(o.y); Object.values(o).forEach(walk); } };
    withModelStatePacks(model, () => walk(buildSheetBaseScene(model, LATERAL_SHOWCASE_SHEET, { projectName: "Showcase" }).primitives));
    expect(ys.length).toBeGreaterThan(500);
    expect(Math.max(...ys)).toBeLessThanOrEqual(610);
    const metric = run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command);
    const p = sheetProof(metric, LATERAL_SHOWCASE_SHEET, { projectName: "Showcase" });
    expect(p.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated").map((f) => f.message)).toEqual([]);
  });

  it("gives a guest the hold-downs where they stand, none of what they came from, and moves them with an edit", () => {
    const rods = (m: ModelState) => withModelStatePacks(m, () => LATERAL_SYSTEM_BODY.solids(el(m, ids.system), { elements: m.elements, floorMm: 0 } as Parameters<typeof LATERAL_SYSTEM_BODY.solids>[1]));
    const values = (m: ModelState) => { const e = el(m, ids.system); return e.kind === "component" ? Object.keys(e.values ?? {}) : []; };
    const guest = playCopy(model, GUEST_STUDY);
    expect(rods(model)?.length).toBeGreaterThan(5);
    expect(rods(guest.model)).toEqual(rods(model));
    // Positions only: no force, capacity, source, wall type or review.
    expect(values(guest.model)).toEqual(["struct.lateral_hold_downs_drawn"]);
    // With no story force stated, nothing lifts.
    const s = readLateralSettings(el(model, ids.system)).settings;
    if (!s.basis) throw new Error("no basis");
    const calm = lateralSettingValues({ basis: s.basis, diaphragms: s.diaphragms.map((d) => ({ ...d, forces: {} })), lines: s.lines, wallTypes: s.wallTypes, options: s.options });
    if ("refused" in calm) throw new Error(calm.refused);
    const quiet = setValues(model, calm.values);
    expect(rods(quiet)).toEqual([]);
    const after = updatePlayCopy(guest, quiet, [ids.system]);
    expect(rods(after!.copy.model)).toEqual([]);
    expect(values(after!.copy.model)).toEqual([]);
    // An opening taken out of a wall changes its segments, though the system never names the opening.
    const door = Object.values(model.elements).find((e) => e.kind === "opening" && (ids.lowerWalls as readonly string[]).includes(e.hostId));
    if (!door) throw new Error("no opening");
    const gone = run(model, { type: "delete_elements", ids: [door.id], policy: "disconnect" } as Command);
    const next = updatePlayCopy(playCopy(model, GUEST_STUDY), gone, [door.id]);
    expect(rods(gone)).not.toEqual(rods(model));
    expect(rods(next!.copy.model)).toEqual(rods(gone));
    // A new copy never saw the door. Restoring it must still invalidate the host.
    const fresh = playCopy(gone, GUEST_STUDY);
    const affectedBy = (kind: BimElement["kind"]) => fresh.following.readers.touchedBy([{ id: "new-record", was: undefined, is: { kind } }]).has(ids.system);
    expect(affectedBy("determination")).toBe(true);
    expect(affectedBy("sheet")).toBe(false);
    const restored = updatePlayCopy(fresh, model, [door.id]);
    expect(rods(restored!.copy.model)).toEqual(rods(model));
    expect(values(restored!.copy.model)).toEqual(["struct.lateral_hold_downs_drawn"]);
  });
});
