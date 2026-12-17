/**
 * @jest-environment node
 *
 * A space whose outline has arcs in it (Revit writes a curved room as an IfcCompositeCurve of polylines and trimmed
 * circles) converts to a room whose outline follows each arc by straight segments within 1 mm of it. A circle profile
 * space follows the same 1 mm rule. A ceiling or a slab drawn from the same outline converts the same way; a wall
 * whose footprint follows an arc stays linked, as it isn't one straight piece. Synthetic STEP only.
 *
 * Fails on main: every such space stayed linked as "its outline is a curved outline".
 */
import type { Room } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Spaces", disciplines: ["architecture"] };

/**
 * A 6000 x 4000 room whose top side bows out as an arc 1000 mm deep: radius 5000 about (3000, 0), from 53.13 to
 * 126.87 degrees. Exact area: the rectangle plus the circular segment.
 */
const R = 5000;
const CENTRE = [3000, 0] as const;
const A1 = (Math.atan2(4000, 3000) * 180) / Math.PI;
const A2 = 180 - A1;
const THETA = ((A2 - A1) * Math.PI) / 180;
const EXACT_SQM = (6000 * 4000 + ((R * R) / 2) * (THETA - Math.sin(THETA))) / 1e6;

type Variant = "degrees" | "radians" | "milliradians" | "points" | "reversed" | "turned";

/** The file's plane-angle unit: degrees as Revit writes it, or none (radians). */
function start(degrees: boolean): IfcText {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  if (degrees) {
    const rad = f.add("IFCSIUNIT", "*,.PLANEANGLEUNIT.,$,.RADIAN.");
    const deg = f.add("IFCCONVERSIONBASEDUNIT", `#${f.add("IFCDIMENSIONALEXPONENTS", "0,0,0,0,0,0,0")},.PLANEANGLEUNIT.,'DEGREE',#${f.add("IFCMEASUREWITHUNIT", `IFCRATIOMEASURE(${Math.PI / 180}),#${rad}`)}`);
    degreeUnit.set(f, deg);
  }
  return f;
}
const degreeUnit = new WeakMap<IfcText, number>();

function text(f: IfcText, angleUnit = degreeUnit.get(f)): string {
  const t = f.text();
  return angleUnit ? t.replace(/IFCUNITASSIGNMENT\(\(#(\d+)\)\)/, `IFCUNITASSIGNMENT((#$1,#${angleUnit}))`) : t;
}

function line(f: IfcText, points: readonly (readonly [number, number])[]): number {
  return f.add("IFCPOLYLINE", `(${points.map(([x, y]) => `#${f.pt(x, y)}`).join(",")})`);
}

/** The bowed room's outline as a composite curve, written each of the ways a file may write the arc. */
function bowedProfile(f: IfcText, variant: Variant): number {
  const inFileUnits = (a: number) => {
    const rad = (a * Math.PI) / 180;
    return variant === "milliradians" ? rad * 1000 : variant === "radians" ? rad : a;
  };
  const param = (a: number) => `(IFCPARAMETERVALUE(${inFileUnits(a)}))`;
  // "turned": the circle's own x axis points along +y, so its parameters start 90 degrees round.
  const circle = f.add("IFCCIRCLE", `#${f.axis2([...CENTRE], variant === "turned" ? [0, 1] : undefined)},${R}.`);
  const segs: number[] = [];
  const add = (curve: number, sameSense = true) => segs.push(f.add("IFCCOMPOSITECURVESEGMENT", `.CONTINUOUS.,${sameSense ? ".T." : ".F."},#${curve}`));
  if (variant === "reversed") {
    // As Revit writes it: the arc first, its segment running against the arc's own sense.
    add(f.add("IFCTRIMMEDCURVE", `#${circle},${param(A1)},${param(A2)},.T.,.PARAMETER.`), false);
    add(line(f, [[6000, 4000], [6000, 0], [0, 0], [0, 4000]]));
  } else {
    add(line(f, [[0, 4000], [0, 0], [6000, 0], [6000, 4000]]));
    if (variant === "points") {
      const p1 = f.pt(6000, 4000);
      const p2 = f.pt(0, 4000);
      add(f.add("IFCTRIMMEDCURVE", `#${circle},(#${p1}),(#${p2}),.T.,.CARTESIAN.`));
    } else if (variant === "turned") {
      // Clockwise from 126.87 - 90 to 53.13 - 90 (that is, 323.13) in the circle's own terms: against its sense.
      add(f.add("IFCTRIMMEDCURVE", `#${circle},${param(A2 - 90)},${param(A1 - 90 + 360)},.F.,.PARAMETER.`), false);
    } else {
      add(f.add("IFCTRIMMEDCURVE", `#${circle},${param(A1)},${param(A2)},.T.,.PARAMETER.`));
    }
  }
  const curve = f.add("IFCCOMPOSITECURVE", `(${segs.map((s) => `#${s}`).join(",")}),.F.`);
  return f.add("IFCARBITRARYCLOSEDPROFILEDEF", `.AREA.,$,#${curve}`);
}

function rooms(plan: ReturnType<typeof importIfc>): Room[] {
  return plan.records.filter((r): r is Room => r.kind === "room");
}

function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason))).sort();
}

/** The largest distance from the arc to the outline's segments: each segment's middle, measured to the circle. */
function largestStray(outline: readonly { x: number; y: number }[]): number {
  let most = 0;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length] as { x: number; y: number };
    const onArc = (v: { x: number; y: number }) => Math.abs(Math.hypot(v.x - CENTRE[0], v.y - CENTRE[1]) - R) < 0.01;
    if (!onArc(p) || !onArc(q) || p.y < 4000 - 0.01 || q.y < 4000 - 0.01) return;
    most = Math.max(most, R - Math.hypot((p.x + q.x) / 2 - CENTRE[0], (p.y + q.y) / 2 - CENTRE[1]));
  });
  return most;
}

describe("a space whose outline has arcs in it", () => {
  it.each(["degrees", "radians", "milliradians", "points", "reversed", "turned"] as const)("converts with the arc as straight segments within 1 mm of it (arc written by %s)", (variant) => {
    const f = start(variant !== "radians" && variant !== "milliradians");
    const unit = variant === "milliradians" ? f.add("IFCSIUNIT", "*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.") : undefined;
    f.product("Level 1", "IFCSPACE", "2AC1", [0, 0, 0], f.body([f.extrude(bowedProfile(f, variant), 3000)]), ".ELEMENT.,.INTERNAL.,$");
    const plan = importIfc(text(f, unit), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const [room] = rooms(plan);
    expect(room).toBeDefined();
    const outline = room?.outline ?? [];
    // Corners on the arc: on the circle (rounded to 0.1 mm), between its ends, bowing up from the top side.
    const onArc = outline.filter((p) => p.y > 4000.05);
    expect(onArc.length).toBeGreaterThan(10);
    for (const p of onArc) {
      expect(Math.abs(Math.hypot(p.x - CENTRE[0], p.y - CENTRE[1]) - R)).toBeLessThan(0.1);
      expect(p.x).toBeGreaterThan(0);
      expect(p.x).toBeLessThan(6000);
    }
    expect(Math.max(...onArc.map((p) => p.y))).toBeGreaterThanOrEqual(5000 - 1);
    expect(largestStray(outline)).toBeLessThanOrEqual(1.05);
    expect(room?.areaSqM).toBeGreaterThanOrEqual(Math.floor(EXACT_SQM * 100) / 100 - 0.01);
    expect(room?.areaSqM).toBeLessThanOrEqual(Math.ceil(EXACT_SQM * 100) / 100);
  });

  it("keeps parameter trims linked when the assigned angle unit cannot be resolved", () => {
    const f = start(false);
    const dim = f.add("IFCDIMENSIONALEXPONENTS", "0,0,0,0,0,0,0");
    const unit = f.add("IFCCONTEXTDEPENDENTUNIT", `#${dim},.PLANEANGLEUNIT.,'local angle'`);
    f.product("Level 1", "IFCSPACE", "Unresolved", [0, 0, 0], f.body([f.extrude(bowedProfile(f, "radians"), 3000)]), ".ELEMENT.,.INTERNAL.,$");
    const plan = importIfc(text(f, unit), opts);
    expect(rooms(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its outline is a curved outline"]);
  });

  it("an outline whose segments don't meet stays linked", () => {
    const f = start(true);
    const circle = f.add("IFCCIRCLE", `#${f.axis2([...CENTRE])},${R}.`);
    const arc = f.add("IFCTRIMMEDCURVE", `#${circle},(IFCPARAMETERVALUE(${A1})),(IFCPARAMETERVALUE(${A2})),.T.,.PARAMETER.`);
    // The polyline stops 50 mm short of where the arc starts.
    const segs = [line(f, [[0, 4000], [0, 0], [6000, 0], [6000, 3950]]), arc].map((c) => f.add("IFCCOMPOSITECURVESEGMENT", `.CONTINUOUS.,.T.,#${c}`));
    const curve = f.add("IFCCOMPOSITECURVE", `(${segs.map((s) => `#${s}`).join(",")}),.F.`);
    const profile = f.add("IFCARBITRARYCLOSEDPROFILEDEF", `.AREA.,$,#${curve}`);
    f.product("Level 1", "IFCSPACE", "gap", [0, 0, 0], f.body([f.extrude(profile, 3000)]), ".ELEMENT.,.INTERNAL.,$");
    const plan = importIfc(text(f), opts);
    expect(rooms(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["its outline is a curved outline"]);
  });

  it("a ceiling or a slab drawn from the same outline converts too, its arc within 1 mm", () => {
    const f = start(true);
    f.product("Level 1", "IFCCOVERING", "Ceiling", [0, 0, 0], f.body([f.extrude(bowedProfile(f, "reversed"), 20, f.axis3([0, 0, 2700]))]), ".CEILING.");
    f.product("Level 1", "IFCSLAB", "Floor", [0, 0, -250], f.body([f.extrude(bowedProfile(f, "reversed"), 250)]), ".FLOOR.");
    const plan = importIfc(text(f), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const drawn = plan.records.filter((r): r is Extract<typeof r, { kind: "ceiling" | "slab" }> => r.kind === "ceiling" || r.kind === "slab");
    expect(drawn.map((r) => r.kind).sort()).toEqual(["ceiling", "slab"]);
    for (const r of drawn) {
      const outline = "outline" in r ? (r.outline as readonly { x: number; y: number }[]) : [];
      expect(outline.filter((p) => p.y > 4000.05).length).toBeGreaterThan(10);
      expect(largestStray(outline)).toBeLessThanOrEqual(1.05);
    }
  });

  it("a wall whose footprint follows an arc stays linked: it isn't one straight piece", () => {
    const f = start(true);
    const circle = f.add("IFCCIRCLE", `#${f.axis2([0, 0])},5000.`);
    const outer = f.add("IFCTRIMMEDCURVE", `#${circle},(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.`);
    const innerCircle = f.add("IFCCIRCLE", `#${f.axis2([0, 0])},4800.`);
    const inner = f.add("IFCTRIMMEDCURVE", `#${innerCircle},(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.`);
    const segs = [
      f.add("IFCCOMPOSITECURVESEGMENT", `.CONTINUOUS.,.T.,#${outer}`),
      f.add("IFCCOMPOSITECURVESEGMENT", `.CONTINUOUS.,.T.,#${line(f, [[0, 5000], [0, 4800]])}`),
      f.add("IFCCOMPOSITECURVESEGMENT", `.CONTINUOUS.,.F.,#${inner}`),
      f.add("IFCCOMPOSITECURVESEGMENT", `.CONTINUOUS.,.T.,#${line(f, [[4800, 0], [5000, 0]])}`),
    ];
    const curve = f.add("IFCCOMPOSITECURVE", `(${segs.map((s) => `#${s}`).join(",")}),.F.`);
    f.product("Level 1", "IFCWALL", "Curved", [0, 0, 0], f.body([f.extrude(f.add("IFCARBITRARYCLOSEDPROFILEDEF", `.AREA.,$,#${curve}`), 3000)]));
    const plan = importIfc(text(f), opts);
    expect(plan.records.filter((r) => r.kind === "wall")).toEqual([]);
    expect(linkedReasons(plan)).toEqual([expect.stringMatching(/^its footprint isn't one straight piece/)]);
  });
});

describe("a space drawn from a circle", () => {
  it("converts with an outline within 1 mm of the circle", () => {
    const f = start(false);
    f.product("Level 1", "IFCSPACE", "Rotunda", [0, 0, 0], f.body([f.extrude(f.circle(3000), 3000)]), ".ELEMENT.,.INTERNAL.,$");
    const plan = importIfc(text(f), opts);
    const [room] = rooms(plan);
    const outline = room?.outline ?? [];
    // 16 corners stray 57 mm from a 3 m circle; within 1 mm takes 122.
    expect(outline.length).toBeGreaterThanOrEqual(122);
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length] as { x: number; y: number };
      expect(Math.abs(Math.hypot(p.x, p.y) - 3000)).toBeLessThan(0.1);
      expect(3000 - Math.hypot((p.x + q.x) / 2, (p.y + q.y) / 2)).toBeLessThanOrEqual(1.05);
    });
    expect(room?.areaSqM).toBeCloseTo((Math.PI * 9e6) / 1e6, 1);
  });

  it("a ceiling drawn from a circle stays linked with its reason", () => {
    const f = start(false);
    f.product("Level 1", "IFCCOVERING", "Ceiling", [0, 0, 0], f.body([f.extrude(f.circle(3000), 20, f.axis3([0, 0, 2700]))]), ".CEILING.");
    const plan = importIfc(text(f), opts);
    expect(linkedReasons(plan)).toEqual(["its outline is a circle, and a ceiling here has straight edges"]);
  });
});
