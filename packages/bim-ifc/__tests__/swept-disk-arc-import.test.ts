/** @jest-environment node */
import { sweptDiskPathLengthMm } from "@permitzip/bim-kernel";
import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readStep } from "../src/read";

/** A 1 m radius circle in a millimetre project. All angles in these examples are degrees. */
function readDisk(curves: string, operator?: string, length = 1, angle = Math.PI / 180) {
  const file = readStep(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('arcs.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCCIRCLE(#2,1000.);
${curves}
#11=IFCSWEPTDISKSOLID(#10,8.,$,$,$);
#12=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#11));
${operator ? `#13=IFCREPRESENTATIONMAP(#2,#12);
#14=${operator};
#15=IFCMAPPEDITEM(#13,#14);
#16=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#15));` : ""}
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#${operator ? 16 : 12}));
ENDSEC;
END-ISO-10303-21;`);
  return new GeometryReader(file, length, () => angle).readShape({ kind: "ref", id: 17 }, IDENTITY);
}

const quarter = "#10=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);";

it.each([quarter, "#10=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(90.)),(IFCPARAMETERVALUE(0.)),.F.,.PARAMETER.);"])(
  "retains the true quarter-turn length in either direction with six display chords (%s)", (curve) => {
    const disk = readDisk(curve).sweptDisks[0]!;
    expect(disk.pointsMm).toHaveLength(7);
    expect(disk.arcs).toEqual([{ start: 0, end: 6, sweepRad: Math.PI / 2 }]);
    expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(500 * Math.PI, 6);
  },
);

it.each(["CONTINUOUS", "CONTSAMEGRADIENT", "CONTSAMEGRADIENTSAMECURVATURE"])(
  "refuses an open arc declared closed by its %s transition", (transition) => {
    for (const sense of ["T", "F"]) {
      // Even a very short trim within the join tolerance is not a full turn.
      for (const end of [90, 0.0001]) {
        const shape = readDisk(`
#4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(${end})),.T.,.PARAMETER.);
#5=IFCCOMPOSITECURVESEGMENT(.${transition}.,.${sense}.,#4);
#10=IFCCOMPOSITECURVE((#5),.F.);`);
        expect(shape.unread).toMatch(/directrix/);
        expect(shape.sweptDisks).toHaveLength(0);
      }
    }
  },
);

it("checks the final seam of a composite independently of its interior joins", () => {
  const half = (transition: string) => readDisk(`
#4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);
#5=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(90.)),(IFCPARAMETERVALUE(180.)),.T.,.PARAMETER.);
#6=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#4);
#7=IFCCOMPOSITECURVESEGMENT(.${transition}.,.T.,#5);
#10=IFCCOMPOSITECURVE((#6,#7),.F.);`);
  const open = half("DISCONTINUOUS").sweptDisks[0]!;
  expect(open.closed).toBeFalsy();
  expect(sweptDiskPathLengthMm(open)).toBeCloseTo(1000 * Math.PI, 6);
  const invalid = half("CONTINUOUS");
  expect(invalid.unread).toMatch(/directrix/);
  expect(invalid.sweptDisks).toHaveLength(0);
});

it("retains even the intermediate stations of a reversed sub-millimetre trim", () => {
  const disk = readDisk(`
#4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(359.9999)),(IFCPARAMETERVALUE(0.)),.T.,.PARAMETER.);
#5=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.F.,#4);
#10=IFCCOMPOSITECURVE((#5),.F.);`).sweptDisks[0]!;
  expect(disk.closed).toBeFalsy();
  expect(disk.pointsMm).toHaveLength(4);
  expect(disk.arcs?.[0]).toMatchObject({ start: 0, end: 3 });
  expect(disk.pointsMm[0]!.y).toBeCloseTo(0, 7);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(Math.PI / 1800, 7);
});

it("keeps the 24 equal intervals of an indexed arc with sub-micron spacing between its controls", () => {
  const angle = Math.PI / 1_800_000;
  const point = (a: number) => `(${1000 * Math.cos(a)},${1000 * Math.sin(a)},0.)`;
  const disk = readDisk(`
#4=IFCCARTESIANPOINTLIST3D((${[0, angle / 2, angle].map(point).join(",")}),$);
#10=IFCINDEXEDPOLYCURVE(#4,(IFCARCINDEX((1,2,3))),.F.);`).sweptDisks[0]!;
  expect(disk.closed).toBeFalsy();
  expect(disk.pointsMm).toHaveLength(25);
  expect(disk.arcs?.[0]).toMatchObject({ start: 0, end: 24 });
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(1000 * angle, 7);
});

it("reverses and offsets both indexed arcs after a straight lead, keeping the line between them", () => {
  const disk = readDisk(`
#4=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,1000.,1000.),(0.,2000.,0.),(0.,2500.,0.),(0.,3000.,500.),(0.,3500.,0.)),$);
#5=IFCINDEXEDPOLYCURVE(#4,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6))),.F.);
#6=IFCCARTESIANPOINTLIST3D(((0.,3500.,-100.),(0.,3500.,0.)),$);
#7=IFCINDEXEDPOLYCURVE(#6,$,.F.);
#8=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#7);
#9=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.F.,#5);
#10=IFCCOMPOSITECURVE((#8,#9),.F.);`).sweptDisks[0]!;
  expect(disk.arcs).toEqual([{ start: 1, end: 25, sweepRad: Math.PI }, { start: 26, end: 50, sweepRad: Math.PI }]);
  expect(disk.pointsMm[13]!.z).toBeCloseTo(500, 6);
  expect(disk.pointsMm[38]!.z).toBeCloseTo(1000, 6);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(600 + 1500 * Math.PI, 6);
});

it("preserves the virtual closing index when reversing a line and a major arc", () => {
  const disk = readDisk(`
#4=IFCCARTESIANPOINTLIST3D(((1000.,0.,0.),(0.,1000.,0.),(-1000.,0.,0.)),$);
#5=IFCINDEXEDPOLYCURVE(#4,(IFCARCINDEX((1,3,2)),IFCLINEINDEX((2,1))),.F.);
#6=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#5);
#10=IFCCOMPOSITECURVE((#6),.F.);`).sweptDisks[0]!;
  expect(disk.closed).toBe(true);
  expect(disk.pointsMm).toHaveLength(25);
  expect(disk.arcs).toEqual([{ start: 1, end: 25, sweepRad: 1.5 * Math.PI }]);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(1500 * Math.PI + 1000 * Math.SQRT2, 6);
});

it("joins two semicircles with one seam and no extra closing chord", () => {
  const disk = readDisk(`
#4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(180.)),.T.,.PARAMETER.);
#5=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(180.)),(IFCPARAMETERVALUE(360.)),.T.,.PARAMETER.);
#6=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#4);
#7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#10=IFCCOMPOSITECURVE((#6,#7),.F.);`).sweptDisks[0]!;
  expect(disk.closed).toBe(true);
  expect(disk.arcs).toEqual([{ start: 0, end: 12, sweepRad: Math.PI }, { start: 12, end: 24, sweepRad: Math.PI }]);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(2000 * Math.PI, 6);
});

it("keeps collinear arc stations as straight segments", () => {
  const disk = readDisk(`
#4=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(600.,800.,0.),(900.,1200.,0.)),$);
#10=IFCINDEXEDPOLYCURVE(#4,(IFCARCINDEX((1,2,3))),.F.);`).sweptDisks[0]!;
  expect(disk.arcs).toBeUndefined();
  expect(sweptDiskPathLengthMm(disk)).toBe(1500);
});

it("scales the arc and disk radii together under a uniform mapping", () => {
  const disk = readDisk(quarter, "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,2.,$)").sweptDisks[0]!;
  expect(disk.radiusMm).toBe(16);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(1000 * Math.PI, 6);
});

it.each(["$", "#6"])("mirrors only Y when Axis3 is default or explicit +Z (%s)", (axis3) => {
  const shape = readDisk(`
#4=IFCDIRECTION((1.,0.,0.));
#5=IFCDIRECTION((0.,-1.,0.));
#6=IFCDIRECTION((0.,0.,1.));
#7=IFCCARTESIANPOINT((100.,200.,500.));
#10=IFCPOLYLINE((#1,#7));`, `IFCCARTESIANTRANSFORMATIONOPERATOR3D(#4,#5,#1,1.,${axis3})`);
  expect(shape.unread).toBeNull();
  expect(shape.sweptDisks[0]?.pointsMm[1]).toEqual({ x: 100, y: -200, z: 500 });
});

it.each([quarter, `
#4=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,1000.,0.),(2000.,0.,0.)),$);
#10=IFCINDEXEDPOLYCURVE(#4,(IFCARCINDEX((1,2,3))),.F.);`])(
  "withholds a swept arc stretched into an ellipse (%s)", (curve) => {
    const shape = readDisk(curve, "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#1,1.,$,2.,1.)");
    expect(shape.sweptDisks).toHaveLength(0);
    expect(shape.unread).toMatch(/nonuniform/);
  },
);

it("rejects skewed axes even when the mapping reports a single scale factor", () => {
  const shape = readDisk(`#4=IFCDIRECTION((1.,1.,0.));\n${quarter}`, "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,#4,#1,1.,$)");
  expect(shape.sweptDisks).toHaveLength(0);
  expect(shape.unread).toMatch(/nonuniform/);
});

it("measures a complete clockwise turn once through the virtual seam", () => {
  const disk = readDisk("#10=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(360.)),(IFCPARAMETERVALUE(0.)),.F.,.PARAMETER.);").sweptDisks[0]!;
  expect(disk.closed).toBe(true);
  expect(disk.pointsMm).toHaveLength(24);
  expect(disk.arcs).toEqual([{ start: 0, end: 24, sweepRad: 2 * Math.PI }]);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(2000 * Math.PI, 6);
});

it("refuses a numerically collapsed major arc rather than inflating it into a complete circle", () => {
  const body = readDisk("#4=IFCCARTESIANPOINTLIST2D(((0.,0.),(0.,1.E24),(1.,0.)),$);#10=IFCINDEXEDPOLYCURVE(#4,(IFCARCINDEX((1,2,3))),.F.);");
  expect(body.sweptDisks).toHaveLength(0);
});

it.each(["IFCLINEINDEX((1,2,9,1))", "IFCLINEINDEX((1,2,3,1)),IFCLABEL('stray')"])(
  "does not infer a solid profile from a broken indexed perimeter %s", segment => {
    const file = readStep(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('outline.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;
DATA;
#1=IFCCARTESIANPOINTLIST2D(((0.,0.),(0.,500.),(500.,0.)),$);
#2=IFCINDEXEDPOLYCURVE(#1,(${segment}),.F.);
ENDSEC;END-ISO-10303-21;`);
    expect(new GeometryReader(file, 1).closedCurvePoints(file.entities.get(2)!)).toBeNull();
  },
);

it("rejects overflow after applying project units to a finite station or angle", () => {
  const scaled = readDisk("#4=IFCCARTESIANPOINT((1.E308,0.,0.));#10=IFCPOLYLINE((#1,#4));", undefined, 1000);
  expect(scaled.sweptDisks).toHaveLength(0);
  const sweep = readDisk(quarter.replace("90.", "1.E308"), undefined, 1, 100);
  expect(sweep.sweptDisks).toHaveLength(0);
});
