/**
 * @jest-environment node
 *
 * Showcase S-661: a two-story steel building whose roof, floor and walls are chosen together. The loads at the
 * footings are held to a hand count, the framing is the lightest listed that passes, and a guest gets none of it.
 */
import { buildSheetSceneFor, playCopy, sheetProof, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { cfsDeckOf, cfsKeptBuilding, cfsWallOf, compareCfsBuilding, gravityTransferOf } from "@permitzip/bim-pack-structural";
import { blocksOver, GUEST_STUDY, guestStudy } from "../testing/showcase";
import { STEEL_BUILDING as B, STEEL_BUILDING_CHOICES, STEEL_BUILDING_GROUP, STEEL_BUILDING_SHEET } from "../src/seed/showcase-steel-building";

const model = guestStudy("showcase-s661", STEEL_BUILDING_GROUP);
const el = (m: ModelState, id: string): BimElement => { const e = m.elements[id]; if (!e) throw new Error(`${id} missing`); return e; };
const LBF = 4.4482216152605;

describe("Showcase S-661", () => {
  it("frames every set completely, with every check passing", () => {
    withModelStatePacks(model, () => {
      for (const id of [B.floorSet, B.roofSet]) expect(cfsDeckOf(model.elements, el(model, id), "imperial")).toMatchObject({ complete: true, engineering: "complete", unresolved: [] });
      for (const w of B.walls) {
        const r = cfsWallOf(model.elements, el(model, w.set), "imperial")!;
        expect([w.set, r.engineering, r.unresolved]).toEqual([w.set, "complete", []]);
        expect(r.design.filter((d) => d.status !== "ok")).toEqual([]);
      }
    });
  });

  it("puts on the footings what a hand count does", () => {
    const r = withModelStatePacks(model, () => gravityTransferOf(model.elements, el(model, B.path), "imperial"))!.result;
    // Roof 18 x 20 ft and floor 16 x 20 ft on plan. Walls 8 psf: two 20 ft long and 8 ft tall, two 11 ft 1.25 in tall less a 3 ft x 6 ft 8 in door and a 4 ft square window.
    const [roof, floor] = [18 * 20, 16 * 20];
    const walls = 8 * (2 * 20 * 8 + 2 * 20 * (133.25 / 12) - 3 * (80 / 12) - 16);
    const at = r.equilibrium.atFoundations;
    expect((at.dead ?? 0) / LBF).toBeCloseTo(15 * roof + 15 * floor + walls, 0);
    expect((at.floor_live ?? 0) / LBF).toBeCloseTo(40 * floor, 0);
    expect((at.snow ?? 0) / LBF).toBeCloseTo(30 * roof, 0);
    expect(r.missing).toEqual([]);
    expect(Object.values(r.equilibrium.residual).every((v) => Math.abs(v ?? 0) < 1)).toBe(true);
  });

  it("has the lightest framing listed that passes with one stud in each story, and says what that adds", () => {
    const kept = cfsKeptBuilding(el(model, B.path)).kept!;
    expect(kept).toEqual(STEEL_BUILDING_CHOICES);
    const r = withModelStatePacks(model, () => compareCfsBuilding(model.elements, el(model, B.path), kept.search, "imperial"));
    if ("refused" in r) throw new Error(r.refused);
    expect(r).toMatchObject({ outcome: "keep", current: { standing: "feasible" }, searched: { exhaustive: true } });
    expect(r.groupsAddLb).toBeGreaterThan(100);
    // Lighter choices made one set at a time don't stand together.
    const apart = r.configurations.find((c) => c.name.includes("chosen apart"))!;
    expect(apart.weightLb!).toBeLessThan(r.current.weightLb!);
    expect(apart).toMatchObject({ standing: "failed", why: expect.stringMatching(/Top track under its loads/) });
  });

  it("prints cleanly, with what was compared and what isn't worked out", () => {
    expect(sheetProof(model, STEEL_BUILDING_SHEET, { projectName: "Showcase" }).findings.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
    expect(blocksOver(model, STEEL_BUILDING_SHEET)).toEqual([]);
    const drawn = JSON.stringify(withModelStatePacks(model, () => buildSheetSceneFor(model, STEEL_BUILDING_SHEET, { projectName: "Showcase" }))).toUpperCase();
    const words = [...drawn.matchAll(/"TEXT":"([^"]*)"/g)].map((m) => m[1]).join(" ");
    for (const said of ["AS FIRST DRAWN", "IN THE MODEL", "THE SAME STUDS FOR THE LOWER WALLS", "FAILS", "LATERAL LOADS", "UPLIFT", "EQUILIBRIUM"]) expect(words).toContain(said);
  });

  it("raises no error in the model check", () => {
    const mine = new Set<string>([B.floor, B.roof, B.floorSet, B.roofSet, B.path, ...B.footings, ...B.openings, ...B.walls.flatMap((w) => [w.wall, w.set])]);
    const few = { ...model, connections: [], elements: Object.fromEntries(Object.entries(model.elements).filter(([k, e]) => mine.has(k) || e.kind === "level" || e.kind === "determination")) } as ModelState;
    const found = withModelStatePacks(few, () => { const e = new LintEngine(); e.build(few, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => mine.has(id))); });
    expect(found.filter((f) => f.severity === "error").map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
    expect(found.filter((f) => f.rule === "struct.cfs_wall_path_loads")).toEqual([]);
  });

  it("gives a guest the drawn steel, and none of the loads, choices or path", () => {
    const hidden = withModelStatePacks(model, () => playCopy(model).model);
    for (const id of [B.path, B.floorSet, ...B.walls.map((w) => w.set)]) expect(hidden.elements[id]).toBeUndefined();
    const guest = withModelStatePacks(model, () => playCopy(model, GUEST_STUDY).model);
    const sets = JSON.stringify([B.path, B.floorSet, B.roofSet, ...B.walls.map((w) => w.set)].map((id) => guest.elements[id] ?? null));
    expect(sets).not.toMatch(/cfs_building|takedown|asce7|ownWeight|throughFloor|availableLb|Synthetic|[pP]sf|carries|why/);
    withModelStatePacks(guest, () => { for (const w of B.walls) expect(cfsWallOf(guest.elements, el(guest, w.set), "imperial")?.members.length).toBeGreaterThan(10); });
  });
});
