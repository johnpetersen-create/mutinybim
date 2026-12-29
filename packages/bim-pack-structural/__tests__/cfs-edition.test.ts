/**
 * @jest-environment node
 *
 * Which editions a steel design is worked out under: that a result says so,
 * that changing one makes an acceptance stale and a kept design worked out
 * again, that two that don't go together are refused by name, and that nothing
 * worked out under 2015 stands in for 2020.
 *
 * Hand cases for the 2020 rules themselves are in cfs-2020.test.ts.
 */
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { cfsShearWallSchema, cfsStrapWallSchema, cfsWallOf, checkCfsShearWall, checkCfsStrapWall, type CfsWallRead } from "@permitzip/bim-pack-structural";
import { building, structural, units } from "@permitzip/bim-script";
import { cfsDeckSheet } from "../src/cfs/cfs-deck-views";
import { cfsWallSheet } from "../src/cfs/cfs-wall-views";
import { cautions, cite } from "../src/cfs/cfs-cite";
import { cfsCodes, editionMarks, sheetClauses } from "../src/cfs/cfs-edition";
import { edit, empty, floor, read as deckOf, withCodes } from "./fixtures/steel-deck";

const { ft, in: inch } = units;
const S = "Synthetic";
type Family = "s100" | "s240" | "s400";
const det = (f: Family) => `det-aisi_${f}`;

/** The same model with one record's edition or status changed, or the record gone. Every other element is the same object, so a kept design could be handed back. */
function recorded(m: ModelState, f: Family, to: { edition?: string; status?: "draft" | "recorded" } | null, id = det(f)): ModelState {
  const { [id]: had, ...rest } = m.elements;
  if (!to) return { ...m, elements: rest };
  const el = (had ?? m.elements[det(f)]) as unknown as { id: string; determination: { status: string; inputs: { key: string; value: unknown }[] } };
  const determination = { ...el.determination, ...(to.status ? { status: to.status } : {}), inputs: el.determination.inputs.map((i) => (i.key === "edition" && to.edition ? { ...i, value: to.edition } : i)) };
  return { ...m, elements: { ...m.elements, [id]: { ...el, id, determination } } as unknown as ModelState["elements"] };
}
const both2020 = (m: ModelState) => recorded(recorded(m, "s240", { edition: "2020" }), "s400", { edition: "2020" });

const chord = { count: 1 as const, gravityLb: 800, leastGravityLb: 300, lyIn: 48, ltIn: 48, bracingSource: S, end: { kind: "connector" as const, source: S } };
const panel = (basis: "seismic" | "other") => ({
  kind: "sheathed" as const, name: "A", fromMm: 0, toMm: 96 * 25.4, shearLb: 1000, combination: S, loadSource: S, basis, chord, holdDown: { availableLb: 6000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 9000, source: S },
  sheathing: { material: "wood" as const, nominalPlf: 900, table: { document: S, table: S, row: S, maxAspect: 2, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb" as const, gKsi: 200, source: S }, detail: S }, drift: { amplify: 4, limitIn: 2.7, source: S },
});
async function wall(basis: "seismic" | "other", said: object = {}): Promise<{ model: ModelState; read: (m: ModelState) => CfsWallRead; /** The set stated again with its panel changed. */ again: (m: ModelState, said: object) => Promise<ModelState>; accept: (m: ModelState) => Promise<ModelState>; wallId: string }> {
  let [id, set] = ["", ""];
  let model = await withCodes(await edit(empty(), (ctx) => {
    const level = building.level(ctx, { name: "L1", elevation: ft(0) });
    id = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: inch(192), y: ft(0) }, thickness: inch(6.125), height: inch(109) });
  }));
  const spec = (more: object): Parameters<typeof structural.steelWall>[1] => ({
    wallId: id, systems: { panels: [{ ...panel(basis), ...more }] },
    layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1, punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 48 * 25.4 } },
    design: { method: "LRFD", combination: S, loadSource: S, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: S, studAxialLb: 600, transversePsf: 18, servicePsf: 12, spanOver: 240, bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: S } },
  });
  model = await edit(model, (ctx) => {
    ctx.edit({
      type: "record_determination", determinationId: det("s400"), subject: { kind: "model" }, key: "code_of_record.structural.aisi_s400", title: "AISI S400", value: "AISI S400-2015",
      inputs: [{ key: "instrument", value: "AISI S400" }, { key: "edition", value: "2015" }, { key: "source_reference", value: "Synthetic test record" }], reasoning: "Synthetic.", decidedBy: "Test", decidedAt: "2026-12-26T00:00:00Z", edition: "2015", confidence: "high",
    });
    set = structural.steelWall(ctx, spec(said));
  });
  const read = (m: ModelState) => { const el = m.elements[set]; const r = el && cfsWallOf(m.elements, el); if (!r) throw new Error("not read"); return r; };
  const accept = (m: ModelState) => edit(m, (ctx) => structural.acceptSteelWall(ctx, set, { despite: "Synthetic: some items are open" }));
  return { model: await accept(model), read, accept, again: (m, more) => edit(m, (ctx) => { structural.steelWall(ctx, spec({ ...said, ...more })); }), wallId: id };
}
const sheathed = (r: CfsWallRead) => r.design.find((d) => d.target.startsWith("Sheathed panel"))!;
const studs = (r: CfsWallRead) => r.design.find((d) => d.target === "Studs" || d.target === "Common studs")!;

let quake: Awaited<ReturnType<typeof wall>>;
let quake2020: Awaited<ReturnType<typeof wall>>;
let wind: Awaited<ReturnType<typeof wall>>;
const bare = { finish: { kind: "none", source: S }, sway: { kind: "factor", b2: 1.1, method: "LRFD", source: S } };
beforeAll(async () => { quake = await wall("seismic"); quake2020 = await wall("seismic", bare); wind = await wall("other"); });

describe("the editions a steel wall is worked out under", () => {
  it("are read with it, and S400's only where a panel is seismic", () => {
    expect(quake.read(quake.model).dependsOn).toContain(det("s400"));
    expect(wind.read(wind.model).dependsOn).not.toContain(det("s400"));
    expect(quake.read(quake.model)).toMatchObject({ choice: "current", editions: { s100: "2016", s240: "2015", s400: "2015" } });
    expect(wind.read(wind.model)).toMatchObject({ choice: "current", editions: { s100: "2016", s240: "2015", s400: null } });
  });

  it("are told to a script that reads the wall", async () => {
    let told: unknown[] = [];
    await edit(wind.model, (ctx) => { told = structural.steelWalls(ctx).map((w) => w.editions); ctx.report("read", true); });
    expect(told).toEqual([{ s100: "2016", s240: "2015", s400: null }]);
  });

  it("add nothing to a fingerprint under 2015, so an acceptance made before they were tracked still stands", () => {
    expect(editionMarks({ s100: "2016", s240: "2015", s400: "2015" })).toEqual([]);
    expect(editionMarks({ s100: "2016", s240: null, s400: null })).toEqual([]);
    expect(editionMarks({ s100: "2016", s240: "2020", s400: "2020" })).toEqual(["AISI S240-20", "AISI S400-20"]);
  });

  it("make an acceptance stale when they change, and give a new design, not the kept one", () => {
    const before = quake.read(quake.model);
    const strength = sheathed(before).checks.find((c) => c.key === "hold_down")?.demand;
    expect(strength).toBeGreaterThan(0);
    // The kept design is really kept: the same wall read again hands back the same rows.
    expect(quake.read(quake.model).design[0]).toBe(before.design[0]);
    const after = quake.read(both2020(quake.model));
    expect(after).toMatchObject({ code: { ok: true }, editions: { s100: "2016", s240: "2020", s400: "2020" } });
    expect([after.choice, after.digest === before.digest]).toEqual(["stale", false]);
    expect(after.findings.find((f) => f.code === "choice-stale")?.message).toMatch(/editions/);
    expect(after.design[0]).not.toBe(before.design[0]);
    // The panel asks for the finish and shows no number worked out under 2015.
    expect(sheathed(after)).toMatchObject({ status: "not_checked", checks: [], why: expect.stringMatching(/finish.*S400-20/) });
    const back = quake.read(quake.model);
    expect([back.choice, back.digest]).toEqual(["current", before.digest]);
    expect(sheathed(back).checks.find((c) => c.key === "hold_down")?.demand).toBe(strength);
  });

  it("make a wall with no seismic panel stale for S240, and not for S400", () => {
    const before = wind.read(wind.model);
    expect(wind.read(recorded(wind.model, "s400", { edition: "2020" }))).toMatchObject({ choice: "current", digest: before.digest });
    expect(wind.read(recorded(wind.model, "s240", { edition: "2020" })).choice).toBe("stale");
  });

  it("leave a seismic panel unchecked where S240 and S400 don't match, naming both, and check the framing", () => {
    for (const m of [recorded(quake.model, "s240", { edition: "2020" }), recorded(quake.model, "s400", { edition: "2020" })]) {
      const r = quake.read(m);
      expect(sheathed(r)).toMatchObject({ status: "not_checked", checks: [], why: expect.stringMatching(/AISI S240-(15|20) with AISI S400-(15|20)/) });
      expect(r.choice).toBe("stale");
      expect(studs(r).checks.length).toBeGreaterThan(3);
    }
  });

  it("reach every check of a wall: under 2020 none cites 2015, and each part has one", () => {
    const r = quake2020.read(both2020(quake2020.model));
    const clauses = r.design.flatMap((d) => d.checks.map((c) => `${c.clause} ${c.how}`));
    expect(clauses.join()).toMatch(/S240-20/);
    expect(clauses.join()).toMatch(/S400-20 E1/);
    expect(clauses.filter((c) => /S[24][04]0-15/.test(c))).toEqual([]);
    expect(r.design.flatMap((d) => d.checks).filter((c) => /not compared/.test(c.how))).toEqual([]);
    // Everything else is what 2015 gives. Only the seated stud's end, its track, the panel's chords and its lean differ.
    const old = quake2020.read(quake2020.model);
    expect(studs(r).checks.filter((c) => c.key !== "end").map((c) => [c.key, c.ratio])).toEqual(studs(old).checks.filter((c) => c.key !== "end").map((c) => [c.key, c.ratio]));
  });

  it("work a seismic panel out under 2020, and any input it rests on makes the acceptance stale", async () => {
    const { read, again, accept } = quake2020;
    const model = await accept(both2020(quake2020.model));
    const was = read(model);
    expect(was.choice).toBe("current");
    const at = (r: CfsWallRead, key: string) => sheathed(r).checks.find((c) => c.key === key);
    // 1000 lb times 1.1. The wall is 8 ft by 109 in, 900 lb per ft: 7200 lb, times 1.1 + 0.1.
    expect(at(was, "wall_shear")?.demand).toBeCloseTo(1100, 6);
    expect(at(was, "shear_anchorage")?.demand).toBeCloseTo(8640, 6);
    expect(at(was, "sway")).toMatchObject({ status: "ok" });
    expect(was.panels[0]?.shearLb).toBeCloseTo(1100, 6);
    const drift = { amplify: 4, limitIn: 2.6, source: S };
    for (const said of [
      { finish: { kind: "stated", meanPlf: 220, source: S } }, { sway: { kind: "factor", b2: 1.2, method: "LRFD", source: S } }, { sway: { kind: "included", source: S } }, { sway: undefined }, { shearLb: 1200 }, { toMm: 80 * 25.4 },
      { overstrength: { factor: 3, source: S } }, { chord: { ...chord, gravityLb: 900 } }, { drift },
    ]) {
      const next = read(await again(model, said));
      expect([Object.keys(said)[0], next.choice, next.digest === was.digest]).toEqual([Object.keys(said)[0], "stale", false]);
    }
    expect(read(await again(model, {}))).toMatchObject({ choice: "current", digest: was.digest });
    // The edition alone, and the wall's own height.
    expect(read(recorded(recorded(model, "s240", { edition: "2015" }), "s400", { edition: "2015" })).choice).toBe("stale");
    const el = model.elements[quake2020.wallId];
    const taller = { ...model, elements: { ...model.elements, [quake2020.wallId]: { ...el, height: 120 * 25.4 } } } as unknown as ModelState;
    expect(read(taller).choice).toBe("stale");
  });

  it("keeps an acceptance with open checks tied to the editions and reasons actually reviewed", async () => {
    const id = quake.read(quake.model).id;
    const pending = await edit(recorded(quake.model, "s400", null), (ctx) => structural.acceptSteelWall(ctx, id, { despite: "Synthetic: S400 still to be recorded" }));
    expect(quake.read(pending).choice).toBe("current");
    const added = recorded(quake.model, "s400", { edition: "2020" });
    const changed = { ...pending, elements: { ...pending.elements, [det("s400")]: added.elements[det("s400")]! } };
    expect(quake.read(changed).choice).toBe("stale");
    const accepted = await edit(changed, (ctx) => structural.acceptSteelWall(ctx, id, { despite: "Synthetic: S400-20 checked separately" }));
    expect(quake.read(accepted).choice).toBe("current");
    expect(quake.read(recorded(accepted, "s400", { edition: "2026" })).choice).toBe("stale");
  });

  it("are not guessed: none, a draft or two leave the checks undone and the acceptance stale", () => {
    const m = quake.model;
    const states = {
      missing: recorded(m, "s240", null), unconfirmed: recorded(m, "s240", { status: "draft" }),
      ambiguous: recorded(m, "s240", {}, "det-second"), unsupported: recorded(m, "s240", { edition: "2025" }),
    };
    for (const [state, model] of Object.entries(states)) {
      const r = quake.read(model);
      expect([state, r.code.ok ? "ok" : r.code.state, r.choice, r.editions.s240, studs(r).checks.length]).toEqual([state, state, "stale", null, 0]);
    }
    for (const model of [recorded(m, "s400", null), recorded(m, "s400", { status: "draft" }), recorded(m, "s400", { edition: "2025" })]) {
      const r = quake.read(model);
      expect([r.code.ok, r.choice, r.editions.s400, sheathed(r).status]).toEqual([true, "stale", null, "not_checked"]);
    }
  });
});

it("a floor's design and acceptance follow S240's edition too", async () => {
  const model = await edit(await floor(), (ctx) => structural.acceptSteelFloor(ctx, "SF", { despite: "Synthetic: some items are open" }));
  const before = deckOf(model, "SF");
  expect(before).toMatchObject({ choice: "current", editions: { s100: "2016", s240: "2015", s400: null } });
  expect(deckOf(model, "SF").rows[0]).toBe(before.rows[0]);
  const after = deckOf(recorded(model, "s240", { edition: "2020" }), "SF");
  expect([after.choice, after.editions.s240, after.rows[0] === before.rows[0], after.engineering]).toEqual(["stale", "2020", false, before.engineering]);
  // S240-20 changed nothing a floor or roof is checked by.
  const ratios = (r: typeof after) => r.rows.map((x) => [x.target, x.status, x.checks.map((c) => [c.key, c.ratio])]);
  expect(ratios(after)).toEqual(ratios(before));
  expect(deckOf(model, "SF")).toMatchObject({ choice: "current", digest: before.digest });
  expect(cfsCodes(model.elements, true).seismicReason).toMatch(/no AISI S400 Code of Record/);
});

describe("what a result cites", () => {
  it("names the edition of the clause, and not another's", () => {
    expect(cite("S240-15 B1.3.2")).toEqual([{ source: "design_criteria", code: "AISI S240", edition: "2015", clause: "B1.3.2", detail: "", text: "S240-15 B1.3.2" }]);
    expect(cite("S240-20 B3.2.5")?.[0]).toMatchObject({ code: "AISI S240", edition: "2020", clause: "B3.2.5" });
    expect(cite("S400-20 E3.3.3")?.[0]).toMatchObject({ code: "AISI S400", edition: "2020", clause: "E3.3.3" });
    expect(cite("E2, E3.1")?.[0]).toMatchObject({ code: "AISI S100", edition: "2016" });
  });
  it("doesn't put 2015's clause numbers on a 2020 sheet", () => {
    expect(sheetClauses({ s100: "2016", s240: "2015", s400: "2020" }, "wall")).not.toContain("S400");
    expect(sheetClauses({ s100: "2016", s240: "2026", s400: null }, "deck")).not.toContain("S240-15");
    expect(sheetClauses({ s100: "2016", s240: "2015", s400: null }, "wall")).not.toContain("S400");
    expect(sheetClauses({ s100: "2016", s240: "2020", s400: "2015" }, "wall")).not.toContain("S400");
    expect(sheetClauses({ s100: "2016", s240: "2020", s400: null }, "deck")).toContain("S240-20 B1.3.2");
    expect(sheetClauses({ s100: "2016", s240: "2015", s400: "2015" }, "wall")).toContain("S400-15 E1 to E3");
    expect(sheetClauses({ s100: "2016", s240: "2020", s400: "2020" }, "wall")).toBe("AISI S100-16 (2020) with S2-20; S240-20 B1.2.3, B3.2.5, B3.3, B3.4, C3.4.3, B5; S400-20 B3, E1 to E3, E6");
  });
  it("prints only the standards the wall or deck could use", async () => {
    const wallClauses = (m: ModelState, id: string) => {
      const sheet = cfsWallSheet(m, { subjectId: asElementId(id) });
      if ("refused" in sheet) throw new Error(sheet.refused);
      return sheet.citations.map((c) => c.section).join(" ");
    };
    const id = quake.read(quake.model).id;
    expect(wallClauses(quake.model, id)).toContain("S400-15 E1 to E3");
    expect(wallClauses(wind.model, wind.read(wind.model).id)).not.toContain("S400");
    expect(wallClauses(recorded(quake.model, "s400", { edition: "2020" }), id)).not.toContain("S400");
    expect(wallClauses(recorded(quake.model, "s100", null), id)).not.toContain("S100-16");
    const m = await floor();
    const current = recorded(m, "s240", { edition: "2020" });
    const supported = cfsDeckSheet(current, { subjectId: asElementId("SF") });
    if ("refused" in supported) throw new Error(supported.refused);
    expect(supported.citations.map((c) => c.section).join(" ")).toContain("S240-20 B1.3.2");
    const unsupported = recorded(m, "s240", { edition: "2026" });
    const sheet = cfsDeckSheet(unsupported, { subjectId: asElementId("SF") });
    if ("refused" in sheet) throw new Error(sheet.refused);
    expect(sheet.citations.map((c) => c.section).join(" ")).not.toMatch(/S240-(15|20)/);
    expect(sheet.citations.find((c) => c.section === "Steel strength checks unavailable")?.note).toMatch(/S240.*2026/);
    expect(deckOf(unsupported, "SF").digest).not.toBe(deckOf(current, "SF").digest);
    expect(deckOf(unsupported, "SF").digest).not.toBe(deckOf(recorded(m, "s240", { edition: "2025" }), "SF").digest);
  });
  it("says a caution once", () => {
    const c = { key: "a", label: "Axial compression", status: "ok" as const, demand: 1, capacity: 2, unit: "lbf" as const, ratio: 0.5, clause: "E2", how: "", caution: "Compare it." };
    expect(cautions([c, { ...c, key: "b" }])).toHaveLength(1);
  });
});

describe("a wall checked by itself", () => {
  const chord = { designation: "600S162-68", count: 2, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: S };
  const strap = (o: object = {}) => checkCfsStrapWall(cfsStrapWallSchema.parse({
    basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: S, loadSource: S, strap: { widthIn: 4, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1, ry: 1.5, rt: 1.2, source: S },
    chord, ...o,
  }));
  const board = panel("seismic").sheathing;
  const sheet = (o: object = {}, sheathing: object = {}) => checkCfsShearWall(cfsShearWallSchema.parse({
    basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: S, loadSource: S, sheathing: { ...board, table: { ...board.table, maxAspect: 4 }, ...sheathing },
    framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 24 }, chord: { designation: "600S162-54", count: 2, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: S }, ...o,
  }));
  const why = (r: object) => ("refused" in r ? r.refused : "not refused");
  const finish = { kind: "stated", meanPlf: 220, source: "Synthetic test report" };
  const none = { kind: "none", source: "Synthetic: bare wall" };

  it("is under 2015 unless told, says so, and is the same number told or not", () => {
    for (const check of [strap, sheet]) {
      const r = check();
      expect(r).toMatchObject({ edition: "2015" });
      expect(check({ edition: "2015" })).toEqual(r);
    }
  });
  it("won't assume a finish: S400-20 has to be told its strength, or that there is none", () => {
    for (const check of [strap, sheet]) {
      expect(why(check({ edition: "2020" }))).toMatch(/State the finish's mean shear strength/);
    }
    expect(why(sheet({ edition: "2020", finish: none }))).toBe("not refused");
    expect(() => strap({ finish: { kind: "stated", meanPlf: 220 } })).toThrow();
    expect(() => strap({ finish: { kind: "stated", meanPlf: 0, source: S } })).toThrow();
  });
  it("refuses a finish where the edition or the basis doesn't count one, not ignores it", () => {
    expect(why(strap({ finish }))).toMatch(/don't count the wall's finish/);
    expect(why(sheet({ finish: none }))).toMatch(/don't count the wall's finish/);
    expect(why(strap({ edition: "2020", basis: "other", finish }))).toMatch(/isn't seismic/);
    expect(why(strap({ edition: "2020", basis: "other" }))).toBe("not refused");
  });
  it("won't stack a story on one worked out under another edition", () => {
    const above = { overturningLb: 900, source: S };
    expect(strap({ above: { ...above, edition: "2015" } })).toEqual(strap({ above }));
    expect(why(strap({ above: { ...above, edition: "2020" } }))).toMatch(/2020 edition and this one under 2015/);
    expect(why(strap({ edition: "2020", finish, above }))).toMatch(/above\.edition/);
    expect(why(strap({ edition: "2020", finish, above: { ...above, edition: "2020" }, chord: { ...chord, end: { kind: "connector", source: S } } }))).toBe("not refused");
  });
});
