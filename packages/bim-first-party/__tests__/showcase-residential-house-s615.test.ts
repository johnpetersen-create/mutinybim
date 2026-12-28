/**
 * @jest-environment node
 *
 * Showcase S-615 to S-618: one two-story wood house taken from its framing through member checks, gravity, lateral,
 * connectors, fire blocking and clashes to its lumber list. Each answer is read off the model, so moving an opening,
 * changing a load, a member or the code record changes it. The sheets print clean, inside the border, in both units.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetBaseScene, buildViewScene, commandSchema, evaluateDiagram, executeCommand, playCopy, sheetProof, updatePlayCopy, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { connectorSetOf, fireBlockingOf, floorFramingOf, framingCutsOf, gravityTransferOf, lateralSheetSpec, lateralSystemOf, roofFramingOf, readWallBracingSettings, wallBracingOf, wallBracingValues, wallFramingOf, woodOrderOf } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { HOUSE_IDS, HOUSE_SHEETS, HOUSE_VIEWS, houseFloorFraming, houseTransfer } from "../src/seed/showcase-residential-house";

const model = createShowcaseDemoModel("showcase-s615");
const ids = HOUSE_IDS;
const el = (m: ModelState, id: string): BimElement => { const e = m.elements[id]; if (!e) throw new Error(`${id} missing`); return e; };
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const read = <T>(m: ModelState, f: (e: ModelState["elements"]) => T | null | undefined): T => withModelStatePacks(m, () => { const r = f(m.elements); if (!r) throw new Error("nothing read"); return r; });
const lateral = (m: ModelState) => read(m, (e) => lateralSystemOf(e, el(m, ids.lateral), "imperial"));
const gravity = (m: ModelState) => read(m, (e) => gravityTransferOf(e, el(m, ids.transfer)));
const connectors = (m: ModelState) => read(m, (e) => connectorSetOf(e, el(m, ids.connectors)));
const floor = (m: ModelState) => read(m, (e) => floorFramingOf(e, el(m, ids.floorFraming)));
const bracing = (m: ModelState) => read(m, (e) => wallBracingOf(e, el(m, ids.bracing)));
const fire = (m: ModelState) => read(m, (e) => fireBlockingOf(e, el(m, ids.fireBlocking)));
const order = (m: ModelState) => read(m, (e) => woodOrderOf(e, [...ids.wallFraming, ids.floorFraming, ids.roofFraming, ids.fireBlocking]));
const cuts = (m: ModelState) => [...ids.wallFraming, ids.floorFraming, ids.roofFraming].flatMap((id) => read(m, (e) => framingCutsOf(e, el(m, id))).groups);
const without = (key: string) => {
  const det = Object.values(model.elements).find((x) => x.kind === "determination" && x.determination.key === `code_of_record.structural.${key}`);
  if (!det) throw new Error(`no ${key} record`);
  return run(model, { type: "delete_elements", ids: [det.id], policy: "disconnect" } as Command);
};
const values = (id: string, v: Record<string, string | number>): Command => ({ type: "set_element_values", elementIds: [id], values: v } as Command);

/** The house alone, which is quick to check and copy many times. */
const house: ModelState = { ...model, connections: [], elements: Object.fromEntries(Object.entries(model.elements).filter(([id, e]) => id.includes("s615") || e.kind === "level" || e.kind === "determination")) };

describe("Showcase S-615 to S-618: the house", () => {
  it("frames every wall, the floor and the roof with nothing left open", () => {
    for (const id of ids.wallFraming) expect(read(model, (e) => wallFramingOf(e, el(model, id))).complete).toBe(true);
    expect(floor(model).complete).toBe(true);
    expect(read(model, (e) => roofFramingOf(e, el(model, ids.roofFraming))).complete).toBe(true);
  });
  it("weighs its own walls, and depends on no other building's", () => {
    const walls = lateral(model).dependsOn.filter((id) => model.elements[id]?.kind === "wall");
    expect(walls.length).toBeGreaterThan(4);
    expect(walls.filter((id) => !id.startsWith("s615"))).toEqual([]);
  });
  it("carries every load to a footing, and says what the gable posts and the upper jambs still need under them", () => {
    const g = gravity(model);
    expect(g.complete).toBe(true);
    expect(g.findings.filter((f) => f.severity !== "info").map((f) => f.message.split(/[ :]/).slice(0, 2).join(" "))).toEqual(["Wall s615-w2-north", "Wall s615-w2-south", "RB1-post-1 puts", "RB1-post-5 puts"]);
  });
  it("checks one perforated wall and one with force transfer; refuses only the deflections SDPWS gives no equation for", () => {
    const r = lateral(model);
    expect(r.segments.flatMap((s) => (s.whole ? [s.whole.method] : [])).sort()).toEqual(["ftao", "perforated"]);
    expect(r.capacity.filter((c) => c.status === "over")).toEqual([]);
    expect([...new Set(r.capacity.filter((c) => c.status === "refused").map((c) => c.what))].sort()).toEqual(["drift", "story_drift"]);
  });
  it("works the story forces out from the house, so a wider pressure or another opening changes them and a review goes stale", () => {
    const at = (m: ModelState) => lateral(m).settings.diaphragms.map((d) => ({ id: d.id, wind: d.forces.y?.wind?.lb ?? NaN, seismic: d.forces.x?.seismic?.lb ?? NaN }));
    const before = at(house);
    expect(before.every((d) => d.wind > 0 && d.seismic > 0)).toBe(true);
    // An opening takes wall weight away, and with it seismic force; the wind's face is the same.
    const opening = Object.values(house.elements).find((e) => e.kind === "opening");
    const after = at(run(house, { type: "delete_elements", ids: [opening!.id], policy: "disconnect" } as Command));
    expect(after.map((d) => d.wind)).toEqual(before.map((d) => d.wind));
    expect(after.reduce((a, d) => a + d.seismic, 0)).toBeGreaterThan(before.reduce((a, d) => a + d.seismic, 0));
    expect(lateral(house).signatures.forces).not.toBe(lateral(run(house, { type: "delete_elements", ids: [opening!.id], policy: "disconnect" } as Command)).signatures.forces);
  });
  it("counts a wall in one of the two, bracing by rule or a designed shear wall, unless each is said to carry the whole load", () => {
    const { settings: s } = readWallBracingSettings(el(model, ids.bracing));
    const { alsoDesigned: _a, ...basis } = s.basis!;
    const restated = (lines: typeof s.lines) => {
      const r = wallBracingValues({ basis, stories: s.stories, lines, constructions: s.constructions });
      if ("refused" in r) throw new Error(r.refused);
      return bracing(run(house, { type: "set_element_values", elementIds: [ids.bracing], values: r.values } as Command));
    };
    const twice = restated(s.lines);
    expect(twice.lines.every((l) => l.providedFt === 0)).toBe(true);
    expect(twice.findings.filter((f) => f.code === "engineered-too").length).toBeGreaterThan(7);
    // Designed instead: the lateral system has the walls, and the drift it can't work out keeps the line open.
    const designed = restated(s.lines.map((l) => ({ ...l, designed: { lateral: ids.lateral, source: "test" } })));
    expect(designed.lines.every((l) => l.status === "engineered")).toBe(true);
    expect([...new Set(designed.findings.filter((f) => f.severity === "error").map((f) => f.code))]).toEqual(["design-open"]);
  });
  it("braces every line by R602.10, places every connector and closes every concealed space", () => {
    expect(bracing(model).lines.map((l) => l.status)).toEqual(Array(8).fill("ok"));
    const c = connectors(model);
    expect([c.complete, c.unconnected]).toEqual([true, []]);
    expect(c.connections.map((x) => [x.status, x.choice])).toEqual(c.connections.map(() => ["ok", "current"]));
    const f = fire(model);
    expect([f.complete, f.blocks.length]).toEqual([true, 12]);
  });
  it("finds the drain and the duct too big for the framing, and passes the water and sprinkler pipes", () => {
    expect(Object.fromEntries(cuts(model).map((g) => [g.runId.replace(/-s\d+$/, ""), g.status]))).toEqual({ [ids.runs.drain]: "over", [ids.runs.water]: "ok", [ids.runs.duct]: "over", [ids.runs.sprinkler]: "ok" });
  });
  it("the full check's only errors are the four things the house leaves to settle", () => {
    const ours = new Set<string>([ids.lateral, ids.connectors, ids.fireBlocking, ids.bracing, ids.transfer, ids.floor, ids.roof, ids.floorFraming, ids.roofFraming, ...ids.wallFraming, ...ids.lower, ...ids.upper, ids.hall]);
    const found = withModelStatePacks(model, () => { const e = new LintEngine(); e.build(model, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.severity === "error" && f.elementIds.some((id) => ours.has(id))); });
    const pairs = (rule: string) => found.filter((f) => f.rule === rule).map((f) => [...f.elementIds].sort().join(" + ")).sort();
    // The drain and the duct cut too much; the girder's ends and the ridge's end posts stand in the end walls' studs and plates.
    expect(pairs("struct.framing_cut_limits")).toEqual([`${ids.floorFraming} + ${ids.runs.duct}-s1`, `${ids.runs.drain}-s1 + ${ids.wallFraming[1]}`]);
    expect(pairs("struct.floor_framing_clash")).toEqual([`${ids.floorFraming} + ${ids.wallFraming[3]}`, `${ids.floorFraming} + ${ids.wallFraming[2]}`].sort());
    expect(pairs("struct.roof_framing_clash")).toEqual([`${ids.roofFraming} + ${ids.wallFraming[7]}`, `${ids.roofFraming} + ${ids.wallFraming[6]}`].sort());
    // The framing speaks for a run through a framed wall, so the shared clash rule doesn't name the wall's solid again.
    expect([...new Set(found.map((f) => f.rule))].sort()).toEqual(["struct.floor_framing_clash", "struct.framing_cut_limits", "struct.roof_framing_clash"]);
    expect(found.filter((f) => f.rule === "struct.roof_framing_clash").every((f) => f.message.includes("(post, 6x6)"))).toBe(true);
  });
});

describe("a change to the model changes each answer that reads it", () => {
  it("a wider patio door shortens the wall that resists and the lumber follows", () => {
    const wide = run(model, { type: "set_opening_size", elementIds: [ids.openings.patio], widthMm: 9 * 304.8 } as Command);
    const whole = (m: ModelState) => lateral(m).segments.find((s) => s.whole?.method === "perforated")!;
    expect(whole(wide).effectiveMm).toBeLessThan(whole(model).effectiveMm - 600);
    expect(bracing(wide).lines.find((l) => l.id === "1B")!.providedFt).toBeCloseTo(bracing(model).lines.find((l) => l.id === "1B")!.providedFt - 3, 1);
    expect(order(wide).boardFeet).not.toBe(order(model).boardFeet);
  });
  it("a heavier floor raises the footings' live load in proportion and makes the hanger choices stale", () => {
    const heavy = run(model, values(ids.transfer, houseTransfer(100)));
    const live = (m: ModelState) => gravity(m).result.foundations.reduce((sum, f) => sum + f.load.floor_live, 0);
    expect(live(heavy) / live(model)).toBeCloseTo(2.5, 3);
    expect(connectors(heavy).connections.some((c) => c.choice === "stale")).toBe(true);
  });
  it("deeper joists don't fit walls cut for shallower ones: the framing, path and lumber list all say so", () => {
    const deep = run(model, values(ids.floorFraming, houseFloorFraming("2x12")));
    expect(floor(deep).complete).toBe(false);
    expect(gravity(deep).complete).toBe(false);
    expect(order(deep).notes.length).toBeGreaterThan(0);
  });
  it("without its Code of Record each design is refused, and the others stand", () => {
    const noSdpws = without("sdpws");
    expect(lateral(noSdpws).capacity.filter((c) => c.what === "unit_shear").every((c) => c.status === "refused")).toBe(true);
    expect(bracing(noSdpws).lines.every((l) => l.status === "ok")).toBe(true);
    const noIrc = without("irc");
    expect(bracing(noIrc).lines.some((l) => l.status === "ok")).toBe(false);
    expect(fire(noIrc).complete).toBe(false);
    expect(cuts(noIrc).some((g) => g.status === "ok")).toBe(false);
    expect(lateral(noIrc).capacity.filter((c) => c.what === "unit_shear").every((c) => c.status === "ok")).toBe(true);
  });
});

describe("the sheets", () => {
  it("draw the services with the framing, and the joists cut by the duct", () => {
    const n = (id: string) => withModelStatePacks(model, () => buildViewScene(model, id).scene.primitives);
    expect(n(HOUSE_VIEWS.services).flatMap((p) => (p.kind === "text" ? [p.text] : []))).toEqual(expect.arrayContaining(["1\" copper", "4\" PVC"]));
    expect(n(HOUSE_VIEWS.duct).length).toBeGreaterThan(40);
  });
  it.each(Object.values(HOUSE_SHEETS))("%s prints with nothing overlapping or outside the border, and no feet or pounds once metric", (sheet) => {
    const proof = sheetProof(model, sheet, { projectName: "Showcase" });
    expect(proof.findings.map((f) => f.message)).toEqual([]);
    const ys: number[] = [];
    const walk = (v: unknown): void => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { const o = v as Record<string, unknown>; if (typeof o.x === "number" && typeof o.y === "number") ys.push(o.y); Object.values(o).forEach(walk); } };
    // The border itself is at 597 mm; a table that runs past it draws lines below it.
    withModelStatePacks(model, () => walk(buildSheetBaseScene(model, sheet, { projectName: "Showcase" }).primitives));
    expect(ys.filter((y) => y > 598 && y < 609)).toEqual([]);
    expect(Math.max(...ys)).toBeLessThanOrEqual(610);
    const metric = run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command);
    expect(sheetProof(metric, sheet, { projectName: "Showcase" }).findings.filter((f) => f.kind === "unit_leak" && f.source === "generated").map((f) => f.message)).toEqual([]);
  });
  it("keeps every governing check and all its details in the two columns on S-618", () => {
    const sections = (show: string) => withModelStatePacks(model, () => {
      const spec = lateralSheetSpec(model, { subjectId: ids.lateral, options: { show } } as never);
      if ("refused" in spec) throw new Error(spec.refused);
      return spec.sections!;
    });
    expect([...sections("governing_capacity"), ...sections("check_details")]).toEqual(sections("governing"));
    const metric = run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command);
    for (const m of [model, metric]) {
      const { itemBounds, textBlocks } = buildSheetBaseScene(m, HOUSE_SHEETS.lists, { projectName: "Showcase" });
      const columns = ["bracing", "lumber", "checks", "details"].map((key) => itemBounds![`calc-s615-${key}`]!);
      const note = textBlocks!.find(b => b.itemId === "note-s615-lists")!;
      for (const box of columns.slice(0, 2)) expect(box.y + box.h).toBeLessThan(note.origin.y);
      expect(sheetProof(m, HOUSE_SHEETS.lists).findings.filter(f => f.ids.includes(note.itemId))).toEqual([]);
      for (const [i, box] of columns.entries()) {
        expect(box.h).toBeGreaterThan(0);
        expect(box.y + box.h).toBeLessThan(597);
        expect(box.x + box.w).toBeLessThan(columns[i + 1]?.x ?? 800);
      }
    }
  });
  it("list every check that isn't a pass first, claim no number for one not worked out, and say how many more pass", () => {
    const section = (show: string) => withModelStatePacks(model, () => { const r = lateralSheetSpec(model, { subjectId: ids.lateral, options: { show } } as never); if ("refused" in r) throw new Error(r.refused); return r.sections!.find((x) => x.title.startsWith("Capacity checks"))!; });
    const total = lateral(model).capacity.length;
    for (const show of ["checks", "governing"]) {
      const t = section(show);
      expect(t.rows.slice(0, 5).map((r) => r[6])).toEqual(["refused", "refused", "refused", "refused", "ok"]);
      expect(t.rows.slice(0, 4).map((r) => r[3])).toEqual(Array(4).fill("not worked out"));
      expect(t.title).toContain(`${total - t.rows.length} more pass`);
    }
  });
  it("keep the house's pipes and duct off every diagram of the main building", () => {
    const leaks = withModelStatePacks(model, () => Object.values(model.elements).flatMap((v) => (v.kind === "view" && v.props?.diagram ? evaluateDiagram(model.elements, v, "imperial")?.texts.filter((x) => x.text.includes("S615")).map((x) => `${v.id}: ${x.text}`) ?? [] : [])));
    expect(leaks).toEqual([]);
  });
  it("name a wall line that comes up short, and a missing code record, in the model's own units", () => {
    const found = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.wall_bracing") && f.elementIds.includes(ids.bracing)); };
    expect(found(house)).toEqual([]);
    const short = run(house, { type: "set_opening_size", elementIds: [ids.openings.patio], widthMm: 25 * 304.8 } as Command);
    expect(found(short).map((f) => f.message).join()).toMatch(/\d ft/);
    const metric = found(run(short, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command)).map((f) => f.message).join();
    expect(metric).toMatch(/\d mm/);
    expect(metric).not.toMatch(/\d ft\b/);
    expect(found({ ...house, elements: Object.fromEntries(Object.entries(house.elements).filter(([, e]) => !(e.kind === "determination" && e.determination.key === "code_of_record.structural.irc"))) }).map((f) => f.rule)).toEqual(["struct.wall_bracing_inputs"]);
  });
  it("say what a duct cuts in the model's own units", () => {
    const why = (units: "imperial" | "metric") => withModelStatePacks(model, () => framingCutsOf(model.elements, el(model, ids.floorFraming), units)!.groups.flatMap((g) => [...g.cuts.map((c) => c.why), ...g.options.map((o) => o.text)]).join("; "));
    expect(why("imperial")).toMatch(/\d in\b/);
    expect(why("metric")).toMatch(/hole \d+(\.\d+)? mm/);
    expect(why("metric")).not.toMatch(/\d in\b(?!, 16 ga)/);
  });
  it("give a guest nothing about loads, products or codes", () => {
    const guest = playCopy(model, HOUSE_VIEWS.threeD).model;
    const records = [ids.transfer, ids.lateral, ids.bracing, ids.connectors, ids.fireBlocking, ids.floorFraming, ids.roofFraming, ...ids.wallFraming];
    expect(JSON.stringify(records.map((id) => guest.elements[id]))).not.toMatch(/Synthetic|HU210|IRC|SDPWS/);
  });
  it("move a guest's drawings with every kind of edit, one after another on the same copy", () => {
    const door = (elementId: string, hostId: string, alongFt: number) => ({ type: "create_hosted", elementId, kind: "opening", openingType: "door", hostId, s: Math.round(alongFt * 304.8), side: 1, mark: elementId, size: { widthMm: 914, heightMm: 2032 } } as Command);
    const irc = Object.values(model.elements).find((x) => x.kind === "determination" && x.determination.key === "code_of_record.structural.irc")!;
    const remove = (...gone: string[]) => ({ type: "delete_elements", ids: gone, policy: "disconnect" } as Command);
    const edits: [string, Command][] = [
      ["a door in a ground floor wall", door("s615-new-1", ids.lower[3], 12)], ["a door in an upper wall", door("s615-new-2", ids.upper[2], 12)], ["a door in the stair hall", door("s615-new-3", ids.hall, 4.8)],
      ["a wider door", { type: "set_opening_size", elementIds: ["s615-new-1"], widthMm: 1500 } as Command], ["a door taken out", remove("s615-new-1")],
      ["deeper joists", values(ids.floorFraming, houseFloorFraming("2x12"))], ["a heavier floor", values(ids.transfer, houseTransfer(100))],
      ["no code record", remove(irc.id)], ["a wall's framing taken out", remove(ids.wallFraming[8])], ["the floor framing taken out", remove(ids.floorFraming)],
    ];
    const sets = [ids.lateral, ids.connectors, ids.fireBlocking, ids.floorFraming, ids.roofFraming, ids.bracing, ...ids.wallFraming];
    const drawn = (m: ModelState) => Object.fromEntries(sets.map((id) => [id, JSON.stringify(m.elements[id])]));
    let now = house, copy = playCopy(house, HOUSE_VIEWS.threeD);
    const moved = new Set<string>(), stale: string[] = [];
    for (const [name, edit] of edits) {
      const next = run(now, edit);
      const changed = [...new Set([...Object.keys(now.elements), ...Object.keys(next.elements)])].filter((id) => now.elements[id] !== next.elements[id]);
      const before = drawn(copy.model), fresh = drawn(playCopy(next, HOUSE_VIEWS.threeD).model);
      copy = updatePlayCopy(copy, next, changed)!.copy;
      const after = drawn(copy.model);
      for (const id of sets) { if (before[id] !== fresh[id]) moved.add(id); if (after[id] !== fresh[id]) stale.push(`${name}: ${id}`); }
      now = next;
    }
    expect(stale).toEqual([]);
    expect([...moved]).toEqual(expect.arrayContaining([ids.lateral, ids.connectors, ids.fireBlocking, ids.floorFraming]));
  }, 120_000);
});
