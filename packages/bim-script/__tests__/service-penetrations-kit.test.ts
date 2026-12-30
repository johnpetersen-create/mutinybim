// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import example from "../examples/service-penetrations";
import { building, checks, defineScript, equipment, parts, routes, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput } from "../src";
import { searchReference } from "../src/reference";

beforeAll(() => installFirstPartyAddOns());

async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(twoLevels("service-penetrations-kit").head, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:service-penetrations-kit" }));
}

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const CW = { id: "kit-sp-cw", kind: "domestic_cold_water", name: "Cold water" } as const;
const SA = { id: "kit-sp-sa", kind: "supply_air", name: "Supply air" } as const;

describe("building.penetration and building.penetrations (#847)", () => {
  it.each([
    ["service penetration", "building.penetration"],
    ["pipe through wall", "building.penetration"],
    ["cut opening for pipe through wall", "building.penetration"],
    ["penetration schedule", "building.penetrations"],
    ["riser through floor", "building.penetrations"],
    ["find risers crossing floor slabs", "building.penetrations"],
  ])("searchReference(%j) finds %s in top 6", (query, expected) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain(expected);
  });

  it("runs the service-penetrations example cleanly: clears wall and floor while keeping the door hard clash", async () => {
    const out = await run(example);
    const byLabel = new Map((out.report ?? []).map((r) => [r.label, r.value as Record<string, unknown>]));
    const before = byLabel.get("Before") as { byStatus: Record<string, number>; clashes: string[] };
    const after = byLabel.get("After") as { byStatus: Record<string, number>; clashes: string[] };

    expect(before.byStatus).toMatchObject({ uncoordinated: 2, through_filled: 1, open: 0 });
    expect(before.clashes).toEqual([
      "clash-hard/error: sp-door-s1",
      "clash-hard/error: sp-wall-s1",
      "penetration/info: sp-slab-s1",
    ]);

    expect(after.byStatus).toMatchObject({ open: 2, through_filled: 1, uncoordinated: 0 });
    expect(after.clashes).toEqual([
      "clash-hard/error: sp-door-s1",
      "penetration/info: sp-wall-s1",
    ]);
  });

  it("cuts openings for rectangular ducts, insulated pipes, skewed pipes, and roof crossings and clears clashes", async () => {
    const script = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Test SP L1", elevation: ft(0) });
        const l2 = building.level(ctx, { name: "Test SP L2", elevation: ft(12) });
        const wall = building.wall(ctx, { level: l1, from: at(0, 0), to: at(30, 0), thickness: inch(8), height: ft(12) });
        const roof = building.roof(ctx, { level: l2, form: "flat", baseOffset: ft(2), points: [at(0, 0), at(30, 0), at(30, 20), at(0, 20)], thickness: inch(8) });

        // Rectangular duct through wall
        const rectDuct = routes.along(ctx, {
          id: "sp-rect",
          level: l1,
          domain: "duct",
          size: routes.rect(inch(14), inch(10)),
          system: SA,
          height: ft(8),
          points: [at(6, -3), at(6, 3)],
        }).segment(1);
        // Insulated pipe crossing wall at 45 degrees skew
        const skewedPipe = routes.along(ctx, {
          id: "sp-skew",
          level: l1,
          domain: "pipe",
          size: routes.pipe(inch(2), "copper"),
          insulation: { kind: "wrap", thicknessMm: 25.4 },
          system: CW,
          height: ft(4),
          points: [at(13, -3), at(19, 3)],
        }).segment(1);
        // Riser through roof (roof sits at l2 + 2 ft .. l2 + 2'8", strictly above L2 = 4000 mm)
        const roofPipe = routes.along(ctx, {
          id: "sp-roof",
          level: l2,
          domain: "pipe",
          size: routes.pipe(inch(2), "copper"),
          system: CW,
          height: ft(1.5),
          points: [at(20, 10), { ...at(20, 10), height: ft(4) }],
        }).segment(1);

        const hardBefore = checks.clashes(ctx, { ids: [rectDuct, skewedPipe, roofPipe], involving: true, types: ["hard"] });
        expect(hardBefore).toHaveLength(3);

        const rectCut = building.penetration(ctx, { run: rectDuct, host: wall, clearance: inch(1), mark: "D-1" });
        const skewCut = building.penetration(ctx, { run: skewedPipe, host: wall, clearance: inch(0.5), shape: "rectangular", mark: "P-1" });
        const roofCut = building.penetration(ctx, { run: roofPipe, host: roof, clearance: inch(1) });

        const hardAfter = checks.clashes(ctx, { ids: [rectDuct, skewedPipe, roofPipe], involving: true, types: ["hard"] });
        const penAfter = checks.clashes(ctx, { ids: [rectDuct, skewedPipe, roofPipe], involving: true, types: ["penetrations"] });
        const schedule = building.penetrations(ctx, { hostIds: [wall, roof] });

        ctx.report("cuts", { rectCut, skewCut, roofCut });
        ctx.report("after", { hard: hardAfter.length, pen: penAfter.length, byStatus: schedule.byStatus });
      },
    });
    const out = await run(script);
    const after = out.report?.find((r) => r.label === "after")?.value as { hard: number; pen: number; byStatus: Record<string, number> };
    expect(after.hard).toBe(0);
    expect(after.pen).toBe(2);
    expect(after.byStatus).toMatchObject({ open: 3, uncoordinated: 0 });
  });

  it("reports sleeved, undersized, through_filled, and uncoordinated crossings in building.penetrations and supports filters", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Test SP L1", elevation: ft(0) });
        const l2 = building.level(ctx, { name: "Test SP L2", elevation: ft(12) });
        const wall = building.wall(ctx, { level: l1, from: at(0, 0), to: at(30, 0), thickness: inch(8), height: ft(12), label: "W-1" });
        building.door(ctx, { wall, along: ft(20), width: inch(36) });
        building.wallOpening(ctx, { wall, along: ft(10), diameter: inch(2), sill: ft(4), mark: "TINY" });
        const slab = building.floor(ctx, { level: l2, points: [at(0, 0), at(30, 0), at(30, 20), at(0, 20)], thickness: inch(8) });

        // Cast-in sleeve at x = 5 ft on wall
        const tube = parts.part("Wall sleeve", { type: "5 in x 10 in", category: "generic" });
        tube.cylinder({ axis: "y", diameter: inch(5), length: inch(10) }, { z: inch(0) });
        tube.cylinder({ axis: "y", diameter: inch(4.5), length: inch(11) }, { z: inch(0), cut: true });
        const sleeve = equipment.place(ctx, { level: l1, type: "test-wall-sleeve", definition: tube.build(), at: at(5, 0), height: ft(4), mark: "SL-CAST" }).id;
        equipment.castIn(ctx, sleeve, wall);

        // 1. Sleeved pipe (x = 5 ft)
        routes.along(ctx, { id: "p-sleeved", level: l1, domain: "pipe", size: routes.pipe(inch(2), "copper"), system: CW, height: ft(4), points: [at(5, -2), at(5, 2)] });
        // 2. Undersized opening pipe (4 in pipe through 2 in opening at x = 10 ft)
        routes.along(ctx, { id: "p-under", level: l1, domain: "pipe", size: routes.pipe(inch(4), "copper"), system: CW, height: ft(4), points: [at(10, -2), at(10, 2)] });
        // 3. Through door (x = 20 ft)
        routes.along(ctx, { id: "p-door", level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW, height: ft(3), points: [at(20, -2), at(20, 2)] });
        // 4. Uncoordinated slab riser
        routes.along(ctx, { id: "p-slab", level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW, height: ft(4), points: [at(25, 10), { ...at(25, 10), height: ft(16) }] });

        const all = building.penetrations(ctx, { hostIds: [wall, slab] });
        const uncoord = building.penetrations(ctx, { hostIds: [wall, slab], onlyUncoordinated: true });
        const slabsOnly = building.penetrations(ctx, { hostIds: [wall, slab], hostKinds: ["slab"] });
        ctx.report("all", all.byStatus);
        ctx.report("uncoord", uncoord.count);
        ctx.report("slabsOnly", slabsOnly.hosts.map((h) => h.kind));
      },
    });
    const out = await run(script);
    const report = new Map((out.report ?? []).map((r) => [r.label, r.value]));
    expect(report.get("all")).toEqual({ open: 0, sleeved: 1, undersized: 1, through_filled: 1, uncoordinated: 1 });
    expect(report.get("uncoord")).toBe(3);
    expect(report.get("slabsOnly")).toEqual(["slab"]);
  });

  it("refuses cleanly when the run misses the host, uses wall-only options on a slab, or overlaps a door", async () => {
    const miss = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
        const wall = building.wall(ctx, { level: l1, from: at(0, 0), to: at(10, 0), thickness: inch(8), height: ft(10) });
        const pipe = routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW, height: ft(3), points: [at(2, 5), at(8, 5)] }).segment(1);
        building.penetration(ctx, { run: pipe, host: wall });
      },
    });
    await expect(run(miss)).rejects.toThrow(/parallel|does not cross|does not reach/i);

    const doorOverlap = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
        const wall = building.wall(ctx, { level: l1, from: at(0, 0), to: at(20, 0), thickness: inch(8), height: ft(10) });
        building.door(ctx, { wall, along: ft(10), width: inch(36) });
        const pipe = routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW, height: ft(3), points: [at(10, -2), at(10, 2)] }).segment(1);
        building.penetration(ctx, { run: pipe, host: wall });
      },
    });
    await expect(run(doorOverlap)).rejects.toThrow(/overlap|door/i);

    const wallOnlyOnSlab = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Test SP L1", elevation: ft(0) });
        const l2 = building.level(ctx, { name: "Test SP L2", elevation: ft(12) });
        const slab = building.floor(ctx, { level: l2, points: [at(0, 0), at(10, 0), at(10, 10), at(0, 10)], thickness: inch(8) });
        const riser = routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW, height: ft(4), points: [at(5, 5), { ...at(5, 5), height: ft(16) }] }).segment(1);
        building.penetration(ctx, { run: riser, host: slab, mark: "NOPE" });
      },
    });
    await expect(run(wallOnlyOnSlab)).rejects.toThrow(/apply only to wall penetrations/i);
  });
});

describe("service opening coordination controls", () => {
  it("counts a new run through an existing wall and excludes demolished work", async () => {
    const output = await run(defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Phase test", elevation: ft(0) });
        const makeWall = (y: number) => building.wall(ctx, { level, from: at(0, y), to: at(20, y), thickness: inch(8), height: ft(10) });
        const retained = makeWall(0), removed = makeWall(4);
        ctx.edit({ type: "set_element_phases", ids: [retained], phaseCreated: "phase-existing" });
        ctx.edit({ type: "set_element_phases", ids: [removed], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
        const pipe = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW,
          height: ft(4), points: [at(8, -4), at(8, 8)] }).segment(1);
        const list = building.penetrations(ctx, { runIds: [pipe], hostIds: [retained, removed] });
        ctx.report("retained", list.hosts.map((host) => host.id === retained));
      },
    }));
    expect(output.report?.[0]?.value).toEqual([true]);
  });

  it("a rectangular duct that clips the jamb stays on the action list", async () => {
    const output = await run(defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Duct test", elevation: ft(0) });
        const wall = building.wall(ctx, { level, from: at(0, 0), to: at(20, 0), thickness: inch(8), height: ft(10) });
        building.wallOpening(ctx, { wall, along: ft(10), width: inch(12), height: inch(12), sill: inch(54) });
        const duct = routes.along(ctx, { level, domain: "duct", size: routes.rect(inch(10), inch(6)), system: SA,
          height: ft(5), points: [at(7, -3), at(13, 3)] }).segment(1);
        const hard = checks.clashes(ctx, { ids: [duct], involving: true, types: ["hard"] });
        const rows = building.penetrations(ctx, { runIds: [duct], hostIds: [wall], onlyUncoordinated: true });
        ctx.report("miss", { hard: hard.length, count: rows.count, short: rows.byStatus.undersized });
      },
    }));
    expect(output.report?.[0]?.value).toEqual({ hard: 1, count: 1, short: 1 });
  });

  it("sizes a shallow slab crossing from both faces and the full projected OD", async () => {
    const output = await run(defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Duct datum", elevation: ft(0) });
        const deck = building.level(ctx, { name: "Deck", elevation: ft(12) });
        const slab = building.floor(ctx, { level: deck, points: [at(0, 0), at(30, 0), at(30, 20), at(0, 20)], thickness: units.mm(200) });
        const duct = routes.along(ctx, { level, domain: "duct", size: routes.round(units.mm(150)), system: SA,
          height: units.mm(3000), riseStyle: "vertices", points: [
            { x: units.mm(1500), y: units.mm(3000), height: units.mm(3000) }, { x: units.mm(1500 + 1200 / Math.tan(Math.PI / 12)), y: units.mm(3000), height: units.mm(4200) },
          ] }).segment(1);
        const opening = building.penetration(ctx, { run: duct, host: slab, shape: "rectangular", clearance: units.mm(25) });
        const list = building.penetrations(ctx, { hostIds: [slab], runIds: [duct] });
        ctx.report("width", opening.widthMm);
        ctx.report("open", list.byStatus.open);
      },
    }));
    // At 15 degrees, the plan width covers the entire axis drift and the projected diameter.
    const expected = 200 / Math.tan(Math.PI / 12) + 150 / Math.sin(Math.PI / 12) + 50;
    expect(output.report?.[0]?.value).toBeCloseTo(Math.ceil(expected * 10) / 10, 4);
    expect(output.report?.[1]?.value).toBe(1);
  });

  it("refuses to cut a trench for a horizontal run buried in the deck", async () => {
    await expect(run(defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Lower", elevation: ft(0) });
        const deck = building.level(ctx, { name: "Upper", elevation: ft(12) });
        const host = building.floor(ctx, { level: deck, points: [at(0, 0), at(30, 0), at(30, 20), at(0, 20)], thickness: inch(8) });
        const pipe = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: CW,
          height: inch(140), points: [at(8, 10), at(16, 10)] }).segment(1);
        building.penetration(ctx, { run: pipe, host, shape: "rectangular" });
      },
    }))).rejects.toThrow(/both faces/);
  });
});
