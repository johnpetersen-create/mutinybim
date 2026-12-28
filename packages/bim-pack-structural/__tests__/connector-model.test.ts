/**
 * @jest-environment node
 *
 * Wood connectors read against the model: the example houses of the gravity
 * load transfer and the lateral system. Demands come from their reactions; an
 * edit to the framing, loads, records or library shows on the next read.
 */
import { anchorageOf } from "../src/connectors/anchorage-side";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, structural, type ConnectorSetSpec, type ScriptContext } from "@permitzip/bim-script";
import gravityHouse from "../../bim-script/examples/residential-gravity-transfer";
import lateralHouse from "../../bim-script/examples/residential-lateral-system";
import { anchorRead, CONNECTOR_BODY, CONNECTOR_PLAN_GRAPHICS, CONNECTOR_PLAY_VALUES, CONNECTOR_SHEET_ID, connectorPoints, connectorSetOf, connectorSets, connectorSheetSpec, forceSum, gravityTransferOf, gravityTransferSets, lateralSystemOf, isLateralSystem, type ConnectorProduct } from "../src";

installFirstPartyAddOns();
const FEATURES = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values", "graph:determinations"];
const LB = 4.4482216152605;
const empty = (): ModelState => ({ modelId: "connectors", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function runOn(model: ModelState, script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:connectors" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 600));
  return apply(model, output.batches);
}
const run = (model: ModelState, body: (ctx: ScriptContext) => void) => runOn(model, defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body }));
const asce = (edition: string): Command => ({
  type: "record_determination", determinationId: "det-asce7", subject: { kind: "model" }, key: "code_of_record.structural.asce7", title: "ASCE 7", value: `ASCE 7-${edition.slice(2)}`,
  inputs: [{ key: "instrument", value: "ASCE 7" }, { key: "edition", value: edition }, { key: "source_reference", value: "test record" }], reasoning: "test", decidedBy: "t", decidedAt: "2026-12-25T00:00:00Z", edition, confidence: "high",
} as Command);
const drop = { type: "delete_elements", ids: ["det-asce7"], policy: "disconnect" } as Command;

const duration = { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" };
const H2: ConnectorProduct = { origin: "engineer", model: "TEST-HH", source: "test calculation C-1", use: ["joist_hanger"], basis: "asd", capacities: [{ direction: "down", lb: 2000, duration: 1 }], fasteners: [{ into: "header", type: "16d", count: 14 }, { into: "joist", type: "16d", count: 6 }], fits: { width: [3, 3.1], depth: [9.25, 11.25] }, drawn: [3, 3.1, 9] };
const SMALL: ConnectorProduct = { ...H2, model: "TEST-S", capacities: [{ direction: "down", lb: 50, duration: 1 }] };

let house: ModelState;
let framing = "";
let hdr = "";
beforeAll(async () => {
  const bare = apply(await runOn(empty(), gravityHouse), [asce("2022")]);
  const gt = gravityTransferSets(bare.elements)[0]!;
  const heads = gravityTransferOf(bare.elements, gt)!.nodes.flatMap((n) => (n.kind === "span" && n.role === "header" ? [n] : []));
  framing = heads[0]!.setId;
  hdr = heads[0]!.keys![0]!;
  house = await run(bare, (ctx) => { structural.connectors(ctx, spec(gt.id)); });
}, 90_000);
const spec = (gt: string, over: Partial<ConnectorSetSpec> = {}): ConnectorSetSpec => ({ scope: { gravityTransfer: gt, duration }, library: { H2, SMALL }, connections: [{ id: "C1", at: { framing, members: [hdr], end: "both" } }], ...over });
const gtId = (m: ModelState) => gravityTransferSets(m.elements)[0]!.id;
const setEl = (m: ModelState) => connectorSets(m.elements)[0]!;
const read = (m: ModelState) => connectorSetOf(m.elements, setEl(m))!;
const codes = (m: ModelState) => read(m).findings.map((f) => f.code);
/** The first row of the sheet's governing checks. */
const governing = (m: ModelState): string => {
  const sheet = connectorSheetSpec(m, { template: CONNECTOR_SHEET_ID, subjectId: setEl(m).id } as never);
  return "refused" in sheet ? sheet.refused : JSON.stringify(sheet.sections?.find((s) => s.title.startsWith("Governing"))?.rows[0]);
};

describe("gravity connections", () => {
  it("takes its demand from the transfer's reactions at that end", () => {
    const res = gravityTransferOf(house.elements, gravityTransferSets(house.elements)[0]!)!.result.spans.find((s) => s.id.includes(hdr))!;
    const c = read(house).connections[0]!;
    expect(c.points.map((p) => [p.hung, Math.round(p.widthIn! * 100) / 100, Math.round(p.depthIn! * 100) / 100])).toEqual([[true, 3, 9.25], [true, 3, 9.25]]);
    const dl = c.points[0]!.demands.find((d) => d.name === "D + L")!;
    expect(dl.lb).toBeCloseTo((res.reactionA.dead + res.reactionA.floor_live) / LB, 6);
    // The house ends at 12 psf dead and 40 psf live over the same area: D + L is 52/12 of D.
    expect(dl.lb).toBeCloseTo(((52 / 12) * res.reactionA.dead) / LB, 6);
    expect(forceSum(res.reactionA)).toBeGreaterThan(0);
  });
  it("chooses nothing by itself, says what is open, and lists what passes first", async () => {
    expect(read(house).connections[0]).toMatchObject({ status: "not_chosen", choice: "none", checks: [] });
    expect(codes(house)).toEqual(expect.arrayContaining(["not-chosen", "unconnected"]));
    await run(house, (ctx) => {
      const o = structural.connectorOptions(ctx, setEl(house).id, "C1");
      expect(o.map((x) => [x.productId, x.fits])).toEqual([["H2", true], ["SMALL", false]]);
      expect(() => structural.chooseConnector(ctx, setEl(house).id, { connection: "C1", product: "SMALL" })).toThrow(/does not pass/);
      ctx.report("options", o);
    });
  });
  it("records a choice, and a changed load, product or member makes it stale", async () => {
    const m = await run(house, (ctx) => structural.chooseConnector(ctx, setEl(house).id, { connection: "C1", product: "H2" }));
    expect(read(m).connections[0]).toMatchObject({ status: "ok", choice: "current" });
    const heavier = await run(m, (ctx) => { const t = gravityTransferOf(m.elements, gravityTransferSets(m.elements)[0]!)!; structural.gravityTransfer(ctx, { id: t.id, framing: t.settings.framing, floorLoads: { dead: { psf: 20, source: "test load" }, live: { psf: 100, source: "test load" } } }); });
    expect(read(heavier).connections[0]!.choice).toBe("stale");
    expect(codes(heavier)).toContain("choice-stale");
    const edited = await run(m, (ctx) => { const s = read(m).settings; structural.connectors(ctx, { ...s, id: setEl(m).id, library: { ...s.library, H2: { ...H2, capacities: [{ direction: "down", lb: 1900, duration: 1 }] } } }); });
    expect(read(edited).connections[0]!.choice).toBe("stale");
    // Undoing the edit makes it current again: nothing else is remembered.
    expect(read(m).connections[0]!.choice).toBe("current");
  });
  it("reads the same from a fresh copy as from one edited step by step", async () => {
    const m = await run(house, (ctx) => structural.chooseConnector(ctx, setEl(house).id, { connection: "C1", product: "H2" }));
    read(m);
    const moved = apply(m, [drop, asce("2016")]);
    const fresh: ModelState = JSON.parse(JSON.stringify(moved));
    expect(JSON.stringify(read(moved))).toBe(JSON.stringify(read(fresh)));
  });
  it("combines no loads without an ASCE 7 record, or without load durations", async () => {
    const none = apply(house, [drop]);
    expect(codes(none)).toContain("no-loading-standard");
    expect(read(none).connections[0]!.points.every((p) => !p.demands.length)).toBe(true);
    const undated = await run(house, (ctx) => { structural.connectors(ctx, { ...spec(gtId(house), { scope: { gravityTransfer: gtId(house) } }), id: setEl(house).id }); });
    expect(codes(undated)).toContain("no-duration");
  });
  it("a stated demand with no duration never reads as OK: not the status, the options, the choice or the sheet", async () => {
    // 1000 lb at 1.6 and 500 lb at 0.9, and 800 lb of uplift: OK against the first, over the second.
    const UP: ConnectorProduct = { ...H2, model: "TEST-UP", capacities: [...H2.capacities, { direction: "up", lb: 1000, duration: 1.6 }, { direction: "up", lb: 500, duration: 0.9 }], interaction: { rule: "linear", source: "test rule" } };
    const uplift = (d: object) => run(house, (ctx) => { structural.connectors(ctx, { ...spec(gtId(house), { library: { UP }, connections: [{ id: "C1", product: "UP", at: { framing, members: [hdr], end: "a" }, demands: [{ direction: "up", lb: 800, basis: "asd", source: "test uplift", ...d }] }] }), id: setEl(house).id }); });
    const result = (m: ModelState) => {
      let fits: boolean | undefined;
      let refused = false;
      return run(m, (ctx) => {
        fits = structural.connectorOptions(ctx, setEl(m).id, "C1")[0]?.fits;
        try { structural.chooseConnector(ctx, setEl(m).id, { connection: "C1", product: "UP" }); } catch { refused = true; }
        ctx.report("done", true);
      }).catch(() => undefined).then(() => ({ status: read(m).connections[0]!.status, up: read(m).connections[0]!.checks.find((k) => k.demand.direction === "up")!.status, fits, refused, sheet: governing(m) }));
    };
    const missing = await uplift({});
    const r = await result(missing);
    expect(r).toMatchObject({ status: "incomplete", up: "not_stated", fits: false, refused: true });
    // The sheet shows the load that is not checked, not the one that passes.
    expect(r.sheet).toMatch(/800 lb up/);
    expect(r.sheet).toMatch(/not stated.*NOT COMPLETE/);
    expect(read(missing).complete).toBe(false);
    expect(read(missing).findings.filter((f) => f.code === "demand-duration")).toHaveLength(1);
    expect(await result(await uplift({ duration: 1.6 }))).toMatchObject({ status: "ok", up: "ok", fits: true, refused: false });
    expect(await result(await uplift({ duration: 0.9 }))).toMatchObject({ status: "over", up: "over", fits: false, refused: true });
    // Restating the duration is a change to what it was chosen for.
    expect(read(missing).connections[0]!.signature).not.toBe(read(await uplift({ duration: 1.6 })).connections[0]!.signature);
  });
  it("says so when a member it names is gone", async () => {
    const m = await run(house, (ctx) => { structural.connectors(ctx, { ...spec(gtId(house), { connections: [{ id: "C1", product: "H2", at: { framing, members: ["not-a-member"], end: "a" } }] }), id: setEl(house).id }); });
    expect(codes(m)).toContain("connection-lost");
    expect(read(m).complete).toBe(false);
  });
  it("keeps two connections with the same fault as two findings", async () => {
    const m = await run(house, (ctx) => { structural.connectors(ctx, { ...spec(gtId(house), { connections: [{ id: "C1", product: "SMALL", at: { framing, members: [hdr], end: "a" } }, { id: "C2", product: "SMALL", at: { framing, members: [hdr], end: "b" } }] }), id: setEl(house).id }); });
    const over = read(m).findings.filter((f) => f.code === "over-capacity");
    expect(over).toHaveLength(2);
    expect(new Set(over.map((f) => f.message)).size).toBe(2);
  });
  it("gives every post a top and a base", () => {
    const pts = connectorPoints(house.elements, setEl(house));
    expect(pts.filter((p) => p.kind === "post_base")).toHaveLength(6);
    expect(pts.find((p) => p.id.endsWith("G1-post-2/base"))).toMatchObject({ to: { kind: "foundation" } });
  });
  it("draws a box and a mark, prints the schedule, and gives a guest only the boxes", async () => {
    const m = await run(house, (ctx) => structural.chooseConnector(ctx, setEl(house).id, { connection: "C1", product: "H2" }));
    const el = setEl(m);
    const ctx = { elements: m.elements } as never;
    expect(CONNECTOR_BODY.solids(el as never, ctx)).toHaveLength(2);
    const on = (levelId: string) => CONNECTOR_PLAN_GRAPHICS.planGraphics(el as never, { elements: m.elements, levelId, detail: "medium" } as never);
    const levels = Object.values(m.elements).filter((e) => e.kind === "level").map((e) => e.id);
    // On the plan of the floor it hangs under, and only there.
    expect(levels.map((l) => (on(l) ?? []).filter((g) => g.form === "rect").length).sort()).toEqual([0, 2]);
    const sheet = connectorSheetSpec(m, { template: CONNECTOR_SHEET_ID, subjectId: el.id } as never);
    expect(JSON.stringify(sheet)).toMatch(/TEST-HH/);
    const guest = CONNECTOR_PLAY_VALUES.forClass!.read(el as never, m.elements) as Record<string, string>;
    expect(JSON.stringify(guest)).not.toMatch(/TEST|calculation|C1|2000/);
    const copy = { ...el, values: guest } as never;
    expect(CONNECTOR_BODY.solids(copy, { elements: { [el.id]: copy } } as never)).toEqual(CONNECTOR_BODY.solids(el as never, ctx));
  });
});

describe("the wood member's side", () => {
  const nds = { ...asce("2018"), determinationId: "det-nds", key: "code_of_record.structural.nds", title: "NDS", value: "NDS 2018", inputs: [{ key: "instrument", value: "NDS" }, { key: "edition", value: "2018" }, { key: "source_reference", value: "test record" }] } as Command;
  const member = (over = {}) => ({
    values: { family: "sawn_lumber" as const, id: "t", species: "test", grade: "test", fb_psi: 900, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 405, e_psi: 1_300_000, emin_psi: 470_000, size_factors: { "2x10": { fb: 1.1 } }, source: { document: "test", edition: "t", table: "t" } },
    thickness_in: 1.5, depth_in: 9.25, plies: 2, shear: { held_by: "fasteners" as const, effective_depth_in: 8, from_end_in: 2 }, across_grain: "none" as const, ...over,
  });
  const chosen = async () => run(apply(house, [nds]), (ctx) => structural.chooseConnector(ctx, setEl(house).id, { connection: "C1", product: "H2" }));
  const check = (m: ModelState, over = {}) => run(m, (ctx) => { structural.connectionMember(ctx, setEl(m).id, { connection: "C1", direction: "down", member: member(over) }); });
  const c1 = (m: ModelState) => read(m).connections[0]!;
  const heavier = (m: ModelState) => run(m, (ctx) => { const t = gravityTransferOf(m.elements, gravityTransferSets(m.elements)[0]!)!; structural.gravityTransfer(ctx, { id: t.id, framing: t.settings.framing, floorLoads: { dead: { psf: 20, source: "test" }, live: { psf: 40, source: "test" } } }); });

  it("is never ok on the product alone", async () => {
    const m = await chosen();
    expect(c1(m)).toMatchObject({ status: "ok", overall: "incomplete", memberSides: [] });
    expect(codes(m)).toContain("member-side-unchecked");
  });
  it("sets the connection's own reaction against the wood, beside the product, and takes the worse", async () => {
    const m = await check(await chosen());
    const c = c1(m);
    const dl = Math.max(...c.points.flatMap((p) => p.demands.filter((d) => d.name === "D + L").map((d) => d.lb)));
    // 2/3 x 150 x 3 x 8 x (8/9.25)^2 = 1,795.2 lb at CD 1.0, against the product's 2,000.
    expect(c.memberSides[0]).toMatchObject({ status: "passes", state: "current", result: { governs: "member" } });
    expect(c.memberSides[0]!.result!.member!.utilisation).toBeCloseTo(dl / ((2 / 3) * 150 * 3 * 8 * (8 / 9.25) ** 2), 3);
    expect(c.memberSides[0]!.result!.fastener!.utilisation).toBeCloseTo(dl / 2000, 3);
    expect(c.overall).toBe("ok");
    expect(codes(m)).not.toContain("member-side-unchecked");
    expect(read(m).dependsOn).toContain("det-nds");
    const sheet = JSON.stringify(connectorSheetSpec(m, { template: CONNECTOR_SHEET_ID, subjectId: setEl(m).id } as never));
    expect(sheet).toMatch(/Both sides of each connection.*shear at the connection.*WITHIN/);
  });
  it("goes stale with the reaction, the product's value or the code, and comes back when the change is undone", async () => {
    const m = await check(await chosen());
    const more = await heavier(m);
    expect(c1(more)).toMatchObject({ overall: "incomplete", memberSides: [{ state: "stale" }] });
    expect(codes(more)).toContain("member-stale");
    expect(read(more).complete).toBe(false);
    const again = await check(more);
    expect(c1(again).memberSides[0]!.state).toBe("current");
    // Rewriting the set without naming the wood member keeps it.
    const less = await run(m, (ctx) => { const { library, connections, scope } = read(m).settings; structural.connectors(ctx, { library: { ...library, H2: { ...H2, capacities: [{ direction: "down", lb: 1900, duration: 1 }] } }, connections, scope, id: setEl(m).id }); });
    expect(c1(less).memberSides[0]!.state).toBe("stale");
    expect(c1(apply(m, [{ type: "delete_elements", ids: ["det-nds"], policy: "disconnect" } as Command])).memberSides[0]).toMatchObject({ status: "incomplete", state: "stale", result: null });
  });
  it("fails the connection where the wood is over though the product is not", async () => {
    const m = await check(await chosen(), { shear: { held_by: "concealed_hanger", effective_depth_in: 2, from_end_in: 0 } });
    expect(c1(m)).toMatchObject({ status: "ok", overall: "over", memberSides: [{ status: "fails" }] });
    expect(read(m).findings.find((f) => f.code === "member-over")).toMatchObject({ severity: "error" });
  });
  it("is incomplete for a size the framing doesn't have, or a load direction it isn't stated for", async () => {
    const m = await check(await chosen(), { plies: 1 });
    expect(c1(m)).toMatchObject({ overall: "incomplete", memberSides: [{ status: "incomplete", result: null }] });
    expect(codes(m)).toContain("member-incomplete");
    await run(await chosen(), (ctx) => {
      expect(() => structural.connectionMember(ctx, setEl(house).id, { connection: "C9", direction: "down", member: member() })).toThrow(/no connection C9/);
      expect(() => structural.connectionMember(ctx, setEl(house).id, { connection: "C1", direction: "down", member: { ...member(), demands: [] } as never })).toThrow(/leave out demands/);
      expect(structural.connectionMember(ctx, setEl(house).id, { connection: "C1", direction: "up", member: member() })).toMatchObject({ status: "incomplete", memberRatio: null });
    });
  });
  it("reports a damaged record, and gives a guest none of it", async () => {
    const m = await check(await chosen());
    const el = setEl(m);
    const broken = { ...m, elements: { ...m.elements, [el.id]: { ...el, values: { ...(el as { values: object }).values, "struct.connector_member_sides": "[{\"connection\":" } } } } as unknown as ModelState;
    expect(read(broken).findings.find((f) => f.code === "unreadable")).toMatchObject({ severity: "error" });
    expect(Object.keys(CONNECTOR_PLAY_VALUES.forClass!.read(el as never, m.elements) as object).some((k) => k.includes("member_sides"))).toBe(false);
  });
});

describe("hold-downs", () => {
  it("takes each chord's tension at the lateral system's own basis, and wants the anchorage's capacity too", async () => {
    let m = await runOn(empty(), lateralHouse);
    const sys = Object.values(m.elements).find((e) => isLateralSystem(e))!;
    const lat = lateralSystemOf(m.elements, sys)!;
    const chord = [...lat.chords].filter((c) => c.to.kind === "foundation").sort((a, b) => b.tension - a.tension)[0]!;
    const HD: ConnectorProduct = { origin: "engineer", model: "TEST-HD", source: "test calculation C-2", use: ["hold_down"], basis: "asd", capacities: [{ direction: "up", lb: 9000, duration: 1.6 }], fasteners: [{ into: "post", type: "SDS 1/4 x 2-1/2", count: 14 }] };
    const put = (p: ConnectorProduct, extra = {}) => run(m, (ctx) => { structural.connectors(ctx, { ...(connectorSets(m.elements)[0] ? { id: setEl(m).id } : {}), scope: { lateralSystem: sys.id, duration }, library: { HD: p }, connections: [{ id: "HD1", product: "HD", at: { lateral: sys.id, chords: [chord.from] }, ...extra }] }); });
    m = await put(HD);
    const c = read(m).connections[0]!;
    expect(Math.max(...c.checks.map((k) => k.demand.lb))).toBeCloseTo(chord.tension / LB, 6);
    expect(c.points[0]!.demands.every((d) => d.direction === "up" && d.basis === "asd" && d.duration === 1.6)).toBe(true);
    expect(codes(m)).toContain("anchorage-unverified");
    expect(c.status).toBe("incomplete");
    m = await put(HD, { anchorage: { basis: "asd", up: 9000, source: "test anchorage calculation" } });
    expect(read(m).connections[0]!.status).toBe("ok");
    // A braced panel's hold-down may lean on that anchorage: only at its own ends, and only while the connection holds.
    const lean = (from: ModelState, ...ends: { x: number; y: number }[]) => anchorRead(from.elements, { connectors: setEl(from).id, connection: "HD1" }, ends, []);
    const here = c.points[0]!.at;
    expect(lean(m, here)).toMatchObject({ lb: 9000, from: "model", text: expect.stringMatching(/test anchorage calculation/) });
    expect(lean(m, here, { x: here.x + 5000, y: here.y })).toMatchObject({ lb: null, text: expect.stringMatching(/isn't at each hold-down/) });
    expect(lean(await put(HD), here)).toMatchObject({ lb: null, text: expect.stringMatching(/is incomplete/) });
    expect(lean(await put(HD, { anchorage: { basis: "asd", up: 1, source: "test anchorage calculation" } }), here).lb).toBeNull();
    expect(lean(await put({ ...HD, capacities: [{ direction: "up", lb: 1, duration: 1.6 }] }, { anchorage: { basis: "asd", up: 9000, source: "test anchorage calculation" } }), here)).toMatchObject({ lb: null, text: expect.stringMatching(/is overloaded/) });
    expect(lean(await put(HD, { chosenFor: "old", anchorage: { basis: "asd", up: 9000, source: "test anchorage calculation" } }), here)).toMatchObject({ lb: null, text: expect.stringMatching(/chosen for other loads/) });
    m = await put({ ...HD, basis: "lrfd", capacities: [{ direction: "up", lb: 9000, timeEffect: 1 }] });
    expect(codes(m)).toContain("basis-mismatch");
    // The same house at strength level: wind and seismic combinations have a time effect factor of 1.0 (NDS Table N3).
    m = await run(m, (ctx) => { const { id, settings: s } = lateralSystemOf(m.elements, sys)!; structural.lateralSystem(ctx, { id, diaphragms: s.diaphragms, lines: s.lines, wallTypes: s.wallTypes, options: s.options, basis: { basis: "strength", source: "test: LRFD" } } as never); });
    m = await put({ ...HD, basis: "lrfd", capacities: [{ direction: "up", lb: 90_000, timeEffect: 1 }] }, { anchorage: { basis: "lrfd", up: 90_000, source: "test anchorage calculation" } });
    const lrfd = read(m).connections[0]!;
    expect(lrfd.points[0]!.demands.every((d) => d.basis === "lrfd" && d.duration === null && d.timeEffect === 1)).toBe(true);
    expect(lrfd.status).toBe("ok");
  }, 60_000);
});

describe("the anchors under a connection or a sill", () => {
  const aci = (edition: string) => ({ ...asce(edition), determinationId: "det-aci", key: "code_of_record.structural.aci318", title: "ACI 318", value: `ACI 318-${edition.slice(2)}`, inputs: [{ key: "instrument", value: "ACI 318" }, { key: "edition", value: edition }, { key: "source_reference", value: "test record" }] }) as Command;
  const spec = (sdc: "B" | "D" = "B") => ({
    concrete: { fc_psi: 3000, lambda: 1, cracked: true, thickness_in: 24, edges_in: { along: [24, 120], across: [24, 24] }, cover_in: 1.5, aggregate_in: 0.75, source: "test" },
    anchors: { type: "cast_in_headed", diameter_in: 1, embedment_in: 14, stress_area_in2: 0.606, bearing_area_in2: 1.5, fya_psi: 36_000, futa_psi: 58_000, ductile: true, torqued: false, in_shear: 1, source: "test" },
    seismic: { sdc, source: "test" }, concentric: true,
  }) as const;
  const LRFD: ConnectorProduct = { origin: "engineer", model: "TEST-HD", source: "test calculation C-2", use: ["hold_down"], basis: "lrfd", capacities: [{ direction: "up", lb: 90_000, timeEffect: 1 }], fasteners: [{ into: "post", type: "1/4 screw", count: 10 }] };
  let m: ModelState;
  let sys = "";
  let sill = "";
  const basis = (to: "asd" | "strength") => run(m, (ctx) => { const { id, settings: s } = lateralSystemOf(m.elements, m.elements[sys]!)!; structural.lateralSystem(ctx, { id, diaphragms: s.diaphragms, lines: s.lines, wallTypes: s.wallTypes, options: s.options, basis: { basis: to, source: "test" } }); });
  const anchor = (on: ModelState, over: object) => run(on, (ctx) => { structural.connectorAnchorage(ctx, setEl(on).id, { id: "A1", at: { connection: "HD" }, anchorage: spec(), ...over }); });
  const a1 = (on: ModelState) => read(on).anchorages[0]!;
  beforeAll(async () => {
    m = apply(await runOn(empty(), lateralHouse), [aci("2019")]);
    sys = Object.values(m.elements).find((e) => isLateralSystem(e))!.id;
    const lat = lateralSystemOf(m.elements, m.elements[sys]!)!;
    const chord = [...lat.chords].filter((c) => c.to.kind === "foundation").sort((a, b) => b.tension - a.tension)[0]!;
    sill = lat.segments.find((s) => s.counted && s.base.some((b) => b.on.kind === "foundation"))!.id;
    m = await run(m, (ctx) => { structural.connectors(ctx, { scope: { lateralSystem: sys, duration }, library: { HD: LRFD }, connections: [{ id: "HD", product: "HD", at: { lateral: sys, chords: [chord.from] } }] }); });
  }, 90_000);

  it("won't turn an ASD uplift into a strength one, and takes stated loads instead", async () => {
    m = await basis("asd");
    expect(a1(await anchor(m, {}))).toMatchObject({ status: "incomplete", result: null, open: [expect.stringMatching(/ASD.*None is converted/)] });
    expect(a1(await anchor(m, { demands: [{ name: "0.9D + W", kind: "wind", tension_lb: 9000, source: "test" }, { name: "0.9D + E", kind: "seismic", tension_lb: 9000, source: "test" }] }))).toMatchObject({ status: "passes", state: "current" });
    // A stated load can't leave out what the model has.
    expect(a1(await anchor(m, { demands: [{ name: "W", kind: "wind", along_lb: 900, source: "test" }] }))).toMatchObject({ status: "incomplete", result: null, open: [expect.stringMatching(/0 lb of uplift, less than/)] });
  });
  it("requires the same simultaneous strength demand and load kind on the stated anchorage", () => {
    const base = { name: "E", combination: "E", basis: "lrfd", duration: null, source: "test" } as const;
    const points = [{ id: "HD", to: { kind: "foundation" }, demands: [{ ...base, direction: "up", lb: 1000 }, { ...base, direction: "along", lb: 800 }] }] as const;
    const both = { name: "E", kind: "seismic", tension_lb: 1000, along_lb: 800, across_lb: 0, source: "test" } as const;
    const check = (demands: NonNullable<Parameters<typeof anchorageOf>[1]["demands"]>) => anchorageOf(m.elements, { id: "A", at: { connection: "HD" }, anchorage: spec(), kind: "seismic", demands }, points, null);
    expect(check([{ ...both, along_lb: 0 }, { ...both, tension_lb: 0 }])).toMatchObject({ status: "incomplete", result: null });
    expect(check([{ ...both, kind: "wind" }])).toMatchObject({ status: "incomplete", result: null });
    expect(check([{ ...both, tension_lb: 999.9 }])).toMatchObject({ status: "incomplete", result: null });
    expect(check([both]).input?.demands).toEqual([both]);
    expect(check([both]).status).toBe("passes");
  });
  it("reads the chord's own strength-level uplift, stands for the anchorage, and goes stale with it", async () => {
    m = await basis("strength");
    expect(codes(m)).toContain("anchorage-unverified");
    // The example has seismic cases too: in SDC D their anchors are 17.10's, so it is incomplete.
    const d = await anchor(m, { anchorage: spec("D") });
    expect(a1(d)).toMatchObject({ status: "incomplete", open: [expect.stringMatching(/17\.10/)] });
    expect(codes(d)).toEqual(expect.arrayContaining(["anchorage-incomplete", "anchorage-unverified"]));
    const ok = await anchor(m, {});
    const most = Math.max(...read(ok).connections[0]!.points[0]!.demands.map((x) => x.lb));
    // 0.75 x 0.606 x 58,000 = 26,361 lb of steel.
    expect(a1(ok).result!.checks.find((c) => c.key === "steel_tension")!.utilisation).toBeCloseTo(most / 26_361, 4);
    expect(a1(ok)).toMatchObject({ status: "passes", state: "current" });
    expect(codes(ok)).not.toContain("anchorage-unverified");
    expect(read(ok).connections[0]!.status).toBe("ok");
    expect(read(ok).dependsOn).toContain("det-aci");
    expect(JSON.stringify(connectorSheetSpec(ok, { template: CONNECTOR_SHEET_ID, subjectId: setEl(ok).id } as never))).toMatch(/Anchors in concrete.*WITHIN/);
    const more = await run(ok, (ctx) => { const { id, settings: s } = lateralSystemOf(ok.elements, ok.elements[sys]!)!; structural.lateralSystem(ctx, { id, diaphragms: s.diaphragms, lines: s.lines, wallTypes: s.wallTypes, options: { ...s.options, deadFactor: { factor: 0.1, source: "test" } }, basis: s.basis! }); });
    expect(a1(more).state).toBe("stale");
    expect(codes(more)).toEqual(expect.arrayContaining(["anchorage-stale", "anchorage-unverified"]));
    // No edition stands in for the project's.
    expect(a1(apply(ok, [{ type: "delete_elements", ids: ["det-aci"], policy: "disconnect" } as Command, aci("2025")]))).toMatchObject({ status: "incomplete", state: "stale", result: null });
  });
  it("reads a sill's shear from its wall, and gives a guest nothing", async () => {
    const s = await anchor(m, { id: "S1", at: { sill: [sill] } });
    const lat = lateralSystemOf(s.elements, s.elements[sys]!)!;
    const v = Math.max(...lat.demands.filter((d) => d.segmentId === sill).map((d) => d.shear)) / LB;
    const read1 = read(s).anchorages.find((a) => a.id === "S1")!;
    // 0.65 x 0.6 x 0.606 x 58,000 = 13,708 lb.
    expect(read1.result!.checks.find((c) => c.key === "steel_shear")!.utilisation).toBeCloseTo(v / 13_707.7, 3);
    expect(Object.keys(CONNECTOR_PLAY_VALUES.forClass!.read(setEl(s) as never, s.elements) as object).some((k) => k.includes("anchorages"))).toBe(false);
    const lost = await anchor(m, { id: "S2", at: { sill: ["not-a-segment"] } });
    expect(read(lost).anchorages.find((a) => a.id === "S2")).toMatchObject({ status: "incomplete", open: [expect.stringMatching(/not a shear wall segment/), expect.anything()] });
  });
});
