/**
 * @jest-environment node
 *
 * Showcase S-613 and S-614: a small wood house's shear walls and diaphragm by SDPWS 2021, its connectors on the
 * gravity path's reactions and the chords' uplift, and its fire blocking by IRC 2021, each under the Showcase's own
 * Code of Record. The sheets print clean, in both units, and a guest gets boxes only.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, buildSheetBaseScene, buildViewScene, commandSchema, executeCommand, playCopy, sheetProof, updatePlayCopy, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { connectorSetOf, fireBlockingOf, lateralSheetSpec, lateralSystemOf } from "@permitzip/bim-pack-structural";
import { blocksOver, GUEST_STUDY, guestStudy } from "../testing/showcase";
import { RESIDENTIAL_DESIGN_GROUP, RESIDENTIAL_DESIGN_IDS, RESIDENTIAL_DESIGN_SHEETS } from "../src/seed/showcase-residential-design";

const model = guestStudy("showcase-s613", RESIDENTIAL_DESIGN_GROUP);
const ids = RESIDENTIAL_DESIGN_IDS;
const el = (m: ModelState, id: string): BimElement => { const e = m.elements[id]; if (!e) throw new Error(`${id} missing`); return e; };
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const lateral = (m: ModelState) => withModelStatePacks(m, () => lateralSystemOf(m.elements, el(m, ids.lateral), "imperial")!);
const connectors = (m: ModelState) => withModelStatePacks(m, () => connectorSetOf(m.elements, el(m, ids.connectors))!);
const fire = (m: ModelState) => withModelStatePacks(m, () => fireBlockingOf(m.elements, el(m, ids.fireBlocking))!);
const without = (key: string) => {
  const det = Object.values(model.elements).find((x) => x.kind === "determination" && x.determination.key === `code_of_record.structural.${key}`);
  if (!det) throw new Error(`no ${key} record`);
  return run(model, { type: "delete_elements", ids: [det.id], policy: "disconnect" } as Command);
};

describe("Showcase S-613 and S-614", () => {
  it("keeps every capacity and drift row across both printed check blocks", () => {
    const sections = (show: string) => withModelStatePacks(model, () => {
      const spec = lateralSheetSpec(model, { subjectId: el(model, ids.lateral).id, options: { show } });
      if ("refused" in spec) throw new Error(spec.refused);
      return spec.sections ?? [];
    });
    const printed = [["calc-s613-checks", "capacity"], ["calc-s613-details", "check_details"]] as const;
    for (const [id, show] of printed) {
      expect(el(model, id)).toMatchObject({ ownerId: RESIDENTIAL_DESIGN_SHEETS.design, block: { subjectId: ids.lateral, calc: { options: { show } } } });
      expect(sections(show).length).toBeGreaterThan(0);
    }
    expect(printed.flatMap(([, show]) => sections(show))).toEqual(sections("checks"));
  });
  it("prints which SDPWS edition is on record, a section of one column, clear of the schedule below it", () => {
    withModelStatePacks(model, () => {
      const sheet = RESIDENTIAL_DESIGN_SHEETS.design;
      const words = buildSheetSceneFor(model, sheet, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text.toUpperCase()] : []));
      expect(words).toContain("SDPWS CODE OF RECORD");
      expect(words.some((w) => /^SDPWS 2021 RECORDED/.test(w))).toBe(true);
      expect(blocksOver(model, sheet)).toEqual([]);
    });
  });
  it("shear walls: 700 plf x 0.92 / 2.0 for wind and / 2.8 for seismic; every check stated passes", () => {
    const r = lateral(model);
    expect(r.sdpws?.ok).toBe(true);
    const walls = r.capacity.filter((c) => c.what === "unit_shear");
    expect(walls.length).toBeGreaterThan(7);
    for (const c of walls) expect(c.capacity).toBeCloseTo(c.kind === "wind" ? 322 : 230, 6);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.capacity.some((c) => c.status === "over")).toBe(false);
  });
  it("connectors: every hung end and lifting chord has one, chosen, passing and current", () => {
    const c = connectors(model);
    expect([c.complete, c.unconnected]).toEqual([true, []]);
    expect(c.connections.map((x) => [x.id, x.productId, x.status, x.choice])).toEqual([["H1", "HU210-2", "ok", "current"], ["H2a", "HU210", "ok", "current"], ["H2b", "HU210", "ok", "current"], ["HD1", "HD5", "ok", "current"]]);
  });
  it("fire blocking: the stair hall wall is blocked at the ceiling and floor, the plates close the rest", () => {
    const f = fire(model);
    expect(f.complete).toBe(true);
    expect(f.places.filter((p) => p.status === "blocked").map((p) => p.kind)).toEqual(["wall_at_ceiling", "wall_at_floor"]);
    expect(f.places.filter((p) => p.status === "met")).toHaveLength(10);
    expect(f.blocks.every((b) => b.wallId === ids.walls[4])).toBe(true);
  });
  it("without its own Code of Record each is refused, and the others stand", () => {
    const noSdpws = without("sdpws");
    expect(lateral(noSdpws).capacity.filter((c) => c.what === "unit_shear").every((c) => c.status === "refused")).toBe(true);
    expect(fire(noSdpws).complete).toBe(true);
    const noIrc = without("irc");
    expect([fire(noIrc).places.length, fire(noIrc).complete]).toEqual([0, false]);
    expect(lateral(noIrc).capacity.filter((c) => c.what === "unit_shear").every((c) => c.status === "ok")).toBe(true);
  });
  it("the full check finds no error in the house", () => {
    const ours = new Set<string>([ids.lateral, ids.connectors, ids.fireBlocking, ids.floorFraming, ids.transfer, ...ids.walls, ...ids.wallFraming]);
    const found = withModelStatePacks(model, () => { const e = new LintEngine(); e.build(model, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => ours.has(id))); });
    expect(found.filter((f) => f.severity === "error").map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  });
  it("draws hangers and fire blocks on the Level 2 plans", () => {
    const scene = (id: string) => withModelStatePacks(model, () => buildViewScene(model, id).scene.primitives);
    const texts = scene(ids.planL2).flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts.some((t) => t.startsWith("H1"))).toBe(true);
    expect(scene(ids.planFire).length).toBeGreaterThan(20);
  });
  it.each(Object.values(RESIDENTIAL_DESIGN_SHEETS))("%s prints with nothing overlapping or cut off, and no feet or pounds once metric", (sheet) => {
    const proof = sheetProof(model, sheet, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "collision").map((f) => f.message)).toEqual([]);
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
    const ys: number[] = [];
    const walk = (v: unknown): void => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { const o = v as Record<string, unknown>; if (typeof o.x === "number" && typeof o.y === "number") ys.push(o.y); Object.values(o).forEach(walk); } };
    withModelStatePacks(model, () => walk(buildSheetBaseScene(model, sheet, { projectName: "Showcase" }).primitives));
    expect(Math.max(...ys)).toBeLessThanOrEqual(610);
    const metric = run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command);
    expect(sheetProof(metric, sheet, { projectName: "Showcase" }).findings.filter((f) => f.kind === "unit_leak" && f.source === "generated").map((f) => f.message)).toEqual([]);
  });
  it("gives a guest where the hardware and blocks are, and nothing they came from", () => {
    const guest = playCopy(model, GUEST_STUDY).model;
    const keys = (id: string) => { const e = el(guest, id); return e.kind === "component" ? Object.keys(e.values ?? {}) : []; };
    expect([keys(ids.connectors), keys(ids.fireBlocking), keys(ids.lateral)]).toEqual([["struct.connectors_drawn"], ["struct.fire_blocks_drawn"], ["struct.lateral_hold_downs_drawn"]]);
    expect(JSON.stringify([ids.connectors, ids.fireBlocking, ids.lateral].map((id) => el(guest, id)))).not.toMatch(/Synthetic|HU210|IRC|SDPWS/);
  });
  it.each([
    ["an opening in a braced wall", "opening", ids.door, "s613-new", (e: object) => ({ ...e, offset: (e as { offset: number }).offset + 1500 }), [ids.lateral, ids.connectors]],
    ["a second framing set that comes first", "component", ids.wallFraming[4], "a-new", (e: object) => e, [ids.fireBlocking]],
  ] as const)("gives a guest what %s changes, for every set that reads it", (_what, kind, like, id, make, moved) => {
    // None of them read a record that wasn't there yet: they listed its kind.
    const added = { ...make(el(model, like)), id } as BimElement;
    expect(added.kind).toBe(kind);
    const now: ModelState = { ...model, elements: { ...model.elements, [id]: added } };
    const drawn = (m: ModelState) => Object.fromEntries([ids.lateral, ids.connectors, ids.fireBlocking].map((set) => { const e = el(m, set); return [set, e.kind === "component" ? e.values : null]; }));
    const before = playCopy(model, GUEST_STUDY);
    const [was, want] = [drawn(before.model), drawn(playCopy(now, GUEST_STUDY).model)];
    for (const set of moved) expect(want[set]).not.toEqual(was[set]);
    expect(drawn(updatePlayCopy(before, now, [id])!.copy.model)).toEqual(want);
  });
});
