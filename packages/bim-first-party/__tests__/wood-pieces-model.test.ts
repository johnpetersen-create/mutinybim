/**
 * @jest-environment node
 *
 * A piece list on the example's hip roof: every member is on one mark, the
 * lumber order buys the stick each piece is cut from, an issue shows later
 * changes, and an issued mark is never given to another piece.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, elementsOfKind, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, GRAPH_DETERMINATIONS_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, playCopy, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  drawnPieces, issueOf, lumberOrderOf, lumberOrders, roofFramingOf, isRoofFraming, WOOD_FABRICATION_PLAN_GRAPHICS, WOOD_FABRICATION_RULE_ID, woodFabricationIssueValues, woodFabricationOf, woodFabrications, woodFabricationValues, woodHouseStatus, woodOrderOf, woodSchedulesOf,
} from "@permitzip/bim-pack-structural";
import { defineScript, runScript, sliceModel, structural, type ScriptContext } from "@permitzip/bim-script";
import example from "../../bim-script/examples/wood-pieces";

installFirstPartyAddOns();
const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>) {
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:wood-pieces" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  const next = withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model));
  return { model: next, report: Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value])) };
}
const run = async (model: ModelState, body: (ctx: ScriptContext) => void) => (await runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }))).model;
const empty: ModelState = { modelId: "wood-pieces", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const withValues = (m: ModelState, id: string, r: { readonly values: Record<string, string | null> } | { readonly refused: string }): ModelState => {
  if ("refused" in r) throw new Error(r.refused);
  const values = Object.fromEntries(Object.entries({ ...(m.elements[id] as { values?: object }).values, ...r.values }).filter(([, v]) => v !== null));
  return { ...m, revision: (m.revision + 1) as Revision, elements: { ...m.elements, [id]: { ...m.elements[id]!, values } as BimElement } };
};

let house: ModelState;
let report: Readonly<Record<string, unknown>>;
let id = "";
let roof = "";
beforeAll(async () => {
  const r = await runOn(empty, example);
  house = r.model; report = r.report;
  id = woodFabrications(house.elements)[0]!.id;
  roof = elementsOfKind(house.elements, "component").find(isRoofFraming)!.id;
}, 90_000);
const list = (m: ModelState) => woodFabricationOf(m.elements, m.elements[id]!)!;
const rules = (m: ModelState) => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === WOOD_FABRICATION_RULE_ID); };
const issueNow = (m: ModelState, revision = "B") => withValues(m, id, woodFabricationIssueValues(issueOf(list(m), { revision, date: "2026-12-26" })));

describe("the pieces", () => {
  it("puts every member on one mark, once", () => {
    const r = list(house);
    const where = r.pieces.flatMap((p) => p.where.map((w) => `${w.set}|${w.key}`));
    expect(new Set(where).size).toBe(where.length);
    const members = roofFramingOf(house.elements, house.elements[roof]!)!.members;
    expect(where.filter((w) => w.startsWith(`${roof}|`))).toHaveLength(members.length);
    expect(new Set(r.pieces.map((p) => p.mark)).size).toBe(r.pieces.length);
  });
  it("pairs a hip roof's jacks: as many with the long side left as right", () => {
    const jacks = list(house).pieces.filter((p) => p.role === "jack_rafter");
    expect(jacks.length % 2).toBe(0);
    for (const j of jacks) expect(j.count % 2).toBe(0);
  });
  it("draws what a square cut doesn't finish, or the roles asked for", () => {
    expect(new Set(drawnPieces(list(house)).map((p) => p.role))).toEqual(new Set(["rafter", "jack_rafter", "hip_rafter"]));
    const sets = list(house).settings!.framing;
    const all = withValues(house, id, woodFabricationValues({ framing: sets }));
    expect(drawnPieces(list(all)).every((p) => p.cuts.ends.some((e) => e.kind !== "square"))).toBe(true);
    const g = WOOD_FABRICATION_PLAN_GRAPHICS.planGraphics(all.elements[id]! as never, { elements: all.elements, scale: 24, detail: "medium", unitSystem: "imperial" } as never);
    const text = JSON.stringify(g);
    for (const p of drawnPieces(list(all))) expect(text).toContain(`${p.mark}: ${p.count} of ${p.size}`);
  });
});

describe("the lumber order", () => {
  it("buys the stick a sloped piece is cut from, not the member's own length", () => {
    const pieces = new Map(list(house).pieces.flatMap((p) => p.where.map((w) => [`${w.set}|${w.key}`, p] as const)));
    const order = lumberOrderOf(house.elements, lumberOrders(house.elements)[0]!)!;
    const rafters = order.groups.flatMap((g) => g.pieces).filter((p) => p.role === "rafter" || p.role === "jack_rafter");
    expect(rafters.length).toBeGreaterThan(20);
    for (const p of rafters) expect(Math.abs(p.lengthMm - pieces.get(`${p.set}|${p.member}`)!.cuts.stickMm)).toBeLessThan(2);
    // The quick cut list agrees.
    const quick = woodOrderOf(house.elements, [roof]).pieces.filter((p) => p.use === "rafter");
    for (const p of quick) expect(p.lengthMm).toBeCloseTo(pieces.get(`${p.source}|${p.key}`)!.cuts.stickMm, -1);
  });
});

describe("an issue", () => {
  it("in the example, is current when made and shows the change after", () => {
    expect(report["5. Issued"]).toEqual({ stale: false });
    expect(report["6. After the rafters went to 24 in."]).toMatchObject({ stale: true, new: expect.arrayContaining([expect.stringMatching(/^J\d+$/)]), gone: expect.arrayContaining([expect.stringMatching(/^J\d+$/)]) });
  });
  it("never gives an issued mark to another piece", () => {
    const r = list(house);
    const issued = new Map(r.issued!.marks.map(([mark, digest]) => [mark, digest]));
    for (const p of r.pieces) if (issued.has(p.mark)) expect(p.digest).toBe(issued.get(p.mark));
    for (const p of r.pieces.filter((x) => x.revision === "new")) expect(issued.has(p.mark)).toBe(false);
  });
  it("keeps J2 retired through an issue, model reload and a new jack length", () => {
    const current = list(house);
    const jacks = current.pieces.filter((p) => p.role === "jack_rafter");
    expect(jacks.length).toBeGreaterThan(1);
    const first = { ...jacks[0]!, mark: "J1" };
    const second = { ...jacks[1]!, mark: "J2", digest: "retired" };
    // Revision A uses the original persisted form, before lastNumbers existed.
    const a = withValues(house, id, woodFabricationIssueValues({
      revision: "A", date: "2026-12-25", marks: [[first.mark, first.digest, first.count], [second.mark, second.digest, second.count]],
    }));
    const b = issueOf({ ...list(a), pieces: [first] }, { revision: "B", date: "2026-12-26" });
    const saved = withValues(a, id, woodFabricationIssueValues(b));
    const loaded = JSON.parse(JSON.stringify(saved)) as ModelState;
    const next = list(loaded);
    expect(next.issued?.marks.map(([mark]) => mark)).toEqual(["J1"]);
    expect(next.pieces.find((p) => p.digest === first.digest)?.mark).toBe("J1");
    expect(next.pieces.find((p) => p.digest === jacks[1]!.digest)?.mark).toBe("J3");
    expect(next.pieces.some((p) => p.mark === "J2")).toBe(false);
    const c = issueNow(loaded, "C");
    expect(list(c).issued?.lastNumbers?.J).toBeGreaterThanOrEqual(3);
    expect(list(c).stale).toBe(false);
  });
  it("is reported by the check until it is issued again", () => {
    expect(rules(house).some((f) => /changed since revision A/.test(f.message))).toBe(true);
    const again = issueNow(house);
    expect(list(again).stale).toBe(false);
    expect(rules(again)).toEqual([]);
    expect(woodHouseStatus(again.elements, list(again).settings!.framing).rows.find((r) => r.stage === "fabrication")?.state).toBe("pass");
    expect(woodHouseStatus(house.elements, list(house).settings!.framing).rows.find((r) => r.stage === "fabrication")?.state).toBe("stale");
  });
  it("is refused while a set is lost", async () => {
    const { [roof]: _gone, ...rest } = house.elements;
    const lost = { ...house, elements: rest };
    expect(list(lost).complete).toBe(false);
    await expect(run(lost, (ctx) => structural.issueWoodPieces(ctx, id, { revision: "C", date: "2026-12-26" }))).rejects.toThrow(/can't be issued yet/);
  });
  it("reads a damaged issue as damaged, not as never issued", () => {
    const bad = { ...house, elements: { ...house.elements, [id]: { ...house.elements[id]!, values: { ...(house.elements[id] as { values: object }).values, "struct.wood_fabrication_issued": "{" } } as BimElement } };
    expect(list(bad).findings.some((f) => f.code === "unreadable")).toBe(true);
  });
});

describe("the register", () => {
  it("has a row for each mark and names what the model has nothing for", () => {
    const s = woodSchedulesOf(house.elements, house.elements[id]!)!;
    expect(s.rows.filter((r) => r.kind === "member")).toHaveLength(list(house).pieces.length);
    expect(s.none).toEqual(expect.arrayContaining(["connection", "anchor", "shear_wall", "truss"]));
  });
});

it("gives a guest none of it", () => {
  const guest = playCopy(house).model.elements;
  expect(JSON.stringify(guest[id] ?? null)).not.toMatch(/wood_fabrication_issued|SAMPLE/);
});
