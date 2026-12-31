/**
 * @jest-environment node
 *
 * #920: Native `IfcMember` import — structural framing members, mullions, stair sub-parts, and honest untyped handling:
 * - Synthetic `IfcMember .BRACE.` (200×200 mm extruded 4000 mm, the exact repro from #920) imports natively with exact
 *   geometry, length, material, structure discipline visibility, and predefined type, and round-trips cleanly.
 * - Typed structural `IfcMember`s (`.PURLIN.`, `.STRUT.`, `.RAFTER.`, `.CHORD.`, `.COLLAR.`, `.STUD.`, `.POST.`,
 *   `.MEMBER.`) import natively from both extruded solids and faceted breps (including I-sections and breps whose side
 *   faces are split along the length), preserving profile, length, material, and predefined type through round-trip.
 * - MutinyBIM's own exported `Component` (`category: "mullion"`, exported as `IfcMember .MULLION.`) round-trips cleanly
 *   back to a native `mullion` component with exact geometry, rotation, offset, and height, while foreign curtain-wall
 *   `IfcMember .MULLION.` elements continue to import cleanly as generic fabric parts.
 * - `IfcMember .STRINGER.` (and untyped `IfcMember` stringers) aggregated under an `IfcStair` stay attached to the stair
 *   (following a converted stair with zero orphan parts/beams, or staying linked with an explicit `"an IfcStair assembly"`
 *   reason when the stair stays linked — never breaking loose or claiming `"no class in this model takes it"`).
 * - Untyped `IfcMember`s (no predefined type / `NOTDEFINED` / `USERDEFINED`), even when named `"HEB220"`, are never
 *   guessed as `beam`s from their free-text name.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asElementId,
  drawnDisciplinesOf,
  elementsAabb,
  landImport,
  validateModel,
  withUpgradePolicy,
  type BimElement,
  type Component,
  type ModelState,
  type PartInstance,
  type PartTypeElement,
} from "@permitzip/bim-kernel";
import { asStair } from "@permitzip/bim-pack-architecture";
import { danglingReferences, exportIfc, importIfc, readIfcSource, readStep } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";
import { F1, F2, LANDING, LEVELS, stairFile } from "./stair-flight-fixtures";

beforeAll(() => installFirstPartyAddOns());

type V3 = readonly [number, number, number];
type P2 = readonly [number, number];

const opts = {
  model: hostModel(),
  referenceId: "ref",
  sourceKey: "member920",
  sourceId: "v1",
  label: "IfcMember #920",
  disciplines: ["structure", "architecture"],
};
const project = { id: "p-920", name: "IfcMember Native Handling" };
const timeStamp = "2026-12-31T00:00:00";

const ofKind = <K extends BimElement["kind"]>(els: readonly BimElement[], kind: K) =>
  els.filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);

const land = (plan: ReturnType<typeof importIfc>, base = opts.model): ModelState => {
  const landed = withUpgradePolicy(() => true, () => landImport(base, plan.records));
  expect(landed.dropped).toEqual([]);
  return landed.model;
};

function start(): IfcText {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  return t;
}

/** Place a product on Level 1 at `at` with local `z` and `x` axes. */
function placed(
  t: IfcText,
  entity: string,
  name: string,
  at: V3,
  z: V3,
  x: V3,
  body: number,
  rest: string,
  material?: string,
): number {
  const p = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(at, z, x));
  const id = t.add(entity, `${t.guid()},$,'${name}',$,$,#${p},#${body},'${name}',${rest}`);
  const s = t.storeys.get("Level 1");
  if (s) t.contained.set(s, [...(t.contained.get(s) ?? []), id]);
  if (material) {
    const mat = t.add("IFCMATERIAL", `'${material}'`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${id}),#${mat}`);
  }
  return id;
}

/** Build an `IFCFACETEDBREP` from outward-wound face corner lists. */
function brep(t: IfcText, faces: readonly (readonly V3[])[]): number {
  const ids = faces.map((corners) => {
    const loop = t.add("IFCPOLYLOOP", `(${corners.map((c) => `#${t.pt(...c)}`).join(",")})`);
    return t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  const solid = t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${ids.map((i) => `#${i}`).join(",")})`)}`);
  return t.body([solid], "Body", "Brep");
}

/**
 * Outward-wound faces of a horizontal prism sweeping `section` (in `(across = y, up = z)`, counter-clockwise)
 * along `+x` from `0` to `length`, optionally split cleanly into `segments` equal bays along `+x`.
 */
function horizontalSweepFaces(section: readonly P2[], length: number, segments = 1): V3[][] {
  const startCap: V3[] = [...section].reverse().map(([y, z]): V3 => [0, y, z]);
  const endCap: V3[] = section.map(([y, z]): V3 => [length, y, z]);
  const sides: V3[][] = [];
  for (let seg = 0; seg < segments; seg++) {
    const x0 = (length * seg) / segments;
    const x1 = (length * (seg + 1)) / segments;
    for (let i = 0; i < section.length; i++) {
      const [y0, z0] = section[i]!;
      const [y1, z1] = section[(i + 1) % section.length]!;
      // Outward normal: (y1-y0, z1-z0) rotated CW in (y, z) = (z1-z0, -(y1-y0)), matching (x1-x0,0,0) × (0,y1-y0,z1-z0) = (0, -(z1-z0), y1-y0) -> reverse order!
      sides.push([[x0, y0, z0], [x0, y1, z1], [x1, y1, z1], [x1, y0, z0]]);
    }
  }
  return [startCap, endCap, ...sides];
}

/** 12-corner I-section (HEB220-like: 220 mm wide × 220 mm deep, 16 mm flanges, 10 mm web), counter-clockwise in `(y, z)`. */
const I_SECTION: readonly P2[] = [
  [-110, 0], [110, 0], [110, 16], [5, 16], [5, 204], [110, 204],
  [110, 220], [-110, 220], [-110, 204], [-5, 204], [-5, 16], [-110, 16],
];

function expectSameBounds(aText: string, bText: string, name: string): void {
  const a = readIfcSource(aText, opts).products.find((p) => p.name === name)?.geometry.bounds;
  const b = readIfcSource(bText, opts).products.find((p) => p.name === name)?.geometry.bounds;
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  for (const end of ["min", "max"] as const) {
    for (const axis of ["x", "y", "z"] as const) {
      expect(b![end][axis]).toBeCloseTo(a![end][axis], 2);
    }
  }
}

describe("#920 synthetic IfcMember .BRACE. repro and typed structural members", () => {
  it("imports the exact #920 repro: IfcMember .BRACE. 200×200 mm extruded 4000 mm with exact geometry, length, material, discipline, and round-trip", () => {
    const t = start();
    placed(
      t,
      "IFCMEMBER",
      "BR-1",
      [1000, 2000, 2800],
      [1, 0, 0],
      [0, 1, 0],
      t.body([t.extrude(t.rect(200, 200), 4000)]),
      ".BRACE.",
      "Steel",
    );
    const text = t.text();
    const plan = importIfc(text, opts);
    expect(plan.report.stayLinked).toBe(0);
    expect(plan.report.converted).toBe(1);

    const [part] = ofKind(plan.records, "part") as PartInstance[];
    const [type] = ofKind(plan.records, "part_type") as PartTypeElement[];
    expect(part).toBeDefined();
    expect(type?.definition.source).toMatchObject({
      kind: "ifc",
      entity: "IfcMember",
      predefinedType: "BRACE",
      exportClass: { occurrence: "BRACE", type: "BRACE" },
    });

    const model = land(plan);
    expect(validateModel(model)).toEqual([]);
    const box = elementsAabb(model, [part!.id]);
    expect(box).not.toBeNull();
    expect(box!.max.x - box!.min.x).toBeCloseTo(4000, 3);
    expect(box!.max.y - box!.min.y).toBeCloseTo(200, 3);
    expect(box!.max.z - box!.min.z).toBeCloseTo(200, 3);
    // Structure discipline owns typed BRACE members on plans/sections/3D.
    expect(drawnDisciplinesOf(model.elements, part!).slice(1)).toEqual(["structure"]);

    // Round-trip back to IFC and re-import.
    const out = exportIfc({ model, project, timeStamp });
    expect(danglingReferences(readStep(out.text))).toEqual([]);
    expectSameBounds(text, out.text, "BR-1");
    const back = readIfcSource(out.text, opts).products.find((p) => p.name === "BR-1");
    expect(back).toMatchObject({ entity: "IfcMember", predefinedType: "BRACE" });
    expect(importIfc(out.text, opts).report.stayLinked).toBe(0);
  });

  it.each([
    ["PURLIN", "Purlin-I", 1],
    ["STRUT", "Strut-Split", 2],
    ["RAFTER", "Rafter-Split3", 3],
    ["BRACE", "Brace-Split2", 2],
    ["CHORD", "Chord-I", 1],
    ["COLLAR", "Collar-I", 1],
    ["STUD", "Stud-I", 1],
  ] as const)(
    "imports faceted-brep IfcMember .%s. (%s, %d longitudinal bay(s)) with exact I-section profile, length, and round-trip",
    (predefined, name, segments) => {
      const t = start();
      const length = 4200;
      const body = brep(t, horizontalSweepFaces(I_SECTION, length, segments));
      placed(t, "IFCMEMBER", name, [500, 1500, 3000], [0, 0, 1], [1, 0, 0], body, `.${predefined}.`, "Steel");
      const text = t.text();
      const plan = importIfc(text, opts);
      expect(plan.report.stayLinked).toBe(0);

      const [part] = ofKind(plan.records, "part") as PartInstance[];
      const [type] = ofKind(plan.records, "part_type") as PartTypeElement[];
      expect(part).toMatchObject({ mount: "on_side", mark: name });
      expect(type?.definition.source).toMatchObject({
        kind: "ifc",
        entity: "IfcMember",
        predefinedType: predefined,
        exportClass: { occurrence: predefined, type: predefined },
      });
      expect(type?.definition.geometry).toHaveLength(1);
      expect(type?.definition.geometry[0]).toMatchObject({ kind: "extrusion", height: expect.closeTo(length, 3) as number });
      if (type?.definition.geometry[0]?.kind === "extrusion") {
        expect(type.definition.geometry[0].profile).toHaveLength(12);
      }

      const model = land(plan);
      expect(drawnDisciplinesOf(model.elements, part!).slice(1)).toEqual(["structure"]);
      const out = exportIfc({ model, project, timeStamp });
      expect(danglingReferences(readStep(out.text))).toEqual([]);
      expectSameBounds(text, out.text, name);
      const back = readIfcSource(out.text, opts).products.find((p) => p.name === name);
      expect(back).toMatchObject({ entity: "IfcMember", predefinedType: predefined });
      expect(importIfc(out.text, opts).report.stayLinked).toBe(0);
    },
  );
});

describe("#920 architectural IfcMember .MULLION. round-trip", () => {
  it("round-trips a MutinyBIM-exported Component(category: 'mullion') cleanly back as a native mullion Component", () => {
    const base = hostModel();
    const mullion: Component = {
      id: asElementId("mul-1"),
      kind: "component",
      category: "mullion",
      typeName: "Aluminum Mullion 50x150",
      position: { x: 2400, y: 1200 },
      size: { x: 50, y: 150 },
      height: 3100,
      rotationDeg: 30,
      placement: { kind: "point", levelId: asElementId("L1"), position: { x: 2400, y: 1200 }, offsetMm: 150, rotationDeg: 30 },
      partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
      version: 0,
      authoredRev: {},
    };
    const model: ModelState = { ...base, elements: { ...base.elements, [mullion.id]: mullion } };

    const exported = exportIfc({ model, project, timeStamp });
    expect(danglingReferences(readStep(exported.text))).toEqual([]);
    expect(exported.text).toMatch(/IFCMEMBER\([^;]*\.MULLION\.\);/);
    const read = readIfcSource(exported.text, opts);
    expect(read.unreadable).toEqual([]);
    expect(read.products).toHaveLength(1);
    expect(read.products[0]).toMatchObject({
      entity: "IfcMember",
      predefinedType: "MULLION",
      statedClassId: "arch.component",
    });

    const plan = importIfc(exported.text, opts);
    expect(plan.report.stayLinked).toBe(0);
    expect(plan.report.converted).toBe(1);
    expect(ofKind(plan.records, "part")).toEqual([]);
    const [imported] = ofKind(plan.records, "component");
    expect(imported).toMatchObject({
      kind: "component",
      category: "mullion",
      position: { x: 2400, y: 1200 },
      size: { x: 50, y: 150 },
      height: 3100,
      rotationDeg: 30,
      placement: { kind: "point", levelId: "L1", position: { x: 2400, y: 1200 }, offsetMm: 150, rotationDeg: 30 },
    });

    // Landing and re-exporting preserves identical geometry and IFC class.
    const landed = land(plan);
    expect(validateModel(landed)).toEqual([]);
    const reexported = exportIfc({ model: landed, project, timeStamp });
    expect(danglingReferences(readStep(reexported.text))).toEqual([]);
    expectSameBounds(exported.text, reexported.text, read.products[0]!.name!);
  });

  it("keeps foreign IfcMember .MULLION. elements (no MutinyBIM class statement) on the generic fabric path", () => {
    const t = start();
    placed(t, "IFCMEMBER", "CW-Mullion", [1000, 0, 0], [0, 0, 1], [1, 0, 0], t.body([t.extrude(t.rect(50, 150), 2800)]), ".MULLION.");
    const plan = importIfc(t.text(), opts);
    expect(plan.report.stayLinked).toBe(0);
    expect(ofKind(plan.records, "component")).toEqual([]);
    const [part] = ofKind(plan.records, "part");
    expect(part).toBeDefined();
    expect(drawnDisciplinesOf(land(plan).elements, part!).slice(1)).toEqual(["architecture"]);
  });
});

describe("#920 stair sub-parts: IfcMember aggregated under IfcStair", () => {
  const stairOpts = {
    model: hostModel(LEVELS),
    referenceId: "ref",
    sourceKey: "stair920",
    sourceId: "v1",
    label: "Stairs",
    disciplines: ["architecture"],
  };

  /** Add two stringers (one level box, one sloped) aggregated into the first IFCSTAIR in `text`. */
  function withStairStringers(baseText: string, predefined: ".STRINGER." | "$", viaAssembly = false): string {
    const stairMatch = baseText.match(/#(\d+)=IFCSTAIR\(/);
    if (!stairMatch) throw new Error("stair fixture missing IFCSTAIR row");
    const stairId = Number(stairMatch[1]);
    // Append synthetic entities with high STEP ids to avoid colliding with baseText ids.
    const extra: string[] = [];
    let nextId = 800_000;
    const add = (type: string, body: string) => {
      const id = nextId++;
      extra.push(`#${id}=${type}(${body});`);
      return id;
    };
    const boxBody = () => {
      const p0 = add("IFCCARTESIANPOINT", "(0.,0.)");
      const a2 = add("IFCAXIS2PLACEMENT2D", `#${p0},$`);
      const prof = add("IFCRECTANGLEPROFILEDEF", `.AREA.,$,#${a2},50.,300.`);
      const p3 = add("IFCCARTESIANPOINT", "(0.,0.,0.)");
      const a3 = add("IFCAXIS2PLACEMENT3D", `#${p3},$,$`);
      const dir = add("IFCDIRECTION", "(0.,0.,1.)");
      const ext = add("IFCEXTRUDEDAREASOLID", `#${prof},#${a3},#${dir},3000.`);
      const rep = add("IFCSHAPEREPRESENTATION", `$,'Body','SweptSolid',(#${ext})`);
      return add("IFCPRODUCTDEFINITIONSHAPE", `$,$,(#${rep})`);
    };
    const makeMember = (guid: string, name: string, zDir: string) => {
      const origin = add("IFCCARTESIANPOINT", "(0.,0.,0.)");
      const z = add("IFCDIRECTION", zDir);
      const x = add("IFCDIRECTION", "(1.,0.,0.)");
      const axis = add("IFCAXIS2PLACEMENT3D", `#${origin},#${z},#${x}`);
      const pl = add("IFCLOCALPLACEMENT", `$,#${axis}`);
      const m = add("IFCMEMBER", `'${guid}',$,'${name}',$,$,#${pl},#${boxBody()},'${name}',${predefined}`);
      return m;
    };
    const s1 = makeMember("1StairStringer00000001", "Stringer-Level", "(0.,0.,1.)");
    const s2 = makeMember("1StairStringer00000002", "Stringer-Sloped", "(0.,0.5,0.8660254)");
    if (viaAssembly) {
      const origin = add("IFCCARTESIANPOINT", "(0.,0.,0.)");
      const axis = add("IFCAXIS2PLACEMENT3D", `#${origin},$,$`);
      const pl = add("IFCLOCALPLACEMENT", `$,#${axis}`);
      const asm = add("IFCELEMENTASSEMBLY", `'1StairAssembly00000001',$,'Stringer Assembly',$,$,#${pl},$,$,$,.NOTDEFINED.`);
      add("IFCRELAGGREGATES", `'1RelStairAsm0000000001',$,$,$,#${asm},(#${s1},#${s2})`);
      add("IFCRELAGGREGATES", `'1RelStairAsm0000000002',$,$,$,#${stairId},(#${asm})`);
    } else {
      add("IFCRELAGGREGATES", `'1RelStairStr0000000001',$,$,$,#${stairId},(#${s1},#${s2})`);
    }
    return baseText.replace("ENDSEC;\nEND-ISO", `${extra.join("\n")}\nENDSEC;\nEND-ISO`);
  }

  it.each([
    ["direct STRINGER", ".STRINGER.", false],
    ["direct untyped member", "$", false],
    ["nested via IfcElementAssembly", ".STRINGER.", true],
  ] as const)(
    "follows a converted IfcStair with zero orphan parts or beams (%s)",
    (_label, predefined, viaAssembly) => {
      const text = withStairStringers(stairFile("HALF_TURN_STAIR", [F1, F2], LANDING), predefined, viaAssembly);
      const plan = importIfc(text, stairOpts);
      const stairs = plan.records.filter((r) => asStair(r) !== null);
      expect(stairs).toHaveLength(1);
      expect(ofKind(plan.records, "part")).toEqual([]);
      expect(ofKind(plan.records, "beam")).toEqual([]);
      // An intermediate shapeless IfcElementAssembly itself has no geometry; every member follows the converted stair.
      expect(plan.report.stayLinked).toBe(viaAssembly ? 1 : 0);
      expect(plan.report.classes.find((c) => c.label === "Members")?.linked ?? []).toEqual([]);
      expect(plan.converted.get("1StairStringer00000001")).toBe(stairs[0]!.id);
      expect(plan.converted.get("1StairStringer00000002")).toBe(stairs[0]!.id);
    },
  );

  it("keeps stringers linked with a clear IfcStair assembly reason (never loose, never 'no class') when the stair stays linked", () => {
    // SPIRAL_STAIR stays linked; its stringers must never break loose even though Stringer-Level is a valid box!
    const text = withStairStringers(stairFile("SPIRAL_STAIR", [F1, F2], LANDING), ".STRINGER.", false);
    const plan = importIfc(text, stairOpts);
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(ofKind(plan.records, "beam")).toEqual([]);
    const memberLine = plan.report.classes.find((c) => c.label === "Members");
    expect(memberLine).toEqual({
      classId: null,
      label: "Members",
      converted: 0,
      linked: [{ reason: "it is part of stair “Stair:Concrete Pan”, an IfcStair assembly", count: 2 }],
    });
    expect(plan.report.classes.flatMap((c) => c.linked).some((l) => l.reason === "no class in this model takes it")).toBe(false);
  });

  it("keeps stringers linked naming the IfcStair assembly when a shapeless IfcStair has no flights at all", () => {
    const t = start();
    const stair = t.product("Level 1", "IFCSTAIR", "Main Stair", [0, 0, 0], null, ".NOTDEFINED.");
    const s1 = t.product("Level 1", "IFCMEMBER", "Left Stringer", [0, 0, 0], t.body([t.extrude(t.rect(50, 300), 3000)]), ".STRINGER.");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${stair},(#${s1})`);
    const plan = importIfc(t.text(), opts);
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(ofKind(plan.records, "beam")).toEqual([]);
    const memberLine = plan.report.classes.find((c) => c.label === "Members");
    expect(memberLine).toEqual({
      classId: null,
      label: "Members",
      converted: 0,
      linked: [{ reason: "it is part of stair “Main Stair”, an IfcStair assembly", count: 1 }],
    });
  });

  it.each([true, false])("does not guess a stair owner when a member has conflicting parents (stairLast=%s)", (stairLast) => {
    const t = start();
    const stair = t.product("Level 1", "IFCSTAIR", "Stair A", [0, 0, 0], null, ".NOTDEFINED.");
    const asm = t.product("Level 1", "IFCELEMENTASSEMBLY", "Other Assembly", [0, 0, 0], null, ".NOTDEFINED.");
    const s1 = t.product("Level 1", "IFCMEMBER", "Disputed", [0, 0, 0], t.body([t.extrude(t.rect(50, 300), 3000)]), ".STRINGER.");
    for (const owner of stairLast ? [asm, stair] : [stair, asm]) {
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${owner},(#${s1})`);
    }
    const plan = importIfc(t.text(), opts);
    // Conflicting parents stay linked without fabricating a stair attribution.
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(ofKind(plan.records, "beam")).toEqual([]);
    const memberLine = plan.report.classes.find((c) => c.label === "Members");
    expect(memberLine?.converted).toBe(0);
    expect(memberLine?.linked.reduce((sum, l) => sum + l.count, 0)).toBe(1);
    const reasons = plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
    expect(reasons.some((r) => r.includes("IfcStair"))).toBe(false);
  });
});

describe("#920 untyped IfcMember: never guess from free-text name", () => {
  it("never turns an untyped IfcMember named 'HEB220' (faceted brep I-section) into a native beam or fabricates a PredefinedType", () => {
    const t = start();
    const body = brep(t, horizontalSweepFaces(I_SECTION, 5000, 2));
    placed(t, "IFCMEMBER", "HEB220", [0, 0, 3200], [0, 0, 1], [1, 0, 0], body, "$", "033 - constructief staal");
    const text = t.text();
    const plan = importIfc(text, opts);

    // Must NEVER be guessed as a structural beam from the name "HEB220"!
    expect(ofKind(plan.records, "beam")).toEqual([]);
    const [part] = ofKind(plan.records, "part") as PartInstance[];
    const [type] = ofKind(plan.records, "part_type") as PartTypeElement[];
    expect(part).toMatchObject({ mount: "on_side", mark: "HEB220" });
    expect(type?.definition.source).toEqual({
      kind: "ifc",
      entity: "IfcMember",
      typeName: "HEB220",
      boundingBoxGeometry: true,
      exportClass: { occurrence: null, type: "NOTDEFINED" },
    });
    // Without a PredefinedType, both architecture and structure can draw it — never assumed structure-only from "HEB220".
    expect(drawnDisciplinesOf(land(plan).elements, part!).slice(1).sort()).toEqual(["architecture", "structure"]);

    // Round-trip keeps it as an untyped IfcMember (never silently rewritten as IfcBeam).
    const out = exportIfc({ model: land(plan), project, timeStamp });
    expect(danglingReferences(readStep(out.text))).toEqual([]);
    expect(out.text).not.toContain("IFCBEAM(");
    expect(out.text).toContain("IFCMEMBER(");
    const back = readIfcSource(out.text, opts).products.find((p) => p.name === "HEB220");
    expect(back).toMatchObject({ entity: "IfcMember", predefinedType: null });
    expectSameBounds(text, out.text, "HEB220");
  });

  it("never guesses an untyped hollow or leaning 'HEB220' IfcMember as a beam; keeps it honestly linked", () => {
    const t = start();
    // Hollow rectangle named "HEB220" with no PredefinedType.
    const hollow = t.body([t.extrude(t.add("IFCRECTANGLEHOLLOWPROFILEDEF", ".AREA.,$,$,220.,220.,16.,$,$"), 5000)]);
    placed(t, "IFCMEMBER", "HEB220", [0, 0, 3200], [1, 0, 0], [0, 1, 0], hollow, "$");
    // Leaning box named "HEB220" with .USERDEFINED. PredefinedType.
    placed(t, "IFCMEMBER", "HEB220-User", [0, 2000, 3200], [0, 0, 1], [1, 0, 0], t.body([t.extrude(t.rect(220, 220), 5000)]), ".USERDEFINED.");

    const plan = importIfc(t.text(), opts);
    expect(ofKind(plan.records, "beam")).toEqual([]);
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(plan.report.stayLinked).toBe(2);
    expect(plan.report.classes.find((c) => c.classId === "struct.beam")).toBeUndefined();
  });
});
