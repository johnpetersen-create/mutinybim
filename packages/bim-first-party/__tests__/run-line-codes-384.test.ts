/**
 * @jest-environment node
 *
 * #384: a condensate leg drawn on a sanitary system printed SAN, and the only code setting relabelled every sanitary
 * pipe. A run can carry a code of its own. Only what is printed changes.
 */
import { buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, executeCommand, ownLineCode, planCommit, RUN_LINE_CODE_FEATURE, RUN_LINE_CODE_KEY, resolvePipingField, runLineCode, sceneToSvg, validateModel, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- test-only check of the printed PDF
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { installFirstPartyAddOns } from "../src";
import { showcaseLineCodesRuns } from "../src/seed/showcase-line-codes";

beforeAll(() => installFirstPartyAddOns());

const LEG = "p152-labelled-s1", PLAIN = "p152-plain-s1", OWN = "p152-condensate-s1";
const run = (m: ModelState, command: unknown, reads: (f: string) => boolean = () => true) => withUpgradePolicy(reads, () => executeCommand(m, commandSchema.parse(command)));
function done(m: ModelState, command: unknown): ModelState {
  const r = run(m, command);
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}
const setCode = (ids: readonly string[], code: string | null) => ({ type: "set_element_values", elementIds: ids, values: { [RUN_LINE_CODE_KEY]: code } });

/** The Showcase's three drains before any label is set, on a plan and a sheet, with a second plan that hides codes. */
function drains(): ModelState {
  let m: ModelState = { modelId: "line-codes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const crop = { min: { x: 1_459_000, y: 1_478_000 }, max: { x: 1_472_000, y: 1_485_000 } };
  for (const c of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...showcaseLineCodesRuns().filter((c) => c.type !== "set_element_values"),
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop, props: { level: "Level 1", scale: 48 } },
    { type: "create_view", viewId: "quiet", name: "Quiet", viewType: "floor_plan", crop, props: { level: "Level 1", scale: 48, showLineCodes: false } },
    { type: "create_sheet", sheetId: "sh", number: "P-1", name: "Plan" },
    { type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "plan", center: { x: 300, y: 250 } },
    { type: "create_sheet", sheetId: "sh-quiet", number: "P-2", name: "Quiet" },
    { type: "place_viewport", viewportId: "vp-quiet", sheetId: "sh-quiet", viewId: "quiet", center: { x: 300, y: 250 } },
  ]) m = done(m, c);
  return m;
}
const sheet = (m: ModelState, id = "sh") => buildSheetSceneFor(m, id, { projectName: "T" });
/** The codes printed on a sheet, by code. */
const codes = (m: ModelState, id = "sh") => {
  const out: Record<string, number> = {};
  for (const p of sheet(m, id).primitives) if (p.kind === "text" && ["SAN", "CD"].includes(p.text)) out[p.text] = (out[p.text] ?? 0) + 1;
  return out;
};

it("prints CD on a condensate system by itself, and SAN on every run of a sanitary system", () => {
  const m = drains();
  const code = (id: string) => { const e = m.elements[id]; return e?.kind === "run_segment" ? runLineCode(m.elements, e) : null; };
  expect([code(OWN), code(LEG), code(PLAIN)]).toEqual(["CD", "SAN", "SAN"]);
  const n = codes(m);
  expect(n.CD).toBeGreaterThan(0);
  expect(n.SAN).toBe(2 * (n.CD ?? 0));
});

it("labels one run in the plan, its SVG and its PDF, and leaves the other sanitary run and the system alone", async () => {
  const before = drains();
  const after = done(before, setCode([LEG], "CD"));
  const n = codes(before).CD ?? 0;
  expect(codes(after)).toEqual({ CD: 2 * n, SAN: n });
  const count = (svg: string, t: string) => svg.split(`>${t}<`).length - 1;
  const [a, b] = [sceneToSvg(sheet(before)), sceneToSvg(sheet(after))];
  expect(count(b, "CD") - count(a, "CD")).toBe(n);
  expect(count(a, "SAN") - count(b, "SAN")).toBe(n);
  const meta = { title: "P-1", modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" } as const;
  const [pa, pb] = [await renderSheetPdf(sheet(before), meta), await renderSheetPdf(sheet(after), meta)];
  expect(Buffer.from(pa.bytes).equals(Buffer.from(pb.bytes))).toBe(false);

  const { values: _own, version: _v, ...leg } = after.elements[LEG] as never as Record<string, unknown>;
  const { values: _was, version: _w, ...was } = before.elements[LEG] as never as Record<string, unknown>;
  expect(leg).toEqual(was);
  for (const id of ["sys-p152-sanitary", PLAIN, OWN]) expect(after.elements[id]).toEqual(before.elements[id]);
  expect(validateModel(after)).toEqual(validateModel(before));
  expect(resolvePipingField(after.elements, LEG, "pipe.system")?.text).toBe("Synthetic sanitary (P-152)");
  expect(resolvePipingField(after.elements, LEG, "pipe.system_code")?.text).toBe("CD");
  expect(resolvePipingField(after.elements, PLAIN, "pipe.system_code")?.text).toBe("SAN");
});

it("keeps a view that hides codes unchanged", () => {
  const before = drains();
  expect(sceneToSvg(sheet(done(before, setCode([LEG], "CD")), "sh-quiet"))).toBe(sceneToSvg(sheet(before, "sh-quiet")));
});

it("goes back to the system's code with null and with one undo, and survives saving", () => {
  const before = drains();
  const plan = withUpgradePolicy(() => true, () => planCommit(before, [], { idempotencyKey: "k", baseRevision: before.revision, actor: { id: "a", name: "A", kind: "human" }, command: commandSchema.parse(setCode([LEG], "CD")) }, () => "2026-12-29T00:00:00.000Z"));
  if (!plan.ok) throw new Error(plan.error.message);
  const saved = JSON.parse(JSON.stringify(plan.model)) as ModelState;
  expect(sceneToSvg(sheet(saved))).toBe(sceneToSvg(sheet(plan.model)));
  expect(codes(saved)).not.toEqual(codes(before));
  expect(sceneToSvg(sheet(done(saved, setCode([LEG], null))))).toBe(sceneToSvg(sheet(before)));
  expect(done(saved, setCode([LEG], null)).elements[LEG]).not.toHaveProperty(["values", RUN_LINE_CODE_KEY]);
  const undone = withUpgradePolicy(() => true, () => planCommit(plan.model, [plan.changeset], { idempotencyKey: "u", baseRevision: plan.model.revision, actor: { id: "a", name: "A", kind: "human" }, command: { type: "undo", revision: plan.changeset.revision } }, () => "2026-12-29T00:00:00.000Z"));
  if (!undone.ok) throw new Error(undone.error.message);
  expect(sceneToSvg(sheet({ ...undone.model, revision: before.revision }))).toBe(sceneToSvg(sheet(before)));
});

it("a run's own code wins over the system's, and an empty one prints none", () => {
  const relabelled = done(done(drains(), setCode([LEG], "CD")), { type: "set_system_graphics", systemId: "sys-p152-sanitary", lineCode: "W" });
  const code = (m: ModelState, id: string) => { const e = m.elements[id]; return e?.kind === "run_segment" ? runLineCode(m.elements, e) : null; };
  expect([code(relabelled, LEG), code(relabelled, PLAIN)]).toEqual(["CD", "W"]);
  expect(code(done(relabelled, setCode([LEG], "")), LEG)).toBeUndefined();
});

it("keeps the code on both pieces when the run is split", () => {
  const m = done(drains(), setCode([LEG], "CD"));
  const leg = m.elements[LEG];
  if (leg?.kind !== "run_segment") throw new Error("no leg");
  const split = done(m, { type: "split_run", segmentId: LEG, idPrefix: "cut", atMm: 4000 });
  const pieces = Object.values(split.elements).filter((e) => e.kind === "run_segment" && e.systemId === leg.systemId && e.id !== PLAIN);
  expect(pieces.length).toBeGreaterThan(1);
  for (const p of pieces) expect(p.kind === "run_segment" && runLineCode(split.elements, p)).toBe("CD");
});

it("goes with the run when it is moved or resized: the code is on the pipe, not beside it", () => {
  const m = done(drains(), setCode([LEG], "CD"));
  const at = (x: ModelState) => sheet(x).primitives.flatMap((p) => (p.kind === "text" && p.text === "CD" ? [p.at] : []));
  const ids = Object.values(m.elements).flatMap((e) => ((e.kind === "run_segment" || e.kind === "run_fitting") && e.id.startsWith("p152-labelled") ? [e.id] : []));
  const moved = done(m, { type: "move_elements", ids, delta: { x: 0, y: 300 } });
  expect(at(moved)).toHaveLength(at(m).length);
  expect(at(moved)).not.toEqual(at(m));
  const resized = done(m, { type: "resize_run", segmentId: LEG, profile: { shape: "pipe", nominalMm: 76.2, material: "pvc" } });
  const leg = resized.elements[LEG];
  expect(leg?.kind === "run_segment" && [leg.size, runLineCode(resized.elements, leg)]).toMatchObject([{ nominalMm: 76.2 }, "CD"]);
});

it("tells three states apart: the system's code, one of its own, and none on purpose", () => {
  const m = drains();
  const own = (x: ModelState) => { const e = x.elements[LEG]; return e?.kind === "run_segment" ? ownLineCode(e) : null; };
  const none = done(m, setCode([LEG], ""));
  expect([own(m), own(done(m, setCode([LEG], "CD"))), own(none)]).toEqual([undefined, "CD", ""]);
  // A later change of the system's code reaches a run that follows it, and not one told to print none.
  const relabel = { type: "set_system_graphics", systemId: "sys-p152-sanitary", lineCode: "W" };
  const printed = (x: ModelState) => { const e = x.elements[LEG]; return e?.kind === "run_segment" ? runLineCode(x.elements, e) : null; };
  expect([printed(done(m, relabel)), printed(done(none, relabel))]).toEqual(["W", undefined]);
  expect(codes(none).SAN).toBe((codes(m).SAN ?? 0) / 2);
});

it.each([
  ["a long code", "CONDENSATE DRAIN", /too long/],
  ["spaces round it", " CD", /spaces/],
])("refuses %s", (_n, code, why) => {
  const r = run(drains(), setCode([LEG], code));
  expect(r.ok ? "" : r.error.message).toMatch(why);
});

it("refuses a system, and an older server that would print SAN; clearing always works", () => {
  const m = drains();
  const system = run(m, setCode(["sys-p152-sanitary"], "CD"));
  expect(system.ok).toBe(false);
  const old = (f: string) => f !== RUN_LINE_CODE_FEATURE;
  const refused = run(m, setCode([LEG], "CD"), old);
  expect(refused.ok ? "" : refused.error.message).toMatch(/older version/);
  expect(run(done(m, setCode([LEG], "CD")), setCode([LEG], null), old).ok).toBe(true);
});

it.each(["C\u2028D", "C\u2029D", "C\u0000D", "C\nD"])("rejects multiline and control codes on systems and pieces and ignores malformed saved values (%j)", (bad) => {
  const m = drains();
  const leg = m.elements[LEG];
  if (leg?.kind !== "run_segment") throw new Error("no leg");
  expect(run(m, setCode([LEG], bad)).ok).toBe(false);
  expect(commandSchema.safeParse({ type: "set_system_graphics", systemId: leg.systemId, lineCode: bad }).success).toBe(false);
  expect(runLineCode(m.elements, { systemId: leg.systemId, values: { [RUN_LINE_CODE_KEY]: bad } })).toBe("SAN");
});
