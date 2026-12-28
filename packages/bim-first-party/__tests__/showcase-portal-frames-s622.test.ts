/**
 * @jest-environment node
 *
 * Showcase S-622: a garage braced by portal frames beside its door and an alternate panel beside its side door
 * (IRC 2021 R602.10.6). The answer follows the walls: widen the door and the piers stop counting.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, playCopy, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { FND_KEYS, FND_THICKNESS_KEY, readWallBracingSettings, WALL_BRACING_PLAN_GRAPHICS, WALL_BRACING_SHEET_ID, wallBracingOf, wallBracingSheetSpec, wallBracingValues, type PanelConstruction, type WallBracingLine } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { PORTAL_FRAMES_GROUP, PORTAL_FRAMES_IDS as ids, PORTAL_FRAMES_SHEET } from "../src/seed/showcase-portal-frames";

const model = guestStudy("showcase-s622", PORTAL_FRAMES_GROUP);
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const read = (m: ModelState) => withModelStatePacks(m, () => wallBracingOf(m.elements, m.elements[ids.bracing]!)!);
const line = (m: ModelState, id: string) => read(m).lines.find((l) => l.id === id)!;
/** The set again, with its lines changed. */
const restate = (change: (l: WallBracingLine) => WallBracingLine, basis: object = {}, built: (c: PanelConstruction) => PanelConstruction = (c) => c) => {
  const { settings: s } = readWallBracingSettings(model.elements[ids.bracing]!);
  const r = wallBracingValues({ basis: { ...s.basis!, ...basis }, stories: s.stories, lines: s.lines.map(change), constructions: s.constructions.map(built) });
  if ("refused" in r) throw new Error(r.refused);
  return run(model, { type: "set_element_values", elementIds: [ids.bracing], values: r.values } as Command);
};
const codes = (m: ModelState, id: string) => read(m).findings.filter((f) => f.line === id && f.severity === "error").map((f) => f.code);

describe("Showcase S-622: portal frames", () => {
  it("counts each 24 in. pier as 48 in. and each 36 in. alternate panel as 48 in.", () => {
    expect(line(model, "A").panels.map((p) => [Math.round(p.lengthMm / 25.4), Math.round(p.creditMm / 25.4), p.alternate?.leastIn])).toEqual([[24, 48, 16], [24, 48, 16]]);
    expect(line(model, "2").panels.map((p) => [Math.round(p.lengthMm / 25.4), Math.round(p.creditMm / 25.4), p.alternate?.leastIn])).toEqual([[36, 48, 32], [36, 48, 32]]);
    // Needed by hand: 4.5 ft x 0.76 (6 ft ridge, between 0.70 at 5 ft and 1.0 at 10) x 0.95 (9 ft story) = 3.25 ft, so the 4 ft least governs; 8 ft provided.
    expect(line(model, "A")).toMatchObject({ requiredFt: 4, governs: "minimum", providedFt: expect.closeTo(8, 6), status: "ok" });
  });
  it("one panel is short on purpose: its anchor has no calculation, so it counts for nothing and its line stands without it", () => {
    expect(read(model).findings.filter((f) => f.severity !== "info").map((f) => [f.line, f.code, f.message])).toEqual([["1", "panel-details", expect.stringMatching(/doesn't count as built. anchor in the concrete: unresolved: no calculation is named/)]]);
    expect(line(model, "1")).toMatchObject({ status: "ok", providedFt: expect.closeTo(14, 6) });
    expect(line(model, "1").panels.map((p) => [p.method, p.counted, p.checks.filter((c) => c.status !== "met").map((c) => c.key)])).toEqual([["WSP", true, expect.anything()], ["ABW", false, ["anchor"]]]);
    const found = withModelStatePacks(model, () => { const e = new LintEngine(); e.build(model, []); return e.check({ config: DEFAULT_LINT_CONFIG }); }).filter((f) => f.elementIds.includes(ids.bracing));
    expect(found.map((f) => f.message).join()).toMatch(/anchor in the concrete/);
    // Name its calculation and the panel counts as 48 in.
    const fixed = restate((l) => l, {}, (c) => (c.id === "NO-ANCHOR" ? { ...c, details: { ...c.details, holdDowns: { ...c.details!.holdDowns!, anchor: { allowableLb: 1900, calcEdgeIn: 5, calcEmbedIn: 8, edgeIn: 5, embedIn: 8, source: "test" } } } } : c));
    expect(line(fixed, "1").providedFt).toBeCloseTo(18, 6);
  });
  it("prints the door's width in the model's own units", () => {
    const cells = (m: ModelState) => JSON.stringify(withModelStatePacks(m, () => wallBracingSheetSpec(m, { subjectId: ids.bracing } as never)));
    expect(cells(model)).toContain("16 ft opening");
    const metric = cells(run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command));
    expect(metric).toMatch(/4\D877 mm opening/);
    expect(metric).not.toMatch(/\d ft opening/);
  });
  it("reads the footing drawn under each leg and the door, and a shallower one, or a gap at the door, stops the piers counting", () => {
    const row = (m: ModelState, key: string) => { const c = line(m, "A").panels[0]!.checks.find((k) => k.key === key)!; return [c.have, c.from, c.status]; };
    expect(row(model, "footing")).toEqual(["16 x 12 in", "model", "met"]);
    expect(row(model, "bars")).toEqual(["No. 4 top, No. 4 bottom, 24 in lap", "model", "met"]);
    const set = (values: object) => run(model, { type: "set_element_values", elementIds: [ids.footings.front], values } as Command);
    const thin = set({ [FND_THICKNESS_KEY]: 10 * 25.4 });
    expect([...row(thin, "footing"), line(thin, "A").status]).toEqual(["16 x 10 in, stated as 16 x 12", "model", "not_met", "short"]);
    expect(row(set({ [FND_KEYS.bottomReinf]: "(2) #3 CONT." }), "bars")).toEqual(["No. 4 top, No. 3 bottom, 24 in lap, stated as No. 4 and No. 4", "model", "not_met"]);
    // Slid 16 ft along: still under the left leg, and nothing under the door.
    const f = model.elements[ids.footings.front]!;
    if (f.kind !== "component" || f.placement?.kind !== "point") throw new Error("no footing");
    const cut = run(model, { type: "set_element_placement", elementId: f.id, placement: { ...f.placement, position: { x: f.placement.position.x - 16 * 304.8, y: f.placement.position.y } } } as Command);
    expect([row(cut, "footing")[0], line(cut, "A").providedFt]).toEqual(["none drawn under the opening", 0]);
  });
  it("as ordinary panels the same piers count for nothing", () => {
    const m = restate((l) => (l.id === "A" ? { ...l, walls: [{ wall: ids.walls.front, method: "WSP" }] } : l));
    expect([line(m, "A").status, line(m, "A").providedFt]).toEqual(["short", 0]);
  });
  it("widening the door past what the strap was read for stops the piers counting, and the model check says so", () => {
    const wide = run(model, { type: "set_opening_size", elementIds: [ids.openings.garage], widthMm: 17 * 304.8 } as Command);
    expect(codes(wide, "A")).toEqual(["alternate-limit", "no-panels", "short"]);
    const found = withModelStatePacks(wide, () => { const e = new LintEngine(); e.build(wide, []); return e.check({ config: DEFAULT_LINT_CONFIG }); }).filter((f) => f.elementIds.includes(ids.bracing));
    expect(found.map((f) => f.message).join()).toMatch(/strap was read for an opening of 16/);
  });
  it("a pier stops counting when an item of its figure is short or not stated, and the model check names the item", () => {
    const shallow = restate((l) => l, {}, (c) => (c.header ? { ...c, header: { ...c.header, depthIn: 9.25 } } : c));
    expect(codes(shallow, "A")).toEqual(["panel-details", "no-panels", "short"]);
    expect(line(shallow, "A").panels.map((p) => [p.counted, p.standing.geometry, p.standing.detailing, p.standing.capacity])).toEqual([[false, "checked", "fails", "checked"], [false, "checked", "fails", "checked"]]);
    const unbolted = restate((l) => l, {}, ({ bolts: _b, ...c }) => c);
    expect([line(unbolted, "A").status, line(unbolted, "2").status, line(unbolted, "2").panels[0]!.standing.detailing]).toEqual(["short", "short", "not_verified"]);
    const found = withModelStatePacks(shallow, () => { const e = new LintEngine(); e.build(shallow, []); return e.check({ config: DEFAULT_LINT_CONFIG }); }).filter((f) => f.elementIds.includes(ids.bracing));
    expect(found.map((f) => f.message).join()).toMatch(/3 x 9.25 in/);
  });
  it("the front elevation draws each panel, its hold-downs, straps and bolt, and drops them when the pier stops counting", () => {
    const drawn = (m: ModelState) => withModelStatePacks(m, () => WALL_BRACING_PLAN_GRAPHICS.sectionGraphics!(m.elements[ids.bracing]!, { elements: m.elements, cutStart: line(m, "A").panels[0]!.a, axis: { x: 1, y: 0 }, look: { x: 0, y: 1 }, depthMm: 1200, detail: "medium" } as never) ?? []);
    const words = drawn(model).flatMap((g) => (g.graphic.form === "text" ? [g.graphic.text] : []));
    expect(words).toEqual(["PFH 2'-0\"", "HEADER 3 x 11.25 IN NET, OVER BOTH LEGS", "0.4375 IN SHEATHING, NAILS AT 3 IN", "STRAP 1500 LB, HOLD-DOWNS 3800 LB, ANCHORS 4000 LB", "1 JACK AND 1 KING EACH SIDE, STRAP ON THE FACE OPPOSITE THE SHEATHING", "PFH 2'-0\""]);
    // Each: 4 outline, 2 hold-downs of 2 lines, a jack and a king and 1 strap at the door, 1 bolt of 2 lines, and the label. Then the header and its 4 lines of words, once.
    expect(drawn(model)).toHaveLength(2 * 14 + 5);
    expect(drawn(restate((l) => l, {}, ({ bolts: _b, ...c }) => c))).toEqual([]);
  });
  it("the section cuts the leg: sheathing outside, strap inside, anchor and footing; the plan marks the panel that doesn't count", () => {
    const at = line(model, "A").panels[0]!;
    const mid = { x: (at.a.x + at.b.x) / 2, y: at.a.y - 1200 };
    const cut = (m: ModelState) => withModelStatePacks(m, () => WALL_BRACING_PLAN_GRAPHICS.sectionGraphics!(m.elements[ids.bracing]!, { elements: m.elements, cutStart: mid, axis: { x: 0, y: 1 }, look: { x: 1, y: 0 }, depthMm: 150, detail: "medium" } as never) ?? []).map((g) => g.graphic);
    const words = (m: ModelState) => cut(m).flatMap((g) => (g.form === "text" ? [g.text] : []));
    expect(words(model)).toEqual(["0.4375 IN SHEATHING", "STRAP 1500 LB, HEADER TO JACK", "FOOTING 1'-4\" x 1'-0\", NO. 4 TOP, NO. 4 BOTTOM", "HOLD-DOWN 3800 LB, ANCHOR 4000 LB, 8 IN DEEP"]);
    const strap = (m: ModelState) => cut(m).find((g) => g.form === "line" && g.dash === "3 1.5") as { a: { x: number } };
    const swapped = restate((l) => l, {}, (c) => (c.details?.strap ? { ...c, details: { ...c.details, strap: { ...c.details.strap, face: "same_as_sheathing" as const } } } : c));
    // The wall is 1200 mm along the cut, and the garage is past it.
    expect(strap(model).a.x).toBeGreaterThan(1200);
    expect(strap(swapped).a.x).toBeLessThan(1200);
    expect(words(swapped)).toContain("PFH NOT COUNTED");
    const plan = withModelStatePacks(model, () => WALL_BRACING_PLAN_GRAPHICS.planGraphics!(model.elements[ids.bracing] as never, { elements: model.elements, levelId: "L1", detail: "medium" } as never) ?? []);
    expect(plan.filter((g) => g.form === "text" && g.text === "NOT COUNTED")).toHaveLength(1);
  });
  it("counts a length once when a wall is listed for two methods", () => {
    const abw = { holdDown: { needLb: 1900, wallFt: 9, haveLb: 2400, source: "test" } };
    const two = (from: number) => restate((l) => (l.id === "2" ? { ...l, walls: [{ wall: ids.walls.right, method: "ABW", construction: "ALTERNATE", panels: [{ from: 0, to: 3 }], alternate: abw }, { wall: ids.walls.right, method: "WSP", panels: [{ from, to: 22 }] }] } : l));
    expect(codes(two(14), "2")).toEqual([]);
    expect(line(two(14), "2").providedFt).toBeCloseTo(12, 6);
    const over = restate((l) => (l.id === "1" ? { ...l, walls: [{ wall: ids.walls.left, method: "WSP", panels: [{ from: 0, to: 10 }, { from: 8, to: 22 }] }] } : l));
    expect(codes(over, "1")).toEqual(["panel-overlap", "end-distance"]);
    expect(line(over, "1").providedFt).toBeCloseTo(10, 6);
  });
  it("in SDC D a portal frame with hold-downs or an alternate panel may stand back from the corner; continuous sheathing says how its ends are built", () => {
    const d = { seismic: { sdc: "D1", source: "test" }, dead: { wallPsf: 10, roofPsf: 15, source: "test" } };
    const seismic = { ft: 4, lineLengthFt: 22, source: "test" };
    const back = restate((l) => ({ ...l, seismic, ...(l.id === "1" ? { walls: [{ wall: ids.walls.left, method: "ABW", construction: "ALTERNATE", panels: [{ from: 2, to: 5 }, { from: 17, to: 20 }], alternate: { holdDown: { needLb: 1900, wallFt: 9, haveLb: 2400, source: "test" } } }] } : {}) }), d);
    expect(codes(back, "1")).toEqual([]);
    const plain = restate((l) => ({ ...l, seismic, ...(l.id === "1" ? { walls: [{ wall: ids.walls.left, method: "WSP", panels: [{ from: 2, to: 7 }, { from: 15, to: 20 }] }] } : {}) }), d);
    expect(codes(plain, "1")).toEqual(["end-panel", "end-panel"]);
    const cs = restate((l) => (l.id === "A" ? { ...l, walls: [{ ...l.walls[0]!, method: "CS-PF" }] } : l));
    expect(read(cs).findings.filter((f) => f.line === "A" && f.severity === "warning").map((f) => f.code)).toEqual(["continuous-ends"]);
  });
  it("prints clean on its sheet, with needed and stated forces, and a guest's copy keeps none of them", () => {
    const spec = withModelStatePacks(model, () => wallBracingSheetSpec(model, { subjectId: ids.bracing } as never));
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.find((s) => /R602.10.6/.test(s.title))?.rows[0]).toEqual(["A", "PFH", "2'-0\"", "1'-4\"", "16'-0\"", "8'-0\"", "3500 needed, 3800 stated", "1100 needed, 1500 stated", "4'-0\""]);
    expect(spec.sections?.find((s) => /What is known/.test(s.title))?.rows.map((r) => r.slice(0, 6))).toEqual([["A", "PFH", "2", "checked", "checked", "checked"], ["1", "ABW", "1", "checked", "checked", "NOT VERIFIED"], ["2", "ABW", "2", "checked", "checked", "checked"]]);
    // What is open comes first.
    expect(spec.sections?.find((s) => /construction against/.test(s.title))?.rows.map((r) => r.at(-1)).filter((r) => r !== "OK")).toEqual(["MISSING"]);
    expect(spec.sections?.find((s) => /construction against/.test(s.title))?.rows[0]?.slice(0, 5)).toEqual(["1", "ABW", "anchor in the concrete", "1900 lb", "unresolved: no calculation is named"]);
    // The sheet prints it in two blocks: each keeps what is open, whichever methods it names.
    const block = (options: Record<string, unknown>) => { const b = withModelStatePacks(model, () => wallBracingSheetSpec(model, { template: WALL_BRACING_SHEET_ID, subjectId: ids.bracing, options } as never)); if ("refused" in b) throw new Error(b.refused); return b; };
    const pfh = block({ part: "construction", methods: "PFH" });
    expect(pfh.sections?.map((s) => s.title)).toEqual(["Panel construction against the code"]);
    expect([...new Set(pfh.sections![0]!.rows.map((r) => `${r[1]} ${r.at(-1)}`))]).toEqual(["ABW MISSING", "PFH OK"]);
    expect(block({ methods: "nonsense" }).sections).toEqual(spec.sections);
    expect(spec.citations?.find((c) => c.section === "Not covered")?.note).toMatch(/R602\.10\.8.*R602\.10\.9.*No pass is given/);
    const proof = sheetProof(model, PORTAL_FRAMES_SHEET, { projectName: "Showcase" });
    expect(proof.findings.map((f) => f.message)).toEqual([]);
    const guest = playCopy(model, GUEST_STUDY).model;
    expect(JSON.stringify(guest)).not.toMatch(/needLb|headerGridIn|8d common|calcEdgeIn|Synthetic anchor/);
  });
});
