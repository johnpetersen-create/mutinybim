/**
 * @jest-environment node
 *
 * Furniture and casework keep the height the file gives. The component rule stored only a plan box, so every piece
 * was drawn 760 mm (furniture) or 900 mm (casework) tall from its floor, whatever the file said: a 2.1 m wardrobe
 * came in as a desk, an upper cabinet sat on the floor. The rule now stores the body's height, and its base as the
 * point placement's offset; the 3D view draws that box, and IFC export writes it, so it comes back the same.
 *
 * IFC4 files (and this exporter) write furniture as IfcFurniture, a subtype of IfcFurnishingElement. Only the
 * furnishing element came in as furniture: IfcFurniture stayed linked as a generic model that can't keep its class.
 * It now comes in through the same class, and casework written as user-defined "casework" furniture comes back as
 * casework.
 *
 * Fails on main: no `height` is stored, the base is the placement's origin, exported furniture has no body, and
 * IfcFurniture stays linked.
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  componentBaseMm,
  componentHeightMm,
  elementClass,
  landImport,
  type BimElement,
  type Component,
  type ModelState,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc, importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { withModelStatePacks } from "../../bim-kernel/src/packs/scope";

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Furniture", disciplines: ["architecture"] };

function components(text: string, model: ModelState = hostModel()): { readonly plan: ReturnType<typeof importIfc>; readonly byName: (name: string) => Component } {
  const plan = importIfc(text, { ...opts, model });
  const byName = (name: string): Component => {
    const r = plan.records.find((x) => x.kind === "component" && x.typeName === name);
    if (r?.kind !== "component") throw new Error(`no component ${name}: ${JSON.stringify(plan.report.classes.map((c) => c.linked))}`);
    return r;
  };
  return { plan, byName };
}

const offsetOf = (c: Component): number | undefined => (c.placement?.kind === "point" ? c.placement.offsetMm : undefined);

describe("furniture and casework keep the file's height", () => {
  it("stores the body's height, standing on its floor", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], f.body([f.extrude(f.rect(1800, 900), 750)]));
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Wardrobe", [7000, 2000, 0], f.body([f.extrude(f.rect(1000, 600), 2100)]));
    const { byName } = components(f.text());
    expect(byName("Table")).toMatchObject({ category: "furniture", height: 750, size: { x: 1800, y: 900 } });
    expect(offsetOf(byName("Table"))).toBe(0);
    expect(byName("Wardrobe")).toMatchObject({ height: 2100 });
    expect(componentHeightMm(byName("Wardrobe"))).toBe(2100);
  });

  it("starts a piece placed above the floor at its placement, and one whose body is raised at its body", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Placed 1,400 mm up.
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Placed high", [0, 0, 1400], f.body([f.extrude(f.rect(1200, 350), 700)]));
    // Placed on the floor, its body drawn 1,400 mm up in its own frame (as many tools write an upper cabinet).
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Body high", [3000, 0, 0], f.body([f.extrude(f.rect(1200, 350), 700, f.axis3([0, 0, 1400]))]));
    const { byName } = components(f.text());
    for (const name of ["Placed high", "Body high"]) {
      const c = byName(name);
      expect(c.height).toBe(700);
      expect(offsetOf(c)).toBe(1400);
      expect(componentBaseMm(c)).toBe(1400);
    }
  });

  it("measures the base from the piece's own storey, not from project zero", () => {
    const f = IfcText.start();
    f.storey("Level 2", 3000);
    f.product("Level 2", "IFCFURNISHINGELEMENT", "Desk", [0, 0, 0], f.body([f.extrude(f.rect(1500, 750), 730)]));
    const { byName } = components(f.text(), hostModel([{ id: "L2", name: "Level 2", elevationMm: 3000 }]));
    expect(byName("Desk")).toMatchObject({ height: 730 });
    expect(offsetOf(byName("Desk"))).toBe(0);
  });

  it("reads a file in feet", () => {
    const f = IfcText.start("ft");
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Bench", [10, 5, 1.5], f.body([f.extrude(f.rect(6, 1.5), 1.5)]));
    const { byName } = components(f.text());
    expect(byName("Bench").height).toBeCloseTo(457.2, 1);
    expect(offsetOf(byName("Bench"))).toBeCloseTo(457.2, 1);
    expect(byName("Bench").size.x).toBeCloseTo(1828.8, 1);
  });

  it("keeps a body extruded downwards as tall as it is, standing on its bottom", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Hung", [0, 0, 2000], f.body([f.extrude(f.rect(600, 600), 500, null, [0, 0, -1])]));
    const { byName } = components(f.text());
    expect(byName("Hung").height).toBe(500);
    expect(offsetOf(byName("Hung"))).toBe(1500);
  });

  it("uses the body's own turn and size when the product axes differ", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const rect = f.rect(1200, 350, [250, 100], [Math.cos(Math.PI / 6), 0.5]);
    f.product("Level 1", "IFCFURNITURE", "Upper", [2000, 3000, 1400], f.body([f.extrude(rect, 700)]), ".USERDEFINED.", { objectType: "casework" });
    const c = components(f.text()).byName("casework");
    expect(c).toMatchObject({ size: { x: 1200, y: 350 }, position: { x: 2250, y: 3100 }, height: 700 });
    expect(c.rotationDeg).toBeCloseTo(30, 4);
    expect(offsetOf(c)).toBe(1400);
  });

  it("keeps unproved shapes linked instead of exporting a larger solid", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Leaning", [0, 0, 0], f.body([f.extrude(f.rect(400, 400), 1000, null, [0, 0.5, Math.cos(Math.PI / 6)])]));
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Rug", [0, 0, 0], f.body([f.extrude(f.rect(2000, 1500), 0)]));
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Negative", [0, 0, 0], f.body([f.extrude(f.rect(600, 600), -750)]));
    f.product("Level 1", "IFCFURNITURE", "Corner", [0, 0, 0], f.body([f.extrude(f.polygon([[0, 0], [1800, 0], [1800, 400], [400, 400], [400, 900], [0, 900]]), 750)]), ".DESK.");
    f.product("Level 1", "IFCFURNITURE", "Tiny", [0, 0, 0], f.body([f.extrude(f.rect(600, 600), 0.02)]), ".DESK.");
    const { plan } = components(f.text());
    expect(plan.records.filter((r) => r.kind === "component")).toEqual([]);
    const report = plan.report.classes.find((c) => c.classId === "arch.component");
    expect(report?.linked.reduce((sum, reason) => sum + reason.count, 0)).toBe(5);
    expect(report?.linked.map((l) => l.reason).join("|")).toMatch(/rectangular solid/);
  });

  it("leaves a piece taller than 100 m linked, with the reason", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Broken", [0, 0, 0], f.body([f.extrude(f.rect(600, 600), 250_000)]));
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "component")).toEqual([]);
    const linked = plan.report.classes.flatMap((c) => c.linked);
    expect(linked.map((l) => l.reason).join("|")).toMatch(/taller than a component may be/);
  });

  it("still leaves a piece with no body linked, as before", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNISHINGELEMENT", "Nothing", [0, 0, 0], null);
    const plan = importIfc(f.text(), opts);
    expect(plan.records.filter((r) => r.kind === "component")).toEqual([]);
  });

  it("takes IFC4 furniture (IfcFurniture) as furniture, and user-defined \"casework\" furniture as casework", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFURNITURE", "Chair", [0, 0, 0], f.body([f.extrude(f.rect(500, 500), 850)]), ".CHAIR.");
    f.product("Level 1", "IFCFURNITURE", "Counter", [2000, 0, 0], f.body([f.extrude(f.rect(2400, 600), 900)]), ".USERDEFINED.", { objectType: "casework" });
    f.product("Level 1", "IFCFURNITURE", "Shelf", [4000, 0, 0], f.body([f.extrude(f.rect(900, 300), 1800)]), ".USERDEFINED.", { objectType: "Library shelving" });
    const { byName } = components(f.text());
    expect(byName("Chair")).toMatchObject({ category: "furniture", height: 850 });
    // Named by the kind the file gives it.
    expect(byName("casework")).toMatchObject({ category: "casework", height: 900 });
    expect(byName("Library shelving")).toMatchObject({ category: "furniture", height: 1800 });
  });

  it("stores no height on a footing, which keeps its own rule", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    f.product("Level 1", "IFCFOOTING", "Pad", [0, 0, -400], f.body([f.extrude(f.rect(1500, 1500), 400)]), ".PAD_FOOTING.", { tag: "F-1" });
    const plan = importIfc(f.text(), { ...opts, disciplines: ["architecture", "structure"] });
    const pad = plan.records.find((r) => r.kind === "component");
    expect(pad).toMatchObject({ category: "footing" });
    expect(pad?.kind === "component" ? pad.height : "none").toBeUndefined();
  });
});

describe("furniture height through an IFC round trip", () => {
  beforeAll(() => installFirstPartyAddOns());
  const PROJECT = { id: "3a9d4c1e-2b7f-4e60-8d15-7c2e9f0b4a11", name: "Synthetic furniture heights" };
  const emptyModel = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

  function furnished(): ModelState {
    const m = twoLevels("furniture-height-round-trip");
    const put = (id: string, category: string, x: number, size: { widthMm: number; depthMm: number; heightMm?: number }, extra: Record<string, unknown> = {}, levelId = "L1") =>
      m.ok({ type: "create_element", elementId: id, levelId, kind: "component", category, label: id, placement: { kind: "point", position: { x, y: 1000 }, rotationDeg: 0 }, size, ...extra });
    put("table", "furniture", 0, { widthMm: 1800, depthMm: 900, heightMm: 740 });
    put("upper", "casework", 3000, { widthMm: 1200, depthMm: 350, heightMm: 700 }, { baseOffsetMm: 1400 });
    put("turned", "casework", 6000, { widthMm: 1200, depthMm: 600, heightMm: 900 }, { placement: { kind: "point", position: { x: 6000, y: 1000 }, rotationDeg: 30 } });
    put("upstairs", "furniture", 9000, { widthMm: 1500, depthMm: 750, heightMm: 730 }, {}, "L2");
    // An older piece with no height of its own, whose placement offset was never drawn.
    put("old", "furniture", 12000, { widthMm: 1500, depthMm: 750 }, { baseOffsetMm: 300 });
    return m.head;
  }

  function landed(model: ModelState) {
    const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" });
    const back = importIfc(out.text, { model: emptyModel(), referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture"] });
    const after = landImport(emptyModel(), back.records).model;
    const byGuid = new Map<string, BimElement>();
    for (const r of Object.values(after.elements)) if ("provenance" in r && r.provenance?.ifcGlobalId) byGuid.set(r.provenance.ifcGlobalId, r);
    const of = (id: string): Component => {
      const el = byGuid.get(out.report.globalIds[id] ?? "");
      if (el?.kind !== "component") throw new Error(`${id} did not come back as a component`);
      return el;
    };
    return { after, of };
  }

  /** The box the 3D view draws, above project zero: bottom, top, plan size. */
  function drawn(model: ModelState, c: Component) {
    const levelId = c.placement?.kind === "point" ? c.placement.levelId : undefined;
    const level = levelId ? model.elements[levelId] : undefined;
    const floor = level?.kind === "level" ? level.elevationMm : 0;
    const bottom = floor + componentBaseMm(c);
    return { bottom, top: bottom + (componentHeightMm(c) ?? 0), x: c.size.x, y: c.size.y, rotationDeg: c.rotationDeg };
  }

  const model = furnished();

  it.each(["table", "upper", "turned", "upstairs", "old"])("draws %s as the same box after export and import", (id) => {
    const { after, of } = landed(model);
    const before = model.elements[id] as Component;
    const want = drawn(model, before);
    const got = drawn(after, of(id));
    expect(got.bottom).toBeCloseTo(want.bottom, 0);
    expect(got.top).toBeCloseTo(want.top, 0);
    expect(got.x).toBeCloseTo(want.x, 0);
    expect(got.y).toBeCloseTo(want.y, 0);
    expect(got.rotationDeg).toBeCloseTo(want.rotationDeg, 1);
  });

  it("keeps the stored height, and the category, itself", () => {
    const { of } = landed(model);
    expect(of("table")).toMatchObject({ category: "furniture", height: 740 });
    expect(of("turned")).toMatchObject({ category: "casework", height: 900 });
    expect(of("upper").height).toBe(700);
    expect(offsetOf(of("upper"))).toBe(1400);
  });

  it("keeps the class: a piece read back with no classId is still a component (the class is known by kind)", () => {
    const { after, of } = landed(model);
    const classOf = (m: ModelState, el: BimElement) => withModelStatePacks(m, () => elementClass(m.elements, el));
    for (const id of ["table", "upper", "old"]) {
      expect(classOf(model, model.elements[id] as Component)).toBe("arch.component");
      expect(classOf(after, of(id))).toBe("arch.component");
    }
  });
});
