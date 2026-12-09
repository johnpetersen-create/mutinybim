/**
 * @jest-environment node
 *
 * Verifies dynamic IFC 2D plan curve parsing (IFCTRIMMEDCURVE over IFCCIRCLE/IFCLINE,
 * Plan/Annotation fallback, DEGREE plane-angle units) and reflected ceiling plan
 * linked-model cut & floor underlay behavior.
 */
import * as WebIFC from "web-ifc";
import { cutIfcPlan, type PlanCutOptions } from "../src/ifc-plan";
import { IDENTITY4 } from "../src/plan-geometry";
import { FIRST_PARTY_LINKED_DISPLAY } from "./fixtures/linked-display";

const FT = 304.8;

/** Minimal IFC2x3 file in feet + degrees with a wall, a 7'-0" door whose 2D swing arc is an IFCTRIMMEDCURVE on IFCCIRCLE under "Plan", a 3'-0" cabinet (IFCFURNISHINGELEMENT), a ceiling at 9'-0", and a slab at 0'. */
function rcpDoorsFixtureIfc(): string {
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('rcp-doors.ifc','2026-12-09T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC2X3'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPROJECT('0000000000000000000001',$,'RCP Test',$,$,$,$,(#10),#11);",
    "#2=IFCCARTESIANPOINT((0.,0.,0.));",
    "#3=IFCDIRECTION((0.,0.,1.));",
    "#4=IFCDIRECTION((1.,0.,0.));",
    "#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);",
    "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);",
    "#11=IFCUNITASSIGNMENT((#12,#13));",
    "#12=IFCCONVERSIONBASEDUNIT(#14,.LENGTHUNIT.,'FOOT',#15);",
    "#13=IFCCONVERSIONBASEDUNIT(#16,.PLANEANGLEUNIT.,'DEGREE',#17);",
    "#14=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
    "#15=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#18);",
    "#16=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);",
    "#17=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#19);",
    "#18=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
    "#19=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
    "#20=IFCLOCALPLACEMENT($,#5);",
    "#21=IFCSITE('0000000000000000000002',$,'Site',$,$,#20,$,$,.ELEMENT.,$,$,$,$,$);",
    "#22=IFCBUILDING('0000000000000000000003',$,'Building',$,$,#20,$,$,.ELEMENT.,$,$,$);",
    "#23=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level 1',$,$,#20,$,$,.ELEMENT.,0.);",
    "#24=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#21));",
    "#25=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#21,(#22));",
    "#26=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#22,(#23));",
    // Door at (5, 0, 0), 3 ft wide x 7 ft tall, with a "Plan" 2D swing arc (IFCTRIMMEDCURVE over IFCCIRCLE, 0..90 deg) + leaf line (IFCTRIMMEDCURVE over IFCLINE)
    "#30=IFCCARTESIANPOINT((5.,0.,0.));",
    "#31=IFCAXIS2PLACEMENT3D(#30,#3,#4);",
    "#32=IFCLOCALPLACEMENT(#20,#31);",
    "#33=IFCRECTANGLEPROFILEDEF(.AREA.,$,#34,3.,0.25);",
    "#34=IFCAXIS2PLACEMENT2D(#35,#36);",
    "#35=IFCCARTESIANPOINT((1.5,0.));",
    "#36=IFCDIRECTION((1.,0.));",
    "#37=IFCEXTRUDEDAREASOLID(#33,#5,#3,7.);",
    "#38=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#37));",
    // 2D swing arc centered at (0,0), radius 3 ft, trimmed 0..90 degrees + open leaf along +Y
    "#40=IFCCARTESIANPOINT((0.,0.));",
    "#41=IFCAXIS2PLACEMENT2D(#40,#36);",
    "#42=IFCCIRCLE(#41,3.);",
    "#43=IFCTRIMMEDCURVE(#42,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);",
    "#44=IFCDIRECTION((0.,1.));",
    "#45=IFCVECTOR(#44,1.);",
    "#46=IFCLINE(#40,#45);",
    "#47=IFCTRIMMEDCURVE(#46,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(3.)),.T.,.PARAMETER.);",
    "#48=IFCGEOMETRICCURVESET((#43,#47));",
    "#49=IFCSHAPEREPRESENTATION(#10,'Plan','GeometricCurveSet',(#48));",
    "#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#38,#49));",
    "#51=IFCDOOR('0000000000000000000010',$,'Door 101',$,$,#32,#50,$,7.,3.);",
    // Counter/vanity (IFCFURNISHINGELEMENT) 0..3 ft tall at (12, 2, 0)
    "#60=IFCCARTESIANPOINT((12.,2.,0.));",
    "#61=IFCAXIS2PLACEMENT3D(#60,#3,#4);",
    "#62=IFCLOCALPLACEMENT(#20,#61);",
    "#63=IFCRECTANGLEPROFILEDEF(.AREA.,$,#34,4.,2.);",
    "#64=IFCEXTRUDEDAREASOLID(#63,#5,#3,3.);",
    "#65=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#64));",
    "#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#65));",
    "#67=IFCFURNISHINGELEMENT('0000000000000000000011',$,'Vanity',$,$,#62,#66,$);",
    // Ceiling (IFCCOVERING) at 9 ft..9.2 ft with FootPrint GeometricCurveSet ACT ceiling grid lines
    "#70=IFCCARTESIANPOINT((0.,0.,9.));",
    "#71=IFCAXIS2PLACEMENT3D(#70,#3,#4);",
    "#72=IFCLOCALPLACEMENT(#20,#71);",
    "#73=IFCRECTANGLEPROFILEDEF(.AREA.,$,#34,20.,15.);",
    "#74=IFCEXTRUDEDAREASOLID(#73,#5,#3,0.2);",
    "#75=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#74));",
    "#100=IFCCARTESIANPOINT((2.,0.));",
    "#101=IFCCARTESIANPOINT((2.,15.));",
    "#102=IFCCARTESIANPOINT((4.,0.));",
    "#103=IFCCARTESIANPOINT((4.,15.));",
    "#104=IFCCARTESIANPOINT((0.,2.));",
    "#105=IFCCARTESIANPOINT((20.,2.));",
    "#106=IFCPOLYLINE((#100,#101));",
    "#107=IFCPOLYLINE((#102,#103));",
    "#108=IFCPOLYLINE((#104,#105));",
    "#109=IFCGEOMETRICCURVESET((#106,#107,#108));",
    "#110=IFCSHAPEREPRESENTATION(#10,'FootPrint','GeometricCurveSet',(#109));",
    "#76=IFCPRODUCTDEFINITIONSHAPE($,$,(#75,#110));",
    "#77=IFCCOVERING('0000000000000000000012',$,'Ceiling',$,$,#72,#76,$,.CEILING.);",
    // Floor slab (IFCSLAB) at -0.5..0 ft
    "#80=IFCCARTESIANPOINT((0.,0.,-0.5));",
    "#81=IFCAXIS2PLACEMENT3D(#80,#3,#4);",
    "#82=IFCLOCALPLACEMENT(#20,#81);",
    "#83=IFCEXTRUDEDAREASOLID(#73,#5,#3,0.5);",
    "#84=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#83));",
    "#85=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));",
    "#86=IFCSLAB('0000000000000000000013',$,'Floor Slab',$,$,#82,#85,$,.FLOOR.);",
    "#90=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#51,#67,#77,#86),#23);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}

describe("linked IFC 2D curves and RCP door/underlay cutting", () => {
  const bytes = new TextEncoder().encode(rcpDoorsFixtureIfc());
  let api: WebIFC.IfcAPI;
  let modelId: number;

  const cut = (extra: Partial<PlanCutOptions> = {}) =>
    cutIfcPlan(api, modelId, {
      id: "arch",
      file: "rcp-doors.ifc",
      bytes,
      discipline: "architecture",
      ifcToHostMetres: IDENTITY4,
      storeyName: "Level 1",
      cutAboveLevelMm: 4 * FT,
      display: FIRST_PARTY_LINKED_DISPLAY,
      ...extra,
    });

  beforeAll(async () => {
    api = new WebIFC.IfcAPI();
    await api.Init();
    modelId = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
  });
  afterAll(() => api.CloseModel(modelId));

  it("parses IFCTRIMMEDCURVE over IFCCIRCLE/IFCLINE from a Plan representation using DEGREE plane-angle units", () => {
    const { plan, stats } = cut({ cutAboveLevelMm: 3.5 * FT });
    expect(stats.unsupportedCurves).toEqual({});
    expect(stats.symbols).toBeGreaterThanOrEqual(1);
    const doorLayer = plan.layers.find((l) => l.category === "IFCDOOR");
    expect(doorLayer).toBeDefined();
    // 90-degree arc (radius 3 ft = 914.4 mm) + open leaf segment -> multiple segments reaching +3 ft in Y.
    const segs = doorLayer!.segments;
    expect(segs.length / 4).toBeGreaterThanOrEqual(5);
    const ys = segs.filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys) / FT).toBeCloseTo(3, 1);
  });

  it("omits doors and vanities at default 8.5 ft RCP cut, shows doors when cut height lowers to 3.5 ft, and shows doors + vanities at 8.5 ft when underlayBelow is enabled", () => {
    const cats = (extra: Partial<PlanCutOptions>) => new Set(cut(extra).plan.layers.filter((l) => l.segments.length > 0).map((l) => l.category));

    // Standard high RCP cut (8.5 ft): ceiling shows; 7 ft door and 3 ft vanity stay clean/hidden.
    const highRcp = cats({ lookingUp: true, cutAboveLevelMm: 8.5 * FT, topAboveLevelMm: 10 * FT });
    expect(highRcp.has("IFCCOVERING")).toBe(true);
    expect(highRcp.has("IFCDOOR")).toBe(false);
    expect(highRcp.has("IFCFURNISHINGELEMENT")).toBe(false);

    // Lowered RCP cut (3.5 ft): passes through 7 ft door -> door + 2D swing appear (matching Revit).
    const lowRcp = cats({ lookingUp: true, cutAboveLevelMm: 3.5 * FT, topAboveLevelMm: 10 * FT });
    expect(lowRcp.has("IFCCOVERING")).toBe(true);
    expect(lowRcp.has("IFCDOOR")).toBe(true);
    expect(lowRcp.has("IFCFURNISHINGELEMENT")).toBe(false);

    // High RCP cut (8.5 ft) with floor underlay enabled: both door + 2D swing and 3 ft vanity show; floor slab stays excluded.
    const underlayRcp = cats({ lookingUp: true, underlayBelow: true, cutAboveLevelMm: 8.5 * FT, topAboveLevelMm: 10 * FT });
    expect(underlayRcp.has("IFCCOVERING")).toBe(true);
    expect(underlayRcp.has("IFCDOOR")).toBe(true);
    expect(underlayRcp.has("IFCFURNISHINGELEMENT")).toBe(true);
    expect(underlayRcp.has("IFCSLAB")).toBe(false);
  });

  it("emits IFCCOVERING:GRID projection segments for IFCCOVERING FootPrint ceiling grid lines on an RCP cut", () => {
    const { plan } = cut({ lookingUp: true, cutAboveLevelMm: 8.5 * FT, topAboveLevelMm: 10 * FT });
    const bodyLayer = plan.layers.find((l) => l.category === "IFCCOVERING");
    const gridLayer = plan.layers.find((l) => l.category === "IFCCOVERING:GRID");
    expect(bodyLayer).toBeDefined();
    expect(gridLayer).toBeDefined();
    expect(gridLayer!.kind).toBe("projection");
    expect(gridLayer!.segments.length / 4).toBe(3);

    // Floor plan cut (looking down) skips ceilings, so neither IFCCOVERING nor IFCCOVERING:GRID appears.
    const floorPlan = cut({ lookingUp: false, cutAboveLevelMm: 4 * FT });
    expect(floorPlan.plan.layers.find((l) => l.category === "IFCCOVERING:GRID")).toBeUndefined();
  });
});
