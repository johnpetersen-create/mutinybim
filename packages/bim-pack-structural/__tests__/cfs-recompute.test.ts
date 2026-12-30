/**
 * @jest-environment node
 *
 * When a model is edited, steel framing keeps the design it already worked out only while nothing it depends on
 * changed. Every element is changed and deleted in turn, and what a kept read says is compared with a read that has
 * nothing kept.
 */
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { building, structural, units } from "@permitzip/bim-script";
import { cfsDeckDrawing } from "../src/cfs/cfs-deck-from-model";
import { cfsDeckOf, cfsWallOf } from "../src";
import { crossGable, DESIGN, edit, empty, EAVE_WALL, floor, FT, ft, inch, overbuilt, PLUMB, roof, ROOF_DESIGN, shed, SKYLIGHT, withCodes } from "./fixtures/steel-deck";

type Elements = Record<string, BimElement>;
const GIRDER = { id: "G1", x: 8 * FT, y: 6 * FT, size: "1000S250-97", plies: 2 as const, postsMm: [0, 6 * FT, 12 * FT], post: "600S162-54", postPlies: 2 as const, postBaseMm: 0 };
const steelWall = async (): Promise<ModelState> => withCodes(await edit(empty(), (ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
  const wall = building.wall(ctx, { id: "W", level: "L1", from: { x: ft(0), y: ft(0) }, to: { x: ft(16), y: ft(0) }, thickness: inch(6.125), height: ft(9) });
  building.wall(ctx, { id: "X", level: "L1", from: { x: ft(16), y: ft(0) }, to: { x: ft(16), y: ft(10) }, thickness: inch(6), height: ft(9) });
  building.wallOpening(ctx, { id: "O", wall, along: ft(8), sill: inch(0), width: inch(36), height: inch(80), mark: "D1" });
  structural.steelWall(ctx, {
    wallId: wall, id: "SW", layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", header: "800S162-54", jacks: 1, kings: 1 },
    design: { method: "ASD", combination: "synthetic", loadSource: "Synthetic test loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic test steel", studAxialLb: 500, transversePsf: 15, servicePsf: 10, spanOver: 240, headerPlf: { "*": 300 } },
  } as Parameters<typeof structural.steelWall>[1]);
}));

/** A floor whose framing was saved as parts of the model. */
const savedFloor = async (): Promise<ModelState> => edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
/** A roof on a supplier's trusses. */
const trussRoof = async (): Promise<ModelState> => edit(await roof({ skipFrame: true }), (ctx) => {
  const lbf = (n: number) => units.of("force", n, "lbf");
  const psf = (n: number) => units.of("area_load", n, "psf");
  const bearing = (from: number) => ({ from: inch(from), width: inch(5.5), down: lbf(1100), uplift: lbf(300) });
  const t = building.steelTruss(ctx, {
    mark: "T1", id: "T1", configuration: "fink", span: ft(24), pitch: 6, heel: inch(PLUMB), overhang: inch(12), spacing: inch(24),
    sections: { topChord: "350S162-54", bottomChord: "350S162-54", webs: "350S137-43" }, bearings: [bearing(0), bearing(282.5)],
    designLoads: { topSnow: psf(25), topDead: psf(12), bottomDead: psf(5) }, supplier: { name: "Synthetic Truss Co.", job: "EX-1", drawing: "T1 rev 0" }, source: "Synthetic drawing T1",
  });
  const parts = building.placeWoodTrusses(ctx, { truss: t.type, id: "TR", level: "L1", at: { x: inch(1), y: ft(0) }, rotationDeg: 90, side: "right", height: inch(EAVE_WALL), count: 15 });
  structural.steelRoof(ctx, { roof: "RF", id: "SR", trusses: { parts, supports: ["wS-1", "wN-1"], loads: { topSnowPsf: 25, topDeadPsf: 10, bottomDeadPsf: 5, source: "Synthetic criteria" }, seat: { downLb: 1500, upliftLb: 400, source: "Synthetic clip" } } } as Parameters<typeof structural.steelRoof>[1]);
});
/** Their framing is parts of the model, drawn as those. */
const AS_PARTS: ReadonlySet<unknown> = new Set([savedFloor, trussRoof]);

const read = (els: Elements, set: BimElement) => cfsDeckOf(els, set) ?? cfsWallOf(els, set);
/** What a program that has just started would say: the set is another object, so nothing is kept for it. */
const fresh = (els: Elements, id: string) => { const own = { ...els[id]! } as BimElement; return read({ ...els, [id]: own }, own); };
const plain = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as unknown;
/** The element with every length and place in it changed a little, as a move or a resize would. */
const changed = (v: unknown, by: number): unknown => (typeof v === "number" ? v + by : Array.isArray(v) ? v.map((x) => changed(x, by)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "version" || k === "authoredRev" || k === "values" ? x : changed(x, by)])) : v);

describe.each([
  ["a floor with an opening and a girder", () => floor({ layout: { girders: [GIRDER] } }), "SF"],
  ["a gable roof on a ridge", () => roof(), "SR"],
  ["a hip roof", () => roof({ form: "hip" }), "SR"],
  ["a shed roof with a skylight", () => shed({ holes: [SKYLIGHT] }), "SR"],
  ["a wall with a door and a wall across its end", steelWall, "SW"],
  ["a roof that joins another at a valley", () => crossGable(), "SR"],
  ["a roof built over another", () => overbuilt(), "SR"],
  ["a floor by the Direct Strength Method", () => floor({ spec: { design: { ...DESIGN, directStrength: {} } } }), "SF"],
  ["a roof by the Direct Strength Method", () => roof({ spec: { design: { ...ROOF_DESIGN, directStrength: {} } } }), "SR"],
  ["a floor saved as parts", savedFloor, "SF"],
  ["a roof on trusses", trussRoof, "SR"],
] as const)("%s", (_name, make, id) => {
  it("reads as it would from nothing after any element it could depend on changes, goes or comes back", async () => {
    const els = (await make()).elements as Elements;
    const set = els[id]!;
    if (id !== "SW") {
      const geometry = cfsDeckDrawing(els, set);
      if (AS_PARTS.has(make)) expect(geometry).toEqual([]);
      else {
        expect(geometry.length).toBeGreaterThan(0);
        expect(geometry).toEqual(cfsDeckOf(els, set)?.members);
      }
      expect(cfsDeckDrawing({ [id]: set }, set)).toEqual([]);
      expect(cfsDeckDrawing(els, set)).toEqual(geometry);
    }
    const before = read(els, set);
    expect(before).not.toBeNull();
    for (const key of Object.keys(els).filter((k) => k !== id)) {
      const variants: Elements[] = [{ ...els, [key]: changed(els[key], 137) as BimElement }, Object.fromEntries(Object.entries(els).filter(([k]) => k !== key))];
      for (const after of variants) {
        expect(plain(read(after, set))).toEqual(plain(fresh(after, id)));
        expect(plain(read(els, set))).toEqual(plain(before));
      }
    }
  });

  it("does not design again for an edit that has nothing to do with it", async () => {
    const els = (await make()).elements as Elements;
    const set = els[id]!;
    const rows = (r: ReturnType<typeof read>) => (r && "design" in r ? r.design : (r as { rows: unknown }).rows);
    const before = rows(read(els, set));
    const level = Object.values(els).find((e) => e.kind === "level")!;
    const wall = Object.values(els).find((e) => e.kind === "wall")!;
    const elsewhere = { ...wall, id: "elsewhere", start: { x: 1e6, y: 1e6 }, end: { x: 1.01e6, y: 1e6 } } as BimElement;
    const after = rows(read({ ...els, elsewhere, [level.id]: { ...level, version: 9 } as BimElement }, set));
    // Trusses are compared with their shop drawings and not designed: they are read again when their level's record is another.
    if (make === trussRoof) expect(after).toEqual(before);
    else expect(after).toBe(before);
    expect(rows(read({ ...els, elsewhere }, set))).toEqual(before);
  });
});

it("a guest's or a trial's settings never take the place of the design that is kept", async () => {
  const els = (await steelWall()).elements as Elements;
  const set = els["SW"]!;
  const before = plain(read(els, set));
  const { cfsWallTrial, readCfsWallSettings } = await import("../src");
  const { settings } = readCfsWallSettings(set);
  cfsWallTrial(els, set, { wallId: settings.wallId, layout: { ...settings.layout!, spacingMm: 609.6 } } as never);
  expect(plain(read({ ...els }, set))).toEqual(before);
});

it("keeps a dropped girder floor's acceptance consistent with a fresh read in the requested units", async () => {
  const floorModel = await floor({ holes: [], layout: { girders: [GIRDER] } });
  const model = await edit(floorModel, (ctx) => structural.acceptSteelFloor(ctx, "SF", { despite: "Synthetic items checked separately" }));
  const own = () => ({ ...model.elements, SF: { ...model.elements["SF"]! } as BimElement });
  const results = [];
  for (const [from, to] of [["imperial", "metric"], ["metric", "imperial"]] as const) {
    const warm = own();
    const cold = own();
    const first = cfsDeckOf(warm, warm.SF, from)!;
    expect(first.members.filter((m) => m.role === "girder")).toHaveLength(4);
    const second = cfsDeckOf(warm, warm.SF, to)!;
    expect(second.members).toBe(first.members);
    const expected = cfsDeckOf(cold, cold.SF, to)!;
    expect(second.rows).toEqual(expected.rows);
    results.push({ units: to, signature: second.signature, digest: second.digest, choice: second.choice,
      freshSignature: expected.signature, freshDigest: expected.digest, freshChoice: expected.choice });
  }
  for (const r of results) expect({ signature: r.signature, digest: r.digest, choice: r.choice }).toEqual({
    signature: r.freshSignature, digest: r.freshDigest, choice: r.freshChoice,
  });
});
