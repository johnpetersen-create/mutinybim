/**
 * @jest-environment node
 *
 * #1275: copy connected runs, parts and soffits to other levels (typical
 * floors). Before `copy_to_levels`, `copy_elements` refused run segments,
 * fittings and ceilings, kept every copy on its source level and dropped
 * every link.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  asElementId,
  builtinPartType,
  canonicalJson,
  executeCommand,
  planCommit,
  planCopyToLevels,
  portInfo,
  replaceLevelToken,
  validateModel,
  withUpgradePolicy,
  type BimElement,
  type Changeset,
  type Command,
  type CopyToLevels,
  type ModelState,
  type Revision,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air" };
const SD = builtinPartType("builtin:supply-diffuser-24@1");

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

/**
 * Level 1 (0), Level 2 (12 ft), Level 3 (24 ft), a short Level 4 (36 ft) and Level 5 (44 ft).
 * On Level 1: a shared supply main (not copied) feeding unit 1B's trunk to
 * diffuser 1B-SD-1, a branch tapped off the trunk to 1B-SD-2, a bulkhead
 * soffit, and a riser from 2 ft up to 14 ft (through Level 2's floor).
 */
function typicalFloor(): ModelState {
  if (!SD) throw new Error("starter library has no supply diffuser");
  let m: ModelState = { modelId: "copy-to-levels", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const steps: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * FT },
    { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 24 * FT },
    { type: "create_level", levelId: "L4", name: "Level 4", elevationMm: 36 * FT },
    { type: "create_level", levelId: "L5", name: "Level 5", elevationMm: 44 * FT },
    { type: "place_part", partId: "sd-1b-1", typeId: SD.id, partType: SD.definition, levelId: "L1", position: { x: 20 * FT, y: 0 }, offsetMm: 8 * FT, mark: "1B-SD-1" },
    { type: "place_part", partId: "sd-1b-2", typeId: SD.id, levelId: "L1", position: { x: 10 * FT, y: 4 * FT }, offsetMm: 8 * FT, mark: "1B-SD-2" },
    { type: "route_run", idPrefix: "sa-main", levelId: "L1", domain: "duct", size: { shape: "rect", width: 14 * IN, height: 10 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: -10 * FT, y: 0 }, { x: 0, y: 0 }] },
    { type: "route_run", idPrefix: "sa-1b-trunk", levelId: "L1", domain: "duct", size: { shape: "rect", width: 14 * IN, height: 10 * IN }, elevationMm: 10 * FT, system: SA, points: [], from: { kind: "run_end", elementId: "sa-main-s1", port: "end" }, to: { kind: "part", partId: "sd-1b-1", connectorId: "neck" } },
    { type: "route_run", idPrefix: "sa-1b-br", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 8 * IN }, elevationMm: 10 * FT, system: SA, points: [{ x: 8 * FT, y: 0 }, { x: 8 * FT, y: 4 * FT }], from: { kind: "run_branch", segmentId: "sa-1b-trunk-s1" }, to: { kind: "part", partId: "sd-1b-2", connectorId: "neck" } },
    { type: "create_ceiling", ceilings: [{ ceilingId: "soffit-1b-1", levelId: "L1", outline: [{ x: 0, y: -2 * FT }, { x: 22 * FT, y: -2 * FT }, { x: 22 * FT, y: 2 * FT }, { x: 0, y: 2 * FT }], heightMm: 9 * FT, form: "soffit" }] },
    { type: "route_run", idPrefix: "sa-1b-riser", levelId: "L1", domain: "duct", size: { shape: "rect", width: 12 * IN, height: 12 * IN }, elevationMm: 2 * FT, system: SA, points: [{ x: 40 * FT, y: 0 }, { x: 40 * FT, y: 0, elevationMm: 14 * FT }] },
  ];
  for (const step of steps) m = run(m, step);
  return m;
}

/** The unit: everything tokened 1b except the riser (the shared main is not tokened). */
function unitIds(m: ModelState): string[] {
  return Object.keys(m.elements).filter((k) => /(^|-)1b(-|$)/.test(k) && !k.startsWith("sa-1b-riser"));
}

const copyCmd = (ids: readonly string[], extra: Partial<CopyToLevels> = {}): Command =>
  ({ type: "copy_to_levels", ids: [...ids], fromToken: "1b", targets: [{ levelId: "L2", token: "2b" }, { levelId: "L3", token: "3b" }], ...extra }) as Command;

function el<K extends BimElement["kind"]>(m: ModelState, id: string, kind: K): Extract<BimElement, { kind: K }> {
  const found = m.elements[id];
  if (!found || found.kind !== kind) throw new Error(`${id} is ${found?.kind ?? "missing"}, expected ${kind}`);
  return found as Extract<BimElement, { kind: K }>;
}

function linksOf(e: BimElement): Array<[string, { elementId: string; port: string }]> {
  if (e.kind === "run_segment") return Object.entries(e.links) as Array<[string, { elementId: string; port: string }]>;
  if (e.kind === "run_fitting") return e.ports.flatMap((p) => (p.link ? [[p.id, p.link] as [string, { elementId: string; port: string }]] : []));
  if (e.kind === "part") return Object.entries(e.links ?? {});
  return [];
}

describe("copy_to_levels (#1275)", () => {
  it("keeps site records on the original floor only, including in the plan preview", () => {
    const m = typicalFloor();
    const ids = unitIds(m);
    const installed = run(m, { type: "set_install_status", elementIds: ids, status: "installed", on: "2027-01-10" });
    const inspected = run(installed, { type: "set_install_status", elementIds: ids, status: "inspected", on: "2027-01-12" });
    const command = copyCmd(ids);
    const plan = allowAll(() => planCopyToLevels(inspected, command as CopyToLevels));
    const copied = run(inspected, command);
    for (const id of ids) expect(copied.elements[id]).toHaveProperty("installStatus.inspected.on", "2027-01-12");
    for (const record of plan.records) {
      expect(record).not.toHaveProperty("installStatus");
      expect(copied.elements[record.id]).not.toHaveProperty("installStatus");
    }
    const single = run(inspected, { type: "copy_elements", ids: ["sd-1b-1"], newIds: ["new-part"], delta: { x: FT, y: 0 } });
    expect(single.elements["new-part"]).not.toHaveProperty("installStatus");
  });

  it("copies a unit's parts, runs, fittings and soffit to two typical floors with every internal link rewired", () => {
    const m = typicalFloor();
    expect(validateModel(m)).toEqual([]);
    const ids = unitIds(m);
    expect(ids).toHaveLength(13);
    const next = run(m, copyCmd(ids));
    for (const token of ["2b", "3b"]) {
      const copies = ids.map((id) => replaceLevelToken(id, "1b", token) as string);
      for (const id of copies) expect(next.elements[id]).toBeDefined();
      const copySet = new Set(copies);
      // Every link a copy keeps lands on another copy of the same floor, and that copy links straight back.
      for (const id of copies) {
        for (const [port, link] of linksOf(next.elements[id] as BimElement)) {
          expect(copySet.has(link.elementId)).toBe(true);
          expect(portInfo(next.elements, { elementId: asElementId(link.elementId), port: link.port })?.link).toEqual({ elementId: id, port });
        }
      }
      // The trunk's start met the shared main, which isn't copied: that end is open on the copy.
      expect(el(next, `sa-${token}-trunk-s1`, "run_segment").links.start).toBeUndefined();
      expect(el(next, `sd-${token}-1`, "part").links?.neck).toEqual({ elementId: `sa-${token}-trunk-f2`, port: "a" });
    }
    // The originals are untouched: the main still meets unit 1B's trunk.
    expect(el(next, "sa-main-s1", "run_segment").links.end).toEqual({ elementId: "sa-1b-trunk-s1", port: "start" });
    expect(el(next, "sa-1b-trunk-s1", "run_segment").links.start).toEqual({ elementId: "sa-main-s1", port: "end" });
    // Copies take the system's airflow like the original.
    expect(el(next, "sa-2b-trunk-s1", "run_segment").flow).toBe(el(m, "sa-1b-trunk-s1", "run_segment").flow);
    expect(validateModel(next)).toEqual([]);
  });

  it("reports each link leaving the copied set as an open end, per target", () => {
    const m = typicalFloor();
    const plan = allowAll(() => planCopyToLevels(m, copyCmd(unitIds(m)) as CopyToLevels));
    expect(plan.sourceLevelName).toBe("Level 1");
    expect(plan.copies.map((c) => [c.levelName, c.openEnds])).toEqual([
      ["Level 2", [{ copyId: "sa-2b-trunk-s1", port: "start", sourceId: "sa-1b-trunk-s1", wasLinkedTo: { elementId: "sa-main-s1", port: "end" } }]],
      ["Level 3", [{ copyId: "sa-3b-trunk-s1", port: "start", sourceId: "sa-1b-trunk-s1", wasLinkedTo: { elementId: "sa-main-s1", port: "end" } }]],
    ]);
    expect(plan.copies[0]?.detached).toEqual([]);
    const r = allowAll(() => executeCommand(m, copyCmd(unitIds(m))));
    expect(r.ok && r.summary).toEqual(["Copied 13 elements from Level 1 to Level 2, Level 3", "2 open ends where the originals connect to elements that weren't copied"]);
  });

  it("carries a tap hosted on a copied trunk to that trunk's copy, and refuses a tap without its host", () => {
    const m = typicalFloor();
    const tap = el(m, "sa-1b-br-f3", "run_fitting");
    expect(tap.host?.segmentId).toBe("sa-1b-trunk-s1");
    const next = run(m, copyCmd(unitIds(m)));
    const copied = el(next, "sa-2b-br-f3", "run_fitting");
    expect(copied.host).toEqual({ ...tap.host, segmentId: "sa-2b-trunk-s1" });
    expect(el(next, "sa-2b-trunk-s1", "run_segment").branches).toEqual(["sa-2b-br-f3"]);
    expect(el(next, "sa-1b-trunk-s1", "run_segment").branches).toEqual(["sa-1b-br-f3"]);
    // The tap alone has nothing to sit on.
    const branchOnly = Object.keys(m.elements).filter((k) => k.startsWith("sa-1b-br-"));
    expect(refused(m, copyCmd(branchOnly))).toBe("Conical tap sa-1b-br-f3 is hosted on sa-1b-trunk-s1, which isn't being copied; add its host segment to the copy");
    // The trunk without its branch keeps no branch list entry for a tap that isn't there.
    const trunkOnly = Object.keys(m.elements).filter((k) => k.startsWith("sa-1b-trunk-"));
    const t = run(m, copyCmd(trunkOnly));
    expect(el(t, "sa-2b-trunk-s1", "run_segment").branches).toEqual([]);
  });

  it("keeps heights level-relative: each copy is as high above its own floor as the original", () => {
    const m = typicalFloor();
    const next = run(m, copyCmd(unitIds(m)));
    for (const [token, levelId, name] of [["2b", "L2", "Level 2"], ["3b", "L3", "Level 3"]] as const) {
      const part = el(next, `sd-${token}-1`, "part");
      expect([part.levelId, part.offsetMm, part.position]).toEqual([levelId, 8 * FT, { x: 20 * FT, y: 0 }]);
      const seg = el(next, `sa-${token}-trunk-s1`, "run_segment");
      expect([seg.levelId, seg.start, seg.end]).toEqual([levelId, el(m, "sa-1b-trunk-s1", "run_segment").start, el(m, "sa-1b-trunk-s1", "run_segment").end]);
      expect(seg.partition?.level).toBe(name);
      const fit = el(next, `sa-${token}-trunk-f1`, "run_fitting");
      expect([fit.levelId, fit.position]).toEqual([levelId, el(m, "sa-1b-trunk-f1", "run_fitting").position]);
      const soffit = el(next, `soffit-${token}-1`, "ceiling");
      expect([soffit.levelId, soffit.heightMm, soffit.form]).toEqual([levelId, 9 * FT, "soffit"]);
    }
  });

  it("clears marks by default and renumbers them by the level token when asked", () => {
    const m = typicalFloor();
    const cleared = run(m, copyCmd(unitIds(m)));
    expect(el(cleared, "sd-2b-1", "part").mark).toBe("");
    const renumbered = run(m, copyCmd(unitIds(m), { marks: "renumber" }));
    expect(["sd-2b-1", "sd-2b-2", "sd-3b-1"].map((id) => el(renumbered, id, "part").mark)).toEqual(["2B-SD-1", "2B-SD-2", "3B-SD-1"]);
  });

  it("names copies from an idMap when ids carry no level token", () => {
    const m = typicalFloor();
    const next = run(m, { type: "copy_to_levels", ids: ["sd-1b-1", "soffit-1b-1"], targets: [{ levelId: "L2", idMap: { "sd-1b-1": "diffuser-a", "soffit-1b-1": "bulkhead-a" } }] });
    expect(el(next, "diffuser-a", "part").levelId).toBe("L2");
    expect(el(next, "bulkhead-a", "ceiling").levelId).toBe("L2");
    // The original diffuser's duct isn't copied, so its neck is an open end on the copy.
    expect(el(next, "diffuser-a", "part").links).toBeUndefined();
  });

  it("refuses an existing id, the source level as a target, a riser through a floor, a short storey, a missing token and kinds it can't copy", () => {
    const m = typicalFloor();
    const ids = unitIds(m);
    const once = run(m, copyCmd(ids));
    expect(refused(once, copyCmd(ids))).toBe("sd-2b-1 already exists; choose a new id for sd-1b-1's copy on Level 2");
    expect(refused(m, copyCmd(ids, { targets: [{ levelId: "L1", token: "1b" }] }))).toBe("Level 1 is the level the elements are on; choose another level to copy them to");
    expect(refused(m, copyCmd(ids, { targets: [{ levelId: "L2", token: "2b" }, { levelId: "L2", token: "2b" }] }))).toBe("Level 2 is listed twice; list each target level once");
    const riser = Object.keys(m.elements).filter((k) => k.startsWith("sa-1b-riser-s"));
    expect(refused(m, copyCmd(riser))).toBe(`sa-1b-riser-s1 reaches 12'-0" above Level 1, outside that storey. A riser runs through the floors once; leave it out of the copy`);
    // Level 4's storey is 8 ft: a duct 10 ft up copied there would run into Level 5 (Level 3 has room).
    expect(refused(m, { type: "copy_to_levels", ids: ["sa-1b-trunk-s1"], fromToken: "1b", targets: [{ levelId: "L3", token: "3b" }, { levelId: "L4", token: "4b" }] })).toBe(`sa-1b-trunk-s1 reaches 10'-0" above Level 4 once copied, outside that storey. Leave it out, or copy it to levels with room for it`);
    expect(refused(m, copyCmd(ids, { fromToken: "9z" }))).toBe("Can't name sd-1b-1's copy on Level 2: \"9z\" isn't a token in it. Give its new id in the target's idMap");
    expect(refused(m, { type: "copy_to_levels", ids: ["sd-1b-1"], targets: [{ levelId: "L2" }] })).toBe("Can't name sd-1b-1's copy on Level 2: no idMap entry or level tokens were given. Give its new id in the target's idMap");
    expect(refused(m, copyCmd(["L2"]))).toBe("L2 is a level; copy to levels takes placed parts, run segments, run fittings, ceilings or soffits, walls and the doors and windows in them");
    expect(refused(m, copyCmd(["sd-1b-1", "sd-1b-1"]))).toBe("sd-1b-1 is listed twice; list each element once");
    // Nothing was written by any refusal.
    expect(Object.keys(m.elements).some((k) => /-[23]b-/.test(k))).toBe(false);
  });

  it("replays as one changeset: the committed copy applies to the same model on every peer", () => {
    const m = typicalFloor();
    const request = { idempotencyKey: "copy-1275", baseRevision: m.revision, actor: { id: "priya", name: "Priya", kind: "human" as const }, command: copyCmd(unitIds(m)), clientSessionId: "tab" };
    const decision = allowAll(() => planCommit(m, [], request, () => "2026-12-17T00:00:00.000Z", [] as Changeset[]));
    if (!decision.ok) throw new Error(decision.error.message);
    expect(canonicalJson(applyChangeset(m, decision.changeset))).toBe(canonicalJson(decision.model));
    expect(decision.changeset.elements.map((e) => e.id).sort()).toEqual(unitIds(m).flatMap((id) => ["2b", "3b"].map((t) => replaceLevelToken(id, "1b", t))).sort());
  });
});

describe("replaceLevelToken", () => {
  it("replaces a level token standing between separators, in the match's case", () => {
    expect(replaceLevelToken("sa-1b-main1-s2", "1b", "2b")).toBe("sa-2b-main1-s2");
    expect(replaceLevelToken("1B-S1-1", "1b", "2b")).toBe("2B-S1-1");
    expect(replaceLevelToken("part_1b", "1B", "3b")).toBe("part_3b");
    expect(replaceLevelToken("sa-11b-main", "1b", "2b")).toBeNull();
    expect(replaceLevelToken("main1", "1", "2")).toBeNull();
  });
});
