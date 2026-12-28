import { writeSectionedSolidHorizontalBody } from "../src/alignment-export";
import { StepGraph } from "../src/step";
import { MESH_GEOMETRY } from "@permitzip/bim-kernel";
import { readIfcSource } from "../src";

const SECTIONED_AND_SWEPT_SOLID_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [Alignment-basedReferenceView]'),'2;1');
FILE_NAME('sectioned-solid.ifc','2026-12-11T09:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Bridge',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCSITE('0000000000000000000002',$,'Site',$,$,#8,$,$,.ELEMENT.,$,$,$,$,$);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#7));
#10=IFCBRIDGE('0000000000000000000004',$,'Viaduct',$,$,#8,$,$,.ELEMENT.,.GIRDER.);
#11=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#7,(#10));
#20=IFCCARTESIANPOINT((0.,0.));
#21=IFCDIRECTION((1.,0.));
#22=IFCAXIS2PLACEMENT2D(#20,#21);
#23=IFCVECTOR(#21,1.);
#24=IFCLINE(#20,#23);
#25=IFCCURVESEGMENT(.CONTINUOUS.,#22,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(40.),#24);
#26=IFCCOMPOSITECURVE((#25),.F.);
#30=IFCCARTESIANPOINT((0.,10.));
#31=IFCDIRECTION((1.,0.));
#32=IFCAXIS2PLACEMENT2D(#30,#31);
#33=IFCVECTOR(#31,1.);
#34=IFCLINE(#30,#33);
#35=IFCCURVESEGMENT(.CONTINUOUS.,#32,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(40.),#34);
#36=IFCGRADIENTCURVE((#35),.F.,#26,$);
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,6.,2.);
#41=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,6.,3.);
#42=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),0.,0.,0.,#36);
#43=IFCAXIS2PLACEMENTLINEAR(#42,$,$);
#44=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(40.),0.,0.,0.,#36);
#45=IFCAXIS2PLACEMENTLINEAR(#44,$,$);
#46=IFCSECTIONEDSOLIDHORIZONTAL(#36,(#40,#41),(#43,#45),.F.);
#47=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#46));
#48=IFCPRODUCTDEFINITIONSHAPE($,$,(#47));
#49=IFCSLAB('0000000000000000000049',$,'Deck-Span-1',$,$,#8,#48,$,.BASESLAB.);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000050',$,$,$,(#49),#10);
#60=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.6,0.4);
#61=IFCDIRECTION((0.,0.,1.));
#62=IFCFIXEDREFERENCESWEPTAREASOLID(#60,$,#36,$,$,#61);
#63=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#62));
#64=IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#65=IFCBEAM('0000000000000000000065',$,'Edge-Beam-1',$,$,#8,#64,$,.GIRDER_SEGMENT.);
#66=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000066',$,$,$,(#65),#10);
ENDSEC;
END-ISO-10303-21;`;

describe("IFC 4.3 sectioned & directrix-swept solid import", () => {
  function deckGeometry(text: string) {
    return readIfcSource(text, { sourceId: "deck", label: "Deck", disciplines: ["structural", "civil"] })
      .products.find(p => p.entity === "IfcSlab")!.geometry;
  }

  function transformedDeck(operator: string) {
    return deckGeometry(SECTIONED_AND_SWEPT_SOLID_IFC
      .replace("#40=IFCRECTANGLEPROFILEDEF", `#71=IFCCARTESIANPOINT((1.,2.));
#72=IFCDIRECTION((0.,2.));
#73=IFCDIRECTION((1.,-1.));
#74=IFCDIRECTION((0.,0.));
#75=IFCCARTESIANPOINT((0.,$));
#76=${operator};
#40=IFCDERIVEDPROFILEDEF(.AREA.,$,#70,#76,$);
#70=IFCRECTANGLEPROFILEDEF`)
      .replace("(#40,#41)", "(#40,#40)"));
  }

  it.each([
    ["2D($,$,#71,$)", 3000, 1000],
    ["2DNONUNIFORM($,$,#71,2.,0.5)", 6000, 500],
    ["2DNONUNIFORM(#72,$,#71,2.,$)", 2000, 6000],
    ["2D($,#21,#71,1.)", 1000, 3000],
    ["2D(#21,#73,#71,1.)", 3000, 1000],
  ] as const)("uses IfcBaseAxis for a derived section %s", (op, halfWidth, halfDepth) => {
    const pts = transformedDeck("IFCCARTESIANTRANSFORMATIONOPERATOR" + op).meshes![0]!.positionsMm;
    for (let i = 0; i < pts.length; i += 3) {
      expect(Math.abs(pts[i + 1]! - 1000)).toBeCloseTo(halfWidth, 5);
      expect(Math.abs(pts[i + 2]! - 12000)).toBeCloseTo(halfDepth, 5);
    }
  });

  it.each([
    "2D($,$,#999,1.)", "2D($,$,#75,1.)", "2D(#999,$,#71,1.)", "2D(#74,$,#71,1.)",
    "2D($,#71,#71,1.)", "2D($,$,#71,-1.)", "2DNONUNIFORM($,$,#71,1.,0.)", "3D($,$,#6,1.,$)",
  ])("withholds invalid derived sections %s", op => {
    expect(transformedDeck("IFCCARTESIANTRANSFORMATIONOPERATOR" + op).meshes?.length ?? 0).toBe(0);
  });

  it("does not substitute the parent for a missing transformation", () => {
    expect(deckGeometry(SECTIONED_AND_SWEPT_SOLID_IFC.replace("#40=IFCRECTANGLEPROFILEDEF",
      "#40=IFCDERIVEDPROFILEDEF(.AREA.,$,#70,#999,$);\n#70=IFCRECTANGLEPROFILEDEF")).meshes?.length ?? 0).toBe(0);
  });

  it.each(["(#43,#45)", "(#42,#44)"])("keeps all section offsets through the interior of a span with positions %s", positions => {
    const text = SECTIONED_AND_SWEPT_SOLID_IFC.replace("(#43,#45)", positions)
      .replace("0.,0.,0.,#36", "2.,1.,0.5,#36")
      .replace("0.,0.,0.,#36", "4.,3.,0.5,#36");
    const pts = deckGeometry(text).meshes![0]!.positionsMm;
    const stations = new Set<number>();
    for (let i = 0; i < pts.length; i += 3) {
      const x = pts[i]!;
      const f = (x - 500) / 40000;
      stations.add(x);
      expect(Math.abs(pts[i + 1]! - (2000 + 2000 * f))).toBeCloseTo(3000, 5);
      expect(Math.abs(pts[i + 2]! - (11000 + 2000 * f))).toBeCloseTo(1000 + 500 * f, 5);
    }
    expect(stations).toContain(20500);
    expect(stations.size).toBeGreaterThan(2);
  });

  it.each([
    ["(#40,#41)", "(#40,#41,#40)"],
    ["(#43,#45)", "(#43,#45,#999)"],
    ["0.,0.,0.,#36", "IFCPLANEANGLEMEASURE(2.),0.,0.,#36"],
    ["0.,0.,0.,#36", "0.,0.,0.,#26"],
    ["(#43,#45)", "(#43,#40)"],
  ])("withholds the whole deck on inconsistent sections %s to %s", (source, replacement) => {
    const g = deckGeometry(SECTIONED_AND_SWEPT_SOLID_IFC.replace(source, replacement));
    expect(g.meshes?.length ?? 0).toBe(0);
    expect(g.bounds).toBeNull();
    expect(g.unread).toMatch(/sectioned/i);
  });

  it("does not extend a partial grade into a full deck or beam, but accepts a sweep inside it", () => {
    const partial = SECTIONED_AND_SWEPT_SOLID_IFC
      .replace("POINT((0.,10.))", "POINT((10.,10.))")
      .replace("IFCLENGTHMEASURE(40.),#34", "IFCLENGTHMEASURE(20.),#34");
    const read = (text: string) => readIfcSource(text, { sourceId: "grade", label: "Grade", disciplines: ["structural"] });
    const products = read(partial).products;
    for (const entity of ["IfcSlab", "IfcBeam"]) {
      const product = products.find(p => p.entity === entity)!;
      expect(product.geometry.meshes?.length ?? 0).toBe(0);
      expect(product.geometry.bounds).toBeNull();
    }
    const trimmed = read(partial.replace("#36,$,$,#61", "#36,IFCLENGTHMEASURE(12.),IFCLENGTHMEASURE(27.),#61"));
    const geometry = trimmed.products.find(p => p.entity === "IfcBeam")!.geometry;
    expect(geometry.meshes).toHaveLength(1);
    expect(geometry.bounds?.min.x).toBeCloseTo(12000, 5);
    expect(geometry.bounds?.max.x).toBeCloseTo(27000, 5);
  });

  it("reads inline IfcSectionedSolidHorizontal and IfcFixedReferenceSweptAreaSolid into world-mm meshes", () => {
    const src = readIfcSource(SECTIONED_AND_SWEPT_SOLID_IFC, {
      sourceId: "ssh-inline",
      label: "ssh-inline",
      disciplines: ["structural", "civil"],
    });
    const deck = src.products.find((p) => p.entity === "IfcSlab");
    const beam = src.products.find((p) => p.entity === "IfcBeam");
    expect(deck).toBeDefined();
    expect(beam).toBeDefined();
    for (const p of [deck!, beam!]) {
      expect(p.geometry.unread).toBe(MESH_GEOMETRY);
      expect(p.geometry.meshes).toHaveLength(1);
      expect(p.geometry.meshes![0]!.indices.length).toBeGreaterThanOrEqual(12);
      expect(p.geometry.bounds).not.toBeNull();
      expect(p.geometry.bounds!.max.x - p.geometry.bounds!.min.x).toBeCloseTo(40_000, -1);
    }
  });
});

it("shifts both the outer and inner profile at each section by its own offsets", () => {
  const g = new StepGraph();
  const context = g.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []);
  const axis = g.add("IFCCOMPOSITECURVE", []);
  const ring = (w: number) => [{ x: -w, y: -w }, { x: w, y: -w }, { x: w, y: w }, { x: -w, y: w }];
  writeSectionedSolidHorizontalBody(g, context, axis, [0, 1].map((i) => ({
    distanceAlongMm: 10000 * i, outer: ring(1000), holes: [ring(250)],
    lateralOffsetMm: 2000 + 1000 * i, verticalOffsetMm: 500 + 200 * i,
  })));
  const points = g.all().filter((e) => e.type === "IFCCARTESIANPOINT");
  const starts = points.filter((_, i) => i % 4 === 0).map((e) => e.attrs[0]);
  expect(starts).toEqual([[1000, -500], [1750, 250], [2000, -300], [2750, 450]]
    .map(([x, y]) => ({ list: [{ real: x }, { real: y }] })));
});

describe("indexed hollow deck section fidelity", () => {
  const text = SECTIONED_AND_SWEPT_SOLID_IFC.replace("(#40,#41)", "(#40,#40)").replace(
    "#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,6.,2.);",
    `#40=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#70,(#72));
#70=IFCINDEXEDPOLYCURVE(#71,$,.F.);
#71=IFCCARTESIANPOINTLIST2D(((-3.,-1.),(3.,-1.),(3.,1.),(-3.,1.),(-3.,-1.)),$);
#72=IFCINDEXEDPOLYCURVE(#73,(IFCLINEINDEX((1,2,3,4,1))),.F.);
#73=IFCCARTESIANPOINTLIST2D(((-2.,-0.5),(2.,-0.5),(2.,0.5),(-2.,0.5)),$);`);
  const deck = (data: string) => readIfcSource(data, { sourceId: "d", label: "Deck", disciplines: ["structural", "civil"] })
    .products.find(p => p.entity === "IfcSlab")!.geometry;
  it("reads a complete outline and inner loop", () => {
    expect(deck(text).meshes).toHaveLength(1);
  });
  it.each([
    ["(#72)", "$"], ["(#72)", "()"], ["(#72)", "(#72,#999)"], ["(#72)", "(#999)"],
    ["1,2,3,4,1", "1,2,8,3,4,1"], ["1,2,3,4,1", "1,2,3,4"], ["1,2,3,4,1", "1,2,3,4,1.2"],
    ["-2.,-0.5", "$,-0.5"], ["#40,#40", "#40,#41"], ["#43,#45", "#45,#43"],
  ])("withholds the whole solid when %s becomes %s", (source, replacement) => {
    const g = deck(text.replace(source, replacement));
    expect(g.meshes?.length ?? 0).toBe(0);
    expect(g.unread).toMatch(/sectioned/i);
  });
});

describe("directrix sweep reference frame", () => {
  const beam = (text: string) => readIfcSource(text, { sourceId: "beam", label: "Beam", disciplines: ["structural"] })
    .products.find(p => p.entity === "IfcBeam")!.geometry;
  it.each(["IFCFIXEDREFERENCESWEPTAREASOLID", "IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID"])("projects profile X along the reference for %s", type => {
    const body = beam(SECTIONED_AND_SWEPT_SOLID_IFC.replace("IFCFIXEDREFERENCESWEPTAREASOLID", type)
      .replace("#36,$,$,#61", "#36,IFCLENGTHMEASURE(4.),IFCLENGTHMEASURE(15.),#61"));
    const { min, max } = body.bounds!;
    expect([min.x, max.x, max.y - min.y, max.z - min.z]).toEqual([4000, 15000, 400, 600]);
  });
  it.each(["#999", "$", "#21", "#75"])("rejects an unusable fixed direction %s", ref => {
    const text = SECTIONED_AND_SWEPT_SOLID_IFC.replace("#62=", "#75=IFCDIRECTION((1.,0.,0.));\n#62=");
    expect(beam(text.replace(",$,$,#61", ",$,$," + ref)).bounds).toBeNull();
  });
});

it("accepts duplicated endpoint coordinates in legacy RC3 exports without closing actual gaps", () => {
  const section = SECTIONED_AND_SWEPT_SOLID_IFC.replace("IFC4X3_ADD2", "IFC4X3_RC3").replace("(#40,#41)", "(#40,#40)")
    .replace("#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,6.,2.);",
      `#40=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#70);
#70=IFCINDEXEDPOLYCURVE(#71,(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,4,5,1))),.F.);
#71=IFCCARTESIANPOINTLIST2D(((0.,0.),(1.,0.),(1.,0.),(1.,1.),(0.,1.)),$);`);
  const deck = (data: string) => readIfcSource(data, { sourceId: "d", label: "Deck", disciplines: ["structural"] })
    .products.find(p => p.entity === "IfcSlab")!.geometry;
  expect(deck(section).meshes).toHaveLength(1);
  expect(deck(section.replace("(1.,0.),(1.,0.)", "(1.,0.),(1.,0.1)")).bounds).toBeNull();
  expect(deck(section.replace("IFC4X3_RC3", "IFC4X3_ADD2")).bounds).toBeNull();
  const arc = section.replace("IFCLINEINDEX((1,2)),IFCLINEINDEX((3,4,5,1))", "IFCARCINDEX((1,2,4)),IFCLINEINDEX((4,5,1))");
  expect(deck(arc).bounds!.max.x).toBeGreaterThan(1100);
  expect(deck(arc.replace("((1,2,4))", "((1,3,2))")).bounds).toBeNull();
});

it.each([
  "IFCISHAPEPROFILEDEF(.AREA.,$,$,0.6,0.4,0.02,0.04,$,$,$)",
  "IFCTSHAPEPROFILEDEF(.AREA.,$,$,0.4,0.6,0.02,0.04,$,$,$,$,$)",
  "IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,0.6,0.4,0.01,$,$)",
  "IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,0.3,0.01)",
  "IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,0.6,0.4,0.05)",
])("never lofts an approximate profile bound as a complete solid for %s", profile => {
  const text = SECTIONED_AND_SWEPT_SOLID_IFC.replace("IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.6,0.4)", profile)
    .replace("(#40,#41)", "(#60,#60)");
  const products = readIfcSource(text, { sourceId: "test", label: "Test", disciplines: ["structural", "civil"] }).products;
  const bodies = products.filter(p => p.entity === "IfcSlab" || p.entity === "IfcBeam");
  expect(bodies).toHaveLength(2);
  for (const p of bodies) {
    expect(p.geometry.meshes?.length ?? 0).toBe(0);
    expect(p.geometry.unread).toBeTruthy();
  }
});

describe("hollow sections on legacy and malformed directrices", () => {
  const data = SECTIONED_AND_SWEPT_SOLID_IFC.replace("(#40,#41)", "(#80,#80)").replace("#60,$,#36", "#80,$,#36").replace("#40=", `
#80=IFCDERIVEDPROFILEDEF(.AREA.,$,#81,#82,$);
#81=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#83,(#84));
#82=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#20,2.);
#83=IFCPOLYLINE((#90,#91,#92,#93,#90));
#84=IFCINDEXEDPOLYCURVE(#85,$,.F.);
#85=IFCCARTESIANPOINTLIST2D(((-1.,-1.),(1.,-1.),(1.,1.),(-1.,1.),(-1.,-1.)),$);
#90=IFCCARTESIANPOINT((-2.,-2.));
#91=IFCCARTESIANPOINT((2.,-2.));
#92=IFCCARTESIANPOINT((2.,2.));
#93=IFCCARTESIANPOINT((-2.,2.));
#40=`);
  const body = (text: string, entity = "IfcSlab") => readIfcSource(text, { sourceId: "hollow", label: "Hollow", disciplines: ["structural","civil"] })
    .products.find(p => p.entity === entity)!.geometry;
  it("transforms the inner and outer loops for both lofts and sweeps", () => {
    for (const entity of ["IfcSlab","IfcBeam"]) {
      const mesh = body(data,entity).meshes![0]!;
      expect(mesh.closed).toBe(true);
      const offsets = Array.from(mesh.positionsMm).filter((_,i) => i % 3 === 1);
      expect(new Set(offsets.map(Math.abs))).toEqual(new Set([2000,4000]));
    }
    expect(body(data.replace("(#43,#45)", "(0.,40.)")).bounds?.max.x).toBe(40000);
  });
  it.each([
    ["#91,#92","#91,#99"], ["#91,#92,#93","#91"], ["#85,$", "#40,$"], ["(-1.,-1.)","(-1.)"],
    ["#80,#80","#99,#80"], ["#81,#82","#80,#82"], ["#81,#82","#99,#82"],
    ["(#80,#80)", "$"], ["#36,(#80","#99,(#80"], ["#43,#45","#99,#45"], ["#43,#45","#40,#45"],
    ["#43,#45","#4,#4"], ["#43,#45","IFCPARAMETERVALUE(1.),40."],
    ["(-1.,-1.),(1.,-1.),(1.,1.),(-1.,1.),(-1.,-1.)","(-2.,-2.),(2.,-2.),(2.,2.),(-2.,2.),(-2.,-2.)"],
  ])("rejects a damaged section %s -> %s", (source,replacement) => {
    expect(body(data.replace(source,replacement)).meshes?.length ?? 0).toBe(0);
  });
  it.each([
    ["#36,$,$,#61","#99,$,$,#61"], ["#36,$,$,#61","#36,IFCPARAMETERVALUE(1.),$,#61"],
    ["#36,$,$,#61","#36,25.,20.,#61"], ["#36,$,$,#61","#36,-1.,40.,#61"], ["#36,$,$,#61","#36,$,41.,#61"],
    ["0.,0.,1.","0.,0.,0."], ["0.,0.,1.","0.,$,1."],
    ["(-1.,-1.),(1.,-1.),(1.,1.),(-1.,1.),(-1.,-1.)","(-2.,-2.),(2.,-2.),(2.,2.),(-2.,2.),(-2.,-2.)"],
  ])("rejects a damaged sweep %s -> %s", (source,replacement) => {
    expect(body(data.replace(source,replacement),"IfcBeam").meshes?.length ?? 0).toBe(0);
  });
  it("a vertical tangent cannot fabricate a horizontal station at an endpoint or between profiles", () => {
    const vertical = data.replace("#36=IFCGRADIENTCURVE((#35),.F.,#26,$);", `
#36=IFCPOLYLINE((#6,#94,#95,#96));
#94=IFCCARTESIANPOINT((10.,0.,0.));
#95=IFCCARTESIANPOINT((10.,0.,20.));
#96=IFCCARTESIANPOINT((20.,0.,20.));`);
    for (const stations of ["(10.,40.)", "(0.,40.)"]) expect(body(vertical.replace("(#43,#45)", stations)).meshes?.length ?? 0).toBe(0);
  });
});

it("honors every early-draft distance expression offset and rejects unsupported measures", () => {
  const data = SECTIONED_AND_SWEPT_SOLID_IFC.replace("(#43,#45)", "(#90,#91)").replace("#46=", `
#90=IFCDISTANCEEXPRESSION(0.,2.,3.,1.);
#91=IFCDISTANCEEXPRESSION(40.,$,$,$);
#46=`);
  const deck = (s: string) => readIfcSource(s, { sourceId: "d", label: "Deck", disciplines: ["structural","civil"] })
    .products.find(p => p.entity === "IfcSlab")!.geometry;
  expect(deck(data).bounds?.min.x).toBe(1000);
  expect(deck(data).bounds?.max.y).toBe(5000);
  expect(deck(data).bounds?.max.z).toBe(14000);
  expect(deck(data.replace("2.,3.,1.", "2.,3.,IFCPARAMETERVALUE(1.)")).bounds).toBeNull();
});
