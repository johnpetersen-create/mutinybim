/**
 * @jest-environment node
 *
 * A member brought in from IFC as a generic model of its exact shape (a rafter, a mullion, a stringer) is building
 * fabric in coordination: a rafter resting on its beam or a mullion against a wall starts no clash, and one past the
 * floor's edge is not equipment outside the building. Services and equipment are still checked against it, and so are
 * the ducts and pipes of a linked model, which start no pair themselves. The role is
 * read from the class stored on the part's type, so a model saved before has it too.
 *
 * Fails before the fix: every such part was a service (`mep`), so each rafter was a hard clash with the beam under it.
 */
import { asElementId, partIsSlab, withUpgradePolicy, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { clearanceEvidence, clearanceReadings, LintEngine, lintEdit, type LinkedKind, type LinkedModelIndex } from "../src";
import { heldToStructure } from "../src/body-pairs";
import { partBodyRole, type BodyRole } from "../src/shapes";
import { config, engineFor, FT, IN, Model, SUPPLY } from "./fixtures";

type Size = readonly [number, number, number];
const MEMBER = "IfcMember";
const WALL = 200;
const HEIGHT = 3000;

/** A box standing on its insertion point; from IFC as `entity`, as the import stores it, or a library part. */
function piece(entity: string | null, size: Size, category: PartTypeDefinition["category"] = "generic", kept = true): PartTypeDefinition {
  return {
    familyName: "Piece", typeName: entity ?? "Library", category,
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size: [...size] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
    source: entity ? { kind: "ifc", entity, typeName: "Piece", boundingBoxGeometry: true, ...(kept ? { exportClass: { occurrence: null, type: "NOTDEFINED" } } : {}) } : { kind: "builtin", libraryVersion: "test" },
  };
}

function place(m: Model, id: string, type: PartTypeDefinition, x: number, y: number, offsetMm = 0): string[] {
  return withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: type, levelId: "lvl-1", position: { x, y }, offsetMm, mark: id.toUpperCase() }));
}

/** A wall along x from 0 to 10 m, 3 m tall. */
function walled(): Model {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "lvl-1", size: { thicknessMm: WALL, heightMm: HEIGHT }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 } } }));
  return m;
}

/** A native beam along x at y = 3 m, its top at 3 m, and a rafter of `entity` across it, let 40 mm into its top. */
function rafterOnBeam(entity: string | null): Model {
  const m = walled();
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "beam", kind: "beam", levelId: "lvl-1", size: { widthMm: 200, depthMm: 300 }, placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 10_000, y: 3000 } } }));
  const beam = m.head.elements["beam"];
  if (beam?.kind !== "beam" || beam.placement?.kind !== "line") throw new Error("no beam");
  m.put({ ...beam, placement: { ...beam.placement, startOffsetMm: HEIGHT, endOffsetMm: HEIGHT } });
  place(m, "rafter", piece(entity, [80, 4000, 200]), 5000, 3000, HEIGHT - 40);
  return m;
}

const lint = (model: ModelState) => engineFor(model).check({ config: config({ ruleset: "coordination" }) });
const findings = (model: ModelState) => lint(model).filter((f) => /^clash-|clearance/.test(f.rule)).map((f) => `${f.rule}: ${[...f.elementIds].sort().join(" + ")}`).sort();

describe("a member brought in from IFC as a part is building fabric in coordination", () => {
  it("a rafter let into the beam under it starts no clash; a library part there does", () => {
    expect(findings(rafterOnBeam(null).head)).toEqual(["clash-hard: beam + rafter"]);
    expect(findings(rafterOnBeam(MEMBER).head)).toEqual([]);
  });

  it("a mullion against a wall, and two mullions meeting, start no clash; library parts there do", () => {
    const at = (entity: string | null) => {
      const m = walled();
      place(m, "m1", piece(entity, [50, 150, 2400]), 2000, WALL / 2 + 75);
      place(m, "m2", piece(entity, [50, 150, 2400]), 2050, WALL / 2 + 75);
      return findings(m.head);
    };
    expect(at(null)).toEqual(["clash-soft: m1 + m2", "clash-soft: m1 + wall", "clash-soft: m2 + wall"]);
    expect(at(MEMBER)).toEqual([]);
  });

  it("a duct through a member is still a hard clash", () => {
    const m = walled();
    place(m, "post", piece(MEMBER, [100, 100, 2800]), 5000, 3000);
    m.duct("sa", SUPPLY, [[5, 3000 / FT], [30, 3000 / FT]], 5);
    expect(findings(m.head)).toEqual(["clash-hard: post + sa-s1"]);
  });

  it("a duct through a wall and the mullion beside it is reported against each", () => {
    const m = walled();
    place(m, "mullion", piece(MEMBER, [150, 150, 2800]), 5000, WALL / 2 + 75);
    m.duct("sa", SUPPLY, [[5000 / FT, -8], [5000 / FT, 8]], 5);
    expect(findings(m.head)).toEqual(["clash-hard: mullion + sa-s1", "clash-hard: sa-s1 + wall"]);
  });

  it("a member cast into a wall or a beam is left to the cast-in check, and a duct through it still clashes", () => {
    const seen = (m: Model) => lint(m.head).filter((f) => f.rule.startsWith("clash-") || f.rule === "cast-in-host").map((f) => `${f.rule}: ${[...f.elementIds].sort().join(" + ")}`).sort();
    const castIn = (m: Model, partId: string, hostId: string) => m.ok({ type: "set_cast_in", partIds: [partId], hostId });
    // Wholly in the wall, then 100 mm out of each face: only a member that says it is cast in has to stand in its host.
    for (const [depth, out] of [[100, []], [400, ["cast-in-host: post + wall"]]] as const) {
      const m = walled();
      place(m, "post", piece(MEMBER, [100, depth, 2800]), 5000, 0);
      expect(seen(m)).toEqual([]);
      castIn(m, "post", "wall");
      expect(seen(m)).toEqual(out);
      m.duct("sa", SUPPLY, [[5000 / FT, -8], [5000 / FT, 8]], 5);
      expect(seen(m)).toEqual([...out, "clash-hard: post + sa-s1", "clash-hard: sa-s1 + wall"]);
    }
    // The rafter is let 40 mm into the beam and stands out of it everywhere else.
    const beam = rafterOnBeam(MEMBER);
    castIn(beam, "rafter", "beam");
    expect(seen(beam)).toEqual(["cast-in-host: beam + rafter"]);
  });

  it("a part cast into a member meets it by design, and is reported once where it comes out", () => {
    const at = (height: number, cast: boolean) => {
      const m = new Model();
      place(m, "post", piece(MEMBER, [400, 400, 2400]), 5000, 3000);
      place(m, "cage", piece(null, [300, 300, height]), 5000, 3000);
      if (cast) m.ok({ type: "set_cast_in", partIds: ["cage"], hostId: "post" });
      return lint(m.head).filter((f) => f.rule.startsWith("clash-") || f.rule === "cast-in-host").map((f) => f.rule);
    };
    expect([at(2300, false), at(2300, true), at(2600, true)]).toEqual([["clash-hard"], [], ["cast-in-host"]]);
  });

  it("equipment and other generic parts standing in a member are still hard clashes", () => {
    for (const other of [piece(null, [900, 900, 1500], "mechanical_equipment"), piece(null, [900, 900, 1500]), piece("IfcCovering", [900, 900, 1500])]) {
      const m = walled();
      place(m, "post", piece(MEMBER, [100, 100, 2800]), 5000, 3000);
      place(m, "unit", other, 5000, 3000);
      expect(findings(m.head)).toEqual(["clash-hard: post + unit"]);
    }
  });

  it("a duct beside a member is held to the structure clearance, as beside a wall or a slab", () => {
    const beside = (entity: string | null) => {
      const m = walled();
      place(m, "post", piece(entity, [200, 200, 2800]), 5000, 3000);
      const y = 3000 + 100 + 1.5 * IN + 10 * IN;
      m.duct("sa", SUPPLY, [[5, y / FT], [30, y / FT]], 5);
      return findings(m.head);
    };
    expect(beside(MEMBER)).toEqual(["clash-soft: post + sa-s1"]);
    expect(beside(null)).toEqual([]);
  });

  it("a panel, plate or covering beside a member keeps the clearance and tolerance between parts; equipment gets the structure's", () => {
    /** A 100 mm deep piece whose near face is `gapMm` from the post's, or that far into it when negative. */
    const near = (other: PartTypeDefinition, gapMm: number, post: string | null = MEMBER) => {
      const m = walled();
      place(m, "post", piece(post, [100, 100, 2800]), 5000, 3000);
      place(m, "other", other, 5000, 3000 + 50 + gapMm + 50);
      return findings(m.head);
    };
    const size: Size = [600, 100, 1500];
    for (const panel of [piece("IfcPlate", size), piece("IfcCovering", size), piece(null, size)]) {
      for (const gap of [1.5 * IN, 0.5 * IN, -6]) expect(near(panel, gap)).toEqual(near(panel, gap, null));
      expect(near(panel, 1.5 * IN)).toEqual([]);
      expect(near(panel, 0.5 * IN)).toEqual(["clash-soft: other + post"]);
      // 6 mm deep, inside the 1/2 in. a service may stand into structure.
      expect(near(panel, -6)).toEqual(["clash-hard: other + post"]);
    }
    for (const category of ["mechanical_equipment", "electrical_device", "pipe_accessory"] as const) {
      expect(near(piece(null, size, category), 1.5 * IN)).toEqual(["clash-soft: other + post"]);
      expect(near(piece(null, size, category), -6)).toEqual(["clash-soft: other + post"]);
    }
  });

  it.each([
    ["a panel", "generic", 1], ["a plate", "IfcPlate", 1], ["equipment", "mechanical_equipment", 2], ["a duct", "duct", 2],
  ] as const)("the clearance readings hold %s beside a member to the clearance the clash check does", (_name, other, clearanceIn) => {
    const beside = (gapIn: number) => {
      const m = walled();
      place(m, "post", piece(MEMBER, [100, 100, 2800]), 5000, 3000);
      const face = 3000 + 50 + gapIn * IN;
      if (other === "duct") m.duct("sa", SUPPLY, [[5, (face + 10 * IN) / FT], [30, (face + 10 * IN) / FT]], 5);
      else place(m, "sa-s1", other === "IfcPlate" ? piece(other, [600, 100, 1500]) : piece(null, [600, 100, 1500], other), 5000, face + 50);
      return m.head;
    };
    for (const gapIn of [0.5, 1.5, 2.5]) {
      const { elements } = beside(gapIn), near = gapIn < clearanceIn;
      expect(findings(beside(gapIn))).toEqual(near ? ["clash-soft: post + sa-s1"] : []);
      for (const [a, b] of [["post", "sa-s1"], ["sa-s1", "post"]] as const) {
        const evidence = clearanceEvidence(elements, a, b);
        expect(evidence).toMatchObject({ status: "measured", clearanceMm: clearanceIn * IN });
        expect(evidence.gapMm).toBeCloseTo(gapIn * IN, 1);
        expect(clearanceReadings(elements, a).readings.filter((r) => r.id === b).map((r) => r.clearanceMm)).toEqual(near ? [clearanceIn * IN] : []);
      }
    }
  });

  it("a pair without a member is held to structure when either body is a wall, a slab, a roof or structure, as before members were told apart", () => {
    const m = walled();
    place(m, "panel", piece(null, [600, 100, 1500]), 5000, 3000);
    place(m, "floor", piece("IfcSlab", [600, 600, 200]), 7000, 3000);
    m.duct("sa", SUPPLY, [[5, 20], [30, 20]], 5);
    const { elements } = m.head;
    const building: readonly (readonly [string, BodyRole])[] = [["wall", "architecture"], ["floor", "architecture"], ["wall", "roof"], ["panel", "structure"]];
    // A service, equipment, a generic part, and each of them with no shape to read a role from.
    const others: readonly (readonly [string, BodyRole | undefined])[] = [["sa-s1", "mep"], ["sa-s1", "equipment"], ["panel", "mep"], ["sa-s1", undefined], ["panel", undefined]];
    const body = ([id, role]: readonly [string, BodyRole | undefined]) => ({ el: elements[id], role });
    for (const a of building) for (const b of [...building, ...others]) expect([heldToStructure(elements, body(a), body(b)), heldToStructure(elements, body(b), body(a))]).toEqual([true, true]);
    for (const a of others) for (const b of others) expect(heldToStructure(elements, body(a), body(b))).toBe(false);
  });

  it("clearanceEvidence holds a wall, a slab and a structure part to the structure clearance beside a unit whose shape isn't known", () => {
    const m = walled();
    place(m, "slab", piece("IfcSlab", [600, 600, 200]), 7000, 3000);
    place(m, "post", piece(MEMBER, [100, 100, 2800]), 5000, 3000);
    const post = m.head.elements["post"];
    if (post?.kind !== "part") throw new Error("no post");
    m.put({ ...post, classId: "struct.framing_part" } as BimElement);
    place(m, "panel", piece(null, [600, 100, 1500]), 9000, 3000);
    const unit = (id: string, level: string) => ({ id: asElementId(id), kind: "equipment", tag: id, category: "ahu", position: { x: 5000, y: 6000 }, size: { x: 600, y: 600 }, partition: { level, discipline: "mechanical" } }) as unknown as BimElement;
    // One on the model's level, and one on a level name the model doesn't have, so its height isn't known.
    m.put(unit("known", "Level 1"), unit("boxed", "Nowhere"));
    const { elements } = m.head;
    const clearance = (a: string, b: string) => { const e = clearanceEvidence(elements, a, b); return [e.status, e.clearanceMm]; };
    for (const id of ["wall", "slab", "post"]) {
      expect([clearance(id, "known"), clearance("known", id)]).toEqual([["measured", 2 * IN], ["measured", 2 * IN]]);
      expect([clearance(id, "boxed"), clearance("boxed", id)]).toEqual([["broad_phase_only", 2 * IN], ["broad_phase_only", 2 * IN]]);
    }
    expect([clearance("panel", "known"), clearance("panel", "boxed")]).toEqual([["measured", IN], ["broad_phase_only", IN]]);
  });

  it("a part someone classed as structure stays structure, and one whose class isn't kept stays a service", () => {
    const m = walled();
    place(m, "kept", piece(MEMBER, [100, 100, 2800]), 2000, 3000);
    place(m, "classed", piece(MEMBER, [100, 100, 2800]), 4000, 3000);
    place(m, "provenance", piece(MEMBER, [100, 100, 2800], "generic", false), 6000, 3000);
    const classed = m.head.elements["classed"];
    if (classed?.kind !== "part") throw new Error("no part");
    m.put({ ...classed, classId: "struct.framing_part" } as BimElement);
    const role = (id: string) => {
      const part = m.head.elements[id];
      const type = part?.kind === "part" ? m.head.elements[part.typeId] : undefined;
      if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error(`${id} is not a placed part`);
      return partBodyRole(m.head.elements, part, type);
    };
    expect([role("kept"), role("classed"), role("provenance")]).toEqual(["architecture", "structure", "mep"]);
  });

  it("a member type saved under another category is no member any more, as the export then writes it", () => {
    const m = rafterOnBeam(MEMBER);
    const type = m.head.elements["type-rafter"], part = m.head.elements["rafter"];
    if (type?.kind !== "part_type" || part?.kind !== "part") throw new Error("no rafter");
    const role = (category: PartTypeDefinition["category"]) => partBodyRole(m.head.elements, part, { ...type, definition: { ...type.definition, category } });
    expect([role("generic"), role("mechanical_equipment"), role("electrical_device")]).toEqual(["architecture", "equipment", "mep"]);
  });

  it("is never read as a slab", () => {
    const m = rafterOnBeam(MEMBER);
    const rafter = m.head.elements["rafter"];
    expect(rafter && partIsSlab(m.head.elements, rafter)).toBe(false);
  });

  it("a model saved before has the role as soon as it is read, and keeps it after its type is edited", () => {
    const m = rafterOnBeam(MEMBER);
    expect(findings(JSON.parse(JSON.stringify(m.head)) as ModelState)).toEqual([]);
    const type = m.head.elements["type-rafter"];
    if (type?.kind !== "part_type") throw new Error("no type");
    m.ok({ type: "save_part_types", types: [{ typeId: "type-rafter", definition: { ...type.definition, typeName: "Edited" } }] });
    expect(findings(m.head)).toEqual([]);
  });

  it("past the building's footprint it is not equipment outside the building; a library part there is", () => {
    const outside = (entity: string | null) => {
      const m = new Model();
      m.put({ id: asElementId("room-1"), kind: "room", number: "1", name: "Room", outline: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }, { x: 0, y: 20 * FT }], areaSqM: 1, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" }, version: 0, authoredRev: {} } as BimElement);
      place(m, "tail", piece(entity, [80, 600, 200]), 30 * FT, 0);
      return engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["outside-building"] }).filter((f) => f.elementIds.includes(asElementId("tail")));
    };
    expect(outside(null)).toHaveLength(1);
    expect(outside(MEMBER)).toEqual([]);
  });
});

/** One element of a linked model, by its box in mm. */
const linked = (kind: LinkedKind, ifcClass: string, box: readonly [number, number, number, number, number, number]): LinkedModelIndex => ({
  modelId: "link", label: "Linked", discipline: "mep", storeys: [], elements: [{ globalId: "theirs", name: "Theirs", ifcClass, kind, storey: null, box: [...box] }],
});
/** A linked duct along x at y = 3 m, 1.5 m up. */
const LINKED_DUCT = linked("mep", "IfcDuctSegment", [0, 2850, 1500, 10_000, 3150, 1800]);

describe("a member and a linked model", () => {
  const post = (entity: string | null, y = 3000) => {
    const m = walled();
    place(m, "post", piece(entity, [100, 100, 2800]), 5000, y);
    return m;
  };
  const seen = (m: Model, link: LinkedModelIndex) => engineFor(m.head, [link]).check({ config: config({ ruleset: "coordination" }) })
    .filter((f) => f.elementIds.includes(asElementId("post")) && f.rule.startsWith("clash-")).map((f) => `${f.rule}: ${(f.linked ?? []).map((l) => l.globalId).join()}`);

  it("a linked duct or pipe through a member is a hard clash, as through a library part", () => {
    expect(seen(post(null), LINKED_DUCT)).toEqual(["clash-hard: theirs"]);
    expect(seen(post(MEMBER), LINKED_DUCT)).toEqual(["clash-hard: theirs"]);
    expect(seen(post(MEMBER), linked("mep", "IfcPipeSegment", [0, 2975, 1500, 10_000, 3025, 1550]))).toEqual(["clash-hard: theirs"]);
  });

  it("a linked duct beside a member is held to the structure clearance, as one drawn here is", () => {
    // 1.5 in. from the duct's near face.
    expect(seen(post(MEMBER, 3150 + 1.5 * IN + 50), LINKED_DUCT)).toEqual(["clash-soft: theirs"]);
    expect(seen(post(MEMBER, 3150 + 2.5 * IN + 50), LINKED_DUCT)).toEqual([]);
  });

  it.each([["other", "IfcAirTerminalBox"], ["other", "IfcDuctFitting"], ["other", "IfcDuctSegment"]] as const)("a linked service with no straight shape of its own (%s, %s) isn't checked against a member or any other part", (kind, ifcClass) => {
    for (const entity of [MEMBER, null]) expect(seen(post(entity), linked(kind, ifcClass, [0, 2850, 1500, 10_000, 3150, 1800]))).toEqual([]);
  });

  it.each([["wall", "IfcWall"], ["beam", "IfcBeam"], ["column", "IfcColumn"], ["slab", "IfcSlab"], ["roof", "IfcRoof"]] as const)("a linked %s against a member is no clash; against a library part it is", (kind, ifcClass) => {
    const link = linked(kind, ifcClass, [0, 2850, 1500, 10_000, 3150, 1800]);
    expect(seen(post(null), link)).toEqual(["clash-hard: theirs"]);
    expect(seen(post(MEMBER), link)).toEqual([]);
  });

  it("a linked pipe through a slab part stays unreported: pipes pass through floors by design", () => {
    expect(seen(post("IfcSlab"), LINKED_DUCT)).toEqual([]);
  });

  it("moving a member into and away from a linked duct gives the feedback the full check gives", () => {
    const m = post(MEMBER, 6000);
    const engine = new LintEngine();
    engine.build(m.head, [LINKED_DUCT]);
    const move = (dy: number) => {
      const before = m.head;
      const changedIds = m.ok({ type: "move_elements", ids: ["post"], delta: { x: 0, y: dy } });
      return lintEdit(engine, { before, after: m.head, changedIds, options: { config: config({ ruleset: "coordination" }) }, budgetMs: Number.POSITIVE_INFINITY });
    };
    expect(seen(m, LINKED_DUCT)).toEqual([]);
    const into = move(-3000);
    expect(into.new.map((f) => `${f.rule}: ${f.ids.join()}`)).toEqual(["clash-hard: post,linked:theirs"]);
    expect(seen(m, LINKED_DUCT)).toEqual(["clash-hard: theirs"]);
    const away = move(3000);
    expect(away.new.filter((f) => f.rule.startsWith("clash-"))).toEqual([]);
    expect(away.resolved.filter((r) => r.startsWith("clash-hard:"))).toHaveLength(1);
    expect(seen(m, LINKED_DUCT)).toEqual([]);
  });
});

describe("edit feedback with fabric parts", () => {
  it.each([MEMBER, "IfcSlab"])("moving a part from %s into a duct is a new hard clash, and moving it out resolves it", (entity) => {
    const m = walled();
    place(m, "post", piece(entity, [100, 100, 2800]), 5000, 5000);
    m.duct("sa", SUPPLY, [[5, 3000 / FT], [30, 3000 / FT]], 5);
    const engine = new LintEngine();
    engine.build(m.head, []);
    const move = (dy: number) => {
      const before = m.head;
      const changedIds = m.ok({ type: "move_elements", ids: ["post"], delta: { x: 0, y: dy } });
      return lintEdit(engine, { before, after: m.head, changedIds, options: { config: config({ ruleset: "coordination" }) }, budgetMs: Number.POSITIVE_INFINITY });
    };
    expect(move(-2000).new.map((f) => f.rule)).toContain("clash-hard");
    expect(move(2000).resolved.some((r) => r.startsWith("clash-hard:"))).toBe(true);
  });
});
