/**
 * @jest-environment node
 *
 * The finish of a pipe or duct fitting. A person or a script gives a fitting a material the way they give one to a
 * straight, and takes it off again. A fitting with none of its own looks like the runs it joins when those agree;
 * when they disagree, or one has none, it stays as it was (its system's color). That is worked out on read, so
 * nothing is stored on a fitting nobody painted and existing models need no edit.
 *
 * Fails on the previous code: a fitting refused every material ("is a run fitting; classes are for ..."), and an
 * elbow between two painted straights resolved to no material and exported in its system's color.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  FITTING_FINISH_FEATURE,
  asElementId,
  elementTypeValue,
  fittingsShowingFinishOf,
  instanceMaterialId,
  resolveElementSurfaceMaterial,
  threeWayMerge,
  validateModel,
  type BimElement,
  type ElementAt,
  type ModelState,
  type RunFitting,
} from "../src";
import { extractExportScene } from "../src/formats";
import { withModelStatePacks } from "../src/packs";
import { element, twoLevels, type Log } from "./a13a-fixtures";

beforeAll(() => {
  installFirstPartyAddOns();
});

const FT = 304.8;
const WHITE = "project.white_pvc";
const GALV = "project.galvanized";
const PIPE = { shape: "pipe", nominalMm: 25.4, material: "pvc" } as const;
const DUCT = { shape: "rect", width: 355.6, height: 254 } as const;
const COND = { id: "sys-cond", kind: "condensate", name: "Condensate 1" } as const;
const SUPPLY = { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" } as const;

/** An L of pipe (`P-s1`, elbow, `P-s2`) and an L of duct (`D-s1`, elbow, `D-s2`), with two materials of the model's own. */
function ells(): Log {
  const m = twoLevels("run-fitting-finish");
  m.ok({ type: "save_catalog_entry", entry: { type: "material", id: WHITE, name: "White PVC", category: "plastic", color: "#f4f4f2", roughness: 0.5 } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material", id: GALV, name: "Galvanized steel", category: "metal", color: "#b9bec2", roughness: 0.4, metalness: 0.8 } });
  m.ok({ type: "route_run", idPrefix: "P", levelId: "L1", domain: "pipe", size: PIPE, system: COND, elevationMm: 2700, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] });
  m.ok({ type: "route_run", idPrefix: "D", levelId: "L1", domain: "duct", size: DUCT, system: SUPPLY, elevationMm: 3000, points: [{ x: 0, y: 9000 }, { x: 12 * FT, y: 9000 }, { x: 12 * FT, y: 9000 + 12 * FT }] });
  return m;
}

const paint = (m: Log, ids: readonly string[], materialId: string | null) => m.ok({ type: "set_element_values", elementIds: ids, values: { "material.id": materialId } });
const fittings = (m: ModelState, prefix: string): RunFitting[] => Object.values(m.elements).filter((el): el is RunFitting => el.kind === "run_fitting" && el.id.startsWith(prefix));
function elbow(m: Log, prefix: string): string {
  const found = fittings(m.head, `${prefix}-`).filter((f) => f.fittingType === "elbow");
  if (found.length !== 1 || !found[0]) throw new Error(`expected one elbow on ${prefix}, found ${found.length}`);
  return found[0].id;
}
const shown = (m: ModelState, id: string): string | null => withModelStatePacks(m, () => resolveElementSurfaceMaterial(m, element(m, id))?.id ?? null);
/** The color the mesh export (GLB, OBJ) gives an element: the reader every exporter shares. */
function exportedColor(m: ModelState, id: string): string | undefined {
  const scene = extractExportScene(m, { kind: "elements", ids: [asElementId(id)] });
  const node = scene.nodes[0];
  return node ? scene.materials[node.materialIndex]?.hexColor : undefined;
}
const at = (m: ModelState): ElementAt => (id) => m.elements[id] ?? null;

describe("a fitting without a finish of its own", () => {
  it.each([["P", WHITE, "#f4f4f2"], ["D", GALV, "#b9bec2"]])("%s: looks like the two straights it joins when they agree, on screen and in an export", (prefix, materialId, color) => {
    const m = ells();
    const id = elbow(m, prefix);
    const plain = exportedColor(m.head, id);
    expect(shown(m.head, id)).toBeNull();
    expect(plain).not.toBe(color);
    paint(m, [`${prefix}-s1`, `${prefix}-s2`], materialId);
    expect(shown(m.head, id)).toBe(materialId);
    expect(exportedColor(m.head, id)).toBe(color);
    // Worked out on read: the elbow's own record is untouched.
    expect(element(m.head, id)).not.toHaveProperty("values");
  });

  it("keeps its look when the straights disagree, when one has no finish, and when a finish isn't in the model", () => {
    const m = ells();
    const id = elbow(m, "P");
    const plain = exportedColor(m.head, id);
    paint(m, ["P-s1"], WHITE);
    expect(shown(m.head, id)).toBeNull();
    paint(m, ["P-s2"], GALV);
    expect(shown(m.head, id)).toBeNull();
    expect(exportedColor(m.head, id)).toBe(plain);
    paint(m, ["P-s1", "P-s2"], "project.not_here");
    expect(shown(m.head, id)).toBeNull();
  });

  it("follows the trunk and the branch it joins, and a cap follows its one run", () => {
    const m = ells();
    m.ok({ type: "route_run", idPrefix: "B", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 203.2 }, system: SUPPLY, elevationMm: 3000, points: [{ x: 6 * FT, y: 9000 }, { x: 6 * FT, y: 9000 - 8 * FT }], from: { kind: "run_branch", segmentId: "D-s1" }, capEnd: true });
    const tap = fittings(m.head, "B-").find((f) => f.host);
    const cap = fittings(m.head, "B-").find((f) => f.fittingType === "cap");
    if (!tap || !cap) throw new Error("expected a tap and a cap");
    paint(m, ["B-s1"], GALV);
    expect([shown(m.head, tap.id), shown(m.head, cap.id)]).toEqual([null, GALV]);
    paint(m, ["D-s1"], GALV);
    expect(shown(m.head, tap.id)).toBe(GALV);
    // The tap reads the trunk through its host, so the trunk names it as one to redraw.
    expect(fittingsShowingFinishOf(m.head.elements, asElementId("D-s1"))).toEqual(expect.arrayContaining([tap.id]));
  });

  it("counts only the fittings in a joint, from either painted end", () => {
    const m = ells();
    paint(m, ["P-s1", "P-s2"], WHITE);
    const e = element(m.head, elbow(m, "P"));
    const right = element(m.head, "P-s2");
    if (e.kind !== "run_fitting" || right.kind !== "run_segment") throw new Error("expected an elbow and a straight");
    const a = e.ports.find(p => p.link?.elementId === "P-s1");
    const b = e.ports.find(p => p.link?.elementId === right.id);
    if (!a || !b) throw new Error("expected both elbow ports");
    const joint = (count: number): ModelState => {
      const elements: Record<string, BimElement> = { ...m.head.elements };
      const id = (i: number) => i === 0 ? e.id : asElementId(`joint-${i}`);
      for (let i = 0; i < count; i++) {
        elements[id(i)] = { ...e, id: id(i), ports: [
          i === 0 ? a : { ...a, link: { elementId: id(i - 1), port: b.id } },
          i === count - 1 ? b : { ...b, link: { elementId: id(i + 1), port: a.id } },
        ] };
      }
      elements[right.id] = { ...right, links: { ...right.links, start: { elementId: id(count - 1), port: b.id } } };
      return { ...m.head, elements };
    };
    const atLimit = joint(32);
    expect(shown(atLimit, e.id)).toBe(WHITE);
    expect(shown(atLimit, "joint-31")).toBe(WHITE);
    expect(shown(joint(33), e.id)).toBeNull();
  });

  it("sees through a fitting joined straight to it, and stops at one with its own finish", () => {
    const m = ells();
    const id = elbow(m, "P");
    paint(m, ["P-s1", "P-s2"], WHITE);
    // Put a second plain fitting between the elbow and P-s2, as a reducer set on an elbow is.
    const e = element(m.head, id) as RunFitting;
    const s2 = element(m.head, "P-s2");
    if (s2.kind !== "run_segment") throw new Error("expected a straight");
    const far = e.ports.find((p) => p.link?.elementId === "P-s2");
    if (!far) throw new Error("expected the elbow on P-s2");
    const reducer = { ...e, id: asElementId("R"), fittingType: "transition", ports: [{ ...far, id: "a", link: { elementId: e.id, port: far.id } }, { ...far, id: "b" }] } as RunFitting;
    const chained = (extra: Partial<RunFitting>): ModelState => ({
      ...m.head,
      elements: { ...m.head.elements, [e.id]: { ...e, ports: e.ports.map((p) => (p.id === far.id ? { ...p, link: { elementId: reducer.id, port: "a" } } : p)) }, "P-s2": { ...s2, links: { ...s2.links, start: { elementId: reducer.id, port: "b" } } }, R: { ...reducer, ...extra } as BimElement },
    });
    expect([shown(chained({}), id), shown(chained({}), "R")]).toEqual([WHITE, WHITE]);
    expect(shown(chained({ values: { "material.id": GALV } }), id)).toBeNull();
    expect(fittingsShowingFinishOf(chained({}).elements, asElementId("P-s2"))).toEqual(expect.arrayContaining(["R", id]));
    expect(fittingsShowingFinishOf(chained({ values: { "material.id": GALV } }).elements, asElementId("P-s2"))).not.toContain(id);
  });
});

describe("a finish set on a fitting", () => {
  it("is set and cleared as on a straight, wins over its runs, and reads back by its key", () => {
    const m = ells();
    const id = elbow(m, "P");
    paint(m, ["P-s1", id, "P-s2"], WHITE);
    expect(element(m.head, id)).toMatchObject({ values: { "material.id": WHITE } });
    paint(m, [id], GALV);
    expect([shown(m.head, id), shown(m.head, "P-s1")]).toEqual([GALV, WHITE]);
    expect(elementTypeValue(m.head.elements, element(m.head, id), "material.id")).toBe(GALV);
    expect(validateModel(m.head)).toEqual([]);
    paint(m, [id], null);
    // Cleared, the record is as it was drawn, and the elbow follows its runs again.
    expect(element(m.head, id)).not.toHaveProperty("values");
    expect(shown(m.head, id)).toBe(WHITE);
  });

  it("takes only its material and texture: other values, a class and a lock are still refused in words", () => {
    const m = ells();
    const id = elbow(m, "D");
    m.ok({ type: "set_element_values", elementIds: [id], values: { "material.uv_scale_u": 2, "material.planar_reflection": false } });
    expect(m.refused({ type: "set_element_values", elementIds: [id], values: { mark: "E-1" } })).toMatch(/only a material and its texture/);
    expect(m.refused({ type: "set_element_values", elementIds: [id], values: { "material.id": 7 } })).toMatch(/must be text/);
    expect(m.refused({ type: "set_element_class", elementIds: [id], classId: "mep.run_fitting" })).toMatch(/classes are for/);
  });

  it("isn't written while a connected peer is an older version, and the runs still take theirs", () => {
    const m = ells();
    const id = elbow(m, "P");
    const older = (f: string) => f !== FITTING_FINISH_FEATURE;
    expect(m.refused({ type: "set_element_values", elementIds: [id], values: { "material.id": WHITE } }, older)).toMatch(/older version/);
    expect(element(m.head, id)).not.toHaveProperty("values");
    m.ok({ type: "set_element_values", elementIds: ["P-s1", "P-s2"], values: { "material.id": WHITE } }, older);
    expect(shown(m.head, id)).toBe(WHITE);
  });

  it("a material a fitting names can't be deleted, and a rename carries it", () => {
    const m = ells();
    const id = elbow(m, "P");
    paint(m, [id], WHITE);
    expect(m.refused({ type: "delete_catalog_entry", entryType: "material", name: WHITE })).toMatch(/used by/);
    m.ok({ type: "save_catalog_entry", replaces: WHITE, entry: { type: "material", id: "project.pvc_sch40", name: "White PVC", category: "plastic", color: "#f4f4f2", roughness: 0.5 } });
    expect(instanceMaterialId(element(m.head, id))).toBe("project.pvc_sch40");
  });
});

describe("a finish set on a fitting is kept", () => {
  const painted = () => {
    const m = ells();
    const ids = { pipe: elbow(m, "P"), duct: elbow(m, "D") };
    paint(m, [ids.pipe, ids.duct], GALV);
    return { m, ids };
  };
  const own = (m: ModelState, id: string) => instanceMaterialId(element(m, id));

  it("through a split of the run beside it", () => {
    const { m, ids } = painted();
    m.ok({ type: "split_run", idPrefix: "cut", segmentId: "P-s1", atMm: 4 * FT });
    m.ok({ type: "split_run", idPrefix: "cut2", segmentId: "D-s2", atMm: 6 * FT });
    expect([own(m.head, ids.pipe), own(m.head, ids.duct)]).toEqual([GALV, GALV]);
  });

  it("through a new family and a new size", () => {
    const { m, ids } = painted();
    m.ok({ type: "swap_fitting", fittingId: ids.duct, family: "duct.elbow.mitred_vanes" });
    expect(own(m.head, ids.duct)).toBe(GALV);
    m.ok({ type: "resize_stretch", idPrefix: "big", segmentIds: ["D-s1", "D-s2"], size: { shape: "rect", width: 508, height: 254 } });
    expect(own(m.head, ids.duct)).toBe(GALV);
  });

  it("through a move, and through a copy to another level", () => {
    const { m, ids } = painted();
    m.ok({ type: "drag_run", elementId: "P-s2", delta: { x: 2 * FT, y: 0, z: 0 } });
    expect(own(m.head, ids.pipe)).toBe(GALV);
    m.ok({ type: "copy_to_levels", ids: ["P-s1", ids.pipe, "P-s2"], targets: [{ levelId: "L2", idMap: { "P-s1": "Q-s1", [ids.pipe]: "Q-f1", "P-s2": "Q-s2" } }] });
    expect(own(m.head, "Q-f1")).toBe(GALV);
  });

  it("through undo: undoing the finish puts the plain record back, undoing a delete brings the finish back", () => {
    const m = ells();
    const id = elbow(m, "P");
    const before = element(m.head, id);
    const set = paint(m, [id], GALV);
    m.ok({ type: "undo", revision: set.revision });
    const { version: _v, authoredRev: _a, ...plain } = element(m.head, id);
    const { version: _v0, authoredRev: _a0, ...was } = before;
    expect(plain).toEqual(was);
    paint(m, [id], GALV);
    const gone = m.ok({ type: "delete_elements", ids: [id], policy: "disconnect" });
    m.ok({ type: "undo", revision: gone.revision });
    expect(own(m.head, id)).toBe(GALV);
  });

  it("through a rebase: a finish on the branch and a new family on Main both land", () => {
    const m = ells();
    const id = elbow(m, "D");
    const base = m.head;
    const branch = ells();
    paint(branch, [id], GALV);
    m.ok({ type: "swap_fitting", fittingId: id, family: "duct.elbow.mitred_vanes" });
    const plan = threeWayMerge(at(base), at(m.head), at(branch.head), [asElementId(id)], [asElementId(id)]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.writes.find((w) => w.elementId === id)?.record).toMatchObject({ family: "duct.elbow.mitred_vanes", values: { "material.id": GALV } });
  });
});
