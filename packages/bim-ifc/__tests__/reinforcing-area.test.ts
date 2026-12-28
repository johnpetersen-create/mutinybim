/** @jest-environment node */
import { CLASS_POINT, ELEMENT_KIND_POINT, type BimElement } from "@permitzip/bim-kernel";
import { PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { readIfcSource } from "../src/import/read-products";
import { exported, num, ofType, text } from "./a13a-ifc-support";
import { syntheticModel } from "./c5i-model";
import { IfcText } from "./i9-fixtures";

const barPack = definePack({ id: "zzarea", name: "Test bar", version: "1.0.0", kernel: "^1.14.0" }, [
  contribute(CLASS_POINT, [{
    id: "zzarea.bar", label: "Bar", discipline: "structure",
    ifc: { entity: "IfcReinforcingBar", predefinedType: "MAIN" },
    recognize: { elementKinds: ["zzarea.bar"] },
  }]),
  contribute(ELEMENT_KIND_POINT, [{
    kind: "zzarea.bar", label: "Bar", classId: "zzarea.bar",
    solid: () => ({
      form: "swept_disk", category: "structure", role: "equipment",
      paths: [{ pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }], radiusMm: 8 }],
    }),
  }]),
]);

function barProperties(step: string) {
  const source = readIfcSource(step, { sourceId: "area", label: "Bar", disciplines: ["structure"] });
  return source.products.find((p) => p.entity === "IfcReinforcingBar")?.properties.IfcReinforcingBar;
}

it("writes the raw IFC bar area in project m² and returns mm² alongside millimetre dimensions", () => {
  const bar = {
    id: "bar-1", kind: "zzarea.bar", levelId: "lvl-1", version: 1, authoredRev: {},
    classId: "zzarea.bar", values: { nominal_diameter_mm: 16, bar_length_mm: 1000 },
  } as unknown as BimElement;
  const out = withPackSet(PackSet.create([barPack]), () => exported(syntheticModel([bar])));
  const areaUnit = ofType(out.file, "IFCSIUNIT").find((u) => text(u, 1) === "AREAUNIT");
  expect(areaUnit?.args[2]?.kind).toBe("null");
  expect(text(areaUnit, 3)).toBe("SQUARE_METRE");
  const [stepBar] = ofType(out.file, "IFCREINFORCINGBAR");
  expect(num(stepBar, 9)).toBe(16);
  expect(num(stepBar, 10)).toBeCloseTo(Math.PI * 0.008 ** 2, 12);
  expect(num(stepBar, 11)).toBe(1000);
  const props = barProperties(out.text);
  expect(props?.CrossSectionArea).toBeCloseTo(Math.PI * 8 ** 2, 6);
  expect(props).toMatchObject({ NominalDiameter: 16, BarLength: 1000 });
});

it("reads a bar type's area in cm² independently of the project's mm length unit", () => {
  const f = IfcText.start();
  const area = f.add("IFCSIUNIT", "*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.");
  f.storey("L1", 0);
  const shape = f.body([f.extrude(f.circle(8), 1000)]);
  const bar = f.product("L1", "IFCREINFORCINGBAR", "Bar", [0, 0, 0], shape, "$,$,$,$,.MAIN.,.PLAIN.");
  const type = f.add("IFCREINFORCINGBARTYPE", `${f.guid()},$,'Type',$,$,$,$,$,$,.MAIN.,16.,2.01,1000.,.PLAIN.,$,$`);
  f.add("IFCRELDEFINESBYTYPE", `${f.guid()},$,$,$,(#${bar}),#${type}`);
  const step = f.text().replace("IFCUNITASSIGNMENT((", `IFCUNITASSIGNMENT((#${area},`);
  const props = barProperties(step);
  expect(props?.CrossSectionArea).toBeCloseTo(201, 6);
  expect(props).toMatchObject({ NominalDiameter: 16, BarLength: 1000 });
});

it("ignores an unknown type, an anonymous parent and an unreadable area unit without losing bar diameter", () => {
  const f = IfcText.start();
  const area = f.add("IFCSIUNIT", "*,.AREAUNIT.,.INVALID.,.SQUARE_METRE.");
  f.storey("L1", 0);
  const bar = f.product("L1", "IFCREINFORCINGBAR", "Bar", [0, 0, 0], f.body([f.extrude(f.circle(8), 1000)]), "$,16.,200.,$,.MAIN.,.PLAIN.");
  const type = f.add("IFCUNRECOGNIZEDTYPE", `${f.guid()},$,'Type',$,$,$,$,$,$,.MAIN.,20.,2.01,1000.,.PLAIN.,$,$`);
  const owner = f.add("IFCELEMENTASSEMBLY", "$,$,'Owner',$,$,$,$,$,$,$");
  f.add("IFCRELAGGREGATES", `${f.guid()},$,$,$,#${owner},(#${bar})`);
  f.add("IFCRELDEFINESBYTYPE", `${f.guid()},$,$,$,(#${bar}),#${type}`);
  const step = f.text().replace("IFCUNITASSIGNMENT((", `IFCUNITASSIGNMENT((#${area},`);
  const product = readIfcSource(step, { sourceId: "area", label: "Bar", disciplines: ["structure"] }).products.find(p => p.entity === "IfcReinforcingBar")!;
  expect(product.aggregateParentId).toBeUndefined();
  expect(product.properties.IfcReinforcingBar).toMatchObject({ NominalDiameter: 16 });
  expect(product.properties.IfcReinforcingBar?.CrossSectionArea).toBeUndefined();
});
