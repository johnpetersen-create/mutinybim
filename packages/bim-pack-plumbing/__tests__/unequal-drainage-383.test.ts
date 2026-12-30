/**
 * @jest-environment node
 *
 * #383: a 3 in. and a 1½ in. drain. The larger pipe may be downstream; it may never be reduced on the way down
 * (IPC 704.2). The refusal used to say "make the branch smaller", which is that reduction.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { commandSchema, DEFAULT_SETTINGS, executeCommand, planCommit, validateModel, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const pvc = (inches: number) => ({ shape: "pipe", nominalMm: inches * 25.4, material: "pvc" });
const start: ModelState = { modelId: "unequal", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = (m: ModelState, command: unknown) => withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command)));
function ok(m: ModelState, ...commands: readonly unknown[]): ModelState {
  let out = m;
  for (const c of commands) {
    const r = run(out, c);
    if (!r.ok) throw new Error(r.error.message);
    out = r.model;
  }
  return out;
}
const why = (m: ModelState, command: unknown): string => { const r = run(m, command); return r.ok ? "" : r.error.message; };

const route = (kind: string, idPrefix: string, inches: number, points: readonly unknown[], more: object = {}) => ({
  type: "route_run", levelId: "L1", domain: "pipe", idPrefix, size: pvc(inches), system: { id: "s", kind, name: "Synthetic" }, elevationMm: 8 * FT, points,
  ...(kind === "sanitary" || kind === "condensate" ? { slopeInPerFt: 0.25, flow: "with_points" } : {}), ...more,
});
const level = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 };
const trunk = (kind: string, inches: number) => ok(start, level, route(kind, "t", inches, [{ x: 0, y: 0 }, { x: 24 * FT, y: 0 }]));
const side = (kind: string, inches: number, segmentId = "t-s1") => route(kind, "b", inches, [{ x: 16 * FT, y: 8 * FT }, { x: 16 * FT, y: 0 }], { to: { kind: "run_branch", segmentId }, elevationMm: undefined });
const stack = (kind: string, inches: number, footFt: number) => ok(start, level, route(kind, "d", inches, [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: footFt * FT }], kind === "vent" ? {} : { slopeInPerFt: undefined }));
const onFrom = (kind: string, inches: number, atFt: number, turnAtStart = false) => route(kind, "h", inches, [{ x: 0, y: 0 }, { x: 12 * FT, y: 0 }], { from: { kind: "run_end", elementId: "d-s1", port: "end" }, elevationMm: atFt * FT, ...(turnAtStart ? { turnAtStart } : {}) });

const REDUCES = /can't get smaller in the direction of flow/;

describe.each(["sanitary", "condensate"])("%s", (kind) => {
  it("takes a 1½ in. drain into the side of a 3 in. one", () => {
    const m = ok(trunk(kind, 3), side(kind, 1.5));
    expect(validateModel(m)).toEqual([]);
  });

  it("takes a 1½ in. drop into a 3 in. drain through a reducer and a 3 in. bend", () => {
    const m = ok(stack(kind, 1.5, 6), onFrom(kind, 3, 4));
    expect(validateModel(m)).toEqual([]);
    const made = Object.values(m.elements).flatMap((e) => (e.kind === "run_fitting" ? [[e.fittingType, ...e.ports.map((p) => (p.size.shape === "pipe" ? Math.round(p.size.nominalMm / 2.54) / 10 : 0))]] : []));
    expect(made).toEqual(expect.arrayContaining([["transition", 1.5, 3], ["elbow", 3, 3]]));
  });

  it("refuses a 3 in. drain into a 1½ in. one, and never says to make it smaller", () => {
    const said = why(trunk(kind, 1.5), side(kind, 3));
    expect(said).toMatch(REDUCES);
    expect(said).toMatch(/Make the pipe it joins 3" PVC from there down/);
    expect(said).not.toMatch(/make the branch smaller/);
  });

  it("takes that 3 in. drain once the pipe is 3 in. from the join down; the drain is one undo step", () => {
    const larger = ok(trunk(kind, 1.5), { type: "resize_stretch", idPrefix: "low", segmentIds: ["t-s1"], fromMm: 10 * FT, size: pvc(3) });
    const low = Object.values(larger.elements).find((e) => e.kind === "run_segment" && e.end.x > 20 * FT);
    const join = commandSchema.parse(side(kind, 3, low?.id));
    const request = { idempotencyKey: "j", baseRevision: larger.revision, actor: { id: "a", name: "A", kind: "human" as const }, command: join };
    const now = () => "2026-12-29T00:00:00.000Z";
    const joined = withUpgradePolicy(() => true, () => planCommit(larger, [], request, now));
    if (!joined.ok) throw new Error(joined.error.message);
    expect(validateModel(joined.model)).toEqual([]);
    const undone = withUpgradePolicy(() => true, () => planCommit(joined.model, [joined.changeset], { ...request, idempotencyKey: "u", baseRevision: joined.model.revision, command: { type: "undo", revision: joined.changeset.revision } }, now));
    if (!undone.ok) throw new Error(undone.error.message);
    expect(Object.keys(undone.model.elements).sort()).toEqual(Object.keys(larger.elements).sort());
  });

  it("refuses a 3 in. drop turning into a 1½ in. drain, at its foot or further down", () => {
    expect(why(stack(kind, 3, 6), onFrom(kind, 1.5, 6, true))).toMatch(REDUCES);
    expect(why(stack(kind, 3, 6), onFrom(kind, 1.5, 3))).toMatch(REDUCES);
  });

  it("uses flow at either end of a pitched pipe when a turn changes size", () => {
    const turn = (port: "start" | "end", size: number) => route(kind, "leg", size, [{ x: port === "start" ? 0 : 24 * FT, y: 8 * FT }], {
      from: { kind: "run_end", elementId: "t-s1", port }, turnAtStart: true, elevationMm: undefined,
      flow: port === "end" ? "with_points" : "against_points",
    });
    expect(why(trunk(kind, 3), turn("end", 1.5))).toMatch(REDUCES);
    expect(why(trunk(kind, 1.5), turn("start", 3))).toMatch(REDUCES);
    expect(why(trunk(kind, 1.5), turn("end", 3))).toMatch(/route straight out first/);
    expect(why(trunk(kind, 3), turn("start", 1.5))).toMatch(/route straight out first/);
  });

  it("refuses enlarging a branch past its trunk with the same advice", () => {
    const said = why(ok(trunk(kind, 1.5), side(kind, 1.5)), { type: "resize_stretch", idPrefix: "up", segmentIds: ["b-s1"], size: pvc(3) });
    expect(said).toMatch(REDUCES);
  });
});

it("keeps the old advice where flow doesn't set the size: vents and water", () => {
  for (const kind of ["vent", "domestic_cold_water"]) expect(why(trunk(kind, 1.5), side(kind, 3))).toMatch(/make the branch smaller$/);
});

it("still tells a smaller drain above a larger one to change size past a straight piece", () => {
  expect(why(stack("sanitary", 1.5, 6), onFrom("sanitary", 3, 6, true))).toMatch(/route straight out first to change size/);
});
