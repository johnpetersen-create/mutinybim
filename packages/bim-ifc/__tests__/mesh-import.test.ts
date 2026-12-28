import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readStep } from "../src/read";
import { MESH_GEOMETRY, lyingSweep, straightSweep, verticalPrism } from "@permitzip/bim-kernel";
import { readIfcSource } from "../src";

const HEADER = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('mesh-test.ifc','2026-12-11T09:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCSITE('0000000000000000000002',$,'Site',$,$,#8,$,$,.ELEMENT.,$,$,$,$,$);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#7));
`;

describe("IFC mesh & BRep import preservation", () => {
  it.each(["#11,#14", "#14,#11"])("distinguishes a partial mesh from a complete mesh (%s)", (items) => {
    const file = readStep(`${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,3.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(${items}));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,404)),$);
ENDSEC;
END-ISO-10303-21;`);
    const shape = new GeometryReader(file, 1000).readShape({ kind: "ref", id: 13 }, IDENTITY);
    expect(shape.meshes).toHaveLength(1);
    expect(shape.unread).toMatch(/incomplete/i);
  });

  it("keeps mirrored shells outward and shares indices only within each handedness", () => {
    const file = readStep(`${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,2.,0.),(0.,0.,3.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,2,4),(1,4,3),(2,3,4)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCREPRESENTATIONMAP(#4,#12);
#14=IFCDIRECTION((0.,-1.,0.));
#15=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,#14,#6,1.,$);
#16=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#6,1.,$);
#17=IFCMAPPEDITEM(#13,#15);
#18=IFCMAPPEDITEM(#13,#16);
#19=IFCMAPPEDITEM(#13,#15);
#20=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#17,#18,#19));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
ENDSEC;
END-ISO-10303-21;`);
    const { meshes } = new GeometryReader(file, 1).readShape({ kind: "ref", id: 21 }, IDENTITY);
    const [mirror, plain, repeated] = meshes;
    expect(Array.from(mirror!.positionsMm)).toEqual([0, 0, 0, 1, 0, 0, 0, -2, 0, 0, 0, 3]);
    expect(Array.from(mirror!.indices)).toEqual([0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2]);
    expect(Array.from(plain!.indices)).toEqual([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
    expect(repeated!.indices).toBe(mirror!.indices);
  });

  it("scales mapped mesh axes independently without changing the shared template", () => {
    const step = `${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,3.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCREPRESENTATIONMAP(#4,#12);
#14=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,1.,$,2.,3.);
#15=IFCMAPPEDITEM(#13,#14);
#16=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#15));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#18=IFCBEARING('0000000000000000000010',$,'Scaled',$,$,#8,#17,$,.POT.);
#19=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,2.,$,$,$);
#20=IFCMAPPEDITEM(#13,#19);
#21=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#20));
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#21));
#23=IFCBEARING('0000000000000000000011',$,'Uniform',$,$,#8,#22,$,.POT.);
#24=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#18,#23),#7);
ENDSEC;
END-ISO-10303-21;`;
    const src = readIfcSource(step, { sourceId: "axes", label: "axes", disciplines: ["structural"] });
    const scaled = src.products.find((p) => p.name === "Scaled")!;
    const uniform = src.products.find((p) => p.name === "Uniform")!;
    const mesh = scaled.geometry.meshes![0]!;
    const control = uniform.geometry.meshes![0]!;
    expect(Array.from(control.positionsMm)).toEqual([0, 0, 0, 4000, 0, 0, 0, 6000, 2000]);
    expect(mesh.indices).toBe(control.indices);
    expect(Array.from(mesh.positionsMm)).toEqual([0, 0, 0, 2000, 0, 0, 0, 6000, 3000]);
    expect(scaled.geometry.bounds?.max).toEqual({ x: 2000, y: 6000, z: 3000 });
    expect(scaled.placement?.bounds?.max).toEqual(scaled.geometry.bounds?.max);
  });

  it.each([
    { factors: "1.,$,$,$", rx: 100, ry: 100, depth: 1000 },
    { factors: "2.,$,$,$", rx: 200, ry: 200, depth: 2000 },
    { factors: "2.,$,2.,3.", rx: 200, ry: 200, depth: 3000 },
    { factors: "1.,$,2.,3.", rx: 100, ry: 200, depth: 3000 },
  ])("preserves mapped extrusion bounds and only reports round runs for circular sections ($factors)", ({ factors, rx, ry, depth }) => {
    const step = `${HEADER}
#70=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.1);
#71=IFCDIRECTION((0.,0.,1.));
#72=IFCEXTRUDEDAREASOLID(#70,#4,#71,1.);
#73=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#72));
#74=IFCREPRESENTATIONMAP(#4,#73);
#75=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,${factors});
#76=IFCMAPPEDITEM(#74,#75);
#77=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#76));
#78=IFCPRODUCTDEFINITIONSHAPE($,$,(#77));
#79=IFCDUCTSEGMENT('0000000000000000000079',$,'Duct',$,$,#8,#78,$,.RIGIDSEGMENT.);
#80=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000080',$,$,$,(#79),#7);
ENDSEC;
END-ISO-10303-21;`;
    const src = readIfcSource(step, { sourceId: "duct", label: "Mapped duct", disciplines: ["mechanical"] });
    const duct = src.products.find((p) => p.name === "Duct")!;
    const bounds = { min: { x: -rx, y: -ry, z: 0 }, max: { x: rx, y: ry, z: depth } };
    expect(duct.geometry.bounds).toEqual(bounds);
    expect(duct.placement?.bounds).toEqual(bounds);
    if (rx !== ry) {
      expect(duct.geometry.unread).toMatch(/ellipse/);
      expect(duct.geometry.extrusions).toHaveLength(0);
      expect(straightSweep(duct.geometry)).toBeNull();
    } else {
      expect(straightSweep(duct.geometry)).toMatchObject({ section: { shape: "round", diameter: 2 * rx }, end: { z: depth } });
    }
  });

  it.each([true, false])("measures rectangular sections after mapping (rotated %s)", (rotated) => {
    const shape = shapeReader(`#67=IFCCARTESIANPOINT((0.,0.));
#68=IFCDIRECTION((1.,${rotated ? "1." : "0."}));
#69=IFCAXIS2PLACEMENT2D(#67,#68);
#70=IFCRECTANGLEPROFILEDEF(.AREA.,$,#69,200.,100.);
#71=IFCDIRECTION((0.,0.,1.));
#72=IFCEXTRUDEDAREASOLID(#70,#4,#71,1000.);
#73=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#72));
#74=IFCREPRESENTATIONMAP(#4,#73);
#75=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,1.,$,2.,3.);
#83=IFCMAPPEDITEM(#74,#75);`)();
    const geometry = { extrusions: shape.extrusions, bounds: null, unread: shape.unread };
    expect(shape.extrusions[0]?.base).toHaveLength(4);
    if (rotated) {
      expect(shape.extrusions[0]?.rectangle).toBeUndefined();
      expect(straightSweep(geometry)).toBeNull();
    } else {
      expect(shape.extrusions[0]?.rectangle).toEqual({ x: 200, y: 200 });
      expect(straightSweep(geometry)).toMatchObject({ section: { shape: "rect", width: 200, height: 200 } });
    }
  });

  it("withholds a disk that a nonuniform map would turn into an ellipse", () => {
    const read = shapeReader(`#70=IFCCARTESIANPOINT((0.,0.,2000.));
#71=IFCPOLYLINE((#6,#70));
#72=IFCSWEPTDISKSOLID(#71,8.,$,$,$);
#73=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#72));
#74=IFCREPRESENTATIONMAP(#4,#73);
#75=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,1.,$,2.,3.);
#83=IFCMAPPEDITEM(#74,#75);`);
    const shape = read();
    expect(shape.sweptDisks).toHaveLength(0);
    expect(shape.unread).toMatch(/nonuniform/);
  });

  it("reads IfcTriangulatedFaceSet and IfcTriangulatedIrregularNetwork with exact world-mm vertices and indices", () => {
    const step = `${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(2.,3.,0.),(0.,3.,1.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,2,3),(1,3,4)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCBEARING('0000000000000000000010',$,'B-1',$,$,#8,#13,$,.POT.);
#15=IFCTRIANGULATEDIRREGULARNETWORK(#10,$,.F.,((1,2,3),(1,3,4)),$,(0,0));
#16=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#15));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#18=IFCGEOTECHNICALSTRATUM('0000000000000000000011',$,'Chalk',$,$,#8,#17,$,.SOLID.);
#19=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#14,#18),#7);
ENDSEC;
END-ISO-10303-21;`;

    const src = readIfcSource(step, { sourceId: "m1", label: "m1", disciplines: ["structural"] });
    const bearing = src.products.find((p) => p.entity === "IfcBearing");
    const stratum = src.products.find((p) => p.entity === "IfcGeotechnicalStratum");

    expect(bearing?.geometry.unread).toBe(MESH_GEOMETRY);
    expect(bearing?.geometry.meshes).toHaveLength(1);
    expect(bearing?.geometry.meshes?.[0]?.closed).toBe(true);
    expect(Array.from(bearing?.geometry.meshes?.[0]?.indices ?? [])).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(bearing?.geometry.meshes?.[0]?.positionsMm ?? [])).toEqual([0, 0, 0, 2000, 0, 0, 2000, 3000, 0, 0, 3000, 1000]);

    expect(stratum?.geometry.unread).toBe(MESH_GEOMETRY);
    expect(stratum?.geometry.meshes).toHaveLength(1);
    expect(stratum?.geometry.meshes?.[0]?.closed).toBe(false);
    expect(Array.from(stratum?.geometry.meshes?.[0]?.indices ?? [])).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it("keeps mesh bounds in the bearing's own axes as well as the host frame", () => {
    const step = `${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(2.,3.,0.),(0.,3.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3),(1,3,4)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCBEARING('0000000000000000000010',$,'B-1',$,$,#8,#13,$,.POT.);
#15=IFCDIRECTION((1.,1.,0.));
#16=IFCCARTESIANPOINT((10.,-1.,4.));
#17=IFCDIRECTION((0.,0.,1.));
#18=IFCAXIS2PLACEMENT3D(#16,#17,#15);
#19=IFCLOCALPLACEMENT(#8,#18);
#20=IFCBEARING('0000000000000000000011',$,'B-2',$,$,#19,#13,$,.POT.);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#14,#20),#7);
ENDSEC;
END-ISO-10303-21;`;
    const src = readIfcSource(step, { sourceId: "rotation", label: "rotation", disciplines: ["structural"] });
    const bearings = src.products.filter((p) => p.entity === "IfcBearing");
    expect(bearings).toHaveLength(2);
    for (const bearing of bearings) {
      const local = bearing.placement!.bounds!;
      expect(local.min.x).toBeCloseTo(0, 6);
      expect(local.min.y).toBeCloseTo(0, 6);
      expect(local.min.z).toBeCloseTo(0, 6);
      expect(local.max.x).toBeCloseTo(2000, 6);
      expect(local.max.y).toBeCloseTo(3000, 6);
      expect(local.max.z).toBeCloseTo(1000, 6);
    }
    // The world box diagonal is parallel to product X. Its endpoints alone would give zero local Y.
    const world = bearings.find((p) => p.name === "B-2")!.geometry.bounds!;
    expect(world.min.x).toBeCloseTo(10000 - 3000 / Math.SQRT2, 6);
    expect(world.max.x).toBeCloseTo(10000 + 2000 / Math.SQRT2, 6);
    expect(world.min.y).toBeCloseTo(-1000, 6);
    expect(world.max.y).toBeCloseTo(-1000 + 5000 / Math.SQRT2, 6);
    expect(world.max.z).toBeCloseTo(5000, 6);
  });

  it("bounds only the faces of each product sharing a point list, including mapped indices", () => {
    // Two interleaved triangles, hundreds of metres apart. B-3 reuses B-1 after a quarter turn.
    const step = `${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(900.,900.,900.),(2.,0.,0.),(901.,900.,900.),(0.,3.,1.),(900.,902.,900.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),(5,1,3));
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCBEARING('0000000000000000000010',$,'B-1',$,$,#8,#13,$,.POT.);
#15=IFCINDEXEDPOLYGONALFACE((6,4,2));
#16=IFCPOLYGONALFACESET(#10,.F.,(#15),$);
#17=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#16));
#18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));
#19=IFCBEARING('0000000000000000000011',$,'B-2',$,$,#8,#18,$,.POT.);
#20=IFCDIRECTION((0.,1.,0.));
#21=IFCCARTESIANPOINT((10.,-1.,4.));
#22=IFCDIRECTION((0.,0.,1.));
#23=IFCAXIS2PLACEMENT3D(#21,#22,#20);
#24=IFCLOCALPLACEMENT(#8,#23);
#25=IFCBEARING('0000000000000000000012',$,'B-3',$,$,#24,#13,$,.POT.);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#14,#19,#25),#7);
ENDSEC;
END-ISO-10303-21;`;
    const src = readIfcSource(step, { sourceId: "shared", label: "shared", disciplines: ["structural"] });
    const first = src.products.find((p) => p.name === "B-1")!;
    const second = src.products.find((p) => p.name === "B-2")!;
    const rotated = src.products.find((p) => p.name === "B-3")!;
    const near = { min: { x: 0, y: 0, z: 0 }, max: { x: 2000, y: 3000, z: 1000 } };
    expect(first.geometry.bounds).toEqual(near);
    expect(rotated.placement!.bounds).toEqual(near);
    expect(rotated.geometry.bounds).toEqual({ min: { x: 7000, y: -1000, z: 4000 }, max: { x: 10000, y: 1000, z: 5000 } });
    expect(second.geometry.bounds).toEqual({ min: { x: 900000, y: 900000, z: 900000 }, max: { x: 901000, y: 902000, z: 900000 } });
    const tri = first.geometry.meshes![0]!;
    const poly = second.geometry.meshes![0]!;
    expect(Array.from(tri.positionsMm)).toEqual([0, 0, 0, 2000, 0, 0, 0, 3000, 1000]);
    expect(Array.from(tri.indices)).toEqual([2, 0, 1]);
    expect(Array.from(poly.positionsMm)).toEqual([900000, 900000, 900000, 901000, 900000, 900000, 900000, 902000, 900000]);
    expect(Array.from(poly.indices)).toEqual([2, 1, 0]);
    expect(rotated.geometry.meshes![0]!.indices).toBe(tri.indices);
  });

  it("reads IfcPolygonalFaceSet and triangulates quads and concave polygons", () => {
    const step = `${HEADER}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,4.,0.),(2.,1.,0.),(0.,4.,0.)));
#11=IFCINDEXEDPOLYGONALFACE((1,2,3,4,5));
#12=IFCPOLYGONALFACESET(#10,.T.,(#11),$);
#13=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#12));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=IFCCOLUMN('0000000000000000000012',$,'Pier-1',$,$,#8,#14,$,.PIERSTEM.);
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000021',$,$,$,(#15),#7);
ENDSEC;
END-ISO-10303-21;`;

    const src = readIfcSource(step, { sourceId: "m2", label: "m2", disciplines: ["structural"] });
    const pier = src.products.find((p) => p.entity === "IfcColumn");
    expect(pier?.geometry.meshes).toHaveLength(1);
    expect(pier?.geometry.meshes?.[0]?.positionsMm).toHaveLength(15);
    // 5-gon triangulates into 3 triangles = 9 indices
    expect(pier?.geometry.meshes?.[0]?.indices).toHaveLength(9);
  });

  it("reads IfcFacetedBrep with vertex deduplication and quad triangulation", () => {
    const step = `${HEADER}
#20=IFCCARTESIANPOINT((0.,0.,0.));
#21=IFCCARTESIANPOINT((1.,0.,0.));
#22=IFCCARTESIANPOINT((1.,1.,0.));
#23=IFCCARTESIANPOINT((0.,1.,0.));
#24=IFCPOLYLOOP((#20,#21,#22,#23));
#25=IFCFACEOUTERBOUND(#24,.T.);
#26=IFCFACE((#25));
#27=IFCCLOSEDSHELL((#26));
#28=IFCFACETEDBREP(#27);
#29=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#28));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#29));
#31=IFCPILE('0000000000000000000013',$,'Pile-1',$,$,#8,#30,$,.BORED.,.CAST_IN_PLACE.);
#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000022',$,$,$,(#31),#7);
ENDSEC;
END-ISO-10303-21;`;

    const src = readIfcSource(step, { sourceId: "m3", label: "m3", disciplines: ["structural"] });
    const pile = src.products.find((p) => p.entity === "IfcPile");
    expect(pile?.geometry.meshes).toHaveLength(1);
    expect(pile?.geometry.meshes?.[0]?.closed).toBe(true);
    expect(pile?.geometry.meshes?.[0]?.positionsMm).toHaveLength(12);
    expect(Array.from(pile?.geometry.meshes?.[0]?.indices ?? [])).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it("reads IfcShellBasedSurfaceModel open face shells into triangulated meshes", () => {
    const step = `${HEADER}
#40=IFCCARTESIANPOINT((0.,0.,0.));
#41=IFCCARTESIANPOINT((2.,0.,0.));
#42=IFCCARTESIANPOINT((2.,2.,0.));
#43=IFCCARTESIANPOINT((0.,2.,0.));
#44=IFCPOLYLOOP((#40,#41,#42,#43));
#45=IFCFACEOUTERBOUND(#44,.T.);
#46=IFCFACE((#45));
#47=IFCOPENSHELL((#46));
#48=IFCSHELLBASEDSURFACEMODEL((#47));
#49=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#48));
#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#49));
#51=IFCSIGNAL('0000000000000000000014',$,'Signal-1',$,$,#8,#50,$,.VISUAL.);
#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000023',$,$,$,(#51),#7);
ENDSEC;
END-ISO-10303-21;`;

    const src = readIfcSource(step, { sourceId: "m4", label: "m4", disciplines: ["electrical"] });
    const sig = src.products.find((p) => p.entity === "IfcSignal");
    expect(sig?.geometry.meshes).toHaveLength(1);
    expect(sig?.geometry.meshes?.[0]?.positionsMm).toHaveLength(12);
    expect(Array.from(sig?.geometry.meshes?.[0]?.indices ?? [])).toEqual([0, 1, 2, 0, 2, 3]);
  });
});

function shapeReader(items: string) {
  const file = readStep(
    HEADER +
      items +
        "\n#90=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#83));\n#91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90));ENDSEC;END-ISO-10303-21;",
  );
  const geo = new GeometryReader(file, 1);
  return () => geo.readShape({ kind: "ref", id: 91 }, IDENTITY);
}

it.each([
  "IFCFACETEDBREP(#74)",
  "IFCSHELLBASEDSURFACEMODEL((#74))",
  "IFCFACEBASEDSURFACEMODEL((#74))",
])("rejects malformed 3D vertices without inventing a zero coordinate in %s", (item) => {
  const shape = (xyz: string) => shapeReader(`
#60=IFCCARTESIANPOINT((${xyz}));
#61=IFCCARTESIANPOINT((1500.,0.,0.));
#62=IFCCARTESIANPOINT((1500.,500.,0.));
#71=IFCPOLYLOOP((#60,#61,#62));
#72=IFCFACEOUTERBOUND(#71,.T.);
#73=IFCFACE((#72));
#74=IFCCLOSEDSHELL((#73));
#83=${item};`)();
  for (const xyz of ["$,0.,0.", "1000.,#404,0.", "1000.,0.,$", "1000.,0.", "1000.,0.,0.,0."]) {
    const bad = shape(xyz);
    expect(bad.meshes).toHaveLength(0);
    expect(bad.meshWorldCorners).toHaveLength(0);
    expect(bad.unread).toMatch(/incomplete/);
  }
  expect(shape("0.,0.,0.").meshes[0]?.positionsMm[0]).toBe(0);
  expect(shape("1000.,0.,0.").meshes[0]?.positionsMm[0]).toBe(1000);
});

const opening = [
  `#81=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4000.,0.,0.),(4000.,4000.,0.),(0.,4000.,0.),(1000.,1000.,0.),(1000.,3000.,0.),(3000.,3000.,0.),(3000.,1000.,0.)),$);
#82=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,6,7,8)));
#83=IFCPOLYGONALFACESET(#81,.F.,(#82),$);`,
  [
    "#60=IFCCARTESIANPOINT((0.,0.,0.));", "#61=IFCCARTESIANPOINT((4000.,0.,0.));",
    "#62=IFCCARTESIANPOINT((4000.,4000.,0.));", "#63=IFCCARTESIANPOINT((0.,4000.,0.));",
    "#64=IFCCARTESIANPOINT((1000.,1000.,0.));", "#65=IFCCARTESIANPOINT((1000.,3000.,0.));",
    "#66=IFCCARTESIANPOINT((3000.,3000.,0.));", "#67=IFCCARTESIANPOINT((3000.,1000.,0.));",
    "#70=IFCPOLYLOOP((#60,#61,#62,#63));", "#71=IFCPOLYLOOP((#64,#65,#66,#67));",
    "#72=IFCFACEOUTERBOUND(#70,.T.);", "#73=IFCFACEBOUND(#71,.T.);",
    "#74=IFCFACE((#73,#72));", "#75=IFCOPENSHELL((#74));", "#83=IFCSHELLBASEDSURFACEMODEL((#75));",
  ].join("\n"),
];

it.each(["#75,#404", "#404,#75"])("rejects a surface model whose shell list is incomplete (%s)", (shells) => {
  const partial = opening[1]!.replace("((#75))", `((${shells}))`);
  const shape = shapeReader(partial)();
  expect(shape.meshes).toHaveLength(0);
  expect(shape.unread).toMatch(/incomplete/i);
});

it.each(opening)("leaves the middle of a polygonal face open (case %#)", (source) => {
  const hole = shapeReader(source)().meshes[0]!;
  const { indices, positionsMm } = hole;
  let area = 0;
  for (let k = 0; k < indices.length; k += 3) {
    const a = 3 * indices[k]!, b = 3 * indices[k + 1]!, c = 3 * indices[k + 2]!;
    const x = (i: number) => positionsMm[i]!;
    const y = (i: number) => positionsMm[i + 1]!;
    area += Math.abs((x(b) - x(a)) * (y(c) - y(a)) - (x(c) - x(a)) * (y(b) - y(a))) / 2;
    const edge = (i: number, j: number) => (x(j) - x(i)) * (2000 - y(i)) - (y(j) - y(i)) * (2000 - x(i));
    expect(Math.min(edge(a, b), edge(b, c), edge(c, a))).toBeLessThan(0);
  }
  expect(area).toBe(12e6);
});

it("retains the open cone and shared indices after 32 instances", () => {
  const ringPoints = Array.from({ length: 302 }, (_, i) => {
    const a = (i / 302) * 2 * Math.PI;
    return "(" + (1000 * Math.cos(a)).toFixed(4) + "," + (1000 * Math.sin(a)).toFixed(4) + ",0.)";
  });
  const triangles = ringPoints.map((_, i) => "(1," + (i + 2) + "," + (((i + 1) % 302) + 2) + ")");
  const repeated = shapeReader(
    "#81=IFCCARTESIANPOINTLIST3D(((0.,0.,1000.)," +
      ringPoints.join(",") +
      "),$);\n#83=IFCTRIANGULATEDFACESET(#81,$,.F.,(" +
      triangles.join(",") +
      "),$);",
  );
  const first = repeated().meshes[0]!;
  expect(first.indices).toHaveLength(302 * 3);
  for (let i = 0; i < 32; i++) {
    const mesh = repeated().meshes[0]!;
    expect(mesh.indices).toBe(first.indices);
    expect(mesh.closed).toBe(false);
  }
});

it.each([
  ["missing vertex", "(1,2,404)", "$"],
  ["fractional vertex", "(1,2,3.5)", "$"],
  ["extra vertex", "(1,2,3,4)", "$"],
  ["missing mapped index", "(1,2,4)", "(1,2,3)"],
  ["wrapped mapped index", "(1,2,4)", "(1,2,3,4294967300)"],
])("withholds the entire face set when one triangle has an invalid index or size (%s)", (_, face, map) => {
  const read = shapeReader(`#81=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,2.,0.),(0.,0.,2.)),$);
#83=IFCTRIANGULATEDFACESET(#81,$,.T.,((1,3,2),(1,4,3),(2,3,4),${face}),${map});`);
  for (let i = 0; i < 2; i++) {
    const shape = read();
    expect(shape.meshes).toHaveLength(0);
    expect(shape.meshWorldCorners).toHaveLength(0);
  }
});

it.each([
  ["triangles", "IFCTRIANGULATEDFACESET(#81,$,.F.,((1,2,4)),$)"],
  ["polygons", "IFCPOLYGONALFACESET(#81,.F.,(#82),$)"],
])("rejects a missing coordinate in %s only when the mesh uses that point", (_, item) => {
  const read = (last: number) => shapeReader(`#81=IFCCARTESIANPOINTLIST3D(((0.,0.,1.),(2.,0.,1.),(0.,2.,1.),(0.,2.,$)),$);
#82=IFCINDEXEDPOLYGONALFACE((1,2,${last}));
#83=${item.replace("(1,2,4)", "(1,2," + last + ")")};`)();
  expect(read(4).meshes).toHaveLength(0);
  expect(read(3).meshes).toHaveLength(1);
});

it.each(["1.", "1.008"])("respects a known profile angle inside the inferred rectangle tolerance (Y scale %s)", (yScale) => {
  const shape = shapeReader(`#67=IFCCARTESIANPOINT((0.,0.));
#68=IFCDIRECTION((1.,1.));
#69=IFCAXIS2PLACEMENT2D(#67,#68);
#70=IFCRECTANGLEPROFILEDEF(.AREA.,$,#69,4000.,400.);
#71=IFCDIRECTION((0.,0.,1.));
#72=IFCEXTRUDEDAREASOLID(#70,#4,#71,300.);
#73=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#72));
#74=IFCREPRESENTATIONMAP(#4,#73);
#75=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,1.,$,${yScale},1.);
#83=IFCMAPPEDITEM(#74,#75);`)();
  const geometry = { extrusions: shape.extrusions, bounds: null, unread: shape.unread };
  expect(verticalPrism(geometry)?.outline).toHaveLength(4);
  if (yScale === "1.") {
    expect(straightSweep(geometry)?.section.shape).toBe("rect");
    expect(lyingSweep(geometry)?.section.shape).toBe("rect");
  } else {
    expect(straightSweep(geometry)).toBeNull();
    expect(lyingSweep(geometry)).toBeNull();
  }
});

it.each([1, -1])("preserves survey-scale polygon area and winding (%i) with and without a visible fan", (sign) => {
  // Millimetre offsets at a survey origin. A straight fan from the lower
  // left is valid for the first profile, but would fill the second's notch.
  const check = (points: [number, number][], expectedArea: number) => {
    const xyz = points.map(([x, y]) => `(${4_000_000_000 + x}.,${6_000_000_000 + y}.,0.)`);
    const ids = points.map((_, i) => sign > 0 ? i + 1 : points.length - i);
    const mesh = shapeReader(`#81=IFCCARTESIANPOINTLIST3D((${xyz.join(",")}),$);
#82=IFCINDEXEDPOLYGONALFACE((${ids.join(",")}));
#83=IFCPOLYGONALFACESET(#81,.F.,(#82),$);`)().meshes[0]!;
    const { indices, positionsMm: p } = mesh;
    expect(indices).toHaveLength(3 * (points.length - 2));
    let area = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
      const twice = (p[b]! - p[a]!) * (p[c + 1]! - p[a + 1]!) - (p[b + 1]! - p[a + 1]!) * (p[c]! - p[a]!);
      expect(twice * sign).toBeGreaterThan(0);
      area += Math.abs(twice) / 2;
    }
    expect(area).toBe(expectedArea);
  };
  check([[0, 0], [8, 0], [8, 8], [4, 6], [0, 8]], 56);
  check([[0, 0], [8, 0], [8, 8], [5, 8], [5, 2], [3, 2], [3, 8], [0, 8]], 52);
});

it("retains a room mesh for reference, reports the open shell, and keeps missing units distinct from missing products", () => {
  const src = readIfcSource(HEADER + `
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,3.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCSPACE('0000000000000000000014',$,'Room',$,$,#8,#13,$,.ELEMENT.,.INTERNAL.,$);
#15=IFCBUILDINGSTOREY('0000000000000000000015',$,'Base',$,$,#8,$,$,.ELEMENT.,0.);
#16=IFCRELAGGREGATES('0000000000000000000016',$,$,$,#15,(#14));
#17=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000017',$,$,$,(#18),$);
#18=IFCTENDON('0000000000000000000018',$,'Strand',$,$,#8,#13,$,'Grade',.STRAND.,0.02,0.0003,19000.,$,$,$);
#19=IFCALIGNMENT('0000000000000000000019',$,'Axis',$,$,#8,$,$);
ENDSEC;
END-ISO-10303-21;`, {sourceId:"room",label:"Room",disciplines:["architecture","structure"]});
  const room = src.products.find(p => p.entity === "IfcSpace")!;
  expect(room.geometry.meshes).toHaveLength(1);
  expect(room.geometry.unread).toBeTruthy();
  expect(room.geometry.unread).not.toEqual(MESH_GEOMETRY);
  expect(src.products.find(p => p.entity === "IfcTendon")?.properties.IfcTendon?.TensionForce).toBe(19000);
});

it("withholds unconvertible tendon forces, headings and port placements while retaining readable dimensions", () => {
  const text = HEADER.replace("((#5))","((#5,#30,#31))") + `
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,3.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#18=IFCTENDON('0000000000000000000018',$,'Strand',$,$,#8,#13,$,'Grade',.STRAND.,0.02,0.0003,19.,$,$,$);
#19=IFCALIGNMENT('0000000000000000000019',$,'Axis',$,$,#8,#13,$);
#20=IFCALIGNMENTHORIZONTAL('0000000000000000000020',$,$,$,$,$,$);
#21=IFCALIGNMENTSEGMENT('0000000000000000000021',$,$,$,$,$,$,#22);
#22=IFCALIGNMENTHORIZONTALSEGMENT($,$,#23,1.,0.,0.,10.,$,.LINE.);
#23=IFCCARTESIANPOINT((0.,0.));
#24=IFCRELNESTS('0000000000000000000024',$,$,$,#19,(#20));
#25=IFCRELNESTS('0000000000000000000025',$,$,$,#20,(#21));
#26=IFCDISTRIBUTIONPORT('0000000000000000000026',$,'Port',$,$,#27,$,.SOURCE.,.PIPE.,$);
#27=IFCLOCALPLACEMENT(#99,#4);
#28=IFCRELNESTS('0000000000000000000028',$,$,$,#18,(#26));
#30=IFCSIUNIT(*,.FORCEUNIT.,.BAD.,.NEWTON.);
#31=IFCSIUNIT(*,.PLANEANGLEUNIT.,.BAD.,.RADIAN.);
ENDSEC;
END-ISO-10303-21;`;
  for (const valid of [false,true]) {
    const source = readIfcSource(valid ? text.replace(".BAD.", ".KILO.").replace(".BAD.", "$") : text, {sourceId:"units",label:"Units",disciplines:["structure","civil"]});
    const strand = source.products.find(p => p.entity === "IfcTendon")!;
    expect(strand.properties.IfcTendon?.TensionForce).toBe(valid ? 19000 : undefined);
    expect(strand.properties.IfcTendon?.NominalDiameter).toBe(20);
    expect(strand.ports?.[0]?.position).toBeNull();
    expect(source.products.find(p=>p.entity === "IfcAlignment")?.alignment?.horizontal[0]?.startDirectionRad).toBe(valid ? 1 : undefined);
  }
});
