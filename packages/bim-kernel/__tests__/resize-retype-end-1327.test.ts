/**
 * @jest-environment node
 *
 * #1327: a duct terminal swapped for a type with a different neck size, with
 * its run resized in the same edit. Before `retypeEnd`, neither order worked:
 * `set_part_type` refused (the new neck didn't fit the run), and
 * `resize_stretch` left the grille at its old size behind a new transition,
 * which the retype was then refused against.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  builtinPartType,
  canonicalJson,
  executeCommand,
  planCommit,
  portInfo,
  validateModel,
  type Changeset,
  type Command,
  type CommandRequest,
  type LibraryEntry,
  type ModelState,
  type PartInstance,
  type RunSegment,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-17T00:00:00.000Z";

function lib(id: string): LibraryEntry {
  const t = builtinPartType(id);
  if (!t) throw new Error(`starter library has no ${id}`);
  return t;
}
const GRILLE = lib("builtin:exhaust-grille-12@1");
/** The same grille family, one neck size up (8" instead of 6"), and one that is 10". */
const neck = (inches: number) => ({ ...GRILLE.definition, typeName: `12x12, ${inches}" neck`, typeValues: { ...GRILLE.definition.typeValues, neck_diameter: inches * IN } });
const GRILLE_8 = { id: "eg-8", definition: neck(8) };
const GRILLE_10 = { id: "eg-10", definition: neck(10) };
const EA = { id: "sys-ea", kind: "exhaust_air" as const, name: "Exhaust Air 1" };
const R6 = { shape: "round" as const, diameter: 6 * IN };
const R8 = { shape: "round" as const, diameter: 8 * IN };

let counter = 0;
class Model {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(start: ModelState) {
    this.head = start;
  }
  submit(command: Command) {
    counter += 1;
    const req: CommandRequest = { idempotencyKey: `k1327-${counter}`, baseRevision: this.head.revision, actor: { id: "priya", name: "Priya", kind: "human" }, command, clientSessionId: "tab" };
    const decision = planCommit(this.head, [], req, NOW, this.log);
    if (decision.ok) {
      expect(canonicalJson(applyChangeset(this.head, decision.changeset))).toBe(canonicalJson(decision.model));
      this.head = decision.model;
      this.log.push(decision.changeset);
    }
    return decision;
  }
  ok(command: Command) {
    const d = this.submit(command);
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    return d;
  }
  refused(command: Command): string {
    const before = this.head;
    const d = this.submit(command);
    if (d.ok) throw new Error(`expected ${command.type} to be refused`);
    expect(this.head).toBe(before);
    return d.error.message;
  }
  part(id: string): PartInstance {
    const el = this.head.elements[id];
    if (el?.kind !== "part") throw new Error(`${id} is ${el?.kind ?? "missing"}`);
    return el;
  }
  segs(prefix: string): RunSegment[] {
    return Object.values(this.head.elements).filter((el): el is RunSegment => el.kind === "run_segment" && el.id.startsWith(prefix));
  }
  transitions(): string[] {
    return Object.values(this.head.elements).filter((el) => el.kind === "run_fitting" && el.fittingType === "transition").map((el) => el.id);
  }
}

/** A ceiling exhaust grille (6" neck) at the end of a 6" exhaust branch with one elbow. */
function branchToGrille(): Model {
  const m = new Model({ modelId: "retype-1327", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "place_part", partId: "eg", typeId: GRILLE.id, partType: GRILLE.definition, levelId: "lvl-1", position: { x: 12 * FT, y: 6 * FT }, offsetMm: 8 * FT, mark: "E2" });
  m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "duct", size: R6, elevationMm: 10 * FT, system: EA, points: [{ x: 0, y: 0 }, { x: 12 * FT, y: 0 }], to: { kind: "part", partId: "eg", connectorId: "neck" } });
  expect(validateModel(m.head)).toEqual([]);
  return m;
}

const branch = (m: Model) => m.segs("br-").map((s) => s.id);

describe("resize_stretch retypeEnd (#1327)", () => {
  it("reproduces the issue: neither order swaps the grille", () => {
    const m = branchToGrille();
    expect(m.refused({ type: "set_part_type", partIds: ["eg"], typeId: GRILLE_8.id, partType: GRILLE_8.definition })).toMatch(/doesn't fit|transition/);
    m.ok({ type: "resize_stretch", idPrefix: "grow", segmentIds: branch(m), size: R8 });
    expect(m.transitions()).toHaveLength(1);
    expect(m.refused({ type: "set_part_type", partIds: ["eg"], typeId: GRILLE_8.id, partType: GRILLE_8.definition })).toMatch(/doesn't fit|transition/);
  });

  it("resizes the branch and retypes the grille in one edit, with no transition", () => {
    const m = branchToGrille();
    const before = m.part("eg");
    const cmd: Command = { type: "resize_stretch", idPrefix: "grow", segmentIds: branch(m), size: R8, retypeEnd: { partId: "eg", typeId: GRILLE_8.id, partType: GRILLE_8.definition } };
    const predicted = executeCommand(m.head, cmd);
    m.ok(cmd);
    const after = m.part("eg");
    expect(after.typeId).toBe(GRILLE_8.id);
    // Same part: place, mark and connection stay.
    expect(after.position).toEqual(before.position);
    expect(after.mark).toBe("E2");
    expect(after.links).toEqual(before.links);
    expect(m.segs("br-").every((s) => s.size.shape === "round" && Math.abs(s.size.diameter - 8 * IN) < 1e-6)).toBe(true);
    expect(m.transitions()).toEqual([]);
    const link = after.links?.neck;
    expect(link && portInfo(m.head.elements, link)?.link).toEqual({ elementId: "eg", port: "neck" });
    expect(validateModel(m.head)).toEqual([]);
    expect(predicted.ok && predicted.summary?.join(" ")).toMatch(/Changed E2 to Exhaust grille, ceiling, 12x12, 8" neck/);
    // One edit, one undo step: the one changeset holds the run, the part and its new type.
    const ids = m.log.at(-1)?.elements.map((el) => el.id) ?? [];
    expect(ids).toEqual(expect.arrayContaining(["eg", GRILLE_8.id, ...branch(m)]));
  });

  it("refuses a new type whose neck still doesn't fit, and leaves the model alone", () => {
    const m = branchToGrille();
    const msg = m.refused({ type: "resize_stretch", idPrefix: "grow", segmentIds: branch(m), size: R8, retypeEnd: { partId: "eg", typeId: GRILLE_10.id, partType: GRILLE_10.definition } });
    expect(msg).toMatch(/E2's neck on 12x12, 10" neck doesn't fit 8"/);
  });

  it("refuses a part that isn't at an end of the resized stretch", () => {
    const m = branchToGrille();
    m.ok({ type: "place_part", partId: "eg-far", typeId: GRILLE.id, levelId: "lvl-1", position: { x: 30 * FT, y: 6 * FT }, offsetMm: 8 * FT, mark: "E9" });
    const msg = m.refused({ type: "resize_stretch", idPrefix: "grow", segmentIds: branch(m), size: R8, retypeEnd: { partId: "eg-far", typeId: GRILLE_8.id, partType: GRILLE_8.definition } });
    expect(msg).toMatch(/E9 isn't joined to a piece being resized/);
  });

  it("without retypeEnd still places a transition (control)", () => {
    const m = branchToGrille();
    m.ok({ type: "resize_stretch", idPrefix: "grow", segmentIds: branch(m), size: R8 });
    expect(m.part("eg").typeId).toBe(GRILLE.id);
    expect(m.transitions()).toHaveLength(1);
    expect(validateModel(m.head)).toEqual([]);
  });
});
