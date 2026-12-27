/**
 * @jest-environment node
 *
 * @mutinybim-bare-kernel: the density citation comes from an add-on's row
 * inside a set (`withTables`); the rest prove what a bare kernel says.
 *
 * A space's people: the count its use's table density gives beside the count
 * it is designed for, the reason a typed count stands, and what still needs
 * approval. The numbers calculations read never change with the new record.
 */
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import { executeSpaceDesignCommand, type SpaceDesignCommand } from "../src/spaces/space-commands";
import { departsFromTable, OCCUPANT_DENSITY_SOURCE_POINT, occupancyOf, type OccupantDensitySource } from "../src/spaces/occupancy";
import { occupantsBasisSchema, SPACES_OCCUPANTS_BASIS_FEATURE } from "../src/spaces/occupancy-basis";
import { spaceBasis } from "../src/spaces/space-density";
import { box, modelWith } from "./a13b-fixtures";
import { Log } from "./a13a-fixtures";
import { densityFingerprint } from "../src/spaces/space-use";
import { asElementId, canonicalJson, commandSchema, DEFAULT_SETTINGS, fieldProviderRegistry, fieldText, planCommit, tagFieldValue, withUpgradePolicy, type BimElement, type Changeset, type Command, type ModelState, type Space } from "../src";

const FT = 304.8;
const FT2 = FT * FT / 1e6;
const L1 = asElementId("L1");
const GYM = { libraryId: "lib:a", useId: "gym", name: "Gym floor", revision: 1, occupantsPerM2: 7 / (1000 * FT2) };
const OFFICE = { libraryId: "lib:a", useId: "office", name: "Office", revision: 1, occupantsPerM2: 5 / (1000 * FT2) };
const LOCKER = { libraryId: "lib:a", useId: "locker", name: "Locker room", revision: 1 };

function room(id: string, w: number, d: number, extra: Partial<Space> = {}): Space {
  return {
    id: asElementId(id), kind: "space", version: 1, authoredRev: {}, number: id, name: "Room", levelId: L1,
    bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: w * FT, y: 0 }, { x: w * FT, y: d * FT }, { x: 0, y: d * FT }] },
    origin: { kind: "drawn" }, ...extra,
  };
}

function model(...els: readonly BimElement[]): ModelState {
  const elements: Record<string, BimElement> = { [L1]: { id: L1, kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 } };
  for (const el of els) elements[el.id] = el;
  return { modelId: "occupancy", revision: 0 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
}

const TABLE: OccupantDensitySource = {
  id: "zz.tables",
  libraryId: "lib:a",
  row: (useId) => ({ gym: { name: "Gym floor", revision: 1, per1000Ft2: 7, cite: { text: "Example table, gym row", verified: false } }, office: { name: "Office", revision: 2, per1000Ft2: 6, cite: { text: "Example table, office row", verified: false } }, locker: { name: "Locker room", per1000Ft2: null, cite: null } })[useId] ?? null,
  minimum: { text: "Example code, minimum", verified: false },
  exception: { text: "Example code, exception", verified: false },
};
const tables = PackSet.create([definePack({ id: "zz", name: "Tables", version: "1.0.0", kernel: "^1.0.0" }, [contribute(OCCUPANT_DENSITY_SOURCE_POINT, [TABLE])])]);
const withTables = <T>(fn: () => T): T => withPackSet(tables, fn);

const newPeer = <T>(fn: () => T): T => withUpgradePolicy((f) => f === SPACES_OCCUPANTS_BASIS_FEATURE, fn);
function run(m: ModelState, command: SpaceDesignCommand) {
  const r = newPeer(() => executeSpaceDesignCommand(m, command));
  if (!r.ok) throw new Error(r.error.message);
  return r;
}
const why = (m: ModelState, command: SpaceDesignCommand): string => {
  const r = newPeer(() => executeSpaceDesignCommand(m, command));
  return r.ok ? "accepted" : r.error.message;
};
const spaceIn = (m: ModelState, id: string): Space => {
  const s = m.elements[asElementId(id)];
  if (s?.kind !== "space") throw new Error(`no space ${id}`);
  return s;
};
const read = (m: ModelState, id: string) => {
  const o = withTables(() => occupancyOf(m.elements, id));
  if (!o) throw new Error(`no space ${id}`);
  return o;
};

const OWNER = { source: "owner_count", justification: "The owner limits classes to 12 people" } as const;

describe("the table's count beside the design count", () => {
  // 100 ft × 50 ft = 5,000 ft²; 7 people per 1,000 ft² × 5 = 35 people.
  it("reads the table's count when nobody typed one, with its citation", () => {
    const o = read(model(room("g", 100, 50, { use: GYM })), "g");
    expect(o).toMatchObject({ tablePeople: 35, designPeople: 35, typed: false, relation: "table", needsApproval: false, approval: "not_required", approvalClause: null, statement: "35 people by the table." });
    expect(o.density).toMatchObject({ per1000Ft2: 7, cite: { text: "Example table, gym row", verified: false }, note: null });
  });

  it("below: needs approval under the exception, and says when no reason is recorded", () => {
    const o = read(model(room("g", 100, 50, { use: GYM, occupants: 12 })), "g");
    expect(o).toMatchObject({ tablePeople: 35, designPeople: 12, relation: "below", justification: null, approval: "required", needsApproval: true, approvalClause: { text: "Example code, exception" } });
    expect(o.statement).toBe("12 people entered, 23 fewer than the table's 35. No justification recorded. Needs approval (Example code, exception).");
  });

  it("below with a reason still needs approval, and marking it not required doesn't clear it", () => {
    for (const approval of [undefined, { status: "not_required" as const }, { status: "required" as const }]) {
      const o = read(model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: { ...OWNER, ...(approval ? { approval } : {}) } })), "g");
      expect([o.approval, o.needsApproval]).toEqual(["required", true]);
    }
    const asked = read(model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: { ...OWNER, approval: { status: "requested", by: "Code official" } } })), "g");
    expect([asked.approval, asked.needsApproval]).toEqual(["requested", true]);
    expect(asked.statement).toContain("Approval requested from Code official, not granted yet (Example code, exception).");
    const done = read(model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: { ...OWNER, reference: "Letter 4", approval: { status: "approved", by: "Code official", date: "2026-12-01", tablePeople: 35 } } })), "g");
    expect([done.approval, done.needsApproval]).toEqual(["approved", false]);
    expect(done.statement).toBe("12 people entered, 23 fewer than the table's 35. Owner's count: The owner limits classes to 12 people. Reference: Letter 4. Approval recorded by Code official 2026-12-01 (Example code, exception).");
  });

  it("above and equal are notes that ask for nothing", () => {
    expect(read(model(room("g", 100, 50, { use: GYM, occupants: 60 })), "g")).toMatchObject({ relation: "above", needsApproval: false, approval: "not_required", approvalClause: null, statement: "60 people entered, 25 more than the table's 35. No justification recorded." });
    expect(read(model(room("g", 100, 50, { use: GYM, occupants: 35 })), "g")).toMatchObject({ relation: "equal", needsApproval: false });
  });

  it("a use with no density, no use, and an undrawn space are unknown, in words", () => {
    const m = model(room("k", 20, 20, { use: LOCKER, occupants: 8 }), room("n", 20, 20, { occupants: 8 }), room("u", 20, 20, { use: GYM, occupants: 8, bounds: { kind: "none" } }), room("e", 20, 20, { use: LOCKER }));
    expect(read(m, "k")).toMatchObject({ relation: "unknown", tablePeople: null, designPeople: 8, needsApproval: false, density: null, unknownReason: 'The table gives no occupant density for "Locker room", so there is no table count to compare with.' });
    expect(read(m, "n").unknownReason).toMatch(/No use is set/);
    expect(read(m, "u").unknownReason).toMatch(/isn't drawn yet/);
    expect(read(m, "e")).toMatchObject({ relation: "unknown", designPeople: null, statement: expect.stringMatching(/^No count\. The table gives no occupant density/) });
    expect(occupancyOf(m.elements, "L1")).toBeNull();
  });

  it("a typed 0 agrees with a table that gives the use no density, and has nothing to explain", () => {
    const zero = (use: Space["use"]) => read(model(room("k", 20, 20, { ...(use ? { use } : {}), occupants: 0 })), "k");
    expect(zero(LOCKER)).toMatchObject({ relation: "equal", tablePeople: null, designPeople: 0, needsApproval: false, approval: "not_required", statement: '0 people entered. The table gives no occupant density for "Locker room", so it counts nobody either.' });
    expect(departsFromTable(zero(LOCKER))).toBe(false);
    // Anyone counted there still has to be explained, and so does a 0 with no table row to agree with.
    expect(departsFromTable(read(model(room("k", 20, 20, { use: LOCKER, occupants: 1 })), "k"))).toBe(true);
    expect(departsFromTable(zero(undefined))).toBe(true);
    for (const use of [{ ...LOCKER, libraryId: "lib:offline" }, { ...LOCKER, useId: "deleted" }]) {
      const unavailable = zero(use);
      expect(unavailable).toMatchObject({ relation: "unknown", designPeople: 0, unknownReason: expect.stringMatching(/no table row/) });
      expect(departsFromTable(unavailable)).toBe(true);
    }
    expect(zero(GYM)).toMatchObject({ relation: "below", needsApproval: true });
    // Set without the density its row on file has: the table does count people there.
    const { occupantsPerM2: _density, ...bare } = GYM;
    expect(zero(bare)).toMatchObject({ relation: "unknown", unknownReason: expect.stringMatching(/no occupant density/) });
  });

  it.each(["gym", "locker"])("keeps an unpinned %s reference distinct from a missing library row", (useId) => {
    const use = { libraryId: "lib:a", useId };
    const result = read(model(room("k", 20, 20, { use, occupants: 0 })), "k");
    expect(result).toMatchObject({
      relation: "unknown", tablePeople: null, designPeople: 0,
      unknownReason: `The use "${useId}" has no pinned occupant-density record. Set the use again to check the table count.`,
    });
    expect(departsFromTable(result)).toBe(true);
  });

  it("a zero density is a table count of 0, so any typed count is above it", () => {
    const zero = { ...GYM, occupantsPerM2: 0 };
    const m = model(room("z", 20, 20, { use: zero }), room("y", 20, 20, { use: zero, occupants: 2 }));
    expect(read(m, "z")).toMatchObject({ tablePeople: 0, relation: "table" });
    expect(read(m, "y")).toMatchObject({ tablePeople: 0, relation: "above", needsApproval: false });
  });

  it("doesn't round up past an exact multiple, and does round up past a fraction", () => {
    // 1,000 ft² × 7 = exactly 7; 1,001 ft² × 7 / 1,000 = 7.007 → 8.
    expect(read(model(room("a", 40, 25, { use: GYM })), "a").tablePeople).toBe(7);
    expect(read(model(room("b", 77, 13, { use: GYM })), "b").tablePeople).toBe(8);
    expect(read(model(room("a", 40, 25, { use: GYM, occupants: 7 })), "a").relation).toBe("equal");
  });

  it("keeps the density the space was given when the library changed, and says so", () => {
    const o = read(model(room("o", 40, 25, { use: OFFICE })), "o");
    expect(o.tablePeople).toBe(5);
    expect(o.density).toMatchObject({ per1000Ft2: 5, cite: null, note: expect.stringMatching(/now gives 6 per 1,000 ft².*keeps the 5/) });
  });

  it("compares against another library's pinned density, and says its citation isn't on file", () => {
    const o = read(model(room("x", 100, 50, { use: { ...GYM, libraryId: "lib:other" }, occupants: 12 })), "x");
    expect(o).toMatchObject({ tablePeople: 35, relation: "below", needsApproval: true, approvalClause: { text: "Example code, exception" } });
    expect(o.density).toMatchObject({ cite: null, note: expect.stringMatching(/library "lib:other", which isn't on file here/) });
    const bare = occupancyOf(model(room("x", 100, 50, { use: GYM, occupants: 12 })).elements, "x");
    expect(bare).toMatchObject({ needsApproval: true, approvalClause: null });
  });

  it("a use or area change moves the table's count and keeps the typed one with its reason", () => {
    const m = model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: OWNER }));
    const office = run(m, { type: "edit_space", spaceId: "g", use: OFFICE }).model;
    expect(read(office, "g")).toMatchObject({ tablePeople: 25, designPeople: 12, relation: "below", justification: OWNER.justification });
    const small = run(m, { type: "edit_space", spaceId: "g", outline: [{ x: 0, y: 0 }, { x: 50 * FT, y: 0 }, { x: 50 * FT, y: 20 * FT }, { x: 0, y: 20 * FT }] }).model;
    expect(read(small, "g")).toMatchObject({ tablePeople: 7, designPeople: 12, relation: "above", needsApproval: false });
  });
});

describe("recording the reason", () => {
  const m = model(room("g", 100, 50, { use: GYM }));

  it("a count alone is still accepted, and reads as unjustified", () => {
    const bare = withUpgradePolicy(() => false, () => executeSpaceDesignCommand(m, { type: "edit_space", spaceId: "g", occupants: 12 }));
    if (!bare.ok) throw new Error(bare.error.message);
    expect(spaceIn(bare.model, "g")).not.toHaveProperty("occupantsBasis");
    expect(read(bare.model, "g").statement).toMatch(/No justification recorded/);
  });

  it("is sent only to a model server that stores it", () => {
    for (const command of [
      { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: OWNER },
      { type: "create_space", spaces: [{ spaceId: "n", number: "9", name: "New", occupants: 12, occupantsBasis: OWNER }] },
    ] as SpaceDesignCommand[]) {
      const old = withUpgradePolicy((f) => f !== SPACES_OCCUPANTS_BASIS_FEATURE, () => executeSpaceDesignCommand(m, command));
      expect(!old.ok && old.error.message).toMatch(/can't store yet why/);
      expect(run(m, command).ok).toBe(true);
    }
  });

  it("needs a count, and goes when the count does or changes", () => {
    expect(why(m, { type: "edit_space", spaceId: "g", occupantsBasis: OWNER })).toMatch(/goes with a number of people/);
    expect(why(m, { type: "edit_space", spaceId: "g", occupants: null, occupantsBasis: OWNER })).toMatch(/goes with a number of people/);
    expect(why(m, { type: "create_space", spaces: [{ spaceId: "n", number: "9", name: "New", occupantsBasis: OWNER }] })).toMatch(/goes with a number of people/);
    const set = run(m, { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: { ...OWNER, approval: { status: "approved", by: "Code official" } } }).model;
    expect(spaceIn(set, "g").occupantsBasis?.approval?.status).toBe("approved");
    // The same count again, or an edit to something else, keeps the reason.
    expect(spaceIn(run(set, { type: "edit_space", spaceId: "g", occupants: 12, name: "Main gym" }).model, "g").occupantsBasis?.justification).toBe(OWNER.justification);
    // Another count was never approved.
    const other = run(set, { type: "edit_space", spaceId: "g", occupants: 9 });
    expect(spaceIn(other.model, "g").occupantsBasis).toBeUndefined();
    expect(read(other.model, "g").needsApproval).toBe(true);
    expect(other.summary?.join()).toMatch(/reason for the last count cleared/);
    const cleared = spaceIn(run(set, { type: "edit_space", spaceId: "g", occupants: null }).model, "g");
    expect(cleared).not.toHaveProperty("occupants");
    expect(cleared).not.toHaveProperty("occupantsBasis");
    expect(spaceIn(run(set, { type: "edit_space", spaceId: "g", occupantsBasis: null }).model, "g")).toMatchObject({ occupants: 12 });
  });

  it("refuses a blank reason, an approval nobody gave and a date that isn't one", () => {
    const bad = (v: unknown) => occupantsBasisSchema.safeParse(v).success;
    expect(bad({ ...OWNER, justification: "  " })).toBe(false);
    expect(bad({ ...OWNER, source: "guess" })).toBe(false);
    expect(bad({ ...OWNER, approval: { status: "approved" } })).toBe(false);
    expect(bad({ ...OWNER, approval: { status: "approved", by: "Code official", date: "2026-02-30" } })).toBe(false);
    expect(bad({ ...OWNER, approval: { status: "approved", by: "Code official", date: "2026-02-28" } })).toBe(true);
  });

  it("commits, undoes and redoes as one step through the path every client uses", () => {
    let head = m;
    const log: Changeset[] = [];
    const submit = (command: Command): Changeset => {
      expect(commandSchema.safeParse(command).success).toBe(true);
      const d = newPeer(() => planCommit(head, [], { idempotencyKey: `k-${log.length}`, baseRevision: head.revision, actor: { id: "a", name: "A", kind: "human" }, command }, () => "2026-12-23T00:00:00.000Z", log));
      if (!d.ok) throw new Error(d.error.message);
      head = d.model;
      log.push(d.changeset);
      return d.changeset;
    };
    const design = () => { const { occupants, occupantsBasis } = spaceIn(head, "g"); return canonicalJson({ occupants, occupantsBasis }); };
    const before = design();
    const set = submit({ type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: OWNER });
    const after = design();
    expect(after).toContain(OWNER.justification);
    const undo = submit({ type: "undo", revision: set.revision });
    expect(design()).toBe(before);
    submit({ type: "undo", revision: undo.revision });
    expect(design()).toBe(after);
  });
});

describe("an approval covers only the shortfall it was recorded for", () => {
  const APPROVED = { ...OWNER, approval: { status: "approved", by: "Code official", date: "2026-12-01" } } as const;
  const start = model(room("g", 100, 50, { use: GYM }));
  const outline = (w: number, d: number) => [{ x: 0, y: 0 }, { x: w * FT, y: 0 }, { x: w * FT, y: d * FT }, { x: 0, y: d * FT }];
  const approved = run(start, { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: APPROVED }).model;
  const recorded = (m: ModelState) => spaceIn(m, "g").occupantsBasis?.approval;

  it("keeps the table count it was recorded against, whatever count is sent with it", () => {
    expect(recorded(approved)).toEqual({ ...APPROVED.approval, tablePeople: 35 });
    const sent = run(start, { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: { ...APPROVED, approval: { ...APPROVED.approval, tablePeople: 9999 } } }).model;
    expect(recorded(sent)?.tablePeople).toBe(35);
    const made = run(start, { type: "create_space", spaces: [{ spaceId: "n", number: "9", name: "New", levelId: "L1", use: GYM, outline: outline(40, 25), occupants: 2, occupantsBasis: APPROVED }] }).model;
    expect(spaceIn(made, "n").occupantsBasis?.approval?.tablePeople).toBe(7);
    // Only an approval has something to cover.
    const asked = run(start, { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: { ...OWNER, approval: { status: "requested", tablePeople: 35 } } }).model;
    expect(recorded(asked)).toEqual({ status: "requested" });
  });

  it("a larger area or a denser use needs approval again, and says both table counts", () => {
    const bigger = run(approved, { type: "edit_space", spaceId: "g", outline: outline(100, 64) }).model;
    // 6,400 ft² × 7 / 1,000 = 44.8 → 45.
    const o = read(bigger, "g");
    expect(o).toMatchObject({ tablePeople: 45, needsApproval: true, approval: "required", approvalLapse: "outgrown", basis: { approval: { status: "approved", tablePeople: 35 } } });
    expect(o.statement).toContain("Approved for a table count of 35 by Code official 2026-12-01; the table now gives 45. Needs approval again (Example code, exception).");
    expect(withTables(() => fieldText(bigger.elements, asElementId("g"), "occupancy.approval"))).toBe("Approved for a table count of 35; the table now gives 45");
    const denser = run(approved, { type: "edit_space", spaceId: "g", use: { ...GYM, useId: "court", occupantsPerM2: 2 * GYM.occupantsPerM2 } }).model;
    expect(read(denser, "g")).toMatchObject({ tablePeople: 70, needsApproval: true, approvalLapse: "outgrown" });
  });

  it("a lower table count keeps the approval, and so does going back to the one approved", () => {
    const smaller = run(approved, { type: "edit_space", spaceId: "g", outline: outline(100, 40) }).model;
    expect(read(smaller, "g")).toMatchObject({ tablePeople: 28, relation: "below", needsApproval: false, approval: "approved", approvalLapse: null });
    const back = run(run(approved, { type: "edit_space", spaceId: "g", outline: outline(100, 64) }).model, { type: "edit_space", spaceId: "g", outline: outline(100, 50) }).model;
    expect(read(back, "g").needsApproval).toBe(false);
  });

  it("sending the same approval back doesn't renew it; a new one does", () => {
    const bigger = run(approved, { type: "edit_space", spaceId: "g", outline: outline(100, 64) }).model;
    const resent = run(bigger, { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: { ...APPROVED, reference: "Letter 4" } }).model;
    expect(recorded(resent)?.tablePeople).toBe(35);
    expect(read(resent, "g").needsApproval).toBe(true);
    const renewed = run(resent, { type: "edit_space", spaceId: "g", occupantsBasis: { ...APPROVED, approval: { ...APPROVED.approval, date: "2026-12-20" } } }).model;
    expect(recorded(renewed)?.tablePeople).toBe(45);
    expect(read(renewed, "g").needsApproval).toBe(false);
  });

  it("use, area, count and approval in one command are approved together", () => {
    const m = run(model(room("g", 20, 20)), { type: "edit_space", spaceId: "g", use: GYM, outline: outline(100, 64), occupants: 12, occupantsBasis: APPROVED }).model;
    expect(recorded(m)?.tablePeople).toBe(45);
    expect(read(m, "g")).toMatchObject({ tablePeople: 45, needsApproval: false });
  });

  it("an approval with no table count on record has to be confirmed", () => {
    const old = model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: APPROVED }));
    const o = read(old, "g");
    expect(o).toMatchObject({ needsApproval: true, approval: "required", approvalLapse: "unconfirmed" });
    expect(o.statement).toContain("Approval recorded by Code official 2026-12-01, but not the table count it was for. Confirm that it covers the table's 35 (Example code, exception).");
    expect(withTables(() => fieldText(old.elements, asElementId("g"), "occupancy.approval"))).toBe("Approved, to be confirmed: no table count recorded");
    // Approved before the room had a use: there was no table count to store.
    const noUse = run(model(room("g", 100, 50)), { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: APPROVED }).model;
    expect(recorded(noUse)).toEqual(APPROVED.approval);
    expect(read(noUse, "g").needsApproval).toBe(false);
    expect(read(run(noUse, { type: "edit_space", spaceId: "g", use: GYM }).model, "g")).toMatchObject({ needsApproval: true, approvalLapse: "unconfirmed" });
  });

  it("follows a room the space covers", () => {
    const covered = (areaSqM: number): BimElement => ({ id: asElementId("r"), kind: "room", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, number: "1", name: "Hall", areaSqM, outline: [] });
    const m = model(covered(40), room("g", 1, 1, { use: { ...GYM, occupantsPerM2: 1 }, bounds: { kind: "rooms", roomIds: [asElementId("r")] } }));
    const kept = run(m, { type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: APPROVED }).model;
    expect(recorded(kept)?.tablePeople).toBe(40);
    expect(read({ ...kept, elements: { ...kept.elements, r: covered(45) } }, "g")).toMatchObject({ tablePeople: 45, approvalLapse: "outgrown", needsApproval: true });
    expect(read({ ...kept, elements: { ...kept.elements, r: covered(38) } }, "g").needsApproval).toBe(false);
  });

  it("follows a wall that moves, and undo and redo", () => {
    // Inside faces 10 × 5 m at 1 person per m².
    const m = new Log(modelWith(box("W", 0, 0, 10200, 5200), "occupancy-walls"));
    m.ok({ type: "place_space_in_walls", spaceId: "g", levelId: "L1", seed: { x: 3000, y: 2000 }, number: "1", name: "Hall", use: { ...GYM, occupantsPerM2: 1 } });
    m.ok({ type: "edit_space", spaceId: "g", occupants: 12, occupantsBasis: APPROVED });
    expect(read(m.head, "g")).toMatchObject({ tablePeople: 50, needsApproval: false, basis: { approval: { tablePeople: 50 } } });
    const moved = m.ok({ type: "move_wall", wallId: "W-e", delta: { x: 2000, y: 0 } });
    expect(read(m.head, "g")).toMatchObject({ tablePeople: 60, needsApproval: true, approvalLapse: "outgrown" });
    const undo = m.ok({ type: "undo", revision: moved.revision });
    expect(read(m.head, "g")).toMatchObject({ tablePeople: 50, needsApproval: false });
    m.ok({ type: "undo", revision: undo.revision });
    expect(read(m.head, "g")).toMatchObject({ tablePeople: 60, needsApproval: true });
    const renewed = m.ok({ type: "edit_space", spaceId: "g", occupantsBasis: { ...APPROVED, approval: { status: "approved", by: "Code official", date: "2026-12-20" } } });
    expect(read(m.head, "g")).toMatchObject({ needsApproval: false, basis: { approval: { tablePeople: 60 } } });
    m.ok({ type: "undo", revision: renewed.revision });
    expect(read(m.head, "g")).toMatchObject({ needsApproval: true, basis: { approval: { tablePeople: 50, date: "2026-12-01" } } });
  });
});

describe("records without a reason", () => {
  it("read as before: same people, same load fingerprint, and a stored value this version can't read is ignored", () => {
    const old = room("g", 100, 50, { use: GYM, occupants: 12 });
    const withReason = { ...old, occupantsBasis: OWNER };
    expect(spaceBasis(model(withReason).elements, withReason)).toEqual(spaceBasis(model(old).elements, old));
    expect(densityFingerprint(withReason, 464)).toBe(densityFingerprint(old, 464));
    expect(JSON.parse(JSON.stringify(old))).toEqual(old);
    const later = { ...old, occupantsBasis: { source: "a later source", justification: "x" } } as unknown as Space;
    expect(read(model(later), "g")).toMatchObject({ relation: "below", basis: null, needsApproval: true });
  });
});

describe("schedule and tag fields", () => {
  it("a schedule column reads the same values, and totals the people", () => {
    const m = model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: OWNER }));
    const el = spaceIn(m, "g");
    const value = (path: string) => withTables(() => fieldProviderRegistry().field("gen.space", path)?.read?.(el, { elements: m.elements }));
    expect([value("occupancy.table_people"), value("occupancy.design_people"), value("occupancy.basis"), value("occupancy.approval")]).toEqual([35, 12, "Owner's count", "Required, not requested"]);
    expect(fieldProviderRegistry().field("gen.space", "occupancy.table_people")?.aggregation).toBe("sum");
    expect(tagFieldValue(m, el, "occupancy.comparison")).toBe("Below the table by 23");
  });

  it("print the category, density, both counts, the reason and the approval", () => {
    const m = model(room("g", 100, 50, { use: GYM, occupants: 12, occupantsBasis: { ...OWNER, reference: "Letter 4", approval: { status: "requested" } } }), room("t", 40, 25, { use: GYM }));
    const text = (id: string, path: string) => withTables(() => fieldText(m.elements, asElementId(id), path));
    expect(["category", "density", "density_source", "table_people", "design_people", "comparison", "basis", "justification", "approval"].map((f) => text("g", `occupancy.${f}`))).toEqual([
      "Gym floor", "7 per 1,000 ft²", "Example table, gym row", "35", "12", "Below the table by 23", "Owner's count", "The owner limits classes to 12 people (Letter 4)", "Requested, not granted",
    ]);
    expect([text("t", "occupancy.table_people"), text("t", "occupancy.basis"), text("t", "occupancy.justification"), text("t", "occupancy.approval")]).toEqual(["7", "Table density", "", "Not required"]);
  });
});
