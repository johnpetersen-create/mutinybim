import { playCopy } from "@permitzip/bim-kernel";
import { building, checks, routes, structural, type SteelFloorSpec } from "@permitzip/bim-script";
import { CFS_DECK_CLASH_RULE_ID, cfsPieceConvex } from "../src/cfs/cfs-deck-lint";
import { webCrippling } from "../src/cfs/cfs-strength";
import { parseCfsDesignation } from "../src";
import { DESIGN, edit, errorsOf, floor, ft, IN, inch, read, row, run } from "./fixtures/steel-deck";

const HOLES = { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10, bearingClearIn: 6 };
const plain = (more: Partial<NonNullable<SteelFloorSpec["layout"]>> = {}, spec: Partial<SteelFloorSpec> = {}) => floor({ holes: [], layout: more, spec: { design: DESIGN, ...spec } });
const joist = (m: Awaited<ReturnType<typeof floor>>) => { const r = read(m, "SF"); const j = r.members.find((x) => x.key === "J5:1") ?? r.members.filter((x) => x.role === "joist")[4]; if (!j) throw new Error("no joist"); return j; };
const area = (ps: readonly { readonly outline: readonly { readonly x: number; readonly y: number }[]; readonly z0: number; readonly z1: number }[]) => ps.reduce((sum, p) => {
  const ring = p.outline.reduce((a, q, i) => { const n = p.outline[(i + 1) % p.outline.length] ?? q; return a + q.x * n.y - n.x * q.y; }, 0);
  return sum + (Math.abs(ring) / 2) * (p.z1 - p.z0);
}, 0);

describe("punched floor joists", () => {
  it("puts the holes where they are stated, and takes just that steel out", async () => {
    const m = await plain({ punchouts: HOLES });
    expect(errorsOf(read(m, "SF")).filter((e) => !e.startsWith("design-over"))).toEqual([]);
    const j = joist(m);
    // 16 ft less two rim webs: 24, 48 ... 168 in from its start, each 10 in clear of the ends and 6 in of the walls.
    expect(j.punchoutsMm).toEqual([24, 48, 72, 96, 120, 144, 168].map((x) => expect.closeTo(x * IN, 1)));
    const shape = parseCfsDesignation("1000S162-54"); if (!shape.ok) throw new Error(shape.reason);
    const solid = joist(await plain());
    expect(area(solid.pieces) - area(j.pieces)).toBeCloseTo(7 * 1.5 * 4 * shape.shape.thicknessIn * IN ** 3, 0);
    for (const role of ["rim_track", "blocking", "strap"]) expect(read(m, "SF").members.filter((x) => x.role === role && x.punchoutsMm)).toEqual([]);
  });

  it("leaves out a hole too near an interior bearing, and says so", async () => {
    const walls = (c: Parameters<NonNullable<Parameters<typeof floor>[0]>["walls"] & object>[0]) => {
      for (const [id, x] of [["wW", 2.75], ["wM", 96], ["wE", 189.25]] as const) building.wall(c, { id, level: "L1", from: { x: inch(x), y: inch(0) }, to: { x: inch(x), y: inch(144) }, thickness: inch(5.5), height: inch(109.25) } as never);
    };
    const m = await floor({ holes: [], walls, layout: { supports: ["wW-1", "wM-1", "wE-1"], continuous: true, punchouts: HOLES }, spec: { design: DESIGN } });
    expect(joist(m).punchoutsMm).toEqual([24, 48, 72, 120, 144, 168].map((x) => expect.closeTo(x * IN, 1)));
    expect(read(m, "SF").findings.find((f) => f.code === "punchouts-left-out")?.message).toMatch(/within 10 in of a joist's end or 6 in of a bearing/);
  });

  it("checks the joist with its holes, by their real distance to the bearing", async () => {
    const [solid, punched] = [row(read(await plain(), "SF"), "Joists"), row(read(await plain({ punchouts: { ...HOLES, firstIn: 17.5 } }), "SF"), "Joists")];
    const of = (r: typeof solid, key: string) => { const c = r.checks.find((x) => x.key === key); if (!c?.capacity) throw new Error(`${key}: ${r.why}`); return c.capacity; };
    // The web counts thinner against distortional buckling beside a hole. It is enough to put this joist over.
    expect(of(punched, "sagging") / of(solid, "sagging")).toBeCloseTo(63.75 / 67.417, 3);
    expect([solid.status, punched.status]).toEqual(["ok", "over"]);
    // G3 takes nothing off here: the web beside so small a hole is over 54 thicknesses.
    expect(of(punched, "shear")).toBe(of(solid, "shear"));
    expect(of(punched, "deflection")).toBe(of(solid, "deflection"));
    // G6 by hand, the first hole's edge 15.5 in from the end: 1.01 - 0.325 d0/h + 0.083 x/h.
    const shape = parseCfsDesignation("1000S162-54"); if (!shape.ok) throw new Error(shape.reason);
    const h = shape.shape.depthIn - 2 * (shape.shape.radiusIn + shape.shape.thicknessIn);
    const bearing = joist(await plain()).supports[0]!.bearingMm / IN;
    const bare = webCrippling(shape.shape, { fyKsi: 50, fuKsi: 65 }, bearing, "end-one-flange"); if (!bare.ok) throw new Error(bare.reason);
    expect(of(punched, "support_1") / of(solid, "support_1")).toBeCloseTo(Math.min(1, 1.01 - (0.325 * 1.5) / h + (0.083 * (15.5 - bearing)) / h), 3);
  });

  it("draws none past the standard's limits", async () => {
    const m = await plain({ punchouts: { ...HOLES, spacingIn: 24, lengthIn: 4.5, widthIn: 2.5 }, joist: "400S162-54", rim: "400T200-54" });
    expect(errorsOf(read(m, "SF")).join()).toMatch(/deeper than half the web/);
    expect(joist(m).punchoutsMm).toBeUndefined();
  });

  it("lets a pipe through a punchout, and not beside it", async () => {
    const pipe = (id: string, xIn: number) => (ctx: Parameters<Parameters<typeof edit>[1]>[0]) => routes.along(ctx, { id, level: "L1", domain: "duct", size: routes.round(inch(1)), height: inch(114.25), system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: inch(xIn), y: ft(1) }, { x: inch(xIn), y: ft(11) }] });
    const base = await plain({ punchouts: HOLES });
    const at = joist(base).a.x / IN;
    const m = await edit(base, (ctx) => { pipe("clear", at + 48)(ctx); pipe("steel", at + 60)(ctx); });
    const res = await run(m, (ctx) => ctx.report("clashes", checks.clashes(ctx, { onlyRules: [CFS_DECK_CLASH_RULE_ID] })));
    const found = (res.output.report?.find((x) => x.label === "clashes")?.value as readonly { elementIds: string[] }[]).flatMap((f) => f.elementIds.filter((x) => x !== "SF"));
    expect([found.some((x) => x.startsWith("steel")), found.some((x) => x.startsWith("clear"))]).toEqual([true, false]);
    expect(joist(m).pieces.map(cfsPieceConvex).length).toBeGreaterThan(5);
  });

  it("makes an acceptance stale, and a guest sees the same holes", async () => {
    const m = await plain({ punchouts: HOLES });
    expect(read(m, "SF").digest).not.toBe(read(await plain(), "SF").digest);
    expect(joist(playCopy(m).model).pieces).toEqual(joist(m).pieces);
    const saved = await edit(m, (ctx) => void structural.saveSteelFloor(ctx, "SF"));
    expect(read(saved, "SF")).toMatchObject({ saved: true, stale: false });
  });
});
