/**
 * @jest-environment node
 *
 * Steel floors and roofs on trusses a supplier designed: placed parts checked for fit, for the loads their drawings state
 * and for what fastens them. Every load, reaction and name is synthetic.
 */
import { playCopy, unitSystemOf } from "@permitzip/bim-kernel";
import { building, structural, units, type ScriptContext, type SteelRoofSpec, type SteelTrussSpec } from "@permitzip/bim-script";
import { readWoodTruss, roofFramingOf, trussContactsOf } from "../src";
import { planCfsDeckSave } from "../src/cfs/cfs-deck-save";
import { cfsDeckSheet } from "../src/cfs/cfs-deck-views";
import { edit, EAVE_WALL, errorsOf, failure, floor, ft, HOLE, inch, PLUMB, read, roof, row, wall } from "./fixtures/steel-deck";

type Trusses = NonNullable<SteelRoofSpec["trusses"]>;
const lbf = (n: number) => units.of("force", n, "lbf");
const psf = (n: number) => units.of("area_load", n, "psf");
const SUPPLIER = { name: "Synthetic Truss Co.", job: "EX-1", drawing: "T1 rev 0" };
const bearing = (from: number, down = 1100, up = 300) => ({ from: inch(from), width: inch(5.5), down: lbf(down), uplift: lbf(up) });
const T1: SteelTrussSpec = {
  mark: "T1", id: "T1", configuration: "fink", span: ft(24), pitch: 6, heel: inch(PLUMB), overhang: inch(12), spacing: inch(24),
  sections: { topChord: "350S162-54", bottomChord: "350S162-54", webs: "350S137-43" }, bearings: [bearing(0), bearing(282.5)],
  designLoads: { topSnow: psf(25), topDead: psf(12), bottomDead: psf(5) }, supplier: SUPPLIER, source: "Synthetic drawing T1",
};
const ASK: Trusses = {
  parts: [], supports: ["wS-1", "wN-1"], loads: { topSnowPsf: 25, topDeadPsf: 10, bottomDeadPsf: 5, source: "Synthetic criteria" }, seat: { downLb: 1500, upliftLb: 400, source: "Synthetic clip" },
  separately: { truss_bracing: "Synthetic: the supplier's bracing plan", supports: "Synthetic: wall design", diaphragm: "Synthetic: deck design", other_loads: "Synthetic: none here" },
};
interface Options { readonly extraAtIn?: number; readonly truss?: Partial<SteelTrussSpec>; readonly set?: Partial<Trusses>; readonly place?: Partial<Parameters<typeof building.placeWoodTrusses>[1]>; readonly holes?: ReturnType<typeof HOLE>[]; readonly after?: (ctx: ScriptContext, ids: readonly string[]) => void }
async function trussRoof(o: Options = {}) {
  const base = await roof({ skipFrame: true, holes: o.holes ?? [] });
  return edit(base, (ctx) => {
    const t = building.steelTruss(ctx, { ...T1, ...o.truss });
    const ids = building.placeWoodTrusses(ctx, { truss: t.type, id: "TR", level: "L1", at: { x: inch(1), y: ft(0) }, rotationDeg: 90, side: "right", height: inch(EAVE_WALL), count: 15, ...o.place });
    const extra = o.extraAtIn === undefined ? [] : building.placeWoodTrusses(ctx, { truss: t.type, id: "extra", level: "L1", at: { x: inch(1), y: inch(o.extraAtIn) }, rotationDeg: 90, side: "right", height: inch(EAVE_WALL), count: 1 });
    structural.steelRoof(ctx, { roof: "RF", id: "SR", trusses: { ...ASK, parts: [...ids, ...extra], ...o.set } });
    o.after?.(ctx, ids);
  });
}

describe("steel trusses entered from a shop drawing", () => {
  it("draws each member as a C: a web and two flanges inside its cut outline", async () => {
    const m = await trussRoof();
    const type = m.elements.T1;
    if (type?.kind !== "part_type") throw new Error("no type");
    const back = readWoodTruss(type.definition);
    if (!back.ok) throw new Error(back.problem);
    expect(back.data.material).toBe("steel");
    expect(type.definition.geometry).toHaveLength(back.shape.members.length * 3);
    expect(type.definition.typeValues.truss_data).toBeUndefined();
    const part = m.elements["TR-1"];
    expect(part && "classId" in part ? part.classId : null).toBe("struct.cfs_truss");
    // Steel in a member: the web, and flanges less the web's thickness, by its cut length.
    const t = 0.0566 * 25.4;
    const [web, low, high] = type.definition.geometry;
    if (web?.kind !== "oriented_extrusion" || low?.kind !== "oriented_extrusion" || high?.kind !== "oriented_extrusion") throw new Error("not extrusions");
    expect(web.height).toBeCloseTo(t, 1);
    for (const f of [low, high]) expect(f.height).toBeCloseTo(1.625 * 25.4 - t, 1);
  });

  it("refuses a track, a wood size and connector plates", async () => {
    const base = await roof({ skipFrame: true });
    const make = (spec: object) => failure(base, (ctx) => { building.steelTruss(ctx, { ...T1, ...spec } as SteelTrussSpec); });
    expect(await make({ sections: { ...T1.sections, topChord: "350T125-54" } })).toMatch(/is a track/);
    expect(await make({ sections: { ...T1.sections, webs: "2x4" } })).toMatch(/steelTruss/);
    expect(await make({ plates: [] })).toMatch(/plates/);
    expect(await make({ source: undefined })).toMatch(/need `source`/);
  });
});

describe("a steel roof on supplier trusses", () => {
  it("passes when they fit, were designed for enough and are fastened for their reactions", async () => {
    const r = read(await trussRoof(), "SR");
    expect(errorsOf(r)).toEqual([]);
    expect(r.members).toEqual([]);
    expect(r.trusses).toHaveLength(15);
    expect([r.complete, r.engineering]).toEqual([true, "complete"]);
    expect(row(r, "Truss T1").checks.map((c) => [c.key, c.ratio && +c.ratio.toFixed(3)])).toEqual([["topSnowPsf", 1], ["topDeadPsf", 0.833], ["bottomDeadPsf", 1], ["spacing", 0.979]]);
    const seat = row(r, "Connection: truss T1 at its bearings");
    expect(seat.checks.map((c) => +(c.ratio ?? 0).toFixed(3))).toEqual([+(1100 / 1500).toFixed(3), 0.75]);
    expect(r.supportLoads.map((s) => [s.id, Math.round(s.mostLb), Math.round(s.upliftLb), s.places, s.steadyLb])).toEqual([["wN-1", 1100, 300, 15, null], ["wS-1", 1100, 300, 15, null]]);
    expect(r.items.find((i) => i.item === "truss_design")).toMatchObject({ status: "stated", why: expect.stringContaining("Synthetic Truss Co.") as string });
  });

  it("withholds reactions for coincident or partially overlapping spans but permits collinear separate bays", async () => {
    for (const extraAtIn of [0, 120]) {
      const doubled = read(await trussRoof({ extraAtIn }), "SR");
      expect(doubled.findings.map((f) => f.code)).toContain("truss-overlap");
      expect(doubled.complete).toBe(false);
      expect(doubled.supportLoads).toEqual([]);
    }
    const separate = read(await trussRoof({ extraAtIn: 300 }), "SR");
    expect(separate.findings.map((f) => f.code)).not.toContain("truss-overlap");
  });

  it("says over when the drawing was made for less load, at a closer spacing or with less to hold it down", async () => {
    const less = read(await trussRoof({ truss: { designLoads: { topSnow: psf(20), topDead: psf(12), bottomDead: psf(5) } } }), "SR");
    expect([less.engineering, row(less, "Truss T1").status]).toEqual(["over", "over"]);
    expect(row(less, "Truss T1").why).toMatch(/snow 25 against 20 psf/i);
    const weak = read(await trussRoof({ set: { seat: { downLb: 1500, upliftLb: 250, source: "Synthetic clip" } } }), "SR");
    expect(row(weak, "Connection: truss T1 at its bearings").status).toBe("over");
    const wide = read(await trussRoof({ place: { spacing: inch(32), count: 11 } }), "SR");
    expect(row(wide, "Truss T1").status).toBe("over");
    expect(wide.findings.some((f) => f.code === "truss-spacing")).toBe(true);
  });

  it("leaves open what the supplier did not state, and never fills it in", async () => {
    const r = read(await trussRoof({ truss: { designLoads: { topDead: psf(12), bottomDead: psf(5) }, spacing: undefined, supplier: { name: "Synthetic Truss Co." } }, place: { spacing: inch(24) } }), "SR");
    expect(r.engineering).toBe("open");
    expect(row(r, "Truss T1")).toMatchObject({ status: "not_checked", why: expect.stringMatching(/snow: the drawing entered states none.*Spacing: the drawing entered states none/s) as string });
    expect(r.items.find((i) => i.item === "truss_design")).toMatchObject({ status: "open", why: "truss T1 names no drawing" });
    const bare = read(await trussRoof({ truss: { bearings: [{ from: inch(0), width: inch(5.5) }, { from: inch(282.5), width: inch(5.5) }] } }), "SR");
    expect(row(bare, "Connection: truss T1 at its bearings")).toMatchObject({ status: "not_checked", why: expect.stringContaining("gives no reaction") as string });
    const unasked = read(await trussRoof({ set: { loads: undefined, separately: {} } }), "SR");
    expect(row(unasked, "Truss T1").why).toBe("state the loads the trusses must be designed for (trusses.loads)");
    expect(unasked.items.filter((i) => i.status === "open").map((i) => i.item)).toEqual(["truss_bracing", "supports", "diaphragm", "other_loads"]);
  });

  it("finds a bearing that is short, missing or at the wrong height", async () => {
    const codes = async (o: Options) => read(await trussRoof(o), "SR").findings.filter((f) => f.severity === "error").map((f) => f.code);
    // Pushed 2 in north, each bearing covers 3-1/2 in of its wall.
    expect(await codes({ place: { at: { x: inch(1), y: inch(2) } } })).toContain("truss-bearing-short");
    expect(await codes({ set: { supports: ["wS-1"] } })).toContain("truss-bearing");
    expect(await codes({ place: { height: inch(EAVE_WALL + 2) } })).toContain("truss-bearing");
    const short = read(await trussRoof({ place: { at: { x: inch(1), y: inch(2) } } }), "SR");
    expect(short.complete).toBe(false);
    expect(short.findings.find((f) => f.code === "truss-bearing-short")?.message).toMatch(/BRG1 sits on 0'-3 1\/2" of wS-1. Its drawing needs 0'-5 1\/2"/);
  });

  it("refuses a truss across an opening, and one beside it is fine", async () => {
    const hit = read(await trussRoof({ holes: [HOLE(10, 4, 14, 7)] }), "SR");
    expect(hit.findings.filter((f) => f.code === "truss-in-opening").length).toBeGreaterThan(0);
    expect(hit.complete).toBe(false);
    // Trusses stand at 1, 25, 49 in …: 4'-2 to 5'-11 sits between two.
    const clear = read(await trussRoof({ holes: [HOLE(50.5 / 12, 4, 71 / 12, 7)] }), "SR");
    expect(errorsOf(clear)).toEqual([]);
  });

  it("follows the roof, the walls and the drawing when they change", async () => {
    const m = await trussRoof();
    const before = read(m, "SR").signature;
    const north = m.elements["wN-1"];
    if (north?.kind !== "wall") throw new Error("no wall");
    const lower = { ...m, elements: { ...m.elements, "wN-1": { ...north, height: north.height - 100 } } };
    expect(read(lower, "SR").signature).not.toBe(before);
    expect(read(lower, "SR").complete).toBe(false);
    const revised = await edit(m, (ctx) => { const { data } = building.woodTrussData(ctx, "T1"); building.setWoodTrussData(ctx, "T1", { ...data, designLoads: { ...data.designLoads, topSnowPa: 900 } }); });
    expect(read(revised, "SR").engineering).toBe("over");
    expect(read(m, "SR").dependsOn).toEqual(expect.arrayContaining(["RF", "wS-1", "wN-1", "TR-1", "TR-15", "T1"]));
  });

  it("keeps wood and steel apart, and does not frame a roof two ways", async () => {
    const base = await roof({ skipFrame: true });
    const m = await edit(base, (ctx) => {
      const t = building.woodTruss(ctx, { mark: "W1", id: "W1", configuration: "fink", span: ft(24), pitch: 6, heel: inch(PLUMB), lumber: { topChord: "2x4", bottomChord: "2x4", webs: "2x4" }, bearings: [{ from: inch(0), width: inch(5.5) }, { from: inch(282.5), width: inch(5.5) }] });
      const ids = building.placeWoodTrusses(ctx, { truss: t.type, id: "TW", level: "L1", at: { x: inch(1), y: ft(0) }, rotationDeg: 90, side: "right", height: inch(EAVE_WALL), count: 2, spacing: inch(24) });
      structural.steelRoof(ctx, { roof: "RF", id: "SR", trusses: { ...ASK, parts: ids } });
    });
    expect(errorsOf(read(m, "SR"))[0]).toMatch(/truss-wood.*is wood, and this roof is framed in steel/);
    const wood = await edit(base, (ctx) => {
      const ids = building.placeWoodTrusses(ctx, { truss: building.steelTruss(ctx, T1).type, id: "TR", level: "L1", at: { x: inch(1), y: ft(0) }, rotationDeg: 90, side: "right", height: inch(EAVE_WALL), count: 2 });
      structural.frameRoof(ctx, { roof: "RF", id: "WR", system: "trusses", trusses: ids, supports: ["wS-1", "wN-1"] });
    });
    const set = wood.elements.WR;
    expect(set && roofFramingOf(wood.elements, set)?.findings.map((f) => f.code)).toContain("truss-steel");
    expect(await failure(base, (ctx) => { structural.steelRoof(ctx, { roof: "RF" }); })).toMatch(/not neither/);
    expect(await failure(await trussRoof(), (ctx) => { structural.steelRoof(ctx, { roof: "RF", trusses: { ...ASK, parts: ["TR-1"] }, layout: { rafter: "800S162-54", spacingMm: 610, supports: ["wS-1"] } }); })).toMatch(/not both/);
    expect(await failure(await trussRoof(), (ctx) => { structural.acceptSteelRoof(ctx, "SR"); })).toMatch(/acceptance is outside this model/);
  });

  it("saves nothing, and says the trusses are parts already", async () => {
    const m = await trussRoof();
    const plan = planCfsDeckSave(m.elements, m.elements.SR!, "L1");
    expect(plan).toMatchObject({ ok: false, reason: expect.stringContaining("parts already") as string });
  });

  it("prints whose trusses they are and what was asked, and can still tell one member from another", async () => {
    const m = await trussRoof();
    const sheet = cfsDeckSheet(m, { subjectId: "SR" } as Parameters<typeof cfsDeckSheet>[1]);
    if ("refused" in sheet) throw new Error(sheet.refused);
    const text = JSON.stringify(sheet);
    for (const w of ["15 of 24'-0", "Synthetic Truss Co.", "Top chord snow", "1,500 lb down", "Supplier's design"]) expect(text).toContain(w);
    expect(text).not.toContain("Cut list");
    const truss = m.elements["TR-1"];
    const contacts = truss && trussContactsOf(m.elements, truss, []);
    expect(contacts && !("problem" in contacts) ? contacts.supplier : null).toContain("Synthetic Truss Co.");
  });

  it("fits steel roof trusses on a catalogue-only steel beam type and tracks typeId in dependsOn", async () => {
    const base = await roof({
      skipFrame: true,
      walls: (ctx) => {
        wall(ctx, "wS", [0, 2.75], [360, 2.75], EAVE_WALL);
        ctx.edit({ type: "create_element_type", typeId: "BT1", name: "Steel eave beam", forKinds: ["beam"], values: { "struct.section": "W8X31" } });
        building.beam(ctx, { id: "SB1", level: "L1", classId: "struct.beam_steel", typeId: "BT1", from: { x: inch(0), y: inch(285.25) }, to: { x: inch(360), y: inch(285.25) }, baseOffset: inch(EAVE_WALL) });
      },
    });
    const m = await edit(base, (ctx) => {
      const t = building.steelTruss(ctx, T1);
      const ids = building.placeWoodTrusses(ctx, { truss: t.type, id: "TR", level: "L1", at: { x: inch(1), y: ft(0) }, rotationDeg: 90, side: "right", height: inch(EAVE_WALL), count: 15 });
      structural.steelRoof(ctx, { roof: "RF", id: "SR", trusses: { ...ASK, parts: ids, supports: ["wS-1", "SB1"] } });
    });
    const r = read(m, "SR");
    expect(errorsOf(r)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.trusses.every((t) => t.bearings.map((b) => b.on).join(",") === "wS-1,SB1")).toBe(true);
    expect(r.dependsOn).toEqual(expect.arrayContaining(["SB1", "BT1"]));

    const retyped = await edit(m, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: ["BT1"], values: { "struct.section": "W12X26" } }); });
    expect(read(retyped, "SR").signature).not.toBe(r.signature);
    expect(read(retyped, "SR").dependsOn).toEqual(expect.arrayContaining(["SB1", "BT1"]));

    const cleared = await edit(m, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: ["BT1"], values: { "struct.section": null } }); });
    const bad = read(cleared, "SR");
    expect(bad.complete).toBe(false);
    expect(errorsOf(bad).join(" ")).toMatch(/beam SB1 has no section size to bear on/);
    expect(bad.dependsOn).toEqual(expect.arrayContaining(["SB1", "BT1"]));
  });

  it("shares the drawn truss with a guest, and none of its data", async () => {
    const m = await trussRoof();
    const copy = JSON.stringify(playCopy(m).model);
    expect(copy).toContain("TR-1");
    for (const word of ["Synthetic", "EX-1", "350S162", "steel_truss_data", "truss_reaction", "1500", "topSnow"]) expect(copy).not.toContain(word);
    expect(unitSystemOf(m)).toBe("imperial");
  });
});

describe("a steel floor on supplier trusses", () => {
  const FT1: SteelTrussSpec = {
    mark: "FT1", id: "FT1", configuration: "parallel_chord", span: ft(16), depth: inch(16), panels: 6, spacing: inch(24), sections: { topChord: "250S162-54", bottomChord: "250S162-54", webs: "250S137-43" },
    bearings: [bearing(0, 900, 0), bearing(186.5, 900, 0)], designLoads: { topLive: psf(40), topDead: psf(15) }, supplier: { ...SUPPLIER, drawing: "FT1" }, source: "Synthetic drawing FT1",
  };
  const top = 120 - 0.75 - 16;
  const trussFloor = async (o: Options = {}) => edit(await floor({ skipFrame: true, holes: o.holes ?? [], walls: (ctx) => { wall(ctx, "wW", [2.75, 0], [2.75, 144], top); wall(ctx, "wE", [189.25, 0], [189.25, 144], top); } }), (ctx) => {
    const t = building.steelTruss(ctx, { ...FT1, ...o.truss });
    const ids = building.placeWoodTrusses(ctx, { truss: t.type, id: "TF", level: "L1", at: { x: ft(0), y: inch(1) }, height: inch(top), count: 6, ...o.place });
    structural.steelFloor(ctx, { floor: "FL2", id: "SF", trusses: { ...ASK, parts: ids, supports: ["wW-1", "wE-1"], loads: { topLivePsf: 40, topDeadPsf: 15, source: "Synthetic criteria" }, ...o.set } });
  });

  it("checks unsupported deck edges in each finite bay, even when the next bay has full coverage", async () => {
    // Start with B alone, then give it a fully supported neighbour. Only
    // restoring B's own rows can bring its edge within one spacing.
    for (const [offset, firstRow] of [[0, 48], [288, 48], [288, 24], [288, 0]] as const) {
      const length = 24 + offset / 12;
      const seats = [...new Set([2.75, 285.25, offset + 2.75, offset + 285.25])];
      const base = await floor({ skipFrame: true, holes: [], outline: [[0, 0], [length, 0], [length, 8], [0, 8]], walls: ctx => {
        seats.forEach((x, i) => wall(ctx, "bearing" + i, [x, -6], [x, 102], top));
      } });
      const model = await edit(base, ctx => {
        const t = building.steelTruss(ctx, { ...FT1, span: ft(24), bearings: [bearing(0, 900, 0), bearing(282.5, 900, 0)] });
        const place = (id: string, x: number, y: number, count: number) => building.placeWoodTrusses(ctx, {
          truss: t.type, id, level: "L1", at: { x: inch(x), y: inch(y) }, spacing: inch(24), height: inch(top), count,
        });
        structural.steelFloor(ctx, { floor: "FL2", id: "SF", trusses: {
          ...ASK, parts: [...(offset ? place("bayA", 0, 0, 5) : []), ...place("bayB", offset, firstRow, 5 - firstRow / 24)], supports: seats.map((_, i) => "bearing" + i + "-1"),
          loads: { topLivePsf: 40, topDeadPsf: 15, source: "Synthetic criteria" },
        } });
      });
      const deck = read(model, "SF");
      expect(deck.findings.filter(f => f.code === "truss-spacing")).toHaveLength(0);
      const edges = deck.findings.filter(f => f.code === "truss-edge");
      expect(edges).toHaveLength(firstRow === 48 ? 1 : 0);
      if (firstRow === 48) expect(edges[0]?.message).toContain("bayB");
    }
  });

  it("checks the whole tapered deck, including strips before, between and beyond all truss spans", async () => {
    for (const [length, farHeight, offsets, missing] of [
      [48, 11, [0], true], [24, 9.5, [0], false], [48, 8, [288], true], [49, 8, [0, 300], true], [48, 8, [0, 288], false],
    ] as const) {
      const seats = offsets.flatMap(offset => [offset + 2.75, offset + 285.25]);
      const base = await floor({ skipFrame: true, holes: [], outline: [[0, 0], [length, 0], [length, farHeight], [0, 8]], walls: ctx => {
        seats.forEach((x, i) => wall(ctx, "bearing" + i, [x, -6], [x, 102], top));
      } });
      const model = await edit(base, ctx => {
        const t = building.steelTruss(ctx, { ...FT1, span: ft(24), bearings: [bearing(0, 900, 0), bearing(282.5, 900, 0)] });
        const place = (id: string, x: number, y: number, count: number) => building.placeWoodTrusses(ctx, {
          truss: t.type, id, level: "L1", at: { x: inch(x), y: inch(y) }, spacing: inch(24), height: inch(top), count,
        });
        structural.steelFloor(ctx, { floor: "FL2", id: "SF", trusses: {
          ...ASK, parts: offsets.flatMap((x, index) => place("bay" + index, x, 0, 5)), supports: seats.map((_, i) => "bearing" + i + "-1"),
          loads: { topLivePsf: 40, topDeadPsf: 15, source: "Synthetic criteria" },
        } });
      });
      const deck = read(model, "SF");
      const edges = deck.findings.filter(f => f.code === "truss-edge");
      expect(edges).toHaveLength(missing ? 1 : 0);
      if (missing) expect(edges[0]?.message).toMatch(/No listed truss spans/);
    }
  });

  it("uses actual adjacent spans for staggered, touching and partly overlapping 24 ft bays", async () => {
    // A has rows at 0/48/96 in, B at 24/72 in. Only a full-length B closes every 48 in gap.
    for (const offset of [300, 288, 144, 0]) {
      const length = 24 + offset / 12;
      const seats = [...new Set([2.75, 285.25, offset + 2.75, offset + 285.25])];
      const base = await floor({ skipFrame: true, holes: [], outline: [[0, 0], [length, 0], [length, 8], [0, 8]], walls: ctx => {
        seats.forEach((x, i) => wall(ctx, "bearing" + i, [x, -6], [x, 102], top));
      } });
      const model = await edit(base, ctx => {
        const t = building.steelTruss(ctx, { ...FT1, span: ft(24), bearings: [bearing(0, 900, 0), bearing(282.5, 900, 0)] });
        const place = (id: string, x: number, y: number, count: number) => building.placeWoodTrusses(ctx, {
          truss: t.type, id, level: "L1", at: { x: inch(x), y: inch(y) }, spacing: inch(48), height: inch(top), count,
        });
        structural.steelFloor(ctx, { floor: "FL2", id: "SF", trusses: {
          ...ASK, parts: [...place("bayA", 0, 0, 3), ...place("bayB", offset, 24, 2)], supports: seats.map((_, i) => "bearing" + i + "-1"),
          loads: { topLivePsf: 40, topDeadPsf: 15, source: "Synthetic criteria" },
        } });
      });
      const deck = read(model, "SF");
      expect(errorsOf(deck)).toEqual(offset ? ["design-over: Truss FT1: Spacing 48 against 24.5 in."] : []);
      expect(deck.findings.filter(f => f.code === "truss-spacing")).toHaveLength(offset ? 3 : 0);
      const design = row(deck, "Truss FT1");
      expect(design.checks.find(c => c.key === "spacing")?.ratio).toBeCloseTo((offset ? 48 : 24) / (24 + 13 / 25.4));
      if (offset) expect(design.status).toBe("over");
    }
  });

  it("fits under the deck on its walls", async () => {
    const r = read(await trussFloor(), "SF");
    expect(errorsOf(r)).toEqual([]);
    expect(r.findings.filter((f) => f.code.startsWith("truss-"))).toEqual([]);
    expect(r.engineering).toBe("complete");
    // The drawing says nothing lifts it, so no strength against that is asked for.
    expect(read(await trussFloor({ set: { seat: { downLb: 1500, source: "Synthetic clip" } } }), "SF").engineering).toBe("complete");
  });

  it("says where the floor has no truss, and when one stands too low", async () => {
    const bare = read(await trussFloor({ place: { count: 4 } }), "SF");
    expect(bare.findings.find((f) => f.code === "truss-edge")?.message).toMatch(/runs .* past its last truss, TF-4/);
    const low = read(await trussFloor({ truss: { depth: inch(14) } }), "SF");
    expect(low.findings.find((f) => f.code === "truss-height")?.message).toMatch(/2" below the floor's underside/);
  });
});
