/**
 * @jest-environment node
 *
 * Phase 2 differential & round-trip tests for IFC 4.3 IfcSweptDiskSolid /
 * IfcSweptDiskSolidPolygonal and IfcReinforcingBar / IfcReinforcingMesh:
 * 1. MutinyBIM -> IFC 4.3 export -> independent `web-ifc` C++/WASM tessellation oracle
 * 2. MutinyBIM -> IFC 4.3 export -> `readIfcSource` round-trip (< 0.1 mm vertex parity)
 * 3. Inline IFC4X3 `IfcSweptDiskSolidPolygonal` metric scaling, corner fillets, and collinear points
 * 4. Adversarial malformed STEP inputs (zero throws)
 */
import * as WebIFC from "web-ifc";
import {
  CLASS_POINT,
  ELEMENT_KIND_POINT,
  sweptDiskPathLengthMm,
  tessellateSweptDisk,
  type BimElement,
  type ModelState,
  type SweptDiskPath,
} from "@permitzip/bim-kernel";
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks, withModelPacks } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc } from "../src/export";
import { GeometryWriter } from "../src/geometry";
import { serializeStep, StepGraph } from "../src/step";
import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readIfcSource } from "../src/import/read-products";
import { readStep } from "../src/read";
import { IfcText } from "./i9-fixtures";

interface WebIfcBbox {
  min: [number, number, number];
  max: [number, number, number];
  triangles: number;
}

async function webIfcElementMeshes(ifcText: string, typeCode: number): Promise<Map<number, WebIfcBbox>> {
  const api = new WebIFC.IfcAPI();
  await api.Init();
  const modelId = api.OpenModel(new TextEncoder().encode(ifcText));
  const out = new Map<number, WebIfcBbox>();
  try {
    const ids = api.GetLineIDsWithType(modelId, typeCode);
    for (let i = 0; i < ids.size(); i++) {
      const expressId = ids.get(i);
      const flat = api.GetFlatMesh(modelId, expressId);
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      let triangles = 0;
      for (let g = 0; g < flat.geometries.size(); g++) {
        const placed = flat.geometries.get(g);
        const geom = api.GetGeometry(modelId, placed.geometryExpressID);
        const verts = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
        const idx = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
        triangles += idx.length / 3;
        const m = placed.flatTransformation;
        for (let v = 0; v < verts.length; v += 6) {
          const lx = verts[v] ?? 0;
          const ly = verts[v + 1] ?? 0;
          const lz = verts[v + 2] ?? 0;
          // web-ifc outputs Three.js Y-up metres (vx, vy=ifc_z, vz=-ifc_y); convert back to IFC Z-up mm.
          const vx = ((m[0] ?? 1) * lx + (m[4] ?? 0) * ly + (m[8] ?? 0) * lz + (m[12] ?? 0)) * 1000;
          const vy = ((m[1] ?? 0) * lx + (m[5] ?? 1) * ly + (m[9] ?? 0) * lz + (m[13] ?? 0)) * 1000;
          const vz = ((m[2] ?? 0) * lx + (m[6] ?? 0) * ly + (m[10] ?? 1) * lz + (m[14] ?? 0)) * 1000;
          const wx = vx;
          const wy = -vz;
          const wz = vy;
          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;
        }
        geom.delete();
      }
      if (triangles > 0) {
        out.set(expressId, { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], triangles });
      }
    }
  } finally {
    api.CloseModel(modelId);
  }
  return out;
}

const TEST_PATHS: readonly SweptDiskPath[] = [
  {
    pointsMm: [
      { x: 100, y: 200, z: 150 },
      { x: 1300, y: 200, z: 150 },
      { x: 1300, y: 200, z: 850 },
    ],
    radiusMm: 8,
    filletRadiusMm: 32,
  },
  {
    pointsMm: [
      { x: 100, y: 325, z: 150 },
      { x: 1300, y: 325, z: 150 },
      { x: 1300, y: 325, z: 850 },
    ],
    radiusMm: 8,
    filletRadiusMm: 32,
  },
];

const TEST_REBAR_PACK = definePack({ id: "zzrb", name: "ZZ swept disk IFC test", version: "1.0.0", kernel: "^1.14.0" }, [
  contribute(CLASS_POINT, [
    {
      id: "zzrb.bar_set",
      label: "Test reinforcing bar set",
      discipline: "structure",
      ifc: { entity: "IfcReinforcingBar", predefinedType: "MAIN" },
      recognize: { elementKinds: ["zzrb.bar_set"] },
    },
  ]),
  contribute(ELEMENT_KIND_POINT, [
    {
      kind: "zzrb.bar_set",
      label: "Test bar set",
      classId: "zzrb.bar_set",
      anchor: () => ({ x: 700, y: 262.5 }),
      ifcAttributes(el, entity) {
        if (entity !== "IfcReinforcingBar" || !("values" in el)) return null;
        const values = el.values as Readonly<Record<string, string | number>>;
        return {
          NominalDiameter: values["zzrb.diameter_mm"],
          BarLength: values["zzrb.cut_length_mm"],
          SteelGrade: values["zzrb.steel_grade"],
          BarSurface: values["zzrb.bar_surface"],
        };
      },
      solid: () => ({
        form: "swept_disk",
        paths: TEST_PATHS,
        radialSegments: 8,
        category: "structure",
        role: "equipment",
      }),
    },
  ]),
]);

afterEach(() => {
  unbindModelPacks("ifc-sd-model");
});

describe("IFC 4.3 IfcSweptDiskSolid(Polygonal) and reinforcing round-trip", () => {
  it("does not shrink a 50 mm fillet when a redundant point is 10 mm before the bend", () => {
    const start = { x: 0, y: 0, z: 0 };
    const corner = { x: 1000, y: 0, z: 0 };
    const end = { x: 1000, y: 1000, z: 0 };
    const write = (pointsMm: SweptDiskPath["pointsMm"]) => {
      const graph = new StepGraph();
      const writer = new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []));
      expect(writer.sweptDisks([{ pointsMm, radiusMm: 2, filletRadiusMm: 50 }])).not.toBeNull();
      return graph.all();
    };
    const control = write([start, corner, end]);
    expect(control.find((e) => e.type === "IFCCARTESIANPOINTLIST3D")?.attrs[0]).toMatchObject({
      list: [
        { list: [{ real: 0 }, { real: 0 }, { real: 0 }] },
        { list: [{ real: 950 }, { real: 0 }, { real: 0 }] },
        expect.anything(),
        { list: [{ real: 1000 }, { real: 50 }, { real: 0 }] },
        { list: [{ real: 1000 }, { real: 1000 }, { real: 0 }] },
      ],
    });
    expect(write([start, { x: 990, y: 0, z: 0 }, corner, end])).toEqual(control);
  });

  it("exports valid IFC4X3 IfcSweptDiskSolidPolygonal verified independently by web-ifc and round-trips to <0.1mm", async () => {
    bindModelPacks("ifc-sd-model", PackSet.create([TEST_REBAR_PACK]));
    const m = twoLevels("ifc-sd-model");
    const base = m.head as ModelState;
    const barEl = {
      id: "bar-1",
      kind: "zzrb.bar_set",
      version: 1,
      levelId: "L1",
      classId: "zzrb.bar_set",
      values: {
        mark: "BM01",
        "zzrb.diameter_mm": 16,
        "zzrb.cut_length_mm": 1886,
        "zzrb.steel_grade": "B500B",
        "zzrb.bar_surface": "TEXTURED",
      },
    } as unknown as BimElement;
    const model: ModelState = {
      ...base,
      elements: { ...base.elements, "bar-1": barEl },
    };

    const exported = withModelPacks("ifc-sd-model", () =>
      exportIfc({ model, project: { id: "ifc-sd-proj", name: "Swept Disk Test", number: "0001" }, timeStamp: "2026-12-10T00:00:00Z" }),
    );
    expect(exported.text).toContain("IFCREINFORCINGBAR(");
    expect(exported.text).toContain("IFCSWEPTDISKSOLID(");
    expect(exported.text).toContain("IFCARCINDEX(");
    expect(exported.text).toContain("'B500B'");
    expect(exported.text).toContain(".TEXTURED.");

    // 1. Independent C++/WASM web-ifc differential oracle: must parse & tessellate cleanly!
    const meshes = await webIfcElementMeshes(exported.text, WebIFC.IFCREINFORCINGBAR);
    expect(meshes.size).toBe(1);
    const [webBox] = [...meshes.values()];
    expect(webBox!.triangles).toBeGreaterThan(20);

    const expectedBounds = tessellateSweptDisk(TEST_PATHS, { radialSegments: 16 }).boundsMm!;
    // web-ifc independent C++ tessellation must match MutinyBIM's tessellated swept-disk bounds to < 1 mm!
    const maxDelta = Math.max(
      Math.abs(webBox!.min[0] - expectedBounds.min.x),
      Math.abs(webBox!.min[1] - expectedBounds.min.y),
      Math.abs(webBox!.min[2] - expectedBounds.min.z),
      Math.abs(webBox!.max[0] - expectedBounds.max.x),
      Math.abs(webBox!.max[1] - expectedBounds.max.y),
      Math.abs(webBox!.max[2] - expectedBounds.max.z),
    );
    expect(maxDelta).toBeLessThan(1.0);

    // 2. MutinyBIM IFC reader round-trip: exact arc-sampled vertices, radius, and own attributes!
    const source = readIfcSource(exported.text, { sourceId: "rt", label: "RT", disciplines: ["structure"] });
    const bar = source.products.find((p) => p.entity === "IfcReinforcingBar");
    expect(bar).toBeDefined();
    expect(bar!.geometry.unread).toBeNull();
    expect(bar!.geometry.sweptDisks).toHaveLength(2);
    expect(bar!.geometry.sweptDisks![0]!.radiusMm).toBeCloseTo(8, 2);
    expect(bar!.geometry.sweptDisks![0]!.pointsMm.length).toBeGreaterThanOrEqual(5);
    const firstBarPts = bar!.geometry.sweptDisks![0]!.pointsMm;
    expect(firstBarPts[0]!.x).toBeCloseTo(100, 1);
    expect(firstBarPts[firstBarPts.length - 1]!.z).toBeCloseTo(850, 1);
    expect(bar!.properties.IfcReinforcingBar?.NominalDiameter).toBeCloseTo(16, 2);
    expect(bar!.properties.IfcReinforcingBar?.BarLength).toBeCloseTo(1886, 2);
    expect(bar!.properties.IfcReinforcingBar?.SteelGrade).toBe("B500B");
    expect(bar!.properties.IfcReinforcingBar?.BarSurface).toBe("TEXTURED");
  });

  it("omits a length withheld by the kind and rejects unsupported surface names", () => {
    const id = "ifc-sd-model";
    bindModelPacks(id, PackSet.create([TEST_REBAR_PACK]));
    const base = twoLevels(id).head;
    const bar = {
      id: "mixed", kind: "zzrb.bar_set", version: 1, levelId: "L1", classId: "zzrb.bar_set",
      values: { "zzrb.diameter_mm": 16, "zzrb.bar_surface": "UNLISTED", bar_length_mm: 1234 },
    } as unknown as BimElement;
    const model = { ...base, elements: { ...base.elements, mixed: bar } };
    const file = withModelPacks(id, () => exportIfc({ model, project: { id, name: "Mixed lengths" }, timeStamp: "2026-12-10T00:00:00Z" }));
    const source = readIfcSource(file.text, { sourceId: id, label: "Mixed lengths", disciplines: ["structure"] });
    const attrs = source.products.find(p => p.entity === "IfcReinforcingBar")?.properties.IfcReinforcingBar;
    expect(attrs?.NominalDiameter).toBe(16);
    expect(attrs?.BarLength).toBeUndefined();
    expect(attrs?.BarSurface).toBeUndefined();
    const bare = { id: "bare", kind: "zzrb.bar_set", version: 1, levelId: "L1", classId: "zzrb.bar_set" } as unknown as BimElement;
    const noValues = withModelPacks(id, () => exportIfc({ model: { ...base, elements: { ...base.elements, bare } },
      project: { id, name: "Bare bar" }, timeStamp: "2026-12-10T00:00:00Z" }));
    expect(noValues.text).toContain("IFCREINFORCINGBAR(");
  });

  it("reads inline metre-scaled IfcSweptDiskSolidPolygonal with corner fillets and collinear points", () => {
    const stepText = [
      "ISO-10303-21;",
      "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('polygonal.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
      "DATA;",
      "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
      "#2=IFCUNITASSIGNMENT((#1));",
      "#3=IFCCARTESIANPOINT((0.,0.,0.));",
      "#4=IFCAXIS2PLACEMENT3D(#3,$,$);",
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0000000000000000000001',$,'Unit Test',$,$,$,$,(#5),#2);",
      "#7=IFCLOCALPLACEMENT($,#4);",
      "#8=IFCSITE('0000000000000000000002',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);",
      "#9=IFCBUILDING('0000000000000000000003',$,'Building',$,$,#7,$,$,.ELEMENT.,$,$,$);",
      "#10=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,#7,$,$,.ELEMENT.,0.);",
      "#11=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#6,(#8));",
      "#12=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#8,(#9));",
      "#13=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#9,(#10));",
      "#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.5,0.,0.),(1.0,0.,0.),(1.0,0.,0.6)));",
      "#21=IFCINDEXEDPOLYCURVE(#20,$,.F.);",
      "#22=IFCSWEPTDISKSOLIDPOLYGONAL(#21,0.008,$,$,$,0.032);",
      "#23=IFCSHAPEREPRESENTATION(#5,'Body','AdvancedSweptSolid',(#22));",
      "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));",
      "#25=IFCREINFORCINGBAR('0000000000000000000008',$,'Bar-1',$,$,#7,#24,'BM01','B500B',0.016,201.,1.55,.MAIN.,.TEXTURED.);",
      "#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000009',$,$,$,(#25),#10);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");

    const source = readIfcSource(stepText, { sourceId: "poly-test", label: "Polygonal Test", disciplines: ["structure"] });
    const bar = source.products.find((p) => p.entity === "IfcReinforcingBar");
    expect(bar).toBeDefined();
    expect(bar!.geometry.unread).toBeNull();
    expect(bar!.geometry.sweptDisks).toHaveLength(1);
    const disk = bar!.geometry.sweptDisks![0]!;
    expect(disk.radiusMm).toBeCloseTo(8, 2);
    expect(disk.filletRadiusMm).toBeCloseTo(32, 2);
    expect(disk.pointsMm).toHaveLength(4);
    expect(disk.pointsMm[2]!.x).toBeCloseTo(1000, 1);
    expect(disk.pointsMm[3]!.z).toBeCloseTo(600, 1);
    expect(bar!.properties.IfcReinforcingBar?.NominalDiameter).toBeCloseTo(16, 2);
    expect(bar!.properties.IfcReinforcingBar?.BarLength).toBeCloseTo(1550, 1);
  });

  it("bounds a rotated polygonal bend in both world and product frames", () => {
    const text = [
      "ISO-10303-21;",
      "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('bend.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
      "DATA;",
      "#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
      "#2=IFCUNITASSIGNMENT((#1));",
      "#3=IFCCARTESIANPOINT((0.,0.,0.));",
      "#4=IFCAXIS2PLACEMENT3D(#3,$,$);",
      "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);",
      "#6=IFCPROJECT('0000000000000000000001',$,'Unit Test',$,$,$,$,(#5),#2);",
      "#7=IFCLOCALPLACEMENT($,#4);",
      "#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,0.,0.),(1000.,-1000.,0.)));",
      "#21=IFCINDEXEDPOLYCURVE(#20,$,.F.);",
      "#22=IFCSWEPTDISKSOLIDPOLYGONAL(#21,10.,$,$,$,500.);",
      "#23=IFCSHAPEREPRESENTATION(#5,'Body','AdvancedSweptSolid',(#22));",
      "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));",
      "#25=IFCREINFORCINGBAR('0000000000000000000008',$,'Bar-1',$,$,#7,#24,'BM01',$,20.,$,$,.MAIN.,$);",
      "ENDSEC;END-ISO-10303-21;",
    ].join("\n");
    const source = readIfcSource(text, {
      sourceId: "bend", label: "Rotated bend", disciplines: ["structure"],
      placement: { dx: 0, dy: 100, dz: 0, rotationDeg: 45 },
    });
    const bar = source.products.find((p) => p.entity === "IfcReinforcingBar")!;
    // The circle centre (500, -500) rotates onto the x axis, then shifts 100 mm up.
    expect(bar.geometry.bounds!.max.y).toBeCloseTo(100 + 500 + 10, 7);
    expect(bar.placement!.bounds!.max.y).toBeCloseTo(10, 7);
    expect(bar.placement!.bounds!.min.y).toBeCloseTo(-1010, 7);
  });

  it("survives adversarial malformed STEP swept-disk inputs with zero uncaught exceptions", () => {
    const badIfc = [
      "ISO-10303-21;",
      "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('bad.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
      "DATA;",
      "#1=IFCSWEPTDISKSOLID(#99999,-5.,$,$,$);",
      "#2=IFCSWEPTDISKSOLIDPOLYGONAL($,0.,$,$,$,999999.);",
      "#3=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#1,#2));",
      "#4=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));",
      "ENDSEC;END-ISO-10303-21;",
    ].join("\n");
    const file = readStep(badIfc);
    const geo = new GeometryReader(file, 1);
    const shape = geo.readShape({ kind: "ref", id: 4 }, IDENTITY);
    expect(shape.sweptDisks).toHaveLength(0);
    expect(shape.unread).not.toBeNull();
  });
});

it("preserves a thin wall and a solid sibling through the STEP writer", () => {
  const shape = diskPair("#30=IFCSWEPTDISKSOLID(#4,8.001,7.999,$,$);", "#30,#7");
  const graph = new StepGraph();
  const writer = new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []));
  const body = writer.sweptDisks(shape.sweptDisks);
  const text = serializeStep({
    description: [""], implementationLevel: "2;1", fileName: "disk.ifc", timeStamp: "2026-12-16T00:00:00",
    author: [""], organization: [""], preprocessor: "", originatingSystem: "", authorization: "", schemas: ["IFC4X3_ADD2"],
  }, graph);
  const result = new GeometryReader(readStep(text), 1).readShape({ kind: "ref", id: body!.ref }, IDENTITY);
  expect(result.sweptDisks.map(p => [p.radiusMm, p.innerRadiusMm])).toEqual([[8.001, 7.999], [8, undefined]]);
});

it.each([0, -1, 8, 9, NaN, Infinity])("refuses a whole sweep set before writing an invalid bore (%s)", (innerRadiusMm) => {
  const solid = { radiusMm: 8, pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 25, y: 0, z: 0 }] };
  const broken = { ...solid, innerRadiusMm };
  for (const paths of [[solid, broken], [broken, solid]]) {
    const graph = new StepGraph();
    const writer = new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []));
    expect(writer.sweptDisks(paths)).toBeNull();
    expect(graph.all()).toHaveLength(1);
  }
});

it("keeps the apex of a shallow sampled curve in the STEP directrix", () => {
  const pointsMm = Array.from({ length: 101 }, (_, i) => ({ x: i * 1000, y: 0, z: 0.5 * i * (100 - i) }));
  const graph = new StepGraph();
  new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", [])).sweptDisks([{ pointsMm, radiusMm: 8 }]);
  expect(graph.all().find((e) => e.type === "IFCCARTESIANPOINTLIST3D")?.attrs[0]).toMatchObject({
    list: expect.arrayContaining([{ list: [{ real: 50000 }, { real: 0 }, { real: 1250 }] }]),
  });
});

function projectDisk(start: number, end: number, radiansPerUnit: number | null, forward = true, radius = 1000, withPoints = false) {
  const units = radiansPerUnit === null ? "#1" : "#15";
  const real = (v: number) => Number.isInteger(v) ? `${v}.` : String(v);
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('degrees.ifc','2026-12-15T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2,${units}));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#7=IFCPROJECT('0000000000000000000001',$,'Review',$,$,$,$,(#6),#3);
#8=IFCLOCALPLACEMENT($,#5);
#9=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level',$,$,#8,$,$,.ELEMENT.,0.);
#13=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#14=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(${radiansPerUnit ?? Math.PI / 180}),#1);
#15=IFCCONVERSIONBASEDUNIT(#13,.PLANEANGLEUNIT.,'DEGREE',#14);
#20=IFCCIRCLE(#5,${real(radius)});
${withPoints ? `#27=IFCCARTESIANPOINT((${real(radius)},0.,0.));\n#28=IFCCARTESIANPOINT((${real(radius)},0.,0.));` : ""}
#21=IFCTRIMMEDCURVE(#20,(${withPoints ? "#27," : ""}IFCPARAMETERVALUE(${real(start)})),(IFCPARAMETERVALUE(${real(end)})${withPoints ? ",#28" : ""}),.${forward ? "T" : "F"}.,.PARAMETER.);
#22=IFCSWEPTDISKSOLID(#21,8.,$,$,$);
#23=IFCSHAPEREPRESENTATION(#6,'Body','AdvancedSweptSolid',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCREINFORCINGBAR('0000000000000000000008',$,'B1',$,$,#8,#24,'B1','B500B',16.,$,$,.MAIN.,.TEXTURED.);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000009',$,$,$,(#25),#9);
ENDSEC;
END-ISO-10303-21;`;
  const source = readIfcSource(text, { sourceId: "angle", label: "Angle", disciplines: ["structure"] });
  return source.products.find((p) => p.entity === "IfcReinforcingBar")!.geometry.sweptDisks![0]!;
}

it.each([true, false])("reads circular trims through zero in project angle units (degrees %s)", (degrees) => {
  const unit = degrees ? 1 : Math.PI / 180;
  const points = projectDisk(355 * unit, 5 * unit, degrees ? Math.PI / 180 : null).pointsMm;
  expect(points[0]!.y).toBeCloseTo(-87.15574, 3);
  expect(points[points.length - 1]!.y).toBeCloseTo(87.15574, 3);
  expect(points.every((p) => p.x > 996)).toBe(true);
});

it.each([0.01745329252, 0.01745329])("closes a full turn with a rounded degree conversion of %s", (factor) => {
  for (const forward of [true, false]) {
    const ring = projectDisk(0, 360, factor, forward);
    expect(ring.closed).toBe(true);
    expect(ring.pointsMm).toHaveLength(24);
    expect(ring.pointsMm[6]!.y).toBeCloseTo(forward ? 1000 : -1000, 6);
    expect(ring.pointsMm[12]!.x).toBeCloseTo(-1000, 6);
  }
});

it.each([0.01745329252, 0.01745329])("keeps a full turn when both trims also state the seam point at %s radians per degree", (factor) => {
  for (const forward of [true, false]) {
    const ring = projectDisk(0, 360, factor, forward, 1000, true);
    expect(ring.closed).toBe(true);
    expect(sweptDiskPathLengthMm(ring)).toBeCloseTo(2000 * Math.PI, 6);
    expect(ring.pointsMm[6]!.y).toBeCloseTo(forward ? 1000 : -1000, 6);
  }
});

it("keeps short trims and significant endpoint gaps open", () => {
  const short = projectDisk(0, 0.0005, Math.PI / 180);
  expect(short.closed).toBeFalsy();
  expect(short.pointsMm.at(-1)!.y).toBeCloseTo(0.008727, 6);
  // The same short arc across zero has a raw angle difference near minus one turn.
  const crossing = projectDisk(359.9995, 0, Math.PI / 180);
  expect(crossing.closed).toBeFalsy();
  expect(crossing.pointsMm).toHaveLength(4);
  expect(crossing.pointsMm[0]!.y).toBeCloseTo(-0.008727, 6);
  // Within the angular tolerance but a gap of 0.087 mm on a 10 m radius.
  const long = projectDisk(0, 359.9995, Math.PI / 180, true, 10000);
  expect(long.closed).toBeFalsy();
  expect(long.pointsMm.at(-1)!.y).toBeCloseTo(-0.087266, 6);
});

function compositeDisk(closed: boolean, ...arcs: [start: number, end: number, sameSense: boolean][]) {
  const file = readStep([
    "ISO-10303-21;",
    "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('composite.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
    "DATA;",
    "#1=IFCCARTESIANPOINT((0.,0.,0.));",
    "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
    "#3=IFCCIRCLE(#2,1000.);",
    ...arcs.flatMap(([start, end, sameSense], i) => [
      `#${10 + i}=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(${start.toFixed(4)})),(IFCPARAMETERVALUE(${end.toFixed(4)})),.T.,.PARAMETER.);`,
      `#${20 + i}=IFCCOMPOSITECURVESEGMENT(.${!closed && i === arcs.length - 1 ? "DISCONTINUOUS" : "CONTINUOUS"}.,.${sameSense ? "T" : "F"}.,#${10 + i});`,
    ]),
    `#4=IFCCOMPOSITECURVE((${arcs.map((_, i) => `#${20 + i}`).join(",")}),.F.);`,
    "#5=IFCSWEPTDISKSOLID(#4,8.,$,$,$);",
    "#6=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#5));",
    "#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));",
    "ENDSEC;END-ISO-10303-21;",
  ].join("\n"));
  return new GeometryReader(file, 1, () => Math.PI / 180).readShape({ kind: "ref", id: 7 }, IDENTITY).sweptDisks[0]!;
}

it.each([true, false])("keeps a short composite trim open in either direction (SameSense %s)", (sameSense) => {
  const direct = projectDisk(359.9995, 0, Math.PI / 180);
  const wrapped = compositeDisk(false, [359.9995, 0, sameSense]);
  expect(wrapped.closed).toBeFalsy();
  expect(wrapped.pointsMm).toEqual(sameSense ? direct.pointsMm : [...direct.pointsMm].reverse());
});

it("keeps one seam on a reversed full circle and two joined semicircles", () => {
  const reversed = compositeDisk(true, [0, 360, false]);
  const halves = compositeDisk(true, [0, 180, true], [180, 360, true]);
  for (const ring of [reversed, halves]) {
    expect(ring.closed).toBe(true);
    expect(ring.pointsMm).toHaveLength(24);
    expect(ring.pointsMm[0]!.x).toBeCloseTo(1000, 6);
  }
  expect(reversed.pointsMm[6]!.y).toBeCloseTo(-1000, 6);
  expect(halves.pointsMm[6]!.y).toBeCloseTo(1000, 6);
});

function circularDisk(endDegrees: number, composite: boolean, angleScale: number | null = Math.PI / 180) {
  const file = readStep([
    "ISO-10303-21;",
    "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('ring.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
    "DATA;",
    "#1=IFCCARTESIANPOINT((0.,0.,0.));",
    "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
    "#3=IFCCIRCLE(#2,1000.);",
    `#4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(${endDegrees}.)),.T.,.PARAMETER.);`,
    "#5=IFCCARTESIANPOINT((1000.,-500.,0.));",
    "#6=IFCCARTESIANPOINT((1000.,0.,0.));",
    "#7=IFCPOLYLINE((#5,#6));",
    "#8=IFCCOMPOSITECURVESEGMENT(.CONTSAMEGRADIENT.,.T.,#7);",
    "#9=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#4);",
    "#10=IFCCOMPOSITECURVE((#8,#9),.F.);",
    `#11=IFCSWEPTDISKSOLID(${composite ? "#10" : "#4"},8.,$,$,$);`,
    "#12=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#11));",
    "#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));",
    "ENDSEC;END-ISO-10303-21;",
  ].join("\n"));
  return new GeometryReader(file, 1, () => angleScale).readShape({ kind: "ref", id: 13 }, IDENTITY);
}

it("joins full circular swept disks once without end caps and keeps partial trims open", () => {
  const ring = circularDisk(360, false).sweptDisks[0]!;
  expect(ring.closed).toBe(true);
  expect(ring.pointsMm).toHaveLength(24);
  // Five chords per source interval, 8 vertices per ring, one seam and no cap fans.
  const mesh = tessellateSweptDisk([ring], { radialSegments: 8 });
  expect(mesh.positionsMm.length).toBe(120 * 8 * 3);
  expect(mesh.indices.length).toBe(120 * 8 * 2 * 3);
  const quarter = circularDisk(90, false).sweptDisks[0]!;
  expect(quarter.closed).toBeFalsy();
  expect(quarter.pointsMm.at(-1)!.y).toBeCloseTo(1000, 6);
});

it("refuses the whole composite disk when its circular segment has unreadable angle units", () => {
  const valid = circularDisk(90, true);
  expect(valid.unread).toBeNull();
  expect(valid.sweptDisks[0]!.pointsMm[0]!.y).toBe(-500);
  expect(valid.sweptDisks[0]!.pointsMm.at(-1)!.y).toBeCloseTo(1000, 6);
  const unreadable = circularDisk(90, true, null);
  expect(unreadable.sweptDisks).toHaveLength(0);
  expect(unreadable.unread).toMatch(/directrix/);
});

it.each([true, false])("preserves both endpoints when the same short arc is split in two (SameSense %s)", (sameSense) => {
  const direct = projectDisk(359.9995, 0, Math.PI / 180);
  const wrapped = sameSense
    ? compositeDisk(false, [359.9995, 359.9997, true], [359.9997, 0, true])
    : compositeDisk(false, [359.9997, 0, false], [359.9995, 359.9997, false]);
  const points = sameSense ? direct.pointsMm : [...direct.pointsMm].reverse();
  expect({ closed: !!wrapped.closed, first: wrapped.pointsMm[0], last: wrapped.pointsMm.at(-1) })
    .toEqual({ closed: false, first: points[0], last: points.at(-1) });
});

it.each([true, false])("retains the end of a shorter single segment (SameSense %s)", (sameSense) => {
  const direct = projectDisk(359.9999, 0, Math.PI / 180);
  const wrapped = compositeDisk(false, [359.9999, 0, sameSense]);
  const points = sameSense ? direct.pointsMm : [...direct.pointsMm].reverse();
  expect(wrapped.closed).toBeFalsy();
  expect(wrapped.pointsMm.at(-1)).toEqual(points.at(-1));
});

function rangedBar(range: string, directrix = "#4", items = "#5", middle = "2.,0.,0.", stations = "#1,#2,#3", segments = "$") {
  const text = [
    "ISO-10303-21;",
    "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('range.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
    "DATA;",
    "#1=IFCCARTESIANPOINT((0.,0.,0.));",
    `#2=IFCCARTESIANPOINT((${middle}));`,
    "#3=IFCCARTESIANPOINT((2.,1.,0.));",
    `#4=IFCPOLYLINE((${stations}));`,
    `#5=IFCSWEPTDISKSOLID(${directrix},0.008,$,${range});`,
    `#6=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(${items}));`,
    "#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));",
    "#8=IFCTRIMMEDCURVE(#4,(IFCPARAMETERVALUE(0.25)),(IFCPARAMETERVALUE(1.5)),.T.,.PARAMETER.);",
    "#9=IFCSWEPTDISKSOLID(#13,0.008,$,$,$);",
    `#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(${middle}),(2.,1.,0.)));`,
    `#11=IFCINDEXEDPOLYCURVE(#10,${segments},.F.);`,
    "#12=IFCTRIMMEDCURVE(#4,(IFCPARAMETERVALUE(1.5)),(IFCPARAMETERVALUE(0.25)),.F.,.PARAMETER.);",
    "#13=IFCPOLYLINE((#1,#14,#3));",
    "#14=IFCCARTESIANPOINT((2.,0.,0.));",
    "#15=IFCCARTESIANPOINT((0.,0.));",
    "#16=IFCCARTESIANPOINT((2.,1.));",
    "ENDSEC;END-ISO-10303-21;",
  ].join("\n");
  return new GeometryReader(readStep(text), 1000).readShape({ kind: "ref", id: 7 }, IDENTITY);
}

it.each([["0.25,1.5", "#4"], ["$,$", "#8"]])("trims unequal polyline segments before measuring the bar (%s on %s)", (range, ref) => {
  const shape = rangedBar(range, ref);
  expect(shape.unread).toBeNull();
  const bar = shape.sweptDisks[0]!;
  expect(bar.pointsMm).toEqual([{ x: 500, y: 0, z: 0 }, { x: 2000, y: 0, z: 0 }, { x: 2000, y: 500, z: 0 }]);
  expect(sweptDiskPathLengthMm(bar)).toBeCloseTo(2000, 6);
});

it("honours the direction of a reversed parametric trim", () => {
  const forward = rangedBar("$,$", "#8").sweptDisks[0]!;
  const reverse = rangedBar("$,$", "#12").sweptDisks[0]!;
  expect(reverse.pointsMm).toEqual([...forward.pointsMm].reverse());
});

it("handles integer boundaries, default endpoints and complete polylines", () => {
  for (const [range, mm] of [["$,$", 3000], ["0.,2.", 3000], ["$,1.", 2000], ["1.,$", 1000], ["0.25,0.75", 1000]] as const) {
    expect(sweptDiskPathLengthMm(rangedBar(range).sweptDisks[0]!)).toBeCloseTo(mm, 6);
  }
});

it.each([["1.,1.", "#4"], ["1.,0.", "#4"], ["0.,3.", "#4"], ["0.,1.", "#11"]])("does not count a partial set when a range is unreadable (%s on %s)", (range, ref) => {
  for (const items of ["#5,#9", "#9,#5"]) {
    const shape = rangedBar(range, ref, items);
    expect(shape.unread).toMatch(/directrix/);
    expect(shape.sweptDisks).toHaveLength(0);
  }
});

it.each([
  ["null coordinate", "$,0.,0.", "#1,#2,#3", "0.25,1.5", "#4"],
  ["one coordinate", "2.", "#1,#2,#3", "0.25,1.5", "#4"],
  ["extra coordinate", "2.,0.,0.,0.", "#1,#2,#3", "$,$", "#4"],
  ["inconsistent dimension", "2.,0.", "#1,#2,#3", "$,$", "#8"],
  ["missing tail outside the range", "2.,0.,0.", "#1,#2,#404", "0.,1.", "#4"],
  ["missing start outside the range", "2.,0.,0.", "#404,#2,#3", "1.,2.", "#4"],
  ["missing indexed coordinate", "2.,0.,$", "#1,#2,#3", "$,$", "#11"],
])("refuses a partial bar set with a malformed station (%s)", (_, middle, stations, range, ref) => {
  for (const items of ["#5,#9", "#9,#5"]) {
    const shape = rangedBar(range, ref, items, middle, stations);
    expect(shape.unread).toMatch(/directrix/);
    expect(shape.sweptDisks).toHaveLength(0);
  }
});

it("keeps a consistently planar polyline and the valid disk in the same set", () => {
  const shape = rangedBar("0.25,1.5", "#4", "#5,#9", "2.,0.", "#15,#2,#16");
  expect(shape.unread).toBeNull();
  expect(shape.sweptDisks.map((disk) => sweptDiskPathLengthMm(disk))).toEqual([2000, 3000]);
});

function indexedBar(segments: string, items = "#5") {
  return rangedBar("$,$", "#11", items, "2.,0.,0.", "#1,#2,#3", segments);
}

it.each([
  "(IFCLINEINDEX((1,404,3)))",
  "(IFCLINEINDEX((1,2.5,3)))",
  "(IFCLINEINDEX((1,2)),IFCARCINDEX((2,404,3)))",
  "(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3)))",
  "(IFCLINEINDEX((1,2)),IFCLINEINDEX((2)))",
  "(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,1)))",
  "(IFCLINEINDEX((1,2)),$)",
  "IFCLINEINDEX((1,2))",
  "()",
])("withholds the whole set when an indexed sweep cannot be followed (%s)", (segments) => {
  for (const items of ["#5,#9", "#9,#5"]) {
    const shape = indexedBar(segments, items);
    expect(shape.unread).toMatch(/directrix/);
    expect(shape.sweptDisks).toHaveLength(0);
  }
});

it("keeps implicit lines, connected runs, and a closed arc with its return line", () => {
  for (const segments of ["$", "(IFCLINEINDEX((1,2)),IFCLINEINDEX((2,3)))"]) {
    const shape = indexedBar(segments, "#5,#9");
    expect(shape.unread).toBeNull();
    expect(shape.sweptDisks.map((disk) => sweptDiskPathLengthMm(disk))).toEqual([3000, 3000]);
  }
  const ring = indexedBar("(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,1)))");
  expect(ring.unread).toBeNull();
  expect(ring.sweptDisks[0]!.closed).toBe(true);
  expect(ring.sweptDisks[0]!.pointsMm).toHaveLength(25);
});

it.each([
  ["(IFCLINEINDEX((1,1,2,3)))", "2.,0.,0."],
  ["(IFCARCINDEX((1,2,2)))", "2.,0.,0."],
  ["(IFCARCINDEX((1,2,3)))", "2.,1.,0."],
  ["$", "2.,1.,0."],
])("does not collapse coincident indexed stations into a shorter path (%s)", (segments, middle) => {
  for (const items of ["#5,#9", "#9,#5"]) {
    const shape = rangedBar("$,$", "#11", items, middle, "#1,#2,#3", segments);
    expect(shape.unread).toMatch(/directrix/);
    expect(shape.sweptDisks).toHaveLength(0);
  }
});

it("treats an arc through distinct collinear points as a polyline", () => {
  const shape = rangedBar("$,$", "#11", "#5", "1.,0.5,0.", "#1,#2,#3", "(IFCARCINDEX((1,2,3)))");
  expect(shape.unread).toBeNull();
  expect(sweptDiskPathLengthMm(shape.sweptDisks[0]!)).toBeCloseTo(Math.hypot(2000, 1000), 6);
});

/** A second swept disk alongside a complete 2 m control. All coordinates in millimetres. */
function diskPair(path: string, items = "#6,#7") {
  const file = readStep([
    "ISO-10303-21;",
    "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('pair.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;",
    "DATA;",
    "#1=IFCCARTESIANPOINT((0.,0.,0.));",
    "#2=IFCCARTESIANPOINT((2000.,0.,0.));",
    "#3=IFCCARTESIANPOINT((2000.,1000.,0.));",
    "#4=IFCPOLYLINE((#1,#2));",
    path,
    "#6=IFCSWEPTDISKSOLID(#20,8.,$,$,$);",
    "#7=IFCSWEPTDISKSOLID(#4,8.,$,$,$);",
    `#8=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(${items}));`,
    "#9=IFCPRODUCTDEFINITIONSHAPE($,$,(#8));",
    "ENDSEC;END-ISO-10303-21;",
  ].join("\n"));
  return new GeometryReader(file, 1).readShape({ kind: "ref", id: 9 }, IDENTITY);
}

it("withholds the bar set when a sibling throws, then reads the next product", () => {
  // Simulate a reader limit without allocating a machine-dependent oversized shape.
  const resolve = GeometryReader.prototype.entity;
  const reader = jest.spyOn(GeometryReader.prototype, "entity").mockImplementation(function (this: GeometryReader, token) {
    if (token?.kind === "ref" && token.id === 30) throw new RangeError("item too large");
    return resolve.call(this, token);
  });
  try {
    for (const items of ["#30,#7", "#7,#30"]) {
      const shape = diskPair("#30=IFCSWEPTDISKSOLID(#4,8.,$,$,$);", items);
      expect(shape.unread).toBe("a shape that couldn't be read");
      expect(shape.sweptDisks).toHaveLength(0);
    }
    expect(diskPair("", "#7").sweptDisks).toHaveLength(1);
    const single = new GeometryReader(readStep("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;ENDSEC;END-ISO-10303-21;"), 1);
    expect(single.readItem({ kind: "ref", id: 30 }, IDENTITY)).toMatchObject({ sweptDisks: [], unread: "a shape that couldn't be read" });
  } finally {
    reader.mockRestore();
  }
});

it.each([
  "IFCAREAMEASURE(8.),$,$,$",
  "8.,$,IFCTIMEMEASURE(0.25),$",
  "8.,$,$,IFCTIMEMEASURE(0.75)",
])("withholds a disk set with a dimensionally wrong radius or path limit (%s)", fields => {
  for (const items of ["#30,#7", "#7,#30"]) {
    const shape = diskPair(`#30=IFCSWEPTDISKSOLID(#4,${fields});`, items);
    expect(shape.unread).toMatch(/directrix or radius/);
    expect(shape.sweptDisks).toHaveLength(0);
  }
  expect(diskPair("#30=IFCSWEPTDISKSOLID(#4,8.,$,0.25,0.75);", "#30,#7").sweptDisks).toHaveLength(2);
});

it.each(["IFCTIMEMEASURE(3.)", "8.", "9.", "0.", "-1.", "#404"])("rejects an invalid inner radius without counting its sibling (%s)", (inner) => {
  for (const items of ["#30,#7", "#7,#30"]) {
    const shape = diskPair(`#30=IFCSWEPTDISKSOLID(#4,8.,${inner},$,$);`, items);
    expect(shape.unread).toMatch(/radius/);
    expect(shape.sweptDisks).toHaveLength(0);
    const valid = diskPair("#30=IFCSWEPTDISKSOLID(#4,8.,3.,$,$);", items);
    expect(valid.unread).toBeNull();
    expect(valid.sweptDisks).toHaveLength(2);
    expect(valid.sweptDisks.filter((disk) => disk.innerRadiusMm === 3)).toHaveLength(1);
  }
});

it.each([
  ["missing item", "", "#404"],
  ["missing operator", "#30=IFCMAPPEDITEM(#31,#404);\n#31=IFCREPRESENTATIONMAP(#33,#32);\n#32=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#6));\n#33=IFCAXIS2PLACEMENT3D(#1,$,$);", "#30"],
  ["missing map", "#30=IFCMAPPEDITEM(#404,#405);", "#30"],
  ["unresolved mapped representation", "#30=IFCMAPPEDITEM(#31,#32);\n#31=IFCREPRESENTATIONMAP(#33,#404);\n#32=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\n#33=IFCAXIS2PLACEMENT3D(#1,$,$);", "#30"],
  ["boolean difference", "#30=IFCBOOLEANRESULT(.DIFFERENCE.,#6,#7);", "#30"],
])("withholds the whole disk set in either order (%s)", (_, body, other) => {
  for (const items of [other + ",#7", "#7," + other]) {
    const shape = diskPair("#20=IFCPOLYLINE((#1,#2,#3));\n" + body, items);
    expect(shape.sweptDisks).toHaveLength(0);
    expect(shape.unread).toBeTruthy();
  }
});

it.each([
  ["point in place of an operator", "#1", false],
  ["missing operator origin", "#34", false],
  ["valid translation", "#35", true],
  ["valid axes and default scale", "#36", true],
] as const)("validates the mapping target before measuring disks (%s)", (_, target, valid) => {
  const mapped = [
    "#20=IFCPOLYLINE((#1,#2,#3));",
    `#30=IFCMAPPEDITEM(#31,${target});`,
    "#31=IFCREPRESENTATIONMAP(#33,#32);",
    "#32=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#6));",
    "#33=IFCAXIS2PLACEMENT3D(#1,$,$);",
    "#34=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#404,1.,$);",
    "#35=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#3,1.,$);",
    "#36=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#37,#38,#3,$,$);",
    "#37=IFCDIRECTION((0.,1.,0.));",
    "#38=IFCDIRECTION((-1.,0.,0.));",
  ].join("\n");
  for (const items of ["#30,#7", "#7,#30"]) {
    const shape = diskPair(mapped, items);
    expect(shape.sweptDisks).toHaveLength(valid ? 2 : 0);
    if (valid) {
      expect(shape.unread).toBeNull();
      expect(shape.sweptDisks.find((p) => p.pointsMm.length === 3)?.pointsMm[0]).toEqual({ x: 2000, y: 1000, z: 0 });
    } else expect(shape.unread).toMatch(/incomplete/i);
  }
});

it.each([
  ["missing source placement", "#404", "$,$,#3,1.,$"],
  ["source point in place of a frame", "#1", "$,$,#3,1.,$"],
  ["unresolved source location", "#36", "$,$,#3,1.,$"],
  ["unresolved source axis", "#37", "$,$,#3,1.,$"],
  ["empty target point", "#33", "$,$,#38,1.,$"],
  ["partial target point", "#33", "$,$,#39,1.,$"],
  ["unresolved target axis", "#33", "#404,$,#3,1.,$"],
  ["zero target axis", "#33", "$,$,#3,1.,#40"],
  ["zero target scale", "#33", "$,$,#3,0.,$"],
])("withholds mapped disks when the frame needs a fallback (%s)", (_, origin, operator) => {
  const mapped = [
    "#20=IFCPOLYLINE((#1,#2,#3));",
    "#30=IFCMAPPEDITEM(#31,#35);",
    `#31=IFCREPRESENTATIONMAP(${origin},#32);`,
    "#32=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#6));",
    "#33=IFCAXIS2PLACEMENT3D(#1,$,$);",
    `#35=IFCCARTESIANTRANSFORMATIONOPERATOR3D(${operator});`,
    "#36=IFCAXIS2PLACEMENT3D(#404,$,$);",
    "#37=IFCAXIS2PLACEMENT3D(#1,#404,$);",
    "#38=IFCCARTESIANPOINT(());",
    "#39=IFCCARTESIANPOINT((123.,$,0.));",
    "#40=IFCDIRECTION((0.,0.,0.));",
  ].join("\n");
  for (const items of ["#30,#7", "#7,#30"]) {
    const shape = diskPair(mapped, items);
    expect(shape.sweptDisks).toHaveLength(0);
    expect(shape.unread).toMatch(/incomplete/i);
  }
});

it.each([true, false])("checks the source placement on a bar inherited from its type (valid %s)", (valid) => {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const bar = t.product("Level 1", "IFCREINFORCINGBAR", "Bar", [0, 0, 0], null, "$,16.,$,$,.MAIN.,$");
  const path = t.add("IFCPOLYLINE", `(#${t.pt(0, 0, 0)},#${t.pt(2000, 0, 0)})`);
  const disk = t.add("IFCSWEPTDISKSOLID", `#${path},8.,$,$,$`);
  const rep = t.add("IFCSHAPEREPRESENTATION", `$,'Body','AdvancedSweptSolid',(#${disk})`);
  const map = t.add("IFCREPRESENTATIONMAP", `#${valid ? t.axis3([0, 0, 0]) : 404},#${rep}`);
  const type = t.add("IFCREINFORCINGBARTYPE", `${t.guid()},$,'B16',$,$,$,(#${map}),$,$,.MAIN.,16.,$,$,$,$,$`);
  t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(#${bar}),#${type}`);
  const source = readIfcSource(t.text(), { sourceId: "type", label: "Type", disciplines: ["structure"] });
  const product = source.products.find((p) => p.entity === "IfcReinforcingBar");
  if (valid) expect(product?.geometry.sweptDisks).toHaveLength(1);
  else {
    expect(product).toBeUndefined();
    expect(source.unreadable).toContainEqual(expect.objectContaining({ entity: "IfcReinforcingBar", count: 1 }));
  }
});

const joinedSegments = [
  "#10=IFCPOLYLINE((#2,#3));",
  "#11=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#4);",
  "#12=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#10);",
  "#20=IFCCOMPOSITECURVE((#11,#12),.F.);",
].join("\n");

const numericLine = [
  "#10=IFCDIRECTION((1.,0.,0.));",
  "#11=IFCVECTOR(#10,1000.);",
  "#12=IFCLINE(#1,#11);",
  "#20=IFCTRIMMEDCURVE(#12,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(2.)),.T.,.PARAMETER.);",
].join("\n");
const pointLine = numericLine.replace("(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(2.)),.T.,.PARAMETER.", "(#1),(#2),.T.,.CARTESIAN.");

const pointCircle = [
  "#10=IFCAXIS2PLACEMENT3D(#1,$,$);",
  "#11=IFCCIRCLE(#10,2000.);",
  "#12=IFCCARTESIANPOINT((0.,2000.,0.));",
  "#20=IFCTRIMMEDCURVE(#11,(#2),(#12),.T.,.CARTESIAN.);",
].join("\n");

it.each([
  ["disconnected segments", joinedSegments.replace("#2,#3", "#3,#1")],
  ["interior discontinuity", joinedSegments.replace(".CONTINUOUS.", ".DISCONTINUOUS.")],
  ["unknown segment sense", joinedSegments.replace(".T.,#10", ".U.,#10")],
  ["missing vector", numericLine.replace("#1,#11", "#1,#404")],
  ["missing direction", numericLine.replace("#10,1000.", "#404,1000.")],
  ["zero direction", numericLine.replace("1.,0.,0.", "0.,0.,0.")],
  ["missing direction ratio", numericLine.replace("1.,0.,0.", "$,0.,0.")],
  ["time as line magnitude", numericLine.replace("1000.", "IFCTIMEMEASURE(1000.)")],
  ["area as circle radius", pointCircle.replace("#10,2000.", "#10,IFCAREAMEASURE(2000.)")],
  ["time in a trim parameter", numericLine.replace("IFCPARAMETERVALUE(2.)", "IFCPARAMETERVALUE(IFCTIMEMEASURE(2.))")],
  ["missing magnitude", numericLine.replace("1000.", "$")],
  ["negative magnitude", numericLine.replace("1000.", "-1000.")],
  ["wrong direction dimension", numericLine.replace("1.,0.,0.", "1.,0.")],
  ["same line parameters", numericLine.replace("IFCPARAMETERVALUE(2.)", "IFCPARAMETERVALUE(0.)")],
  ["same line points", pointLine.replace("(#2)", "(#1)")],
  ["contradictory trims", numericLine.replace("(IFCPARAMETERVALUE(0.)", "(#2,IFCPARAMETERVALUE(0.)")],
  ["unresolved trim point", numericLine.replace("(IFCPARAMETERVALUE(0.)", "(#404,IFCPARAMETERVALUE(0.)")],
  ["repeated parameter", numericLine.replace("(IFCPARAMETERVALUE(0.)", "(IFCPARAMETERVALUE(1.),IFCPARAMETERVALUE(0.)")],
  ["unknown trim sense", numericLine.replace(".T.", ".U.")],
  ["missing trim sense", numericLine.replace(".T.", "$")],
  ["point off the line", pointLine.replace("(#2)", "(#3)")],
  ["null coordinate", pointLine.replace("(#2)", "(#13)") + "\n#13=IFCCARTESIANPOINT((2000.,$,0.));"],
  ["missing coordinates", pointLine.replace("(#2)", "(#13)") + "\n#13=IFCCARTESIANPOINT((2000.));"],
  ["circle without placement", pointCircle.replace("#10,2000.", "#404,2000.")],
  ["trim at circle centre", pointCircle.replace("(#12)", "(#1)")],
  ["wrong radius", pointCircle.replace("0.,2000.,0.", "0.,1000.,0.")],
  ["off-plane trim", pointCircle.replace("0.,2000.,0.", "0.,2000.,1000.")],
])("withholds both disks when the basis is incomplete (%s)", (_, path) => {
  for (const items of ["#6,#7", "#7,#6"]) {
    const shape = diskPair(path, items);
    expect(shape.unread).toMatch(/directrix/);
    expect(shape.sweptDisks).toHaveLength(0);
  }
});

it("retains joined segments and valid numeric and point trims", () => {
  for (const path of [joinedSegments, joinedSegments.replace("#2,#3", "#3,#2").replace(".T.,#10", ".F.,#10")]) {
    expect(diskPair(path).sweptDisks.map((p) => sweptDiskPathLengthMm(p))).toEqual([3000, 2000]);
  }
  for (const path of [numericLine, pointLine]) {
    expect(diskPair(path).sweptDisks.map((p) => sweptDiskPathLengthMm(p))).toEqual([2000, 2000]);
  }
});

it("honours the original trim order and a consistent pair of trim representations", () => {
  const backward = numericLine.replace("(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(2.)),.T.", "(IFCPARAMETERVALUE(2.)),(IFCPARAMETERVALUE(0.)),.F.");
  expect(diskPair(backward).sweptDisks[0]!.pointsMm.map((p) => p.x)).toEqual([2000, 0]);
  const dual = numericLine.replace("(IFCPARAMETERVALUE(0.)", "(#1,IFCPARAMETERVALUE(0.)");
  expect(sweptDiskPathLengthMm(diskPair(dual).sweptDisks[0]!)).toBeCloseTo(2000, 6);
  const arc = diskPair(pointCircle).sweptDisks[0]!;
  expect(arc.pointsMm[0]!.x).toBeCloseTo(2000, 6);
  expect(arc.pointsMm.at(-1)!.y).toBeCloseTo(2000, 6);
});

it.each(["0.", "-1.", "#404", "IFCTIMEMEASURE(50.)"])("rejects a stated invalid polygonal fillet and its sibling (%s)", (value) => {
  for (const items of ["#30,#7", "#7,#30"]) {
    const pair = (fillet: string) => diskPair(
      `#29=IFCPOLYLINE((#1,#2,#3));\n#30=IFCSWEPTDISKSOLIDPOLYGONAL(#29,8.,$,$,$,${fillet});`, items,
    );
    const bad = pair(value);
    expect(bad.unread).toMatch(/fillet radius/);
    expect(bad.sweptDisks).toHaveLength(0);
    expect(pair("$").sweptDisks).toHaveLength(2);
    const rounded = pair("50.");
    expect(rounded.sweptDisks).toHaveLength(2);
    expect(rounded.sweptDisks).toContainEqual(expect.objectContaining({ filletRadiusMm: 50 }));
  }
});

it("keeps the stated bend radius or withholds a set whose trims cannot fit", () => {
  for (const items of ["#30,#7", "#7,#30"]) {
    const pair = (fillet: number) => diskPair(
      `#29=IFCPOLYLINE((#1,#2,#3));\n#30=IFCSWEPTDISKSOLIDPOLYGONAL(#29,8.,$,$,$,${fillet}.);`, items,
    );
    const fits = pair(990);
    expect(fits.unread).toBeNull();
    expect(fits.sweptDisks.map((path) => sweptDiskPathLengthMm(path))).toContainEqual(
      expect.closeTo(3000 + 990 * (Math.PI / 2 - 2), 7),
    );
    const tooLong = pair(1010);
    expect(tooLong.unread).toMatch(/fillet/);
    expect(tooLong.sweptDisks).toHaveLength(0);
  }
});

it("closes tangent fillets with the first index and no zero-length seam", () => {
  const pointsMm = [ { x: 0, y: 0, z: 0 }, { x: 200, y: 0, z: 0 }, { x: 200, y: 200, z: 0 }, { x: 0, y: 200, z: 0 } ];
  const graph = new StepGraph();
  new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", [])).sweptDisks([
    { pointsMm, closed: true, radiusMm: 8, filletRadiusMm: 100 },
  ]);
  const curve = graph.all().find((e) => e.type === "IFCINDEXEDPOLYCURVE");
  expect(curve?.attrs[1]).toEqual({
    list: [[1, 2, 3], [3, 4, 5], [5, 6, 7], [7, 8, 1]].map((indices) => ({
      typed: "IFCARCINDEX", value: { list: indices.map((n) => ({ int: n })) },
    })),
  });
});

const planar = "#13=IFCCARTESIANPOINT((2000.,0.));";
it.each([
  ["empty trims", numericLine.replace("(IFCPARAMETERVALUE(0.))", "()")],
  ["mistyped parameter", numericLine.replace("VALUE(0.)", "VALUE($)")],
  ["overflowing distance", numericLine.replace("VALUE(2.)", "VALUE(1.E308)")],
  ["mixed line dimensions", planar + pointLine.replace("(#2)", "(#13)")],
  ["mixed circle dimensions", planar + pointCircle.replace("(#2)", "(#13)")],
  ["missing circle radius", pointCircle.replace("#10,2000.", "#10,$")],
  ["missing basis", pointCircle.replace("CURVE(#11", "CURVE(#404")],
  ["unsupported ellipse", pointCircle.replace("IFCCIRCLE(#10,2000.)", "IFCELLIPSE(#10,2000.,1000.)")],
  ["unsupported directrix", "#20=IFCDIRECTION((1.,0.,0.));"],
  ["empty polyline", "#20=IFCPOLYLINE($);"],
  ["coincident stations", "#20=IFCPOLYLINE((#1,#1,#1));"],
  ["missing list", "#20=IFCINDEXEDPOLYCURVE(#404,$,.F.);"],
  ["empty list", "#15=IFCCARTESIANPOINTLIST3D($,$);#20=IFCINDEXEDPOLYCURVE(#15,$,.F.);"],
  ["arc with coincident ends", "#15=IFCCARTESIANPOINTLIST2D(((0.,0.),(1.,1.)),$);#20=IFCINDEXEDPOLYCURVE(#15,(IFCARCINDEX((1,2,1))),.F.);"],
  ["unrepresentable circumcentre", "#15=IFCCARTESIANPOINTLIST2D(((0.,0.),(1.E70,1.E70),(2.E70,0.)),$);#20=IFCINDEXEDPOLYCURVE(#15,(IFCARCINDEX((1,2,3))),.F.);"],
  ["empty composite", "#20=IFCCOMPOSITECURVE($,.F.);"],
  ["invalid segment", joinedSegments.replace("(#11,#12)", "(#11,#404)")],
  ["unstated transition", joinedSegments.replace(".CONTINUOUS.", "$")],
])("rejects a damaged directrix and its complete sibling in either order for %s", (_, path) => {
  for (const order of ["#6,#7", "#7,#6"]) {
    const shape = diskPair(path, order);
    expect(shape.unread).toBeTruthy();
    expect(shape.sweptDisks).toHaveLength(0);
  }
});

it("recovers both trim directions, closed polygonal ties and planar arcs", () => {
  for (const sense of [true, false]) {
    const [a, b] = sense ? [0.25, 1.5] : [1.5, 0.25];
    const disk = diskPair(`#10=IFCPOLYLINE((#1,#2,#3));#20=IFCTRIMMEDCURVE(#10,(IFCPARAMETERVALUE(${a})),(IFCPARAMETERVALUE(${b})),.${sense ? "T" : "F"}.,.PARAMETER.);`).sweptDisks[0]!;
    expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(2000, 7);
    expect(disk.pointsMm[0]!.x).toBe(sense ? 500 : 2000);
  }
  const rectangle = "#11=IFCCARTESIANPOINT((0.,1000.,0.));#20=IFCPOLYLINE((#1,#2,#3,#11,#1));";
  const tie = diskPair(rectangle + "#30=IFCSWEPTDISKSOLIDPOLYGONAL(#20,8.,$,$,$,50.);", "#30").sweptDisks[0]!;
  expect(tie.closed).toBe(true);
  expect(sweptDiskPathLengthMm(tie)).toBeCloseTo(5600 + 100 * Math.PI, 7);
  const circle = planar + "#14=IFCCARTESIANPOINT((0.,0.));" + pointCircle.replace("3D(#1,$,$)", "2D(#14,$)").replace("0.,2000.,0.", "0.,2000.").replace("(#2)", "(#13)");
  const quadrant = diskPair(circle).sweptDisks[0]!;
  expect(sweptDiskPathLengthMm(quadrant)).toBeCloseTo(1000 * Math.PI, 7);
  expect(diskPair(circle + "#30=IFCSWEPTDISKSOLIDPOLYGONAL(#20,8.,$,$,$,50.);", "#7,#30").sweptDisks).toHaveLength(0);
});

it("keeps a failed representation or transform from exposing part of a set", () => {
  const planarMap = "#20=IFCPOLYLINE((#1,#2));#30=IFCMAPPEDITEM(#31,#35);#31=IFCREPRESENTATIONMAP(#33,#32);" +
    "#32=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#6));#33=IFCAXIS2PLACEMENT2D(#34,$);" +
    "#34=IFCCARTESIANPOINT((0.,0.));#35=IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM($,$,#34,$,1.);";
  expect(diskPair(planarMap, "#30").sweptDisks[0]?.radiusMm).toBe(8);
  expect(diskPair(planarMap.replace("IFCREPRESENTATIONMAP", "IFCAXIS2PLACEMENT2D"), "#30,#7").sweptDisks).toHaveLength(0);
  expect(diskPair("#20=IFCPOLYLINE((#1,#2));", "").unread).toBeTruthy();
  expect(diskPair("#30=IFCBOOLEANRESULT(.DIFFERENCE.);", "#30").unread).toBeTruthy();
});
