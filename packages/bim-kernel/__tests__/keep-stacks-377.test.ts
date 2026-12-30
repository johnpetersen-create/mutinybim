/**
 * @jest-environment node
 *
 * Deleting a collector took every stack joined to it, or refused (#377). With sub-branches left out, the collector
 * and the fittings on it go and the stacks stay, open where they were cut; the preview is read from the same command.
 */
import { collectRunElements, DEFAULT_SETTINGS, executeCommand, openEndsOf, previewRunDelete, validateModel, withUpgradePolicy, type Command, type ElementId, type ModelState, type RunSegment } from "../src";
import { K15Model } from "./k15-fixtures";

const FT = 304.8;
const COND = { id: "sys-cond", kind: "condensate" as const, name: "Condensate" };
const pvc = (nominalIn: number) => ({ shape: "pipe" as const, nominalMm: nominalIn * 25.4, material: "pvc" as const });
function commit(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command, { actorId: "keep-377" }));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}
const runs = (m: ModelState) => Object.values(m.elements).filter((e) => e.kind === "run_segment" || e.kind === "run_fitting");
const STACKS = ["st1", "st2", "st3"] as const;

/** A 4 in. collector with three 2 in. stacks dropping into it; the second also takes a branch of its own. */
function building(): ModelState {
  let m = commit({ modelId: "keep-377", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  const pipe = { levelId: "lvl-1", domain: "pipe" as const, system: COND };
  m = commit(m, { type: "route_run", ...pipe, idPrefix: "col", size: pvc(4), elevationMm: 5 * FT, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }], slopeInPerFt: 0.125 });
  STACKS.forEach((id, i) => {
    const at = { x: (i + 1) * 10 * FT, y: 10 * FT };
    m = commit(m, { type: "route_run", ...pipe, idPrefix: id, size: pvc(2), elevationMm: 20 * FT, points: [{ ...at, elevationMm: 20 * FT }, { ...at, elevationMm: 8 * FT }] });
    m = commit(m, { type: "connect_into", from: [{ elementId: `${id}-s1`, port: "end" }], into: "col-s1", idPrefix: `${id}-in` });
  });
  return commit(m, { type: "route_run", ...pipe, idPrefix: "nested", size: pvc(1), elevationMm: 15 * FT, points: [{ x: 20 * FT, y: 18 * FT }, { x: 20 * FT, y: 10 * FT }], to: { kind: "run_branch", segmentId: "st2-s1" }, slopeInPerFt: 0.25 });
}
const collector = (m: ModelState, includeSubBranches: boolean): Extract<Command, { type: "delete_elements" }> => ({
  type: "delete_elements", policy: "disconnect", ids: [...collectRunElements(m.elements, { prefix: "col", includeSubBranches }).elementIds],
});

describe("deleting a collector and keeping its stacks (#377)", () => {
  const m = building();
  const command = collector(m, false);
  const preview = previewRunDelete(m, command, ["col-s1"]);
  const next = commit(m, command);

  it("takes the collector and its takeoffs only, and leaves every stack and nested branch as it was", () => {
    const takeoffs = (m.elements["col-s1"] as RunSegment).branches;
    expect(takeoffs).toHaveLength(3);
    expect(new Set(command.ids)).toEqual(new Set(["col-s1", ...takeoffs]));
    expect(runs(next)).toHaveLength(runs(m).length - 4);
    const cut = new Set<string>(preview.opens.map((o) => o.elementId));
    for (const el of runs(next)) if (!cut.has(el.id)) expect(el).toBe(m.elements[el.id]);
    expect((next.elements["st2-s1"] as RunSegment).branches).toEqual((m.elements["st2-s1"] as RunSegment).branches);
    expect(validateModel(next)).toEqual([]);
  });

  it("previews what goes, what stays and what opens, exactly as the delete then does it", () => {
    expect(preview).toMatchObject({ refused: null, selected: [{ id: "col-s1" }], tags: [], capIds: [] });
    expect(preview.alsoRemoved).toHaveLength(3);
    expect(preview.kept).toHaveLength(3);
    expect(preview.kept.flatMap((k) => k.runIds).sort()).toEqual(runs(next).map((e) => e.id).sort());
    expect(preview.kept.some((k) => k.runIds.includes("st2-s1" as ElementId) && k.runIds.includes("nested-s1" as ElementId))).toBe(true);
    expect(preview.opens).toHaveLength(3);
    for (const o of preview.opens) expect(openEndsOf(next.elements, { ids: [o.elementId] }).map((e) => e.port)).toContain(o.port);
  });

  it("still takes everything by default, and says so in the preview", () => {
    const all = collector(m, true);
    const before = previewRunDelete(m, all, ["col-s1"]);
    expect(before.alsoRemoved).toHaveLength(runs(m).length - 1);
    expect(before.kept).toEqual([]);
    expect(runs(commit(m, all))).toEqual([]);
  });

  it("saves, reloads and undoes as one change", () => {
    const model = new K15Model();
    model.head = m;
    const saved = model.ok(command);
    const reloaded = { ...model.head, elements: JSON.parse(JSON.stringify(model.head.elements)) as ModelState["elements"] };
    expect(validateModel(reloaded)).toEqual([]);
    expect(Object.keys(model.head.elements).sort()).toEqual(Object.keys(next.elements).sort());
    model.ok({ type: "undo", revision: saved.revision });
    const plain = (x: ModelState) => Object.fromEntries(Object.entries(x.elements).map(([id, { version: _v, ...el }]) => [id, el]));
    expect(plain(model.head)).toEqual(plain(m));
    expect(validateModel(model.head)).toEqual([]);
  });

  it("takes a new collector at the open ends", () => {
    let again = commit(next, { type: "route_run", levelId: "lvl-1", domain: "pipe", system: COND, idPrefix: "new", size: pvc(4), elevationMm: 4 * FT, points: [{ x: 0, y: -2 * FT }, { x: 40 * FT, y: -2 * FT }], slopeInPerFt: 0.125 });
    for (const [i, o] of preview.opens.entries()) again = commit(again, { type: "connect_into", from: [{ elementId: o.elementId, port: o.port }], into: "new-s1", idPrefix: `again-${i}` });
    expect((again.elements["new-s1"] as RunSegment).branches).toHaveLength(3);
    expect(validateModel(again)).toEqual([]);
  });

  it("refuses a partial delete that would leave something on the collector, and changes nothing", () => {
    const one: Command = { type: "delete_elements", policy: "disconnect", ids: ["col-s1"] };
    const refused = previewRunDelete(m, one, ["col-s1"]);
    expect(refused.refused).toContain("3 items that depend on it");
    expect(refused).toMatchObject({ alsoRemoved: [], kept: [], opens: [] });
    const noOpen = previewRunDelete(m, { ...command, openEnds: "refuse" }, ["col-s1"]);
    expect(noOpen.refused).toContain("3 open ends");
  });

  it("lists the tags that go with the collector", () => {
    let tagged = commit(m, { type: "create_view", viewId: "v1", name: "Plan", viewType: "floor_plan", crop: { min: { x: -FT, y: -20 * FT }, max: { x: 50 * FT, y: 30 * FT } }, props: { level: "Level 1", scale: 48 } } as Command);
    for (const id of ["col-s1", "st1-s1"]) tagged = commit(tagged, { type: "add_drawing_item", itemId: `tag-${id}`, ownerId: "v1", shape: "tag", points: [{ x: 5 * FT, y: FT }], tag: { elementId: id, template: "pipe_size", leader: false } });
    expect(previewRunDelete(tagged, command, ["col-s1"]).tags).toEqual([{ id: "tag-col-s1", ownerId: "v1", targetId: "col-s1" }]);
  });
});
