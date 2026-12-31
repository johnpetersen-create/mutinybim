/**
 * @jest-environment node
 *
 * Steel roof framing read against a model, built with the script kit: a gable and a hip roof at 6/12 over 24 ft, and a
 * shed roof at 3/12 with a skylight. Loads, sizes and strengths are synthetic.
 */
import { playCopy, type Vec2 } from "@permitzip/bim-kernel";
import { building, checks, structural } from "@permitzip/bim-script";
import { cfsDeckMemberId, savedCfsDeckPartIds, roofFramingOf } from "../src";
import { cfsDeckStrips } from "../src/cfs/cfs-deck-design";
import { CFS_DECK_CLASH_RULE_ID } from "../src/cfs/cfs-deck-lint";
import { cfsDeckCutList, pieceZ } from "../src/cfs/cfs-deck-members";
import { cfsDeckPartPlan } from "../src/cfs/cfs-deck-save";
import { cfsDeckSheet, steelCutRows } from "../src/cfs/cfs-deck-views";
import { readRoofHost } from "../src/wood-roof/roof-framing-from-model";
import { EAVE_WALL, edit, errorsOf, failure, ft, FT, IN, inch, PLUMB, read, RIDGE, ROOF_DESIGN, roof, row, run, shed, SKYLIGHT, wall } from "./fixtures/steel-deck";

const roles = (r: ReturnType<typeof read>) => { const out: Record<string, number> = {}; for (const m of r.members) out[m.role] = (out[m.role] ?? 0) + 1; return out; };
const codes = (r: ReturnType<typeof read>) => r.findings.map((f) => f.code);

describe("layout", () => {
  it("counts each gable strap once and refuses repeated stations before placement", async () => {
    const straps = async (rowsMm: number[]) => read(await roof({ layout: { bridging: { widthIn: 1.5, mils: 43, rowsMm } } }), "SR").members.filter((m) => m.role === "strap");
    const one = await straps([1000]);
    const two = await straps([1000, 2000]);
    expect(one.length).toBeGreaterThan(0);
    expect(two).toHaveLength(2 * one.length);
    const length = (pieces: typeof one) => pieces.reduce((sum, piece) => sum + piece.lengthMm, 0);
    expect(length(two)).toBeCloseTo(2 * length(one), 5);
    const m = await roof({ skipFrame: true });
    const base = { rafter: "800S162-54", spacingMm: 609.6, supports: ["wS-1", "wN-1"] };
    const bridging = { widthIn: 1.5, mils: 43, rowsMm: [1000, 1000] };
    expect(await failure(m, (ctx) => void structural.steelRoof(ctx, { roof: "RF", layout: { ...base, bridging } }))).toMatch(/Bridging rows must be distinct/);
    const ridge = { ...RIDGE, postsMm: [1000, 2000, 1000] };
    expect(await failure(m, (ctx) => void structural.steelRoof(ctx, { roof: "RF", layout: { ...base, ridge } }))).toMatch(/Post positions must be distinct/);
  });

  it("frames a gable with sloped rafters clipped to the walls and hung on a ridge that carries them", async () => {
    const r = read(await roof(), "SR");
    expect(errorsOf(r)).toEqual([]);
    expect(r.complete).toBe(true);
    // 30 ft at 24 in: 16 places on each slope. A ridge of two sections cut at its middle post, on three posts of two.
    expect(roles(r)).toEqual({ rafter: 32, ridge_beam: 4, post: 6 });
    const m = r.members.find((x) => x.key === "R5-f0")!;
    expect(m.slope).toBeCloseTo(0.5, 9);
    // From the eave to the face of the 5 in wide ridge: 153.5 in on plan.
    expect(m.lengthMm / IN).toBeCloseTo((156 - 2.5) * Math.sqrt(1.25), 0);
    expect(m.dropMm / IN).toBeCloseTo(PLUMB, 2);
    // Whole at the wall: no seat is cut, so its underside meets the wall and a connection carries it.
    expect(m.supports.map((s) => [s.id, s.end, s.bearingMm])).toEqual([["wS-1", "hung", 0], ["RB1", "hung", 0]]);
    const under = m.pieces[0]!;
    expect(Math.min(...under.outline.map((p) => pieceZ(under, under.z0, p)))).toBeLessThan((EAVE_WALL - 5) * IN);
    expect(m.pieces.every((p) => p.tilt !== undefined)).toBe(true);
  });

  it("frames a hip roof with jacks on hips of two sections, and gives the corner to both walls", async () => {
    const r = read(await roof({ form: "hip" }), "SR");
    expect(errorsOf(r).filter((e) => !e.startsWith("design"))).toEqual([]);
    expect(r.complete).toBe(true);
    expect(roles(r)["hip_rafter"]).toBe(8);
    expect(r.members.filter((m) => m.role === "jack_rafter").every((m) => /^H[1-4]$/.test(m.supports[m.supports.length - 1]!.id))).toBe(true);
    expect(r.supportLoads.map((x) => x.id)).toEqual(expect.arrayContaining(["wS-1 + wW-1"]));
    expect(row(r, "Hips").spansFt).toHaveLength(1);
  });

  it("frames a shed roof and its skylight", async () => {
    const r = read(await shed({ holes: [SKYLIGHT] }), "SR");
    expect(errorsOf(r)).toEqual([]);
    expect(Object.keys(roles(r)).sort()).toEqual(["header", "rafter", "tail_rafter", "trimmer"]);
    expect([roles(r)["header"], roles(r)["trimmer"]]).toEqual([4, 4]);
    expect(r.members.find((m) => m.key === "R1-f0")!.supports.map((s) => s.id)).toEqual(["wLo-1", "wHi-1"]);
    expect(row(r, "Headers at opening1").reactions.map((x) => x.id).sort()).toEqual(["opening1-trimmer-a", "opening1-trimmer-b"]);
  });

  it("braces with level straps along each plane, broken at the skylight", async () => {
    const bridging = { widthIn: 1.5, mils: 54, rowsMm: [84 * IN] };
    const whole = read(await shed({ layout: { bridging } }), "SR").members.filter((m) => m.role === "strap");
    const broken = read(await shed({ holes: [SKYLIGHT], layout: { bridging } }), "SR").members.filter((m) => m.role === "strap");
    expect([whole.length, broken.length]).toEqual([2, 4]);
    expect(whole.every((m) => Math.abs(m.a.y - m.b.y) < 1e-6)).toBe(true);
  });
});

describe("what can't be framed", () => {
  it("reports a ridge that is missing, a wall that is missing and a wall at the wrong height", async () => {
    expect(errorsOf(read(await roof({ layout: { ridge: undefined } }), "SR")).join(" ")).toMatch(/ridge/i);
    const one = read(await roof({ layout: { supports: ["wS-1"] } }), "SR");
    expect([one.complete, errorsOf(one).join(" ")]).toEqual([false, expect.stringMatching(/No listed wall/)]);
    const low = read(await roof({ walls: (ctx) => { wall(ctx, "wS", [0, 2.75], [360, 2.75], EAVE_WALL); wall(ctx, "wN", [0, 285.25], [360, 285.25], 84); } }), "SR");
    expect(low.complete).toBe(false);
  });

  it("does not claim an L-shaped roof with a valley", async () => {
    const outline = [[-1, -1], [31, -1], [31, 25], [17, 25], [17, 40], [-1, 40]] as const;
    const r = read(await roof({ form: "hip", outline }), "SR");
    expect(r.complete).toBe(false);
    expect(errorsOf(r).join(" ")).toMatch(/valley/i);
    expect(r.unresolved[0]).toMatch(/incomplete|not framed/);
    expect(await failure(await roof({ form: "hip", outline }), (ctx) => void structural.saveSteelRoof(ctx, "RF"))).toMatch(/incomplete/);
  });

  it("will not frame one roof in both wood and steel, whichever comes first", async () => {
    const wood = { roof: "RF", rafterSize: "2x8", spacing: inch(16), supports: ["wS-1", "wN-1"] };
    expect(await failure(await roof(), (ctx) => void structural.frameRoof(ctx, wood))).toMatch(/steel/);
    const framed = await edit(await roof({ skipFrame: true }), (ctx) => void structural.frameRoof(ctx, wood));
    expect(await failure(framed, (ctx) => void structural.steelRoof(ctx, { roof: "RF", layout: { rafter: "800S162-54", spacingMm: 609.6, supports: ["wS-1", "wN-1"] } }))).toMatch(/wood/);
    const steel = await roof();
    const woodSet = Object.values(framed.elements).find((e) => "classId" in e && e.classId === "struct.roof_framing")!;
    const both = { ...steel, elements: { ...steel.elements, [woodSet.id]: woodSet } };
    expect([read(both, "SR").members, read(both, "SR").findings.map((f) => f.code)]).toEqual([[], ["framed-in-wood"]]);
    const theirs = roofFramingOf(both.elements, woodSet)!;
    expect([theirs.members, theirs.findings.map((f) => f.code)]).toEqual([[], ["framed-in-steel"]]);
  });
});

describe("loads and checks", () => {
  it("shares each plane out once, and brings the whole steady load and uplift down", async () => {
    for (const m of [await roof(), await roof({ form: "hip" })]) {
      const r = read(m, "SR");
      const host = readRoofHost(m.elements, ["RF"]) as unknown as { facets: { id: string; outline: Vec2[] }[] };
      const plan = (ring: readonly Vec2[]) => Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p.x * q.y - q.x * p.y; }, 0) / 2) / FT ** 2;
      const whole = host.facets.reduce((sum, f) => sum + plan(f.outline), 0);
      const strips = [...cfsDeckStrips(r.members, { regions: host.facets.map((f) => ({ id: f.id, outline: f.outline, openings: [] })) }).values()].reduce((sum, b) => sum + [...b.strips, ...b.ends].reduce((a, x) => a + (x ? x.widthMm * (x.to - x.from) : 0), 0), 0) / FT ** 2;
      // Beside a hip each piece is taken at its wider end: more, and never less.
      expect(strips / whole).toBeGreaterThan(0.99);
      expect(strips / whole).toBeLessThan(1.08);
      const down = r.supportLoads.reduce((sum, x) => sum + (x.steadyLb ?? 0), 0) / (whole * ROOF_DESIGN.steadyPsf);
      expect(down).toBeGreaterThan(0.98);
      expect(down).toBeLessThan(1.08);
    }
  });

  it("bends a rafter by what is square to it, and carries the rest along it", async () => {
    const r = read(await roof(), "SR");
    const x = row(r, "Rafters");
    // 37 psf on plan over 24 in: 74 lb/ft on plan, 13 ft from eave to ridge. Moments about the wall, on plan, whatever the slope.
    const [span, eave] = [(156 - 14.75) / 12, 14.75 / 12];
    const ridge = (74 * (span ** 2 - eave ** 2)) / (2 * span);
    expect(x.reactions.find((q) => q.id === "RB1")!.mostLb / (74 * span / 2)).toBeCloseTo(1, 1);
    expect(ridge / (74 * span / 2)).toBeGreaterThan(0.98);
    expect(x.checks.some((c) => /along|axial/i.test(c.label))).toBe(true);
    expect(x.checks.some((c) => /net uplift/.test(c.label))).toBe(true);
  });

  it("keeps the rafter clips, ridge seats and posts open until their strength is stated", async () => {
    const r = read(await roof(), "SR");
    expect(row(r, "Connection: Rafter to wall").why).toMatch(/connections.rafter_wall.*upliftLb/);
    expect(row(r, "Connection: Girder or ridge held at its bearing").status).toBe("not_checked");
    const weak = { availableLb: 100, upliftLb: 100, source: "Synthetic test strength" };
    const over = read(await roof({ spec: { design: { ...ROOF_DESIGN, connections: { rafter_wall: weak } } } }), "SR");
    expect(row(over, "Connection: Rafter to wall").status).toBe("over");
  });

  it("says uplift is not stated rather than taking it as none", async () => {
    const { uplift: _uplift, ...design } = ROOF_DESIGN;
    const r = read(await roof({ spec: { design } }), "SR");
    expect(r.items.filter((i) => i.status === "open").map((i) => i.label).join(" ")).toMatch(/uplift/i);
  });
});

describe("the model around it", () => {
  it("keeps ids over unrelated edits, and reworks the framing when the roof's walls move", async () => {
    const m = await roof();
    const r = read(m, "SR");
    expect(r.members.every((x) => x.id === cfsDeckMemberId("SR", x.key))).toBe(true);
    const far = await edit(m, (ctx) => void wall(ctx, "far", [900, 0], [990, 0], 96));
    expect(read(far, "SR").signature).toBe(r.signature);
    const gone = await edit(m, (ctx) => ctx.edit({ type: "delete_elements", ids: ["wN-1"], policy: "disconnect" } as never));
    expect([read(gone, "SR").complete, read(gone, "SR").signature === r.signature]).toEqual([false, false]);
  });

  it("saves each sloped member as a part whose steel lies exactly where it was drawn", async () => {
    const m = await roof({ form: "hip", layout: { bridging: { widthIn: 1.5, mils: 54, rowsMm: [72 * IN] }, blockingAtSupports: true } });
    const r = read(m, "SR");
    for (const x of r.members) {
      const p = cfsDeckPartPlan(x, 0);
      const t = (p.rotationDeg * Math.PI) / 180;
      const corners = (p.geometry as readonly { profile: readonly [number, number][]; z: number; height: number }[]).map((g) => g.profile.flatMap(([a, b]) => [g.z, g.z + g.height].map((z) => {
        // On its side, a part's (x, y, z) stands at (-z, y, x).
        const [lx, ly, lz] = p.mount === "on_side" ? [-z, b, a] : [a, b, z];
        return [p.position.x + lx * Math.cos(t) - ly * Math.sin(t), p.position.y + lx * Math.sin(t) + ly * Math.cos(t), p.offsetMm + lz] as const;
      })));
      x.pieces.forEach((piece, i) => {
        for (const z of [piece.z0, piece.z1]) for (const q of piece.outline) {
          const at = [q.x, q.y, pieceZ(piece, z, q)] as const;
          const near = Math.min(...corners[i]!.map((c) => Math.hypot(c[0] - at[0], c[1] - at[1], c[2] - at[2])));
          if (near > 0.05) throw new Error(`${x.key} piece ${i} is ${near} mm off`);
        }
      });
    }
    const saved = await edit(m, (ctx) => void structural.saveSteelRoof(ctx, "RF"));
    expect(savedCfsDeckPartIds(saved.elements, "SR")).toHaveLength(r.members.length);
    expect(read(saved, "SR")).toMatchObject({ saved: true, stale: false });
    const again = await edit(saved, (ctx) => void structural.saveSteelRoof(ctx, "RF"));
    expect(Object.keys(again.elements).sort()).toEqual(Object.keys(saved.elements).sort());
  });

  it("finds a beam through the rafters, and not the walls they bear on", async () => {
    const m = await edit(await roof(), (ctx) => void building.beam(ctx, { id: "BX", level: "L1", from: { x: ft(4), y: ft(6) }, to: { x: ft(12), y: ft(6) }, width: inch(5.5), depth: inch(6), material: "architecture.wood", baseOffset: inch(133) } as never));
    const res = await run(m, (ctx) => ctx.report("clashes", checks.clashes(ctx, { onlyRules: [CFS_DECK_CLASH_RULE_ID] })));
    const found = res.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[] }[];
    expect(found.map((f) => [...f.elementIds].sort())).toEqual([["BX", "SR"]]);
  });

  it("prints cut slopes as the model's drawings do, and pieces that read the same as one row", async () => {
    const m = await roof();
    const cuts = async (model: typeof m) => {
      const sheet = cfsDeckSheet(model, { subjectId: "SR" } as never);
      if ("refused" in sheet) throw new Error(sheet.refused);
      return (sheet.sections?.find((s) => s.title === "Cut list")?.rows ?? []).map((r) => [r[1], r[3], r[4]]);
    };
    const inMetric = await edit(m, (ctx) => void building.setUnitSystem(ctx, "metric"));
    expect((await cuts(m)).filter(([use]) => use === "rafter")).toEqual([["rafter", "6/12", "32"]]);
    expect((await cuts(inMetric)).filter(([use]) => use === "rafter")).toEqual([["rafter", "26.6°", "32"]]);
    expect(JSON.stringify(await cuts(inMetric))).not.toContain("/12");
    expect((await cuts(inMetric)).filter(([use]) => use === "post").every(([, slope]) => slope === "-")).toBe(true);

    // Either side of 2 in 12, where a metric drawing changes from percent to degrees: the list keeps the roof's own slope.
    const [rafter] = read(m, "SR").members.filter((x) => x.role === "rafter");
    if (!rafter) throw new Error("no rafter");
    const mixed = cfsDeckCutList([{ ...rafter, slope: 0.16666 }, { ...rafter, slope: 2 / 12 }, { ...rafter, slope: -2 / 12 + 1e-13 }]);
    expect(steelCutRows(mixed, "metric").map((r) => r.slice(3))).toEqual([["16.67%", "1"], ["9.5°", "2"]]);
    expect(steelCutRows(mixed, "imperial").map((r) => r.slice(3))).toEqual([["2/12", "3"]]);
    const square = mixed[0]!;
    const skewCuts = [square, { ...square, skewDeg: [0, 18.4] as const }];
    for (const units of ["imperial", "metric"] as const) {
      expect(steelCutRows(skewCuts, units).map((r) => r.slice(-2))).toEqual([["-", "1"], ["0° / 18.4°", "1"]]);
    }
  });

  it("prints its loads, checks and open items, and gives a guest the drawing alone", async () => {
    const m = await roof();
    const sheet = cfsDeckSheet(m, { subjectId: "SR" } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    const words = JSON.stringify(sheet.sections);
    for (const w of ["Net uplift", "NOT CHECKED", "Load brought to each support", "6/12"]) expect(words).toContain(w);
    const guest = playCopy(m).model;
    expect(JSON.stringify(guest.elements)).not.toMatch(/Synthetic|0\.6D|patternPsf|fyKsi/);
    const theirs = read(guest, "SR");
    expect(theirs.members.map((x) => [x.key, x.pieces])).toEqual(read(m, "SR").members.map((x) => [x.key, x.pieces]));
    expect(codes(theirs)).toEqual(expect.arrayContaining(["no-loads"]));
  });

  it("frames steel rafters on a catalogue-only steel beam type, tracks typeId in dependsOn, and names colliding beams as beams", async () => {
    const build = (beamId: string) => roof({
      walls: (ctx) => {
        wall(ctx, "wS", [0, 2.75], [360, 2.75], EAVE_WALL);
        ctx.edit({ type: "create_element_type", typeId: "BT1", name: "Steel eave beam", forKinds: ["beam"], values: { "struct.section": "W8X31" } });
        // W8X31 has an 8.0 in. flange: centered at y = 284 in., its outer face lands at y = 288 in. (exact unnotched CFS seat).
        building.beam(ctx, { id: beamId, level: "L1", classId: "struct.beam_steel", typeId: "BT1", from: { x: inch(0), y: inch(284) }, to: { x: inch(360), y: inch(284) }, baseOffset: inch(EAVE_WALL) });
      },
      layout: { supports: ["wS-1", beamId] },
    });
    const m = await build("SB1");
    const r = read(m, "SR");
    expect(errorsOf(r)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.dependsOn).toEqual(expect.arrayContaining(["SB1", "BT1"]));
    expect(r.members.find((x) => x.key === "R5-f1")?.supports.map((s) => s.id)).toEqual(["SB1", "RB1"]);

    // Changing the beam type's catalogue section updates the signature (flange width changes from W8X31 to W12X26).
    const retyped = await edit(m, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: ["BT1"], values: { "struct.section": "W12X26" } }); });
    const after = read(retyped, "SR");
    expect(after.complete).toBe(true);
    expect(after.signature).not.toBe(r.signature);
    expect(after.dependsOn).toEqual(expect.arrayContaining(["SB1", "BT1"]));

    // Clearing the beam type's section fails framing while keeping BT1 in dependsOn so restoring it invalidates caches.
    const cleared = await edit(m, (ctx) => { ctx.edit({ type: "set_element_values", elementIds: ["BT1"], values: { "struct.section": null } }); });
    const bad = read(cleared, "SR");
    expect(bad.complete).toBe(false);
    expect(errorsOf(bad).join(" ")).toMatch(/beam SB1 has no section size to bear on/);
    expect(bad.dependsOn).toEqual(expect.arrayContaining(["SB1", "BT1"]));

    const collided = read(await build("H1"), "SR");
    expect(collided.complete).toBe(false);
    expect(errorsOf(collided).join(" ")).toMatch(/Beam H1 has the name of a member of this framing\. Give the beam another id\./);
  });
});
