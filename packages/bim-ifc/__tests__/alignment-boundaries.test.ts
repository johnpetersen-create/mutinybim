/** @jest-environment node */
import { readStep } from "../src/read";
import { IDENTITY } from "../src/import/geometry";
import { buildAlignmentNestsIndex, readSemanticAlignment, getEvaluatedCurve, evaluateCurveAtDistance, curveFrameAtDistance, resolveAxis2PlacementLinear, lengthValue } from "../src/import/alignment-reader";

const step = (data: string) => readStep("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;" + data + "ENDSEC;END-ISO-10303-21;");
const ref = (id: number) => ({ kind: "ref", id } as const);
const design = `
#1=IFCALIGNMENT('a',$,IFCLABEL('Main'),$,$,$,$,$,.NOTDEFINED.);
#2=IFCALIGNMENTHORIZONTAL('h',$,$,$,$,$,$);
#3=IFCALIGNMENTVERTICAL('v',$,$,$,$,$,$);
#4=IFCALIGNMENTCANT('c',$,$,$,$,$,$,1500.);
#5=IFCRELNESTS('',$,$,$,#1,(#2,#3,#4));
#6=IFCRELNESTS('',$,$,$,#2,(#12));
#7=IFCRELNESTS('',$,$,$,#3,(#13));
#8=IFCRELNESTS('',$,$,$,#4,(#14));
#9=IFCCARTESIANPOINT((0.,0.));
#12=IFCALIGNMENTSEGMENT('',$,$,$,$,$,$,#22);
#13=IFCALIGNMENTSEGMENT('',$,$,$,$,$,$,#23);
#14=IFCALIGNMENTSEGMENT('',$,$,$,$,$,$,#24);
#22=IFCALIGNMENTHORIZONTALSEGMENT($,$,#9,0.,0.,0.,10000.,$,.LINE.);
#23=IFCALIGNMENTVERTICALSEGMENT($,$,20000.,10000.,500.,0.,0.,$,.CONSTANTGRADIENT.);
#24=IFCALIGNMENTCANTSEGMENT($,$,20000.,10000.,20.,$,10.,$,.CONSTANTCANT.);`;
function semantic(data: string, id = 1) {
  const file = step(data);
  return readSemanticAlignment(file, file.entities.get(id)!, 1, IDENTITY, 1, buildAlignmentNestsIndex(file), new Map())?.spec;
}
test("chainage normalization uses the best matching profile, including when one layout is absent", () => {
  expect(semantic(design)).toMatchObject({ name: "Main", railHeadDistanceMm: 1500, startStationMm: 20000,
    vertical: [{ startDistMm: 0, startHeightMm: 500 }], cant: [{ startDistMm: 0, endCantLeftMm: 20, endCantRightMm: 10 }] });
  expect(semantic(design.replace("20000.,10000.", "20100.,10100."))?.vertical?.[0]?.startDistMm).toBe(100);
  for (const layouts of ["#2,#3", "#2,#4"]) expect(semantic(design.replace("#2,#3,#4", layouts))?.startStationMm).toBe(20000);
  expect(semantic(design.replace("1500.", "$"))?.railHeadDistanceMm).toBeUndefined();
  expect(semantic(design.replaceAll("10000.", "0."))).toBeUndefined();
  expect(semantic(design.replaceAll("20000.,10000.", "20000.,0."))?.horizontal).toHaveLength(1);
  expect(semantic(design, 3)).toBeUndefined();
});
test("reject malformed layout siblings without creating plausible geometry at zero", () => {
  for (const [from, to] of [
    ["#2,#3", "#999,#3"], ["(#12)", "(#12,#13)"], ["(#13)", "(#13,#99)"], ["(#14)", "(#14,#12)"],
    ["#9,0.", "$,0."], ["#9,0.", "#9,$"], ["10000.,$", "$,$"], ["10000.,$", "-1.,$"],
    ["20000.,10000.", "$,10000."], ["10000.,500.", "$,500."], ["500.,0.,0.", "$,0.,0."],
    ["500.,0.,0.", "500.,$,0."], ["500.,0.,0.", "500.,0.,$"], ["10000.,20.", "$,20."],
    ["20.,$,10.", "$,$,10."], ["20.,$,10.", "20.,$,$"], ["20.,$,10.", "20.,#9,10."], ["10.,$,.CONSTANT", "10.,#9,.CONSTANT"],
  ] as const) expect(semantic(design.replace(from, to))).toBeUndefined();
});
test("handle legacy transition types and RC4 smoothing field", () => {
  for (const h of ["CIRCULARARC", "CLOTHOID", "BLOSSCURVE", "COSINECURVE", "SINECURVE", "CUBIC", "HELMERTCURVE", "VIENNESEBEND"]) {
    const spec = semantic(design.replace("0.,0.,10000.,$,.LINE.", "30000.,30000.,10000.,$,." + h + "."));
    expect(spec?.horizontal[0]?.kind).not.toBe("line");
    expect(spec?.horizontal[0]?.startRadiusMm).toBe(30000);
  }
  for (const v of ["CIRCULARARC", "CLOTHOID", "PARABOLICARC"]) expect(semantic(design.replace("CONSTANTGRADIENT", v))?.vertical?.[0]?.kind).not.toBe("constant_gradient");
  for (const c of ["LINEARTRANSITION", "HELMERTCURVE", "VIENNESEBEND", "BLOSSCURVE", "COSINECURVE", "SINECURVE"]) {
    expect(semantic(design.replace(".CONSTANTCANT.", "$,." + c + "."))?.cant?.[0]?.kind).not.toBe("constant");
  }
});
test("geometry fallback skips unusable representations and preserves grade", () => {
  const data = `#1=IFCALIGNMENT('a',$,$,$,$,$,#6,$,.NOTDEFINED.);
    #6=IFCPRODUCTDEFINITIONSHAPE($,$,(#99,#7));#7=IFCSHAPEREPRESENTATION($,'Axis','Curve3D',(#99,#8));
    #8=IFCPOLYLINE((#9,#10));#9=IFCCARTESIANPOINT((0.,0.,1.));#10=IFCCARTESIANPOINT((3.,4.,2.));`;
  expect(semantic(data)?.vertical?.[0]).toMatchObject({ horizontalLengthMm: 5, startGradient: 0.2 });
  expect(semantic(data.replace("3.,4.", "0.,0."))).toBeUndefined();
  expect(semantic(data.replace("#6,$", "#77,$"))).toBeUndefined();
  const extra = "#41=IFCRELAGGREGATES('',$,$,$,#1,($,#9));#42=IFCRELNESTS('',$,$,$,$,$);#43=IFCRELNESTS('',$,$,$,#999,());";
  expect(semantic(design + extra)).toEqual(semantic(design));
});
const path = `#1=IFCCARTESIANPOINT((0.,0.));#2=IFCAXIS2PLACEMENT2D(#1,$);
#3=IFCDIRECTION((1.,0.));#4=IFCVECTOR(#3,2.);#5=IFCLINE(#1,#4);
#6=IFCCURVESEGMENT(.CONTINUOUS.,#2,IFCLENGTHMEASURE(0.),IFCPARAMETERVALUE(10.),#5);
#7=IFCCOMPOSITECURVE((#6),.F.);#8=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.F.,#7);
#9=IFCCOMPOSITECURVE((#8),.F.);`;
const curve = (data: string, id = 9) => getEvaluatedCurve(step(data), ref(id), 1, new Map());
test("preserve parent magnitude, sense, arc length and exact tangent on interior stations", () => {
  expect(curve(path)?.totalLengthMm).toBe(20);
  expect(evaluateCurveAtDistance(curve(path)!, 3).p.x).toBe(17);
  const arc = path.replace("IFCLINE(#1,#4)", "IFCCIRCLE(#2,100.)").replace("10.)", "1.5707963267948966)");
  for (const reverse of [true, false]) {
    const result = curve(reverse ? arc : arc.replace(".F.,#7", ".T.,#7"))!;
    expect(result.totalLengthMm).toBeCloseTo(50 * Math.PI, 9);
    const { p, t } = evaluateCurveAtDistance(result, 25 * Math.PI);
    expect(p.x).toBeCloseTo(100 * Math.SQRT1_2, 9);
    expect(p.y).toBeCloseTo(100 * (1 - Math.SQRT1_2), 9);
    expect(t.x).toBeCloseTo((reverse ? -1 : 1) * Math.SQRT1_2, 9);
  }
  expect(curve(path.replace("IFCLINE(#1,#4)", "IFCPOLYNOMIALCURVE(#2,(0.,1.),(0.,2.),(0.,3.))"))?.totalLengthMm).toBeCloseTo(10 * Math.sqrt(14));
});
test("never join a disjoint, cyclic, incomplete or malformed composite", () => {
  for (const [a, b] of [
    ["(#8)", "(#8,#8)"], [".F.,#7", ".U.,#7"], [".F.,#7", ".F.,#9"], ["(#6)", "(#4)"], ["(#6)", "$"],
    ["(#6)", "(#999)"], ["#4);", "#99);"], ["#3,2.", "#3,0."], ["10.),#5", "10.),#99"],
    ["IFCLINE(#1,#4)", "IFCCIRCLE(#2,$)"], ["IFCLINE(#1,#4)", "IFCPOLYNOMIALCURVE(#2,(0.,$,1.),(0.),$)"],
    ["IFCLINE(#1,#4)", "IFCPOLYNOMIALCURVE(#2,(0.,1.),(),$)"],
  ] as const) expect(curve(path.replace(a, b))).toBeNull();
});
test("length measures enforce sign and finiteness, and a vertical tangent cannot define lateral offsets", () => {
  const file = step("#1=IFCPOINTBYDISTANCEEXPRESSION(IFCPOSITIVELENGTHMEASURE(0.),IFCNONNEGATIVELENGTHMEASURE(-1.),$,$,#2);");
  const e = file.entities.get(1)!;
  for (const token of [...e.args, undefined, { kind: "number", value: Infinity } as const]) expect(lengthValue(token)).toBeNull();
  expect(resolveAxis2PlacementLinear(file, e, 1, new Map())).toBeNull();
  const upright = curve("#9=IFCPOLYLINE((#1,#2));#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((0.,0.,10.));")!;
  expect(curveFrameAtDistance(upright, 1, IDENTITY.o)).toBeNull();
});

test("3D placement resolves an omitted reference axis and rejects broken or collinear directions", () => {
  const data = path.replace("POINT((0.,0.))", "POINT((0.,0.,0.))").replace("2D(#1,$)", "3D(#1,#3,$)").replace("1.,0.", "1.,0.,0.");
  expect(curve(data)?.samples[0]?.p.y).toBe(20);
  for (const [a,b] of [
    ["#3,$", "#3,#3"], ["#3,$", "#99,$"], ["#3,$", "#3"], ["1.,0.,0.", "0.,0.,0."],
    ["1.,0.,0.", "1.,0."], ["#1,#3", "#99,#3"], ["IFCAXIS2PLACEMENT3D", "IFCAXIS1PLACEMENT"],
    ["#2,IFCLENGTH", "#99,IFCLENGTH"], ["IFCLINE(#1,#4)", "IFCELLIPSE(#2,3.,2.)"],
  ] as const) expect(curve(data.replace(a,b))).toBeNull();
  expect(curve(path.replace("2D(#1,$)", "2D(#1,#99)"))).toBeNull();
  expect(curve(path.replace("IFCLINE(#1,#4)", "IFCCIRCLE(#2)"))).toBeNull();
});
test("reject truncated and overflowing coordinate lists, preserve closed indexed paths", () => {
  const data = "#1=IFCCARTESIANPOINTLIST2D(((0.,0.),(3.,4.)));#9=IFCINDEXEDPOLYCURVE(#1,(IFCLINEINDEX((1,2)),IFCLINEINDEX((2,1))),.F.);";
  expect(curve(data)?.totalLengthMm).toBe(10);
  for (const parts of ["()", "42", "(IFCLINEINDEX((1,2)),IFCLINEINDEX((1,2)))","(IFCLINEINDEX((1,3)))","(IFCARCINDEX((1,2,1)))"]) {
    expect(curve(data.replace(/,\(IFCLINEINDEX.*,.F./, "," + parts + ",.F."))).toBeNull();
  }
  for (const point of ["(3.)", "(3.,$)", "(3.,4.,5.)", "$"]) expect(curve(data.replace("(3.,4.)", point))).toBeNull();
  expect(curve(data.replace("2D", "3D"))).toBeNull();
  expect(curve(data.replace("LIST2D", "LIST"))).toBeNull();
  expect(getEvaluatedCurve(step(data), ref(9), Number.MAX_VALUE, new Map())).toBeNull();
  expect(getEvaluatedCurve(step(path), undefined, 1, new Map())).toBeNull();
  for (const entity of ["IFCPOLYLINE($)", "IFCPOLYLINE((#1,#1))", "IFCPOLYLINE((#1,#99))", "IFCGRADIENTCURVE($,.F.,#7,$)", "IFCSEGMENTEDREFERENCECURVE((),.F.,#99,$)", "IFCCIRCLE(#2,1.)"]) {
    expect(curve(path + "#99=" + entity + ";",99)).toBeNull();
  }
  const station = { p: IDENTITY.o, t: IDENTITY.x, up: IDENTITY.z, s: 0 };
  expect(evaluateCurveAtDistance({ samples: [station], totalLengthMm: 0 }, 3).p).toEqual(IDENTITY.o);
});
test("incomplete layouts and overflowing stations cannot supply a position", () => {
  expect(semantic(design.replace("20000.,10000.,20.", "$,10000.,20."))).toBeUndefined();
  expect(semantic(design.replace("(#12)", "(#9,#12)"))).toEqual(semantic(design));
  expect(semantic(design.replace("#2,(#12)", "#9,(#12)"))).toBeUndefined();
  expect(semantic(design.replace(/IFCALIGNMENT\('a'.*;/, "IFCALIGNMENT('a');"))?.name).toBeUndefined();
  const file = step(design);
  expect(readSemanticAlignment(file, file.entities.get(1)!, 1, { ...IDENTITY, o: { ...IDENTITY.o, x: Infinity } }, 1, buildAlignmentNestsIndex(file), new Map())).toBeNull();
  expect(lengthValue({ kind: "typed", type: "IFCLENGTHMEASURE", value: { kind: "number", value: Infinity } })).toBeNull();
  const broken = step("#1=IFCAXIS2PLACEMENTLINEAR(#9,$,$);");
  expect(resolveAxis2PlacementLinear(broken, broken.entities.get(1)!, 1, new Map())).toBeNull();
});

import { StepGraph, serializeStep } from "../src/step";
import { writeAlignmentCurveRepresentation, writeAlignmentSemanticDecomposition, writeLinearPlacement, writeSectionedSolidHorizontalBody } from "../src/alignment-export";
import type { Alignment3dSpec } from "@permitzip/bim-kernel";
test("writer and reader agree on signed radius, gradients, cant, offsets and void profiles", () => {
  const g = new StepGraph();
  const context = g.add("IFCGEOMETRICREPRESENTATIONCONTEXT", []);
  const ctx = { g, context, derivedGuid: (key:string) => key, relGuid: (type:string) => type };
  const productRef = g.add("IFCALIGNMENT", []);
  const spec: Alignment3dSpec = {
    horizontal: [
      { kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 100 },
      { kind: "circular_arc", startPoint: { x: 100, y: 0 }, startDirectionRad: 0, startRadiusMm: -100, lengthMm: 50 },
    ],
    vertical: [
      { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 100, startHeightMm: 55, startGradient: 0.1 },
      { kind: "parabolic_arc", startDistMm: 100, horizontalLengthMm: 50, startHeightMm: 65, startGradient: 0.1, endGradient: 0.2 },
    ],
    cant: [
      { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 100, startCantLeftMm: 3, startCantRightMm: 0 },
      { kind: "linear_transition", startDistMm: 100, horizontalLengthMm: 50, startCantLeftMm: 3, startCantRightMm: 0, endCantLeftMm: 0, endCantRightMm: 3 },
    ],
  };
  const { directrixRef } = writeAlignmentCurveRepresentation(ctx, spec, 50);
  writeAlignmentSemanticDecomposition(ctx, { spec, elementId: "a", productRef, productGuid: "a", directrixRef, frameRef: context, floorMm: 50 });
  writeLinearPlacement(g, null, directrixRef, { alignmentId: "a", distanceAlongMm: 50, offsetLateralMm: 3, offsetVerticalMm: 1 }, context);
  const outer = [{x:0,y:0},{x:30,y:0},{x:0,y:30}];
  const holes = [[{x:2,y:2},{x:2,y:4},{x:4,y:2}]];
  writeSectionedSolidHorizontalBody(g, context, directrixRef, [0,150].map(distanceAlongMm => ({ distanceAlongMm, lateralOffsetMm: 5, verticalOffsetMm: 7, outer, holes })));
  const text = serializeStep({ description: [], implementationLevel: "2;1", fileName: "test", timeStamp: "", author: [], organization: [], preprocessor: "", originatingSystem: "", authorization: "", schemas: ["IFC4X3_ADD2"] }, g);
  const file = readStep(text);
  const result = getEvaluatedCurve(file, ref(directrixRef.ref), 1, new Map())!;
  expect(result.totalLengthMm).toBeCloseTo(150, 8);
  expect(evaluateCurveAtDistance(result, 150).p.z).toBeCloseTo(22.5, 8);
  expect(evaluateCurveAtDistance(result, 125).p.y).toBeCloseTo(-100 * (1 - Math.cos(0.25)), 8);
  expect(text).toContain("IFCCARTESIANPOINT((7.,9.))");
  const spec2 = readSemanticAlignment(file, file.entities.get(productRef.ref)!, 1, IDENTITY, 1, buildAlignmentNestsIndex(file), new Map())?.spec;
  expect(spec2?.cant?.[1]?.endCantRightMm).toBe(3);
  const axis = [...file.entities.values()].find(e => e.type === "IFCAXIS2PLACEMENTLINEAR")!;
  expect(resolveAxis2PlacementLinear(file, axis, 1, new Map())?.o.y).toBeCloseTo(3);
});
test("constant-curvature transitions keep their radius, including the zero curvature limit", () => {
  for (const [startRadiusMm, endRadiusMm] of [[100,100],[0,0],[0,100],[100,0]] as const) {
    const g = new StepGraph();
    const context = g.add("IFCGEOMETRICREPRESENTATIONCONTEXT", []);
    const ctx = { g, context, derivedGuid: (key:string) => key, relGuid: (type:string) => type };
    const { directrixRef } = writeAlignmentCurveRepresentation(ctx, { horizontal: [
      { kind: "clothoid", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, startRadiusMm, endRadiusMm, lengthMm: 50 },
    ] }, 0);
    const outer = [{x:0,y:0},{x:30,y:0},{x:0,y:30}];
    writeSectionedSolidHorizontalBody(g, context, directrixRef, [0,50].map(distanceAlongMm => ({ distanceAlongMm, outer })));
    const file = readStep(serializeStep({ description: [], implementationLevel: "2;1", fileName: "test", timeStamp: "", author: [], organization: [], preprocessor: "", originatingSystem: "", authorization: "", schemas: ["IFC4X3_ADD2"] }, g));
    const result = getEvaluatedCurve(file, ref(directrixRef.ref), 1, new Map())!;
    const end = evaluateCurveAtDistance(result, 50);
    expect(end.t.y).toBeCloseTo(Math.sin((startRadiusMm + endRadiusMm) / 400), 8);
    if (startRadiusMm === endRadiusMm) expect(end.p.y).toBeCloseTo(startRadiusMm * (1 - Math.cos(0.5)), 8);
  }
});
