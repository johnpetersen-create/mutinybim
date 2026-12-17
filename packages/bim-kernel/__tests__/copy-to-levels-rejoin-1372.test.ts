/**
 * @jest-environment node
 *
 * #1372: `copy_to_levels` rejoins a copy's outside links to the equipment
 * already on each target level. Unit 1B's supply trunk starts on air handler
 * 1B-AH's `supply`; 2B-AH and 3B-AH already stand at the same plan spot on
 * Levels 2 and 3. Before, the copied trunk's start came back open on every
 * floor and no kit function could join it.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  builtinPartType,
  canonicalJson,
  executeCommand,
  planCommit,
  planCopyToLevels,
  validateModel,
  withUpgradePolicy,
  type BimElement,
  type Changeset,
  type Command,
  type CopyToLevels,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air" };
const SD = builtinPartType("builtin:supply-diffuser-24@1");

/** A small air handler: one 14"x10" supply on its +x face, at its insertion height. */
function airHandler(systemKind: "supply_air" | "return_air" = "supply_air"): PartTypeDefinition {
  return {
    familyName: "Air handler",
    typeName: systemKind === "supply_air" ? "Horizontal, 2 ton" : "Horizontal, return only",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [{ id: "supply", label: "Supply", domain: "duct", systemKind, position: [450, 0, 0], direction: [1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN }],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [900, 600, 450] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [900, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

const allowAll = <T>(fn: () => T): T => withUpgradePolicy(() => true, fn);

function run(m: ModelState, c: Command): ModelState {
  const r = allowAll(() => executeCommand(m, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}

function refused(m: ModelState, c: Command): string {
  const r = allowAll(() => executeCommand(m, c));
  if (r.ok) throw new Error(`expected ${c.type} to be refused`);
  return r.error.message;
}

const AH = (partId: string, levelId: string, mark: string, extra: Partial<Extract<Command, { type: "place_part" }>> = {}): Command =>
  ({ type: "place_part", partId, typeId: "test.ah", levelId, position: { x: 0, y: 0 }, offsetMm: 10 * FT, mark, ...extra }) as Command;

/**
 * Levels 1–3, 12 ft apart. On Level 1: 1B-AH, its trunk from `supply` down to
 * diffuser 1B-SD-1 and a tapped branch to 1B-SD-2. On Levels 2 and 3, the
 * floors' own air handlers, placed by `upper` (2B-AH and 3B-AH, aligned, by default).
 */
function unitWithAirHandlers(upper: readonly Command[] = [AH("ah-2b", "L2", "2B-AH"), AH("ah-3b", "L3", "3B-AH")]): ModelState {
  if (!SD) throw new Error("starter library has no supply diffuser");
  let m: ModelState = { modelId: "copy-rejoin", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const steps: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * FT },
    { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 24 * FT },
    { type: "save_part_types", types: [{ typeId: "test.ah", definition: airHandler() }, { typeId: "test.ah-return", definition: airHandler("return_air") }] },
    AH("ah-1b", "L1", "1B-AH"),
    ...upper,
    { type: "place_part", partId: "sd-1b-1", typeId: SD.id, partType: SD.definition, levelId: "L1", position: { x: 20 * FT, y: 0 }, offsetMm: 8 * FT, mark: "1B-SD-1" },
    { type: "place_part", partId: "sd-1b-2", typeId: SD.id, levelId: "L1", position: { x: 10 * FT, y: 4 * FT }, offsetMm: 8 * FT, mark: "1B-SD-2" },
    { type: "route_run", idPrefix: "sa-1b-trunk", levelId: "L1", domain: "duct", size: { shape: "rect", width: 14 * IN, height: 10 * IN }, elevationMm: 10 * FT, system: SA, points: [], from: { kind: "part", partId: "ah-1b", connectorId: "supply" }, to: { kind: "part", partId: "sd-1b-1", connectorId: "neck" } },
    { type: "route_run", idPrefix: "sa-1b-br", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 8 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: 8 * FT, y: 0 }, { x: 8 * FT, y: 4 * FT }], from: { kind: "run_branch", segmentId: "sa-1b-trunk-s1" }, to: { kind: "part", partId: "sd-1b-2", connectorId: "neck" } },
  ];
  for (const step of steps) m = run(m, step);
  return m;
}

/** Unit 1B without its air handler: the trunk, the branch and the two diffusers. */
const unitIds = (m: ModelState): string[] => Object.keys(m.elements).filter((k) => /^(sa|sd)-1b-/.test(k));

const copyCmd = (ids: readonly string[], extra: Partial<CopyToLevels> = {}): Command =>
  ({ type: "copy_to_levels", ids: [...ids], fromToken: "1b", targets: [{ levelId: "L2", token: "2b" }, { levelId: "L3", token: "3b" }], ...extra }) as Command;

const linkTo = (l2: string, l3 = "ah-3b"): Partial<CopyToLevels> => ({
  targets: [
    { levelId: "L2", token: "2b", linkTo: { "ah-1b": l2 } },
    { levelId: "L3", token: "3b", linkTo: { "ah-1b": l3 } },
  ],
});

function el<K extends BimElement["kind"]>(m: ModelState, id: string, kind: K): Extract<BimElement, { kind: K }> {
  const found = m.elements[id];
  if (!found || found.kind !== kind) throw new Error(`${id} is ${found?.kind ?? "missing"}, expected ${kind}`);
  return found as Extract<BimElement, { kind: K }>;
}

describe("copy_to_levels rejoins outside links (#1372)", () => {
  it("leaves the air handler's link open without linkTo or rejoin, as before", () => {
    const m = unitWithAirHandlers();
    expect(validateModel(m)).toEqual([]);
    expect(el(m, "sa-1b-trunk-s1", "run_segment").links.start).toEqual({ elementId: "ah-1b", port: "supply" });
    const plan = allowAll(() => planCopyToLevels(m, copyCmd(unitIds(m)) as CopyToLevels));
    expect(plan.copies.map((c) => [c.openEnds.map((e) => e.copyId), c.rejoined])).toEqual([[["sa-2b-trunk-s1"], []], [["sa-3b-trunk-s1"], []]]);
    expect(plan.joined).toEqual([]);
    const next = run(m, copyCmd(unitIds(m)));
    expect(el(next, "ah-2b", "part").links).toBeUndefined();
  });

  it("joins each copy's trunk to that floor's air handler named by linkTo: zero open ends, linked both ways, valid", () => {
    const m = unitWithAirHandlers();
    const cmd = copyCmd(unitIds(m), linkTo("ah-2b"));
    const plan = allowAll(() => planCopyToLevels(m, cmd as CopyToLevels));
    expect(plan.copies.map((c) => c.openEnds)).toEqual([[], []]);
    expect(plan.copies.map((c) => c.rejoined)).toEqual([
      [{ copyId: "sa-2b-trunk-s1", port: "start", sourceId: "sa-1b-trunk-s1", wasLinkedTo: { elementId: "ah-1b", port: "supply" }, to: { elementId: "ah-2b", port: "supply" }, by: "linkTo" }],
      [{ copyId: "sa-3b-trunk-s1", port: "start", sourceId: "sa-1b-trunk-s1", wasLinkedTo: { elementId: "ah-1b", port: "supply" }, to: { elementId: "ah-3b", port: "supply" }, by: "linkTo" }],
    ]);
    expect(plan.joined.map((e) => e.id)).toEqual(["ah-2b", "ah-3b"]);
    const r = allowAll(() => executeCommand(m, cmd));
    expect(r.ok && r.summary).toEqual(["Copied 12 elements from Level 1 to Level 2, Level 3", "Rejoined 2 links to elements already on the target levels"]);
    const next = run(m, cmd);
    for (const token of ["2b", "3b"]) {
      expect(el(next, `sa-${token}-trunk-s1`, "run_segment").links.start).toEqual({ elementId: `ah-${token}`, port: "supply" });
      expect(el(next, `ah-${token}`, "part").links).toEqual({ supply: { elementId: `sa-${token}-trunk-s1`, port: "start" } });
    }
    // The original is untouched.
    expect(el(next, "ah-1b", "part").links).toEqual({ supply: { elementId: "sa-1b-trunk-s1", port: "start" } });
    expect(validateModel(next)).toEqual([]);
  });

  it("with rejoin: \"coincident\", finds the air handler at the same place on each floor and reports what it joined", () => {
    const m = unitWithAirHandlers();
    const plan = allowAll(() => planCopyToLevels(m, copyCmd(unitIds(m), { rejoin: "coincident" }) as CopyToLevels));
    expect(plan.copies.map((c) => [c.openEnds, c.rejoined.map((j) => [j.copyId, j.to, j.by])])).toEqual([
      [[], [["sa-2b-trunk-s1", { elementId: "ah-2b", port: "supply" }, "coincident"]]],
      [[], [["sa-3b-trunk-s1", { elementId: "ah-3b", port: "supply" }, "coincident"]]],
    ]);
    const next = run(m, copyCmd(unitIds(m), { rejoin: "coincident" }));
    expect(el(next, "ah-3b", "part").links?.supply).toEqual({ elementId: "sa-3b-trunk-s1", port: "start" });
    expect(validateModel(next)).toEqual([]);
  });

  it("refuses, in words, a linkTo connector that isn't coincident, faces another way, doesn't fit or is taken", () => {
    // 2B-AH two feet east of where 1B-AH stands.
    const moved = unitWithAirHandlers([AH("ah-2b", "L2", "2B-AH", { position: { x: 2 * FT, y: 0 } }), AH("ah-3b", "L3", "3B-AH")]);
    expect(refused(moved, copyCmd(unitIds(moved), linkTo("ah-2b")))).toBe(
      `Can't rejoin sa-2b-trunk-s1's start to ah-2b on Level 2: 2B-AH (ah-2b)'s supply is 2'-0" from sa-2b-trunk-s1's start; it must sit where 1B-AH (ah-1b)'s supply sits on Level 1`,
    );
    // Turned around, its supply on the same spot facing west.
    const turned = unitWithAirHandlers([AH("ah-2b", "L2", "2B-AH", { position: { x: 900, y: 0 }, rotationDeg: 180 }), AH("ah-3b", "L3", "3B-AH")]);
    expect(refused(turned, copyCmd(unitIds(turned), linkTo("ah-2b")))).toBe(
      "Can't rejoin sa-2b-trunk-s1's start to ah-2b on Level 2: 2B-AH (ah-2b)'s supply faces another way than 1B-AH (ah-1b)'s supply on Level 1; turn it to match",
    );
    // A return-air unit in the supply unit's place.
    const wrong = unitWithAirHandlers([AH("ah-2b", "L2", "2B-AH", { typeId: "test.ah-return" }), AH("ah-3b", "L3", "3B-AH")]);
    expect(refused(wrong, copyCmd(unitIds(wrong), linkTo("ah-2b")))).toMatch(/^Can't rejoin sa-2b-trunk-s1's start to ah-2b on Level 2: 2B-AH's supply is return air; this run is Supply Air$/);
    // The wrong floor, a connector it doesn't have, a link it doesn't have, an element being copied.
    const m = unitWithAirHandlers();
    expect(refused(m, copyCmd(unitIds(m), linkTo("ah-3b")))).toBe("Can't rejoin sa-2b-trunk-s1's start to ah-3b on Level 2: 3B-AH (ah-3b) is on Level 3, not Level 2; name the element on Level 2");
    expect(refused(m, copyCmd(unitIds(m), linkTo("ah-1b")))).toBe("Can't rejoin sa-2b-trunk-s1's start to ah-1b on Level 2: 1B-AH (ah-1b) is on Level 1, not Level 2; name the element on Level 2");
    expect(refused(m, copyCmd(unitIds(m), linkTo("nope")))).toBe("Can't rejoin sa-2b-trunk-s1's start to nope on Level 2: nope isn't in this model");
    expect(refused(m, copyCmd(unitIds(m), { targets: [{ levelId: "L2", token: "2b", linkTo: { "sd-1b-9": "ah-2b" } }] }))).toBe(
      "Nothing being copied is linked to sd-1b-9, so linkTo has nothing to join to ah-2b on Level 2; name an element the copied set meets outside itself",
    );
    expect(refused(m, copyCmd(unitIds(m), { targets: [{ levelId: "L2", token: "2b", linkTo: { "sd-1b-1": "ah-2b" } }] }))).toBe(
      "sd-1b-1 is being copied, so its links go with the copy; linkTo names elements the copied set meets outside itself",
    );
    // Already joined: copy once with linkTo, then copy the branch-less trunk again under new ids onto the same unit.
    const once = run(m, copyCmd(unitIds(m), linkTo("ah-2b")));
    const again = { type: "copy_to_levels", ids: unitIds(m), targets: [{ levelId: "L2", idMap: Object.fromEntries(unitIds(m).map((id) => [id, `${id}-again`])), linkTo: { "ah-1b": "ah-2b" } }] } as Command;
    expect(refused(once, again)).toBe("Can't rejoin sa-1b-trunk-s1-again's start to ah-2b on Level 2: 2B-AH (ah-2b)'s supply is already joined to sa-2b-trunk-s1; disconnect it first");
    // Nothing was written by any refusal.
    expect(el(m, "ah-2b", "part").links).toBeUndefined();
  });

  it("refuses a linkTo target that has no such connector", () => {
    const m = unitWithAirHandlers([AH("ah-2b", "L2", "2B-AH"), AH("ah-3b", "L3", "3B-AH"), { type: "place_part", partId: "sd-2b-x", typeId: "builtin:supply-diffuser-24@1", partType: SD?.definition, levelId: "L2", position: { x: 0, y: 0 }, offsetMm: 8 * FT } as Command]);
    expect(refused(m, copyCmd(unitIds(m), linkTo("sd-2b-x")))).toBe("Can't rejoin sa-2b-trunk-s1's start to sd-2b-x on Level 2: sd-2b-x has no connector supply, the one 1B-AH (ah-1b) joined on Level 1");
  });

  it("with rejoin: \"coincident\", leaves an end open and says why when what sits there doesn't fit, or nothing does", () => {
    const wrong = unitWithAirHandlers([AH("ah-2b", "L2", "2B-AH", { typeId: "test.ah-return" })]);
    const plan = allowAll(() => planCopyToLevels(wrong, copyCmd(unitIds(wrong), { rejoin: "coincident" }) as CopyToLevels));
    expect(plan.copies.map((c) => [c.levelName, c.rejoined, c.openEnds.map((e) => e.note)])).toEqual([
      ["Level 2", [], ["2B-AH's supply is return air; this run is Supply Air; left open"]],
      // Nothing stands on Level 3.
      ["Level 3", [], ["No unjoined part connector meets this port on Level 3; left open"]],
    ]);
    const next = run(wrong, copyCmd(unitIds(wrong), { rejoin: "coincident" }));
    expect(el(next, "ah-2b", "part").links).toBeUndefined();
  });

  it("with rejoin: \"coincident\", leaves an end open when two connectors could take it", () => {
    const two = unitWithAirHandlers([AH("ah-2b", "L2", "2B-AH"), AH("ah-2b-twin", "L2", "2B-AH-2"), AH("ah-3b", "L3", "3B-AH")]);
    const plan = allowAll(() => planCopyToLevels(two, copyCmd(unitIds(two), { rejoin: "coincident" }) as CopyToLevels));
    expect(plan.copies[0]?.openEnds.map((e) => e.note)).toEqual(["2B-AH (ah-2b)'s supply and 2B-AH-2 (ah-2b-twin)'s supply all meet it there; name one with linkTo"]);
    expect(plan.copies[1]?.rejoined).toHaveLength(1);
    // linkTo settles it.
    const next = run(two, copyCmd(unitIds(two), { rejoin: "coincident", targets: [{ levelId: "L2", token: "2b", linkTo: { "ah-1b": "ah-2b-twin" } }, { levelId: "L3", token: "3b" }] }));
    expect(el(next, "ah-2b-twin", "part").links?.supply).toEqual({ elementId: "sa-2b-trunk-s1", port: "start" });
    expect(el(next, "ah-3b", "part").links?.supply).toEqual({ elementId: "sa-3b-trunk-s1", port: "start" });
  });

  it("replays as one changeset with the rejoined air handlers in it", () => {
    const m = unitWithAirHandlers();
    const request = { idempotencyKey: "copy-1372", baseRevision: m.revision, actor: { id: "priya", name: "Priya", kind: "human" as const }, command: copyCmd(unitIds(m), linkTo("ah-2b")), clientSessionId: "tab" };
    const decision = allowAll(() => planCommit(m, [], request, () => "2026-12-17T00:00:00.000Z", [] as Changeset[]));
    if (!decision.ok) throw new Error(decision.error.message);
    expect(canonicalJson(applyChangeset(m, decision.changeset))).toBe(canonicalJson(decision.model));
    const written = decision.changeset.elements.map((e) => e.id);
    expect(written).toEqual(expect.arrayContaining(["ah-2b", "ah-3b", "sa-2b-trunk-s1", "sa-3b-trunk-s1"]));
    expect(written).not.toContain("ah-1b");
    const undo = allowAll(() => planCommit(decision.model, [], {
      ...request, idempotencyKey: "undo-1372", baseRevision: decision.model.revision,
      command: { type: "undo", revision: decision.changeset.revision },
    }, () => "2026-12-17T00:01:00.000Z", [decision.changeset]));
    if (!undo.ok) throw new Error(undo.error.message);
    for (const id of ["ah-1b", "ah-2b", "ah-3b"]) expect(el(undo.model, id, "part").links).toEqual(el(m, id, "part").links);
    expect(undo.model.elements["sa-2b-trunk-s1"]).toBeUndefined();
  });

  it("only rejoins compatible direct part connections on a copied level", () => {
    let m = unitWithAirHandlers([
      AH("unit-1b", "L1", "1B-unit", { position: { x: 900, y: 1000 }, rotationDeg: 180 }),
      AH("feed-1b", "L1", "1B-feed", { position: { x: 0, y: 1000 } }),
      AH("feed-2b", "L2", "2B-feed", { position: { x: 0, y: 1000 }, typeId: "test.ah-return" }),
      AH("feed-3b", "L3", "3B-feed", { position: { x: 0, y: 1000 } }),
    ]);
    m = run(m, { type: "join_parts", a: { elementId: "unit-1b", port: "supply" }, b: { elementId: "feed-1b", port: "supply" } });
    const named = copyCmd(["unit-1b"], { targets: [{ levelId: "L2", token: "2b", linkTo: { "feed-1b": "feed-2b" } }] });
    expect(refused(m, named)).toMatch(/return air/i);
    const auto = copyCmd(["unit-1b"], { rejoin: "coincident" });
    const plan = allowAll(() => planCopyToLevels(m, auto as CopyToLevels));
    expect(plan.copies[0]?.openEnds[0]?.note).toMatch(/return air/i);
    expect(plan.copies[0]?.rejoined).toHaveLength(0);
    const next = run(m, auto);
    expect(el(next, "feed-2b", "part").links).toBeUndefined();
    expect(el(next, "feed-3b", "part").links?.supply).toEqual({ elementId: "unit-3b", port: "supply" });
    expect(el(next, "unit-3b", "part").links?.supply).toEqual({ elementId: "feed-3b", port: "supply" });
  });

  it("does not infer an outside connection from a missing source", () => {
    const m = unitWithAirHandlers();
    const elements = { ...m.elements };
    delete elements["ah-1b"];
    const stale = { ...m, elements };
    expect(refused(stale, copyCmd(unitIds(stale), linkTo("ah-2b")))).toMatch(/ah-1b/);
    const plan = allowAll(() => planCopyToLevels(stale, copyCmd(unitIds(stale), { rejoin: "coincident" }) as CopyToLevels));
    expect(plan.copies[0]?.openEnds[0]?.note).toMatch(/ah-1b/);
    expect(plan.joined).toEqual([]);
  });

  it("reserves a named target before a coincident match regardless of source order", () => {
    let m = unitWithAirHandlers([
      AH("unit-1b", "L1", "1B-unit", { position: { x: 900, y: 0 }, rotationDeg: 180 }),
      AH("feed-1b", "L1", "1B-feed"),
      AH("ah-2b", "L2", "2B-AH"),
    ]);
    m = run(m, { type: "join_parts", a: { elementId: "unit-1b", port: "supply" }, b: { elementId: "feed-1b", port: "supply" } });
    for (const ids of [[...unitIds(m), "unit-1b"], ["unit-1b", ...unitIds(m)]]) {
      const ambiguous = copyCmd(ids, { rejoin: "coincident", targets: [{ levelId: "L2", token: "2b" }] });
      const plan = allowAll(() => planCopyToLevels(m, ambiguous as CopyToLevels));
      expect(plan.joined).toEqual([]);
      expect(plan.copies[0]?.openEnds.map((e) => e.note)).toEqual([expect.stringContaining("Several copied ports"), expect.stringContaining("Several copied ports")]);
      const command = copyCmd(ids, { rejoin: "coincident", targets: [{ levelId: "L2", token: "2b", linkTo: { "feed-1b": "ah-2b" } }] });
      const next = run(m, command);
      expect(el(next, "ah-2b", "part").links?.supply?.elementId).toBe("unit-2b");
      expect(el(next, "sa-2b-trunk-s1", "run_segment").links.start).toBeUndefined();
    }
  });
});
