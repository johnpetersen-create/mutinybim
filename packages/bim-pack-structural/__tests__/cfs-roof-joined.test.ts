/**
 * @jest-environment node
 *
 * Steel roofs that meet in valleys: a cross gable on valley members, and a small gable built over a larger one on
 * plates. Every load on them is followed to a wall or a post by hand arithmetic. Loads and sizes are synthetic.
 */
import { playCopy, type Vec2 } from "@permitzip/bim-kernel";
import { cfsDeckIndex, readCfsDeckSettings, savedCfsDeckPartIds } from "../src";
import { cfsDeckStrips } from "../src/cfs/cfs-deck-design";
import { cfsDeckPartPlan } from "../src/cfs/cfs-deck-save";
import { readRoofHost } from "../src/wood-roof/roof-framing-from-model";
import { building, structural } from "@permitzip/bim-script";
import { crossGable, EAVE_WALL, edit, empty, ft, inch, PLUMB, wall, errorsOf, failure, FT, IN, overbuilt, read, ROOF_DESIGN, row } from "./fixtures/steel-deck";

const area = (ring: readonly Vec2[]) => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]!; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;
const roles = (r: ReturnType<typeof read>) => r.members.reduce<Record<string, number>>((n, m) => ({ ...n, [m.role]: (n[m.role] ?? 0) + 1 }), {});
const layoutErrors = (r: ReturnType<typeof read>) => errorsOf(r).filter((e) => !e.startsWith("design-over"));
const steady = (r: ReturnType<typeof read>) => r.supportLoads.reduce((s, x) => s + (x.steadyLb ?? 0), 0);

describe("two gables that cross, on valley members", () => {
  it("frames both roofs as one, with each jack on the valley or the ridge it meets", async () => {
    const r = read(await crossGable(), "SR");
    expect(layoutErrors(r)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(roles(r)).toMatchObject({ valley_rafter: 4 });
    const jacks = r.members.filter((m) => m.role === "jack_rafter");
    expect(jacks.length).toBeGreaterThan(8);
    expect(jacks.some((m) => /^V[12]$/.test(m.supports[0]!.id))).toBe(true);
    // The wing's ridge hangs on the main one, and stops at its face: 2.5 in from the middle.
    const rb2 = r.members.filter((m) => m.role === "ridge_beam" && m.key.startsWith("RB2"));
    const at = rb2.flatMap((m) => m.supports).find((s) => s.id === "RB1")!;
    expect(at.end).toBe("hung");
    expect(Math.max(...rb2.flatMap((m) => [m.a.y, m.b.y])) / IN).toBeCloseTo(144 - 2.5, 1);
    expect(r.dependsOn).toContain("RW");
  });

  it("brings the whole load to the walls and posts, through the valleys and the wing's ridge", async () => {
    const r = read(await crossGable(), "SR");
    // 1,274 sq ft x 12 psf. Tapered widths are read in thirds at their wider end, so it is a little over and never under.
    const all = 1274 * 12;
    expect(steady(r) / all).toBeGreaterThan(0.995);
    expect(steady(r) / all).toBeLessThan(1.06);
    expect(row(r, "Valleys").checks.length).toBeGreaterThan(3);
    // A valley rises 0.5 / sqrt 2 per foot of its own run and carries only what its jacks bring.
    const v = r.members.find((m) => m.key.startsWith("V1"))!;
    expect(v.slope).toBeCloseTo(0.5 / Math.SQRT2, 4);
    // The jack 144 in along the main eave runs from the valley at y = 24 in to the ridge at 144 in: 10 ft x 16 in of deck.
    const j = r.members.find((m) => m.role === "jack_rafter" && m.facetId === "f0" && Math.abs(m.a.x / IN - 145) < 8.1)!;
    expect(j).toBeDefined();
    for (const kind of ["Jack to valley or its plate", "Valley to wall", "Valley to ridge", "Ridge to ridge"]) expect(row(r, `Connection: ${kind}`).checks[0]!.demand).toBeGreaterThan(0);
  });

  it("puts snow on one plane of the wing when a load case says so", async () => {
    const base = read(await crossGable(), "SR");
    const one = read(await crossGable({ spec: { design: { ...ROOF_DESIGN, cases: [{ id: "drift", label: "More on one wing plane", planes: { r2f0: { steadyPsf: 12, patternPsf: 60, service: { steadyPsf: 0, patternPsf: 60 } } }, source: "Synthetic" }] } } }), "SR");
    const most = (r: typeof base, id: string) => r.supportLoads.find((x) => x.id === id)!.mostLb;
    const [west, east] = ["wWW-1", "wWE-1"].map((id) => most(one, id) / most(base, id));
    expect([west! > 1.3 || east! > 1.3, west! < 1.02 || east! < 1.02]).toEqual([true, true]);
    expect(one.rows.some((x) => x.target.startsWith("Load case"))).toBe(false);
  });

  it("says what is missing, and that a joined roof is already framed", async () => {
    expect(errorsOf(read(await crossGable({ layout: { valley: undefined } }), "SR")).join(" ")).toMatch(/how the valleys are framed/);
    const m = await crossGable();
    expect(cfsDeckIndex(m.elements).get("RW")).toEqual(["SR"]);
    expect(await failure(m, (ctx) => { structural.steelRoof(ctx, { roof: "RW", layout: { rafter: "800S162-54", spacingMm: 400, supports: [] } }); })).toMatch(/joined roof/);
    const alone = await crossGable({ skipFrame: true });
    for (const joined of ["RF", "wN-1"]) expect(await failure(alone, (ctx) => { structural.steelRoof(ctx, { roof: "RF", layout: { rafter: "800S162-54", spacingMm: 400, supports: [], joined: [joined] } }); })).toMatch(/not another roof/);
  });
});

it("does not frame an L-shaped roof drawn as one, and says to draw a roof for each ridge", async () => {
  const m = await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    wall(ctx, "wS", [0, 2.75], [360, 2.75], EAVE_WALL);
    const points = [[-12, -12], [372, -12], [372, 300], [204, 300], [204, 468], [-12, 468]].map(([x, y]) => ({ x: inch(x!), y: inch(y!) }));
    building.roof(ctx, { level: "L1", id: "RF", points, form: "hip", slopeRise: 0.5, thickness: inch(1), baseOffset: inch(EAVE_WALL + PLUMB - 6) });
    structural.steelRoof(ctx, { roof: "RF", id: "SR", layout: { rafter: "800S162-54", spacingMm: 16 * IN, supports: ["wS-1"], valley: { kind: "rafters", size: "800S250-97", plies: 2 } } });
  });
  const r = read(m, "SR");
  expect(r.complete).toBe(false);
  expect(errorsOf(r).join(" ")).toMatch(/one roof per ridge and frame them together/);
  expect(errorsOf(r).join(" ")).not.toMatch(/struct\./);
});

describe("a gable built over another roof", () => {
  it("lays plates on the main roof's rafters and leaves that roof whole", async () => {
    const m = await overbuilt();
    const r = read(m, "SR");
    expect(layoutErrors(r)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(roles(r)).toMatchObject({ valley_plate: 2 });
    const plate = r.members.find((x) => x.role === "valley_plate")!;
    expect(plate.supports.length).toBeGreaterThan(2);
    // 6 in wide, web up: one flat over two flanges.
    expect(plate.widthMm / IN).toBeCloseTo(6, 1);
    expect(plate.pieces).toHaveLength(3);
    expect(plate.pieces[0]!.z1).toBeGreaterThan(plate.pieces[1]!.z1);
    expect(r.findings.find((f) => f.code === "overbuilt-ridge")).toBeDefined();
    expect(r.unresolved.join(" ")).toMatch(/Ridge RB2 runs into the roof/);
    expect(r.items.find((i) => i.item === "valley_plates")?.status).toBe("open");
  });

  it("puts the upper roof's load on the rafters under the plates, and no snow under it", async () => {
    const m = await overbuilt();
    const r = read(m, "SR");
    const host = readRoofHost(m.elements, ["RF", "RD"], "overbuilt");
    if ("problem" in host) throw new Error(host.problem);
    // Dead load on both decks: 288 x 312 in, and the upper roof's own plan.
    const upper = host.facets.filter((f) => f.id.startsWith("r2")).reduce((s, f) => s + area(f.outline), 0) / FT ** 2;
    const whole = (288 * 312) / 144;
    expect(steady(r) / (12 * (whole + upper))).toBeGreaterThan(0.99);
    expect(steady(r) / (12 * (whole + upper))).toBeLessThan(1.08);
    // Snow lands once on each square foot of plan.
    const strips = cfsDeckStrips(r.members, { regions: host.facets.map((f) => ({ id: f.id, outline: f.outline, openings: [], covered: host.areas.find((x) => x.facetId === f.id)?.covered ?? [] })) });
    const open = [...strips.values()].reduce((s, x) => s + [...x.strips, ...x.ends.flatMap((e) => (e ? [e] : []))].reduce((q, y) => q + y.openMm * (y.to - y.from), 0), 0) / FT ** 2;
    expect(open / whole).toBeGreaterThan(0.99);
    expect(open / whole).toBeLessThan(1.08);
    // Through the plates: a rafter under one is loaded more than its neighbours clear of it.
    expect(row(r, "Connection: Valley plate to a rafter under it").checks[0]!.demand).toBeGreaterThan(50);
  });

  it("counts a placed load over the upper roof once, on the upper roof", async () => {
    const placed = [{ id: "P1", point: { x: 130 * IN, y: 10 * IN }, steady: 500, source: "Synthetic unit" }];
    const r = read(await overbuilt({ spec: { design: { ...ROOF_DESIGN, placed } } }), "SR");
    const base = read(await overbuilt(), "SR");
    expect(steady(r) - steady(base)).toBeGreaterThan(495);
    // The plate levers what lands past its last rafter onto that rafter, and the lift off the one before is not counted.
    expect(steady(r) - steady(base)).toBeLessThan(600);
    expect(r.rows.some((x) => x.target === "Load P1")).toBe(false);
    const area_ = [{ id: "P2", area: [[90, -6], [150, -6], [150, 12], [90, 12]].map(([x, y]) => ({ x: x! * IN, y: y! * IN })), steady: 100, source: "Synthetic pad" }];
    const spread = read(await overbuilt({ spec: { design: { ...ROOF_DESIGN, placed: area_ } } }), "SR");
    expect((steady(spread) - steady(base)) / ((100 * 60 * 18) / 144)).toBeGreaterThan(0.95);
    expect((steady(spread) - steady(base)) / ((100 * 60 * 18) / 144)).toBeLessThan(1.3);
  });

  it("saves as parts, plates and all, and follows the roof built over it", async () => {
    const m = await overbuilt();
    const saved = await edit(m, (ctx) => { structural.saveSteelRoof(ctx, "SR"); });
    expect(savedCfsDeckPartIds(saved.elements, "SR")).toHaveLength(read(m, "SR").members.length);
    const plate = read(m, "SR").members.find((x) => x.role === "valley_plate")!;
    const plan = cfsDeckPartPlan(plate, 0);
    expect(plan.mount).toBe("on_side");
    // Strips an inch wide stand no more than half an inch of cross slope from the plate's own top.
    const tops = (plan.geometry as readonly { profile: [number, number][] }[]).map((g) => Math.max(...g.profile.map((p) => p[0])) + plan.offsetMm);
    expect(Math.abs(Math.max(...tops) - plate.zMax)).toBeLessThan(0.5 * IN);
    expect(readCfsDeckSettings(saved.elements["SR"]!).settings.saved).not.toBeNull();
    const moved = await edit(saved, (ctx) => { ctx.edit({ type: "delete_elements", ids: ["RD"], policy: "disconnect" }); });
    expect(read(moved, "SR").complete).toBe(false);
  });

  it("draws the same for a guest, who gets no load, strength or source", async () => {
    const m = await overbuilt();
    const guest = playCopy(m).model;
    const [own, theirs] = [read(m, "SR"), read(guest, "SR")];
    expect(theirs.members.map((x) => [x.key, x.designation, x.lengthMm])).toEqual(own.members.map((x) => [x.key, x.designation, x.lengthMm]));
    expect(theirs.settings.design).toBeNull();
    expect(JSON.stringify(guest.elements["SR"])).not.toMatch(/Synthetic|Psf|availableLb/);
  });
});
