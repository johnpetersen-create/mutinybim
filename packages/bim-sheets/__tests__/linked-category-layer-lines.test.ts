/**
 * @jest-environment node
 *
 * A real plan cut of a two-layer standard-case wall and a gridded ceiling.
 * The cut puts a wall's layer joints and a ceiling's grid on classes of their
 * own (`IFCWALLSTANDARDCASE:LAYER_JOINT`, `IFCCOVERING:GRID`), and the view's
 * setting for the category reaches them with the rest of the element.
 */
import * as WebIFC from "web-ifc";
import { applyReferenceDisplay, referenceStroke, resolveReferenceDisplay, type ReferenceDisplay, type SheetReference } from "@permitzip/bim-kernel";
import { cutIfcPlan } from "../src/ifc-plan";
import { IDENTITY4 } from "../src/plan-geometry";
import { FIRST_PARTY_LINKED_DISPLAY } from "./fixtures/linked-display";

const IFC = [
  "ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('layers.ifc','2026-12-28T00:00:00',(''),(''),'','','');", "FILE_SCHEMA(('IFC2X3'));", "ENDSEC;", "DATA;",
  "#1=IFCPROJECT('0000000000000000000001',$,'Layers',$,$,$,$,(#10),#11);",
  "#2=IFCCARTESIANPOINT((0.,0.,0.));", "#3=IFCDIRECTION((0.,0.,1.));", "#4=IFCDIRECTION((1.,0.,0.));", "#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);",
  "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);", "#11=IFCUNITASSIGNMENT((#12));", "#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
  "#20=IFCLOCALPLACEMENT($,#5);", "#21=IFCSITE('0000000000000000000002',$,'Site',$,$,#20,$,$,.ELEMENT.,$,$,$,$,$);",
  "#22=IFCBUILDING('0000000000000000000003',$,'Building',$,$,#20,$,$,.ELEMENT.,$,$,$);",
  "#23=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level 1',$,$,#20,$,$,.ELEMENT.,0.);",
  "#24=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#21));", "#25=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#21,(#22));", "#26=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#22,(#23));",
  // Two layers of one wall, 100 mm each, side by side: y -50 to 50 and 50 to 150.
  "#30=IFCDIRECTION((1.,0.));", "#31=IFCCARTESIANPOINT((0.,0.));", "#32=IFCAXIS2PLACEMENT2D(#31,#30);", "#33=IFCRECTANGLEPROFILEDEF(.AREA.,$,#32,4000.,100.);", "#34=IFCEXTRUDEDAREASOLID(#33,#5,#3,2700.);",
  "#35=IFCCARTESIANPOINT((0.,100.,0.));", "#36=IFCAXIS2PLACEMENT3D(#35,#3,#4);", "#38=IFCEXTRUDEDAREASOLID(#33,#36,#3,2700.);",
  "#39=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#34,#38));", "#40=IFCPRODUCTDEFINITIONSHAPE($,$,(#39));",
  "#41=IFCWALLSTANDARDCASE('0000000000000000000010',$,'Wall',$,$,#20,#40,$);",
  "#50=IFCCARTESIANPOINT((0.,0.,2400.));", "#51=IFCAXIS2PLACEMENT3D(#50,#3,#4);", "#52=IFCLOCALPLACEMENT(#20,#51);",
  "#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,#32,4000.,3000.);", "#54=IFCEXTRUDEDAREASOLID(#53,#5,#3,50.);", "#55=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#54));",
  "#56=IFCCARTESIANPOINT((600.,0.));", "#57=IFCCARTESIANPOINT((600.,1500.));", "#58=IFCPOLYLINE((#56,#57));", "#59=IFCGEOMETRICCURVESET((#58));", "#60=IFCSHAPEREPRESENTATION(#10,'FootPrint','GeometricCurveSet',(#59));",
  "#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#55,#60));", "#62=IFCCOVERING('0000000000000000000012',$,'Ceiling',$,$,#52,#61,$,.CEILING.);",
  "#90=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#41,#62),#23);",
  "ENDSEC;", "END-ISO-10303-21;",
].join("\n");

const WALL = "IFCWALLSTANDARDCASE";
const JOINT = `${WALL}:LAYER_JOINT`;
const GRID = "IFCCOVERING:GRID";

describe("a linked category reaches the lines a plan cut draws inside its elements", () => {
  const bytes = new TextEncoder().encode(IFC);
  let api: WebIFC.IfcAPI;
  let modelId: number;
  beforeAll(async () => {
    api = new WebIFC.IfcAPI();
    await api.Init();
    modelId = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
  });
  afterAll(() => api.CloseModel(modelId));

  const background = (lookingUp: boolean): SheetReference => ({
    pen: "medium", tone: "ink", strokes: { cut: { pen: "wide", tone: "ink" }, projection: { pen: "thin", tone: "ink" } },
    plan: cutIfcPlan(api, modelId, {
      id: "arch", file: "layers.ifc", bytes, discipline: "architecture", ifcToHostMetres: IDENTITY4, storeyName: "Level 1",
      cutAboveLevelMm: lookingUp ? 2300 : 1200, ...(lookingUp ? { lookingUp, topAboveLevelMm: 2700 } : {}), display: FIRST_PARTY_LINKED_DISPLAY,
    }).plan,
  });
  /** The tone each class prints in; a class that doesn't print is missing. */
  const tones = (lookingUp: boolean, categories?: ReferenceDisplay["categories"]): Record<string, string> => {
    const stored: ReferenceDisplay = { visible: true, halftone: true, ...(categories ? { categories } : {}) };
    const drawn = applyReferenceDisplay(background(lookingUp), resolveReferenceDisplay(stored, "drawing", "architecture"));
    return Object.fromEntries((drawn?.plan.layers ?? []).map((l) => [l.category, referenceStroke(drawn!, l).tone]));
  };

  it("cuts the wall's joint and the ceiling's grid on classes of their own", () => {
    expect(tones(false)).toEqual({ [WALL]: "halftone", [JOINT]: "halftone" });
    expect(tones(true)).toMatchObject({ IFCCOVERING: "halftone", [GRID]: "halftone" });
  });

  it.each(["IFCWALL", WALL])("%s hidden prints no joint; in full colour it inks the joint too", (category) => {
    expect(tones(false, { [category]: { visible: false } })).toEqual({});
    expect(tones(false, { [category]: { halftone: false } })).toEqual({ [WALL]: "ink", [JOINT]: "ink" });
  });

  it("ceilings hidden prints no grid; in full colour it inks the grid too", () => {
    const hidden = tones(true, { IFCCOVERING: { visible: false } });
    expect(hidden).not.toHaveProperty("IFCCOVERING");
    expect(hidden).not.toHaveProperty(GRID);
    expect(tones(true, { IFCCOVERING: { halftone: false } })).toMatchObject({ IFCCOVERING: "ink", [GRID]: "ink" });
  });
});
