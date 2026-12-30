// SPDX-License-Identifier: Apache-2.0
/**
 * checks.servicesIn: what runs inside a wall, an opening or a box. The Showcase's G-950 table is recorded
 * from this read; when the Showcase changes, rerun with
 * RECORD_HIDDEN_SERVICES=1 npx jest packages/bim-script/__tests__/services-in.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, showcaseInUnits, HIDDEN_SERVICES_REGION, HIDDEN_SERVICES_SHEET, HIDDEN_SERVICES_WALL, RECORDED_HIDDEN_SERVICES, RECORDED_HIDDEN_SERVICES_NOT_CHECKED, type HiddenServiceRow } from "@permitzip/bim-first-party/seed";
import { asElementId, DEFAULT_SETTINGS, executeCommand, planReferenceViews, sheetProof, buildSheetSceneFor, sceneToSvg, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, equipment, routes, runScript, sliceModel, units, type ScriptContext, type ServiceInZone } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-hidden-services.recorded.ts");

const empty = (): ModelState => ({ modelId: "services-in", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, read: (ctx: ScriptContext) => void, reads: object = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { read(ctx); ctx.report("done", true); ctx.label("Read services in a zone"); } });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:services-in" });
}

/** An 8 in. wall along x with a cold water pipe through it, a duct parallel to it 3 in. off its north face, and a switch on a panel circuit in it. */
function sample(ctx: ScriptContext) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
  const pipe = routes.along(ctx, {
    level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null,
    system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
    points: [{ x: ft(5), y: ft(-3) }, { x: ft(5), y: ft(3) }],
  }).segment(1);
  // A 6 in. duct whose side is 3 in. off the wall's north face (4 in. from the centreline plus 3 in. plus its 3 in. radius).
  const duct = routes.along(ctx, {
    level, domain: "duct", size: routes.round(inch(6)), height: ft(4), insulation: null,
    system: { id: "sa", kind: "supply_air", name: "Supply air" },
    points: [{ x: ft(8), y: inch(10) }, { x: ft(14), y: inch(10) }],
  }).segment(1);
  const panel = equipment.place(ctx, { id: "lp-1", level, type: "builtin:panelboard-225@1", mark: "LP-1", at: { x: ft(30), y: ft(10) } });
  const sw = equipment.place(ctx, { id: "sw-1", level, type: "builtin:switch-dimmer@1", mark: "SD-1", at: { x: ft(16), y: ft(0) }, height: ft(4) });
  ctx.edit({ type: "create_service_link", linkId: "ckt-3", sourceId: panel.id, positions: [3], electrical: { ratingA: 20 }, description: "Lighting", members: [{ elementId: sw.id }] });
  return { wall, pipe, duct, switchId: sw.id };
}

const ids = (items: readonly ServiceInZone[]) => items.map((i) => i.id);
const mm = (m: { kind: string; value: number; unit?: string } | null) => (m ? Math.round(measureIn(m as never, "mm")) : null);

it("lists a pipe through the wall with its system, what it carries, its size and depth", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const found = checks.servicesIn(ctx, { wall: s.wall, region: { from: ft(3), to: ft(7), bottom: ft(2), top: ft(6) } });
    expect(ids(found.items)).toEqual([s.pipe]);
    expect(found.items[0]).toMatchObject({ element: "run_segment", kind: "pipe", system: "Domestic cold water", systemId: "dcw", carries: "Domestic cold water", circuits: [] });
    expect(found.items[0]!.size).toMatch(/1"/);
    expect(mm(found.items[0]!.depthFromFace)).toBe(0);
    expect(mm(found.items[0]!.gap)).toBe(0);
    expect(found.zone).toMatchObject({ kind: "wall", wallId: s.wall, face: "left" });
    expect(found.note).toMatch(/never says one is off/);
  });
});

it.each(["sanitary", "domestic_cold_water"] as const)("includes a hosted %s tee even when its port sits at its center", async (kind) => {
  await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const system = { id: "riser", kind, name: "Riser" };
    const at = (x: number) => ({ x: ft(x), y: ft(0) });
    const spec = { level, system, domain: "pipe", insulation: null } as const;
    const material = kind === "sanitary" ? "pvc" : "copper";
    const trunk = routes.along(ctx, { ...spec, size: routes.pipe(inch(2), material), height: ft(0),
      points: [at(0), { ...at(0), height: ft(8) }] }).segment(1);
    routes.branch(ctx, { ...spec, trunk, size: routes.pipe(inch(1.5), material), height: ft(4), points: [at(0), at(4)] });
    const tee = ctx.model.ofKind("run_fitting").find(f => f.host?.segmentId === trunk);
    if (!tee) throw new Error("The tee was not made");
    expect(tee.ports[0]?.position).toEqual(tee.position);
    const cut = (x: number) => checks.servicesIn(ctx, { margin: inch(0), box: {
      min: { x: inch(x - 2), y: inch(-2), z: inch(42) }, max: { x: inch(x + 2), y: inch(2), z: inch(54) },
    } });
    expect(ids(cut(0).items)).toContain(tee.id);
    expect(ids(cut(-10).items)).not.toContain(tee.id);
    if (kind === "sanitary") {
      // The rear of the 2 in. PVC hub (2.66 in. OD) projects past the 2.375 in. pipe.
      const hub = checks.servicesIn(ctx, { margin: inch(0), box: {
        min: { x: inch(-1.5), y: inch(-1), z: inch(43) }, max: { x: inch(-1.22), y: inch(1), z: inch(53) },
      } });
      expect(ids(hub.items)).toEqual([tee.id]);
    }
  });
});

it.each([
  ["legacy, bare", false, false],
  ["legacy, wrapped", true, false],
  ["shorter than the tee takeoff", true, true],
] as const)("accounts for the whole branch at a tee (%s)", async (_name, wrapped, short) => {
  const id = asElementId;
  const base = { version: 1, authoredRev: {}, domain: "pipe", levelId: id("L1"), systemId: id("cold") } as const;
  const position = { x: 0, y: 0, z: 0 };
  const size = { shape: "pipe", nominalMm: 38.1, material: "copper" } as const;
  const insulation = wrapped ? { kind: "wrap" as const, thicknessMm: 20 } : undefined;
  const elements: ModelState["elements"] = {
    cold: { id: id("cold"), kind: "mep_system", version: 1, authoredRev: {}, domain: "pipe", systemKind: "domestic_cold_water", name: "Cold" },
    main: { ...base, kind: "run_segment", id: id("main"), size: { ...size, nominalMm: 50.8 }, start: { ...position, y: -500 }, end: { ...position, y: 500 },
      flow: 0, links: {}, branches: [id("tee")] },
    tee: { ...base, kind: "run_fitting", id: id("tee"), label: "Tee", fittingType: "tee", position, insulation, family: short ? "pipe.water.tee" : undefined, host: { segmentId: id("main"), s: 500, side: -1 },
      ports: [{ id: "branch", position, direction: { x: 1, y: 0, z: 0 }, size, link: { elementId: id("leg"), port: "start" } }] },
    leg: { ...base, kind: "run_segment", id: id("leg"), start: position, end: { ...position, x: short ? 6 : 500 }, size, insulation,
      flow: 0, links: { start: { elementId: id("tee"), port: "branch" } }, branches: [] },
  };
  await run({ ...empty(), elements }, ctx => {
    const point = (n: number) => ({ x: units.mm(n), y: units.mm(n), z: units.mm(n) });
    const found = checks.servicesIn(ctx, { box: { min: point(-10), max: point(10) }, margin: inch(0) });
    // A familyless tee leaves the branch intact. A real fitting whose takeoff
    // exceeds the available straight must not make the run silently disappear.
    expect(ids(found.items).sort()).toEqual(short ? ["main", "tee"] : ["leg", "main"]);
    expect(found.notChecked.map(item => item.id)).toEqual(short ? ["leg"] : ["tee"]);
  });
});

it.each(["tee", "wye"] as const)("does not substitute a default body for a hosted %s with an unavailable family", async fittingType => {
  const id = asElementId;
  const drain = fittingType === "wye";
  const base = { version: 1, authoredRev: {}, domain: "pipe", levelId: id("L1"), systemId: id("system") } as const;
  const position = { x: 0, y: 0, z: 0 };
  const size = { shape: "pipe", nominalMm: 38.1, material: drain ? "pvc" : "copper" } as const;
  const direction = drain ? { x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0 } : { x: 1, y: 0, z: 0 };
  async function read(family: string | undefined) {
    const elements: ModelState["elements"] = {
      system: { id: id("system"), kind: "mep_system", version: 1, authoredRev: {}, domain: "pipe", systemKind: drain ? "sanitary" : "domestic_cold_water", name: "Test" },
      main: { ...base, kind: "run_segment", id: id("main"), size: { ...size, nominalMm: 50.8 }, start: { ...position, y: -500 }, end: { ...position, y: 500 },
        flow: 0, links: {}, branches: [id("hub")] },
      hub: { ...base, kind: "run_fitting", id: id("hub"), label: "Hub", fittingType, position, family, host: { segmentId: id("main"), s: 500, side: -1 },
        ports: [{ id: "branch", position, direction, size }] },
    };
    const hits: boolean[] = [], warnings: string[] = [];
    await run({ ...empty(), elements }, ctx => {
      for (const center of [0, 200]) {
        const point = (n: number) => ({ x: units.mm(center + n), y: units.mm(n), z: units.mm(n) });
        const result = checks.servicesIn(ctx, { margin: inch(0), box: { min: point(-10), max: point(10) } });
        hits.push(result.items.some(item => item.id === "hub"));
        warnings.push(...result.notChecked.filter(item => item.id === "hub").map(item => item.reason));
      }
    });
    return { hits, warnings };
  }
  expect(await read(drain ? "dwv.wye" : "pipe.water.tee")).toEqual({ hits: [true, false], warnings: [] });
  const legacy = await read(undefined);
  expect(legacy.hits).toEqual([false, false]);
  expect(legacy.warnings).toHaveLength(2);
  const missing = await read("missing.branch");
  expect(missing.warnings).toEqual([expect.stringMatching(/family is unavailable/), expect.stringMatching(/family is unavailable/)]);
  expect(missing.hits).toEqual([false, false]);
});

it.each([true, false])("reports a centered tee without a usable host as unchecked (host reference: %s)", async referenced => {
  const position = { x: 0, y: 0, z: 0 };
  const tee = {
    kind: "run_fitting", id: asElementId("tee"), version: 1, authoredRev: {}, levelId: asElementId("L1"),
    label: "Sanitary tee", family: "dwv.sanitary_tee", fittingType: "wye", domain: "pipe", systemId: asElementId("drain"),
    position, host: referenced ? { segmentId: asElementId("missing"), s: 100, side: 1 as const } : undefined,
    ports: [{ id: "branch", position, direction: { x: 1, y: 0, z: 0 }, size: { shape: "pipe", nominalMm: 38.1, material: "pvc" } }],
  } as const;
  await run({ ...empty(), elements: { tee } }, (ctx) => {
    const found = checks.servicesIn(ctx, { box: { min: { x: ft(-1), y: ft(-1), z: ft(-1) }, max: { x: ft(1), y: ft(1), z: ft(1) } } });
    expect(found.items).toEqual([]);
    expect(found.notChecked).toEqual([expect.objectContaining({ id: "tee", element: "run_fitting" })]);
  });
});

it("uses the model units for the service size", async () => {
  const base = empty();
  await run({ ...base, settings: { ...base.settings, unitSystem: "metric" } }, (ctx) => {
    const s = sample(ctx);
    const duct = checks.servicesIn(ctx, { wall: s.wall, margin: inch(4) }).items.find((i) => i.id === s.duct);
    expect(duct?.size).toBe("152Ø");
  });
});

it("leaves out a duct just past the margin and lists it once the margin reaches it", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const region = { from: ft(9), to: ft(13), bottom: ft(2), top: ft(6) };
    expect(ids(checks.servicesIn(ctx, { wall: s.wall, region }).items)).toEqual([]);
    expect(ids(checks.servicesIn(ctx, { wall: s.wall, region, margin: inch(2.9) }).items)).toEqual([]);
    const near = checks.servicesIn(ctx, { wall: s.wall, region, margin: inch(3.1) });
    expect(ids(near.items)).toEqual([s.duct]);
    expect(mm(near.items[0]!.gap)).toBe(76);
    expect(near.items[0]).toMatchObject({ kind: "duct", carries: "Supply air" });
    // Looking behind the far face from the south finds it too, past the wall's whole thickness.
    const behind = checks.servicesIn(ctx, { wall: s.wall, face: "right", region, behind: inch(4), margin: inch(0) });
    expect(ids(behind.items)).toEqual([s.duct]);
    expect(mm(behind.items[0]!.depthFromFace)).toBe(279);
  });
});

it("says which panel circuit an electrical item is on, never whether it is off", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const found = checks.servicesIn(ctx, { wall: s.wall, region: { from: ft(15), to: ft(17), bottom: ft(3), top: ft(5) } });
    expect(ids(found.items)).toEqual([s.switchId]);
    expect(found.items[0]).toMatchObject({ element: "part", kind: "electrical_device", circuits: [{ linkId: "ckt-3", panel: "LP-1", panelId: "lp-1", positions: [3], circuit: "LP-1-3" }] });
    expect(JSON.stringify(found.items)).not.toMatch(/de-?energi[sz]ed|is off\b/i);
  });
});

it("reports an unclassified part at the cut when its type was lost", async () => {
  const model = empty();
  const part = { kind: "part", id: asElementId("sw"), version: 1, authoredRev: {}, levelId: asElementId("L1"), typeId: asElementId("missing"), position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "SW", values: {} } as const;
  await run({ ...model, elements: { sw: part } }, (ctx) => {
    const found = checks.servicesIn(ctx, { box: { min: { x: ft(-1), y: ft(-1), z: ft(-1) }, max: { x: ft(1), y: ft(1), z: ft(1) } } });
    expect(found.notChecked).toEqual([{ id: "sw", element: "part", reason: expect.stringContaining("part type is missing") }]);
  });
});

it("returns nothing for a box with nothing inside", async () => {
  await run(empty(), (ctx) => {
    sample(ctx);
    const found = checks.servicesIn(ctx, { box: { min: { x: ft(40), y: ft(40), z: ft(0) }, max: { x: ft(44), y: ft(44), z: ft(8) } } });
    expect(found.items).toEqual([]);
    expect(found.zone).toMatchObject({ kind: "box", wallId: null, face: null });
  });
});

it("lists what a wall opening planned in the same script would cut", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const sleeve = building.wallOpening(ctx, { wall: s.wall, along: ft(5), sill: ft(3.5), width: inch(12), height: inch(12), mark: "NEW-1" });
    const hit = checks.servicesIn(ctx, { opening: sleeve, margin: inch(0) });
    expect(hit.zone).toMatchObject({ kind: "opening", wallId: s.wall, openingId: sleeve });
    expect(ids(hit.items)).toEqual([s.pipe]);
    const clear = building.wallOpening(ctx, { wall: s.wall, along: ft(11), sill: ft(7), width: inch(12), height: inch(12), mark: "NEW-2" });
    expect(checks.servicesIn(ctx, { opening: clear, margin: inch(0) }).items).toEqual([]);
  });
});

it("refuses a partial read, so a pipe left out of the slice never reads as nothing there", async () => {
  // Leave a real record out of the slice. An empty model would still be complete.
  const seeded = executeCommand(empty(), { type: "create_space", spaces: [{ spaceId: "room", name: "Room", number: "1" }] });
  if (!seeded.ok) throw new Error(seeded.error.message);
  await expect(run(seeded.model, (ctx) => {
    checks.servicesIn(ctx, { box: { min: { x: ft(0), y: ft(0), z: ft(0) }, max: { x: ft(1), y: ft(1), z: ft(1) } } });
  }, { levels: true, kinds: ["wall"] })).rejects.toThrow(/reads: \{ all: true \}/);
});

it("catches misspelt bounds and distances before requesting a full model", async () => {
  await run(empty(), (ctx) => {
    const min = { x: ft(0), y: ft(0), z: ft(0), height: ft(1) };
    const box = { min, max: { x: ft(1), y: ft(1), z: ft(1) } };
    expect(() => checks.servicesIn(ctx, { box })).toThrow(/box.min option "height"/);
    const wall = { wall: "W", margn: ft(1) };
    expect(() => checks.servicesIn(ctx, wall)).toThrow(/margn.*did you mean "margin"/);
  }, { levels: true, kinds: ["wall"] });
});

it("refuses a zone it can't read, in words", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    expect(() => checks.servicesIn(ctx, { wall: "nope" })).toThrow(/no wall nope/);
    expect(() => checks.servicesIn(ctx, { wall: s.wall, box: { min: { x: ft(0), y: ft(0), z: ft(0) }, max: { x: ft(1), y: ft(1), z: ft(1) } } } as never)).toThrow(/exactly one/);
    expect(() => checks.servicesIn(ctx, { wall: s.wall, region: { from: ft(5), to: ft(4), bottom: ft(1), top: ft(2) } })).toThrow(/past region.from/);
    expect(() => checks.servicesIn(ctx, { opening: s.pipe })).toThrow(/not in a wall/);
  });
});

it("looks over a sloped wall's whole height, not its height at the middle of the span", async () => {
  // A 4 m wall whose top rises from 1 m to 3 m. At 3.5 m along it is 2.75 m high.
  const built = withUpgradePolicy(() => true, () => [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", kind: "wall", elementId: "ramp", levelId: "L1", size: { heightMm: 3000, thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } },
  ].reduce((m: ModelState, c) => {
    const r = executeCommand(m, c as never);
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, empty()));
  const ramp = built.elements.ramp as Extract<ModelState["elements"][string], { kind: "wall" }>;
  const model = { ...built, elements: { ...built.elements, ramp: { ...ramp, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 1000 }, { atMm: 4000, baseMm: 0, topMm: 3000 }] } } };
  await run(model, (ctx) => {
    const pipe = routes.along(ctx, {
      level: "L1", domain: "pipe", size: routes.pipe(inch(1), "copper"), height: units.mm(2500), insulation: null,
      system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
      points: [{ x: units.mm(3500), y: units.mm(-1000) }, { x: units.mm(3500), y: units.mm(1000) }],
    }).segment(1);
    const found = checks.servicesIn(ctx, { wall: "ramp" });
    expect(ids(found.items)).toEqual([pipe]);
    expect(mm(found.zone.max.z)).toBe(3000);
  });
});

it("tests a round bore by its circle, not the square round it", async () => {
  await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(4000), y: units.mm(0) }, thickness: inch(8), height: units.mm(3000) });
    // A 300 mm bore centred 2000 mm along and 1500 mm up.
    const bore = building.wallOpening(ctx, { wall, along: units.mm(2000), sill: units.mm(1350), diameter: units.mm(300), mark: "C-1" });
    // A 20 mm run through the wall near the bore's corner: inside its bounding square, about 17 mm clear of the circle.
    const run20 = (along: number, up: number, id: string) => routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.mm(20), "copper"), height: units.mm(up), insulation: null,
      system: { id, kind: "domestic_cold_water", name: "Domestic cold water" },
      points: [{ x: units.mm(along), y: units.mm(-1000) }, { x: units.mm(along), y: units.mm(1000) }],
    }).segment(1);
    const corner = run20(2000 + 125, 1500 + 125, "corner");
    const through = run20(2000 + 50, 1500, "through");
    const hit = checks.servicesIn(ctx, { opening: bore, margin: units.mm(0) });
    expect(ids(hit.items)).toEqual([through]);
    expect(ids(hit.items)).not.toContain(corner);
    // With a margin past the clearance, the corner run is listed with its gap.
    const near = checks.servicesIn(ctx, { opening: bore, margin: units.mm(30) });
    expect(ids(near.items).sort()).toEqual([corner, through].sort());
    expect(mm(near.items.find((i) => i.id === corner)!.gap)).toBeGreaterThan(5);
  });
});

it("measures a diagonal run's depth inside the region, not where it meets the face elsewhere", async () => {
  await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
    // Crosses the wall at 22.5° to it: in through the left (north) face near 1962 mm along, out through the right near 2453 mm.
    const pipe = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null,
      system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
      points: [{ x: units.mm(0), y: units.mm(914.4) }, { x: units.mm(2 * 914.4 / Math.tan(Math.PI / 8)), y: units.mm(-914.4) }],
    }).segment(1);
    // A small region at the far side: the run there is most of the way through the wall.
    const found = checks.servicesIn(ctx, { wall, region: { from: units.mm(2350), to: units.mm(2450), bottom: ft(3), top: ft(5) }, margin: units.mm(0) });
    expect(ids(found.items)).toEqual([pipe]);
    expect(mm(found.items[0]!.depthFromFace)).toBeGreaterThan(100);
    // Over the whole wall the run reaches the face, so it reads 0 there.
    expect(mm(checks.servicesIn(ctx, { wall, margin: units.mm(0) }).items.find((i) => i.id === pipe)!.depthFromFace)).toBe(0);
  });
});

/** The G-950 table's rows, as the Showcase prints them. */
function sheetRows(items: readonly ServiceInZone[]): HiddenServiceRow[] {
  return items.map((i) => ({
    id: i.id, kind: i.kind.replaceAll("_", " "), what: i.carries ?? i.name, size: i.size ?? "",
    depthMm: i.depthFromFace ? measureIn(i.depthFromFace, "mm") : null,
    circuit: i.circuits.map((c) => c.circuit).join(", "),
  }));
}

it("matches the Showcase G-950 table: the read on the finished Showcase", async () => {
  const model = createShowcaseDemoModel("services-in-showcase");
  for (const id of ["view-plumb-dwv-l1", "view-mech-l1-cooling"]) {
    const plan = model.elements[id];
    if (plan?.kind !== "view") throw new Error("Expected plan " + id);
    expect(planReferenceViews(model, plan).map((v) => v.id)).not.toContain("view-g950-wet-wall");
  }
  let rows: HiddenServiceRow[] = [];
  let notChecked: { id: string; reason: string }[] = [];
  await run(model, (ctx) => {
    const r = HIDDEN_SERVICES_REGION;
    const found = checks.servicesIn(ctx, { wall: HIDDEN_SERVICES_WALL, face: "left", region: { from: ft(r.from), to: ft(r.to), bottom: ft(r.bottom), top: ft(r.top) } });
    rows = sheetRows(found.items);
    notChecked = found.notChecked.map((n) => ({ id: n.id, reason: n.reason }));
  });
  if (process.env.RECORD_HIDDEN_SERVICES === "1") {
    const recorded = readFileSync(RECORDING, "utf8");
    const floor = recorded.indexOf("export const RECORDED_FLOOR_CEILING_SERVICES");
    if (floor < 0) throw new Error("Missing G-954 recording");
    writeFileSync(RECORDING, [
      "// SPDX-License-Identifier: Apache-2.0",
      "// Recorded from checks.servicesIn on the Showcase by packages/bim-script/__tests__/services-in.test.ts. Don't edit it by hand.",
      'import type { FloorCeilingServiceRow, HiddenServiceRow } from "./showcase-hidden-services";',
      "",
      `export const RECORDED_HIDDEN_SERVICES: readonly HiddenServiceRow[] = ${JSON.stringify(rows, null, 2)};`,
      "",
      "/** Services near the cut whose bodies couldn't be read, so the read couldn't say whether the cut meets them. */",
      `export const RECORDED_HIDDEN_SERVICES_NOT_CHECKED: readonly { readonly id: string; readonly reason: string }[] = ${JSON.stringify(notChecked, null, 2)};`,
      "",
      recorded.slice(floor),
    ].join("\n"));
  }
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.some((row) => row.circuit)).toBe(true);
  expect(RECORDED_HIDDEN_SERVICES).toEqual(rows);
  expect(RECORDED_HIDDEN_SERVICES_NOT_CHECKED).toEqual(notChecked);
  const metric = showcaseInUnits(model, "metric");
  const options = { projectName: "Showcase" };
  const page = sceneToSvg(buildSheetSceneFor(metric, HIDDEN_SERVICES_SHEET, options)).replace(/\u00a0/g, " ");
  expect(page).toContain("914 mm");
  expect(page).toContain("71 mm");
  expect(page).toContain("DN40");
  expect(page).toContain("DN50");
  expect(page).toContain("LP-1-1");
  expect(sheetProof(metric, HIDDEN_SERVICES_SHEET, options).counts).toMatchObject({ unit_leak: 0, collision: 0, note_overhang: 0 });
}, 180_000);
