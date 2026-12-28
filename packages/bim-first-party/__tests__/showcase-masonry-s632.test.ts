/**
 * @jest-environment node
 *
 * Showcase S-632: a garage in reinforced masonry on strip footings. Units
 * follow the walls and openings, corners interlock without overlapping,
 * strength is checked only under the recorded TMS 402 edition, an acceptance
 * goes stale, and a guest gets no design.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildViewScene, commandSchema, executeCommand, playCopy, sheetProof, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { MASONRY_WALL_CATEGORY, MASONRY_WALL_CLASS, masonrySolids, masonryWallOf, masonryWallValues, readMasonryWallSettings, storedMasonryLayout, type MasonryWallSettingsInput } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { MASONRY_GROUP, MASONRY_IDS, MASONRY_SHEET } from "../src/seed/showcase-masonry";

const model = guestStudy("showcase-s632", MASONRY_GROUP);
const ids = MASONRY_IDS;
const [south, north, west, east, inside] = ids.masonry;
const el = (m: ModelState, id: string): BimElement => { const e = m.elements[id]; if (!e) throw new Error(`${id} missing`); return e; };
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const read = (m: ModelState, id: string = south) => withModelStatePacks(m, () => masonryWallOf(m.elements, el(m, id), "imperial")!);
/** The garage by itself: the checks of the whole Showcase take half a minute. */
const alone = (m: ModelState): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id, e]) => /^(zz|s632)-|^det-code/.test(id) || e.kind === "level")) });
const lint = (whole: ModelState) => { const m = alone(whole); return withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => (ids.masonry as readonly string[]).includes(id))); }); };
const change = (m: ModelState, edit: (s: MasonryWallSettingsInput) => MasonryWallSettingsInput, id: string = south): ModelState => {
  const { settings: s } = readMasonryWallSettings(el(m, id));
  const out = masonryWallValues(edit({ wallId: s.wallId!, layout: storedMasonryLayout(s.layout!), design: s.design! }));
  if ("refused" in out) throw new Error(out.refused);
  return run(m, { type: "set_element_values", elementIds: [id], values: out.values } as Command);
};
const set = (elementId: string, s: MasonryWallSettingsInput): Command => {
  const out = masonryWallValues(s);
  if ("refused" in out) throw new Error(out.refused);
  return { type: "create_element", elementId, levelId: "L1", kind: "component", category: MASONRY_WALL_CATEGORY, classId: MASONRY_WALL_CLASS, placement: { kind: "point", position: { x: 0, y: 0 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(out.values).filter(([, v]) => v !== null)) } as Command;
};

describe("Showcase S-632", () => {
  it("lays every wall on its footing and meets every check made", () => {
    for (const id of ids.masonry) expect(read(model, id)).toMatchObject({ complete: true, code: { ok: true }, support: { state: "supported" } });
    const r = read(model);
    expect(r.courses).toBe(15);
    expect(read(model, east).courses).toBe(6);
    expect(r.design.map((d) => [d.target, d.status])).toEqual([
      ["Wall, each foot out of plane", "ok"], ["Strip before S632-D1", "ok"], ["Pier between S632-D1 and S632-N1", "ok"], ["Strip after S632-N1", "ok"],
      ["Segment east of S632-N1, in plane", "ok"], ["Dowels at the base", "ok"], ["Lintel over S632-D1", "ok"], ["Lintel over S632-N1", "ok"],
    ]);
    expect(lint(model).filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    expect(lint(model).filter((f) => f.rule === "struct.masonry_wall_review").map((f) => f.message)).toEqual([]);
    // Everything is checked or stated but the unit, which nobody has compared with its maker's sheet.
    for (const id of ids.masonry) expect(read(model, id)).toMatchObject({ engineering: "open", unresolved: [expect.stringContaining("not verified against its maker")] });
  });

  it("breaks the north wall at its joint, bricks it, and ties the short wall to it", () => {
    const r = read(model, north);
    expect(r.joints.map((j) => Math.round(((j.u0 + j.u1) / 2 - r.startMm) / 25.4 * 1e4) / 1e4)).toEqual([191.8125]);
    // No unit and no bond beam bar crosses the joint.
    const [j] = r.joints;
    for (const u of r.units) expect(u.u1 <= j!.u0 + 0.01 || u.u0 >= j!.u1 - 0.01).toBe(true);
    for (const b of r.bars.filter((x) => x.role === "bond_beam")) expect(b.u1 <= j!.u0 + 0.01 || b.u0 >= j!.u1 - 0.01).toBe(true);
    expect(r.quantities.jointReinforcement?.beds).toBeGreaterThan(5);
    // Each unit with its mortar, so each side of the joint counts one joint more than its face.
    expect(r.veneer?.quantities.areaFt2).toBeCloseTo(((287.625 - 0.375 + 2 * (5 / 12)) * 120) / 144, 1);
    // 40 psf of brick, and none of it in the wall's own weight.
    expect(r.veneer?.quantities.weightLb).toBeCloseTo(40 * r.veneer!.quantities.areaFt2, 0);
    expect(r.quantities.weightLb! / 239.7).toBeLessThan(60);
    const i = read(model, inside);
    expect(i.junctions.map((x) => [x.otherId, x.how, x.laid, x.bars])).toEqual([[ids.walls[1], "tied", true, 4]]);
    expect(r.junctions.find((x) => x.otherId === ids.walls[4])).toMatchObject({ countedOn: ids.walls[4], bars: 0 });
  });

  it("works out the dowels in the footing, the bolts and the junction, and opens each again when it fails", () => {
    const status = (m: ModelState, id: string, target: RegExp) => read(m, id).design.find((d) => target.test(d.target))?.status;
    const item = (m: ModelState, id: string, name: string) => read(m, id).items.find((i) => i.item === name)?.status;
    expect([status(model, north, /in the footing/), item(model, north, "base")]).toEqual(["ok", "worked"]);
    expect([status(model, east, /Anchor bolts/), item(model, east, "anchors")]).toEqual(["ok", "worked"]);
    expect(status(model, inside, /Junction/)).toBe("ok");
    // A footing bar moved under the dowels.
    const moved = run(model, { type: "move_elements", ids: ["s632-f2-bar-2"], delta: { x: 0, y: 3 * 25.4 } } as Command);
    expect([status(moved, north, /in the footing/), item(moved, north, "base")]).toEqual(["over", "open"]);
    const lifted = change(model, (s) => ({ ...s, design: { ...s.design!, anchors: { ...s.design!.anchors!, upliftPlf: 3000 } } }), east);
    expect([status(lifted, east, /Anchor bolts/), item(lifted, east, "anchors")]).toEqual(["over", "open"]);
  });

  it("carries the bond beams round each corner once, and bears the precast lintel on grout", () => {
    const bent = ids.masonry.flatMap((id) => read(model, id).bars.filter((b) => b.role === "corner_bar"));
    // Two corners where both walls have a beam at the top, two bars each. The low wall's corners are stated.
    expect(bent.map((b) => b.lengthIn)).toEqual([60, 60, 60, 60]);
    const w = read(model, west);
    expect(w.units.filter((u) => u.kind === "precast_lintel")).toHaveLength(1);
    expect(w.lintels[0]?.groutedIn.map((x) => Math.round(x * 1000) / 1000)).toEqual([7.625, 7.625]);
    expect(w.design.find((d) => d.target === "Lintel over S632-N2")?.status).toBe("ok");
  });

  it("interlocks four corners with no unit inside another", () => {
    type Box = readonly [number, number, number, number, number, number];
    const boxes = (id: string): Box[] => masonrySolids(read(model, id)).filter((s) => s.part === "unit").map((s) => { const xs = s.outline.map((p) => p.x); const ys = s.outline.map((p) => p.y); return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys), s.z0, s.z1]; });
    const all = [south, north, west, east].map(boxes);
    let clash = 0;
    all.forEach((a, i) => all.slice(i + 1).forEach((b) => { for (const p of a) for (const q of b) if ([0, 2, 4].every((k) => Math.min(p[k + 1]!, q[k + 1]!) - Math.max(p[k]!, q[k]!) > 0.5)) clash++; }));
    expect(clash).toBe(0);
  });

  it("follows the wall: a wider window keeps the units near the door", () => {
    const wider = run(model, { type: "set_opening_size", elementIds: [ids.openings[1]], widthMm: 64.375 * 25.4 } as Command);
    const near = (m: ModelState) => read(m).units.filter((u) => u.u1 < 120 * 25.4).map((u) => [u.key, Math.round(u.u0), Math.round(u.u1)]);
    expect(near(wider)).toEqual(near(model));
    expect(read(wider).units.length).toBeLessThan(read(model).units.length);
  });

  it("checks nothing without the recorded edition, or under another, and says so", () => {
    const none = run(model, { type: "delete_elements", ids: [ids.record], policy: "disconnect" } as Command);
    expect(read(none).units.length).toBe(read(model).units.length);
    expect(new Set(read(none).design.map((d) => d.status))).toEqual(new Set(["not_checked"]));
    expect(lint(none).some((f) => f.rule === "struct.masonry_wall_review" && /Lintel over/.test(f.message))).toBe(true);
  });

  it("reports a lintel over its strength and a wall off its footing as errors", () => {
    const heavy = change(model, (s) => ({ ...s, design: { ...s.design!, lintels: { "*": { uniformPlf: 12_000 } } } }));
    expect(read(heavy).design.filter((d) => d.target.startsWith("Lintel")).map((d) => d.status)).toEqual(["over", "over"]);
    expect(lint(heavy).filter((f) => f.rule === "struct.masonry_wall_inputs").length).toBeGreaterThan(0);
    const off = change(model, (s) => ({ ...s, layout: { ...s.layout, supportId: ids.footings[1] } }));
    expect(lint(off).some((f) => f.rule === "struct.masonry_wall_inputs" && /not on its support/.test(f.message))).toBe(true);
  });

  it("says a load that isn't stated is not checked, never zero", () => {
    const r = read(change(model, (s) => ({ ...s, design: { ...s.design!, lintels: {} } })));
    expect(r.design.filter((d) => d.target.startsWith("Lintel")).map((d) => d.status)).toEqual(["not_checked", "not_checked"]);
  });

  it("turns an acceptance stale when the loads or the wall change", () => {
    const accepted = change(model, (s) => ({ ...s, design: { ...s.design!, acceptedFor: read(model).digest } }));
    expect(read(accepted).choice).toBe("current");
    expect(read(change(accepted, (s) => ({ ...s, design: { ...s.design!, wall: { ...s.design!.wall!, transversePsf: 30 } } }))).choice).toBe("stale");
    const wider = run(accepted, { type: "set_opening_size", elementIds: [ids.openings[1]], widthMm: 64.375 * 25.4 } as Command);
    expect(read(wider).findings.map((f) => f.code)).toContain("choice-stale");
  });

  it("lays nothing in a second set, a wall framed in wood, or a wall that is gone", () => {
    const { layout } = readMasonryWallSettings(el(model, south)).settings;
    const code = (wallId: string) => { const r = read(run(model, set("zz-second", { wallId, layout: storedMasonryLayout(layout!) })), "zz-second"); return [r.units.length, r.findings.find((f) => f.severity === "error")?.code]; };
    expect(code(ids.walls[0])).toEqual([0, "duplicate-set"]);
    expect(code(ids.wood)).toEqual([0, "framed-wall"]);
    expect(code("no-such-wall")).toEqual([0, "wall-missing"]);
  });

  it("draws the cut course in plan, and gives a guest no design", () => {
    expect(withModelStatePacks(model, () => buildViewScene(model, ids.plan).scene.primitives).length).toBeGreaterThan(80);
    const guest = withModelStatePacks(model, () => playCopy(model, GUEST_STUDY)).model;
    expect(JSON.stringify(guest.elements[south] ?? null)).not.toMatch(/Synthetic|fmPsi|uniformPlf|masonry_design|wastePct/);
    // The guest still sees every unit, grouted cell and bar where it is.
    for (const id of ids.masonry) expect(masonrySolids(read(guest, id))).toEqual(masonrySolids(read(model, id)));
  });

  it("names each lintel in black where it is drawn, and sends the reader to the schedule on this sheet", () => {
    const text = (view: string) => withModelStatePacks(model, () => buildViewScene(model, view).scene.primitives.flatMap((p) => (p.kind === "text" ? [{ text: p.text, tone: p.tone ?? "ink" }] : [])));
    for (const [view, marks] of [[ids.section, ["L1", "L2"]], [ids.west, ["L3"]], [ids.lintel, ["L1"]]] as const) {
      const shown = text(view);
      for (const m of marks) expect(shown).toContainEqual({ text: m, tone: "ink" });
      expect(shown.filter((t) => t.text === "SEE SCHEDULE S-632")).toHaveLength(marks.length);
    }
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, MASONRY_SHEET, { projectName: "Showcase" });
    expect(proof.findings.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
  });
});
