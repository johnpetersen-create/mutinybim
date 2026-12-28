/**
 * @jest-environment node
 *
 * A polygon footing (`struct.footing_outline`) leaves in an IFC file as its outline extruded, and comes back as the
 * editable native footing it was: same corners, depth, turn, level offset, mark, material and IFC identity. Only a
 * footing that states its own outline AND whose drawn body is exactly that outline converts. A footing from another
 * tool (no statement) or one whose statement disagrees with its body stays linked, with the reason.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, elementsAabb, measuredValue, landImport, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";

const PROJECT = { id: "6b1d0c2e-3f4a-4b5c-8d9e-0a1b2c3d4e5f", name: "Synthetic polygon footing" };
const READ = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["structure"] } as const;
const emptyModel = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
type Footing = Extract<BimElement, { kind: "component" }>;

const source = createShowcaseDemoModel("import-polygon-footing");
const exported = exportIfc({ model: source, project: PROJECT, timeStamp: "2026-12-02T00:00:00" });
const lShape = source.elements["s505-lshape"] as Footing;

function bringBack(text: string) {
  const plan = importIfc(text, { model: emptyModel(), ...READ });
  const model = withUpgradePolicy(() => true, () => landImport(emptyModel(), plan.records)).model;
  const guid = exported.report.globalIds["s505-lshape"]!;
  const back = Object.values(model.elements).find((e): e is Footing => e.kind === "component" && e.category === "footing" && "provenance" in e && e.provenance?.ifcGlobalId === guid);
  const linked = plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
  return { plan, model, back, linked };
}
const box = (m: ModelState, id: string) => {
  const b = elementsAabb(m, [id]);
  return b ? [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map((n) => Math.round(n)) : null;
};

describe("an exported polygon footing comes back native and editable", () => {
  it("is a stated-outline footing before export (the premise)", () => {
    expect(typeof lShape.values?.["struct.footing_outline"]).toBe("string");
  });

  const result = bringBack(exported.text);

  it("lands as a native footing, not linked, with its original's IFC identity", () => {
    expect(result.back).toBeDefined();
    expect(result.linked.filter((r) => /rectangular block/.test(r))).toHaveLength(0);
  });

  it("keeps its outline, thickness, mark, material, turn and place", () => {
    const back = result.back!;
    expect(JSON.parse(back.values?.["struct.footing_outline"] as string)).toEqual(JSON.parse(lShape.values?.["struct.footing_outline"] as string));
    expect(back.values?.["struct.footing_thickness_mm"]).toBe(lShape.values?.["struct.footing_thickness_mm"] ?? back.values?.["struct.footing_thickness_mm"]);
    expect(back.values?.mark).toBe(lShape.values?.mark);
    expect(back.values?.["material.id"]).toBe(lShape.values?.["material.id"]);
    expect(back.rotationDeg).toBeCloseTo(lShape.rotationDeg, 2);
    expect(back.position.x).toBeCloseTo(lShape.position.x, 0);
    expect(back.position.y).toBeCloseTo(lShape.position.y, 0);
    expect(back.placement?.kind === "point" && lShape.placement?.kind === "point" ? back.placement.offsetMm : null).toBeCloseTo(lShape.placement?.kind === "point" ? lShape.placement.offsetMm : NaN, 0);
  });

  it("is drawn exactly where its original is", () => {
    expect(box(result.model, result.back!.id)).toEqual(box(source, "s505-lshape"));
  });

  it("can be edited and written out again: the second round trip is stable", () => {
    const back = result.back!;
    const again = exportIfc({ model: result.model, project: PROJECT, timeStamp: "2026-12-02T00:00:00" });
    const plan = importIfc(again.text, { model: emptyModel(), ...READ });
    const landed = withUpgradePolicy(() => true, () => landImport(emptyModel(), plan.records)).model;
    const twice = Object.values(landed.elements).find((e): e is Footing => e.kind === "component" && e.category === "footing" && e.values?.mark === back.values?.mark);
    expect(twice?.values?.["struct.footing_outline"]).toBe(back.values?.["struct.footing_outline"]);
  });
});

describe("a strip cut to another shape by the footings it butts to, and a curved one", () => {
  const { model: landed } = bringBack(exported.text);
  const pair = (id: string) => {
    const back = Object.values(landed.elements).find((e): e is Footing => e.kind === "component" && "provenance" in e && e.provenance?.ifcGlobalId === exported.report.globalIds[id]);
    if (!back) throw new Error(`${id} didn't come back native`);
    return { was: source.elements[id] as Footing, back, corners: JSON.parse(String(back.values?.["struct.footing_outline"])) as number[][] };
  };
  const area = (p: number[][]) => Math.abs(p.reduce((s, [x = 0, y = 0], i) => { const [u = 0, v = 0] = p[(i + 1) % p.length] ?? []; return s + x * v - u * y; }, 0)) / 2;

  it("comes back as the concrete it was drawn with, not its outline before the cut", () => {
    // S-624's west strip runs beside the end of the one it butts to and 9.258 mm past it: a full-width run, a half-width neck and a lip.
    const { was, back, corners } = pair("s617-f-west");
    expect(was.values?.["struct.footing_outline"]).toBeUndefined();
    expect(corners).toHaveLength(8);
    expect(area(corners)).toBeCloseTo((6908.8 + 9.258) * 406.4 + 406.4 * 203.2, -1);
    expect(box(landed, back.id)).toEqual(box(source, was.id));
  });

  it("keeps a curved edge as an arc, and refuses one that isn't the arc drawn", () => {
    const { was, back } = pair("s617-f-bay");
    expect(back.values?.["struct.footing_outline"]).toBe(was.values?.["struct.footing_outline"]);
    expect(box(landed, back.id)).toEqual(box(source, was.id));
    const flatter = exported.text.replace("-0.403607291", "-0.3");
    expect(flatter).not.toBe(exported.text);
    expect(bringBack(flatter).linked.some((r) => /statement and the body disagree|corners/.test(r))).toBe(true);
  });
});

describe("a footing that does not prove its outline stays linked", () => {
  const pset = /('FootingOutline',\$,IFCLABEL\(')([^']*)('\))/g;

  it("another tool's L-shaped footing (no stated outline) is not converted on its shape alone", () => {
    const stripped = exported.text.replace(pset, "'OtherNote',$,IFCLABEL('$2$3");
    expect(stripped).not.toBe(exported.text);
    const { back, linked } = bringBack(stripped);
    expect(back).toBeUndefined();
    expect(linked.some((r) => /rectangular block/.test(r))).toBe(true);
  });

  it("a stated outline that disagrees with its body is refused, naming the disagreement", () => {
    const tampered = exported.text.replace(pset, (_m, a: string, text: string, z: string) => `${a}${text.replace("-609.6", "-100.6")}${z}`);
    expect(tampered).not.toBe(exported.text);
    const { back, linked } = bringBack(tampered);
    expect(back).toBeUndefined();
    expect(linked.some((r) => /statement and the body disagree|different shapes|corners/.test(r))).toBe(true);
  });

  it("a statement that is not an outline at all is refused", () => {
    const junk = exported.text.replace(pset, (_m, a: string, _t: string, z: string) => `${a}not json${z}`);
    const { back, linked } = bringBack(junk);
    expect(back).toBeUndefined();
    expect(linked.some((r) => /not valid JSON/.test(r))).toBe(true);
  });
});

describe("a footing with a stepped bottom (different thickness joined)", () => {
  const t1 = (lShape.values?.["struct.footing_thickness_mm"] as number | undefined) ?? 457.2;
  const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const steppedModel = (): ModelState => {
    const stepped: Footing = {
      ...lShape,
      id: "stepped-1" as Footing["id"],
      values: {
        ...lShape.values,
        mark: "FS1",
        "struct.footing_outline": JSON.stringify(rect(-1000, -500, 1000, 500)),
        "struct.footing_steps": JSON.stringify([
          { thicknessMm: t1, outlines: [rect(-1000, -500, 1000, 500)] },
          { thicknessMm: t1 + 200, outlines: [rect(-500, -500, 500, 500)] },
        ]),
        "struct.footing_thickness_mm": t1 + 200,
      },
    };
    return { ...source, elements: { ...source.elements, [stepped.id]: stepped } };
  };
  const steppedExport = exportIfc({ model: steppedModel(), project: PROJECT, timeStamp: "2026-12-21T00:00:00" });

  const guid = steppedExport.report.globalIds["stepped-1"];
  if (!guid) throw new Error("Missing exported stepped footing ID");

  it("is written with its steps stated and as two stacked solids, not one uniform block", () => {
    expect(steppedExport.text).toContain("FootingSteps");
    expect(guid).toBeDefined();
    // Two extruded solids of the one product, 457.2 + 200 mm deep in all.
    const body = steppedExport.text.match(/IFCEXTRUDEDAREASOLID/g)?.length ?? 0;
    const plain = exported.text.match(/IFCEXTRUDEDAREASOLID/g)?.length ?? 0;
    expect(body - plain).toBeGreaterThanOrEqual(2);
  });

  it("keeps the original thicknesses, turn, volume and placement when every layer agrees", () => {
    const plan = importIfc(steppedExport.text, { model: emptyModel(), ...READ });
    const model = withUpgradePolicy(() => true, () => landImport(emptyModel(), plan.records)).model;
    const back = Object.values(model.elements).find((e): e is Footing => e.kind === "component" && e.category === "footing" && e.provenance?.ifcGlobalId === guid);
    if (!back) throw new Error("Missing native stepped footing");
    const original = steppedModel();
    const before = original.elements["stepped-1"];
    expect(back.values?.["struct.footing_steps"]).toEqual(before?.kind === "component" && before.values?.["struct.footing_steps"]);
    expect(back.rotationDeg).toBeCloseTo(lShape.rotationDeg, 2);
    expect(box(model, back.id)).toEqual(box(original, "stepped-1"));
    expect(measuredValue(model.elements, back.id, "qto.volume")).toBeCloseTo((2 * t1 + 200) / 1000, 6);
  });

  it("keeps a stepped bottom linked when its lower layer moves, even at identical total volume and bounds", () => {
    const shifted = steppedExport.text.replace(JSON.stringify(rect(-500, -500, 500, 500)), JSON.stringify(rect(-400, -500, 600, 500)));
    expect(shifted).not.toBe(steppedExport.text);
    for (const text of [shifted, steppedExport.text.replaceAll("'FootingSteps'", "'OtherNote'")]) {
      const plan = importIfc(text, { model: emptyModel(), ...READ });
      expect(plan.converted.has(guid)).toBe(false);
      expect(plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason))).toContainEqual(expect.stringMatching(/drawn layers differ/));
    }
  });
});
