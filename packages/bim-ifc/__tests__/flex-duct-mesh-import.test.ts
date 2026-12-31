import { mitredTube } from "@permitzip/bim-first-party/seed";
import { flexPoints, landImport, portInfo, withUpgradePolicy, type ImportPoint, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfcOntoBase, importIfc } from "../src";
import { hostModel, type IfcText } from "./i9-fixtures";
import { join, linkedReasons, plan, port, segment, start, type P3 } from "./revit-mep-fixtures";
import { namedFlexible } from "../src/import/revit-mep";

/** Flexible ducts drawn as a closed tube with mitred corners, with no axis: read only where the file calls them flexible and the tube proves the line. */

const Z = 3000;
/** The curve leaves the rigid duct along +x; its first straight piece already leans 7° from it. */
const LINE: readonly ImportPoint[] = [[2000, 0], [2160, 20], [2310, 75], [2435, 170], [2525, 300]].map(([x, y]) => ({ x: x!, y: y!, z: Z }));

interface Flex {
  readonly line?: readonly ImportPoint[];
  readonly entity?: string;
  readonly typeEntity?: string;
  readonly typeName?: string;
  readonly predefined?: string;
  readonly name?: string;
  readonly diameter?: number;
  /** Places for its two connection points; without them they have none. */
  readonly placed?: readonly [P3, P3];
  readonly ports?: number;
  /** An Axis of its own: its points, and the kind the file says it is. */
  readonly axis?: { readonly points: readonly ImportPoint[]; readonly kind: string };
  readonly dimensions?: Readonly<Record<string, number>>;
}

function brep(t: IfcText, line: readonly ImportPoint[], diameter: number): number {
  const { positionsMm: v, indices } = mitredTube(line, diameter);
  const points = Array.from({ length: v.length / 3 }, (_, i) => t.add("IFCCARTESIANPOINT", `(${[v[3 * i], v[3 * i + 1], v[3 * i + 2]].map((c) => (c ?? 0).toFixed(5)).join(",")})`));
  const faces: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const loop = t.add("IFCPOLYLOOP", `(${[0, 1, 2].map((k) => `#${points[indices[i + k] ?? 0]}`).join(",")})`);
    faces.push(t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`));
  }
  return t.body([t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${faces.map((f) => `#${f}`).join(",")})`)}`)], "Body", "Brep");
}

function flex(t: IfcText, o: Flex = {}) {
  const line = o.line ?? LINE;
  let body = brep(t, line, o.diameter ?? 200);
  if (o.axis) {
    const curve = t.add("IFCPOLYLINE", `(${o.axis.points.map((p) => `#${t.add("IFCCARTESIANPOINT", `(${[p.x, p.y, p.z].map((c) => c.toFixed(5)).join(",")})`)}`).join(",")})`);
    // `body` writes the representation right before the shape that holds it.
    const axis = t.body([curve], "Axis", o.axis.kind);
    body = t.add("IFCPRODUCTDEFINITIONSHAPE", `$,$,(#${axis - 1},#${body - 1})`);
  }
  const id = t.product("Level 1", o.entity ?? "IFCDUCTSEGMENT", o.name ?? "Flex Duct Round:Flex - Round:1", [0, 0, 0], body, o.entity && o.entity !== "IFCDUCTSEGMENT" ? "" : "$");
  t.type(o.typeEntity ?? "IFCDUCTSEGMENTTYPE", o.typeName ?? "Flex Duct Round:Flex - Round", [id], o.predefined);
  if (o.dimensions) {
    const values = Object.entries(o.dimensions).map(([k, v]) => `#${t.add("IFCPROPERTYSINGLEVALUE", `'${k}',$,IFCLENGTHMEASURE(${v.toFixed(4)}),$`)}`);
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Dimensions',$,(${values.join(",")})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
  }
  const ports = Array.from({ length: o.ports ?? 2 }, (_, i) => port(t, id, `${i + 1}`, o.placed?.[i as 0 | 1] ?? null));
  return { id, ports };
}

/** A rigid duct along +x, its far end where the flexible one starts, joined to it. Its own connection points have no place either. */
function pair(o: Flex & { readonly rigidFrom?: P3; readonly rigidTo?: P3; readonly joined?: boolean; readonly rigidDiameter?: number } = {}) {
  const t = start();
  const shape = t.body([t.extrude(t.circle((o.rigidDiameter ?? 200) / 2), Math.hypot(...[0, 1, 2].map((k) => (o.rigidTo ?? [2000, 0, Z])[k]! - (o.rigidFrom ?? [0, 0, Z])[k]!)), t.axis3(o.rigidFrom ?? [0, 0, Z], along(o.rigidFrom ?? [0, 0, Z], o.rigidTo ?? [2000, 0, Z]), [0, 0, 1]))]);
  const rigid = t.product("Level 1", "IFCDUCTSEGMENT", "Round Duct:Taps:1", [0, 0, 0], shape, "$");
  const rigidPort = port(t, rigid, "2", null);
  const f = flex(t, o);
  if (o.joined !== false && f.ports[0] !== undefined) join(t, rigidPort, f.ports[0]);
  // The other end goes to something that stays linked.
  const terminal = t.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Terminal", [0, 5000, 0], t.body([t.extrude(t.rect(300, 300), 100)]), "$");
  if (f.ports[1] !== undefined) join(t, f.ports[1], port(t, terminal, "1", null));
  t.assign(t.system("Supply 1", "AIRCONDITIONING"), [rigid, f.id]);
  return t;
}
const along = (a: P3, b: P3): P3 => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const l = Math.hypot(...d);
  return [d[0] / l, d[1] / l, d[2] / l];
};
const flexOf = (p: ReturnType<typeof importIfc>) => p.records.find((r): r is RunSegment => r.kind === "run_segment" && !!r.flex);
const reasonOf = (p: ReturnType<typeof importIfc>) => linkedReasons(p).filter((r) => /flexible shape|a mesh/.test(r)).join("\n");

it("lands on the line and diameter of its tube, joined to the duct it leans on, with its far end open", () => {
  const p = plan(pair());
  const run = flexOf(p);
  if (!run) throw new Error(linkedReasons(p).join("\n"));
  expect(run.size).toEqual({ shape: "round", diameter: expect.closeTo(200, 3) });
  const points = flexPoints(run);
  const drawn = points[0]!.x < 2100 ? LINE : [...LINE].reverse();
  expect(points).toHaveLength(LINE.length);
  points.forEach((q, i) => expect(Math.hypot(q.x - drawn[i]!.x, q.y - drawn[i]!.y, q.z - drawn[i]!.z)).toBeLessThan(1e-3));
  const landed = withUpgradePolicy(() => true, () => landImport(hostModel(), p.records));
  expect(landed.dropped).toEqual([]);
  const own = landed.model.elements[run.id];
  if (own?.kind !== "run_segment") throw new Error("not landed");
  const links = Object.entries(own.links);
  expect(links).toHaveLength(1);
  expect(portInfo(landed.model.elements, links[0]![1])?.link).toEqual({ elementId: run.id, port: links[0]![0] });
  expect(p.report.notes.filter((n) => /read from the shape in the file/.test(n))).toHaveLength(1);
});

it("reads an IFC2X3 flow segment that only its type makes a duct", () => {
  const text = pair({ entity: "IFCFLOWSEGMENT" }).text().replace(/FILE_SCHEMA\(\('[^']*'\)\)/, "FILE_SCHEMA(('IFC2X3'))");
  expect(flexOf(importIfc(text, { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "v", label: "x", disciplines: ["mechanical"] }))).toBeDefined();
});

it("reads one marked FLEXIBLESEGMENT with no axis, whatever its name, and keeps the axis reason when the tube fails", () => {
  expect(flexOf(plan(pair({ predefined: "FLEXIBLESEGMENT", typeName: "Type 7", name: "7" })))).toBeDefined();
  expect(linkedReasons(plan(pair({ predefined: "FLEXIBLESEGMENT", ports: 1 }))).join("\n")).toMatch(/no readable three-dimensional axis/);
});

describe("the word for flexible", () => {
  it.each(["Flex Duct Round:Flex - Round", "Flexible Duct", "FLEX DUCT", "Round_flex_200", "Flexduct 150", "Insulated flex", "flexible", "Flex Duct (not insulated)", "No. 4 flex duct"])("is in %s", (name) => expect(namedFlexible(name)).toBe(true));
  it.each([
    "Round Duct:Taps", "Flexible Connector", "Flexible duct connection", "Flex coupling", "Flexmaster spiral duct", "FlexiPro Rigid", "Reflex duct", "Rigid duct (Flex system)",
    "Non-flexible duct", "Semi-flexible duct", "Flexural duct", "", null,
    "No flex", "Duct without flex", "Flex-free duct", "Hard duct (no flex)", "Semirigid flex duct", "Stiff duct, flex-coated", "Flex Conn", "Flex adapter", "Flex Boot", "Flex to round transition", "Flex 90 elbow",
  ])("is not in %s", (name) => expect(namedFlexible(name)).toBe(false));

  it("counts only in the type's name, on a duct, where the predefined type says nothing", () => {
    // In the object's own name and in a property: no.
    const own = pair({ typeName: "Round Duct:Taps", name: "Flex duct" });
    expect(reasonOf(plan(own))).toMatch(/its shape is a mesh/);
    const described = start();
    const f = flex(described, { typeName: "Round Duct:Taps", name: "1", placed: [[2000, 0, Z], [2525, 300, Z]] });
    described.assign(described.system("Supply 1", "AIRCONDITIONING"), [f.id]);
    described.pset("Identity Data", [f.id], { Description: "Flex duct", Manufacturer: "Flex Ducts Ltd" });
    expect(reasonOf(plan(described))).toMatch(/its shape is a mesh/);
    for (const predefined of ["RIGIDSEGMENT", "USERDEFINED"]) expect(reasonOf(plan(pair({ predefined })))).toMatch(/its shape is a mesh/);
    expect(flexOf(plan(pair({ entity: "IFCPIPESEGMENT", typeEntity: "IFCPIPESEGMENTTYPE" })))).toBeUndefined();
  });
});

describe("what else the file says has to agree", () => {
  const length = LINE.slice(1).reduce((sum, q, i) => sum + Math.hypot(q.x - LINE[i]!.x, q.y - LINE[i]!.y), 0);
  it("its diameter and length", () => {
    expect(flexOf(plan(pair({ dimensions: { Diameter: 200, Length: length * 1.015 } })))).toBeDefined();
    // As one drawn with its insulation outside.
    expect(reasonOf(plan(pair({ dimensions: { Diameter: 150 } })))).toMatch(/diameter the file states/);
    expect(reasonOf(plan(pair({ dimensions: { Length: length * 1.03 } })))).toMatch(/length the file states/);
  });
  it("where its connection points are, when they have a place", () => {
    expect(flexOf(plan(pair({ joined: false, placed: [[2000, 0, Z], [2525, 300, Z]] })))).toBeDefined();
    expect(reasonOf(plan(pair({ placed: [[2000, 0, Z], [2500, 300, Z]] })))).toMatch(/not at the ends/);
    expect(reasonOf(plan(pair({ placed: [[2000, 0, Z], [2000, 0, Z]] })))).toMatch(/not at the ends/);
    expect(reasonOf(plan(pair({ ports: 1 })))).toMatch(/needs two connection points/);
    expect(reasonOf(plan(pair({ ports: 3 })))).toMatch(/needs two connection points/);
    expect(reasonOf(plan(pair({ joined: false })))).toMatch(/needs two connection points/);
  });
});

describe("an Axis beside the tube", () => {
  const off = LINE.map((p, i) => (i === 2 ? { ...p, y: p.y + 300 } : p));
  it.each([
    ["one that runs through the tube", { points: LINE, kind: "Curve3D" }, null],
    ["one that leaves it", { points: off, kind: "Curve3D" }, /centre line the file states does not run through/],
    ["one that stops short", { points: LINE.slice(0, 4), kind: "Curve3D" }, /centre line the file states does not run through/],
    ["one that can't be read", { points: LINE, kind: "Curve2D" }, /centre line that can't be read/],
    ["a chord", { points: [LINE[0]!, LINE[4]!], kind: "Curve3D" }, /centre line that can't be read/],
  ] as const)("counts for a duct only its name calls flexible: %s", (_name, axis, reason) => {
    const p = plan(pair({ axis }));
    if (reason) expect(linkedReasons(p).join("\n")).toMatch(reason);
    else expect(flexOf(p)).toBeDefined();
    expect(!!flexOf(p)).toBe(reason === null);
  });
  it("keeps one marked FLEXIBLESEGMENT to its Axis, read or not", () => {
    for (const axis of [{ points: LINE, kind: "Curve2D" }, { points: [LINE[0]!, LINE[4]!], kind: "Curve3D" }, { points: off, kind: "Curve3D" }]) {
      expect(flexOf(plan(pair({ predefined: "FLEXIBLESEGMENT", axis })))).toBeUndefined();
    }
  });
});

it("keeps the reason of a solid that stays linked, whatever its type's name says", () => {
  const t = start();
  const d = segment(t, "IFCDUCTSEGMENT", "A", [0, 0, Z], [2000, 0, Z], { r: 100 });
  t.type("IFCDUCTSEGMENTTYPE", "Flex Duct", [d.id]);
  expect(linkedReasons(plan(t)).join("\n")).toMatch(/doesn't put it in a system/);
});

describe("the join to a rigid duct", () => {
  const joinedTo = (p: ReturnType<typeof importIfc>) => {
    const run = flexOf(p);
    if (!run) throw new Error(linkedReasons(p).join("\n"));
    return Object.keys(run.links).length;
  };
  const turned = (deg: number): P3 => [2000 - 2000 * Math.cos((deg * Math.PI) / 180), -2000 * Math.sin((deg * Math.PI) / 180), Z];
  // The first piece runs at 7.1°, and the line turns 13.0° at the joint after it (18.1° at its sharpest).
  it("allows a lean up to the next turn of the flexible one's own line, and no more", () => {
    expect(joinedTo(plan(pair({ rigidFrom: turned(-5) })))).toBe(1);
    const over = plan(pair({ rigidFrom: turned(-7) }));
    expect(joinedTo(over)).toBe(0);
    expect(over.report.notes.join("\n")).toMatch(/where they turn/);
  });
  it("needs the two to be joined in the file, to meet, and to be one size", () => {
    expect(joinedTo(plan(pair({ joined: false, placed: [[2000, 0, Z], [2525, 300, Z]] })))).toBe(0);
    expect(joinedTo(plan(pair({ rigidTo: [1960, 0, Z] })))).toBe(0);
    expect(joinedTo(plan(pair({ rigidDiameter: 250 })))).toBe(0);
  });
  it("allows none for a straight flexible one", () => {
    const line = [2000, 2200, 2400].map((x) => ({ x, y: 0, z: Z }));
    expect(joinedTo(plan(pair({ line })))).toBe(1);
    expect(joinedTo(plan(pair({ line, rigidFrom: turned(3) })))).toBe(0);
  });
  // The second one is a straight solid its type calls flexible: it comes in as a rigid duct, as it did.
  it("leaves two rigid ducts that turn a degree apart unjoined, as before", () => {
    const rigid = (to: P3) => {
      const t = start();
      const a = segment(t, "IFCDUCTSEGMENT", "A", [0, 0, Z], [2000, 0, Z], { r: 100 });
      const b = segment(t, "IFCDUCTSEGMENT", "Flex Duct", [2000, 0, Z], to, { r: 100 });
      t.type("IFCDUCTSEGMENTTYPE", "Flex Duct", [b.id]);
      join(t, a.ports[1]!, b.ports[0]!);
      t.assign(t.system("Supply 1", "AIRCONDITIONING"), [a.id, b.id]);
      return plan(t).records.flatMap((r) => (r.kind === "run_segment" ? Object.keys(r.links) : [])).length;
    };
    expect(rigid([4000, 0, Z])).toBe(2);
    expect(rigid([4000, 35, Z])).toBe(0);
  });
});

it("writes back onto the file: unchanged as the same bytes, and never with its new curve lost", () => {
  const text = pair().text();
  const read = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "x", disciplines: ["mechanical"] };
  const planned = importIfc(text, read);
  const { model } = withUpgradePolicy(() => true, () => landImport(hostModel(), planned.records));
  const base = new TextEncoder().encode(text);
  const written = (m: typeof model) => new TextDecoder().decode(exportIfcOntoBase({ model: m, base }).bytes);
  expect(written(model)).toBe(text);
  const run = flexOf(planned)!;
  const bent = { ...run, flex: { path: run.flex!.path.map((q, i) => (i === 1 ? { ...q, y: q.y + 60 } : q)) } };
  expect(() => written({ ...model, elements: { ...model.elements, [run.id]: bent } })).toThrow(/differs|imported/);
});
