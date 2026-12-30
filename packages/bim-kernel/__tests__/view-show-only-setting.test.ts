/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Show only (`ViewProps.showOnlyDisciplines`) as it is stored: on a view or its template, and never where an older page or server would lose it. */
import { DEFAULT_SETTINGS, VIEW_SHOW_ONLY_FEATURE, enlargedPlanCommands, executeCommand, hidesUnidentified, resolveViewProps, showOnlyOf, withUpgradePolicy, type ModelState, type ViewElement } from "../src";

type Peers = (feature: string) => boolean;
const NEW: Peers = () => true, OLD: Peers = (feature) => feature !== VIEW_SHOW_ONLY_FEATURE;
const send = (m: ModelState, command: unknown, peers: Peers = NEW) => withUpgradePolicy(peers, () => executeCommand(m, command as Parameters<typeof executeCommand>[1]));
const run = (m: ModelState, command: unknown, peers?: Peers): ModelState => {
  const r = send(m, command, peers);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
const refusal = (m: ModelState, command: unknown, peers?: Peers): string => {
  const r = send(m, command, peers);
  return r.ok ? "" : r.error.message;
};
const set = (showOnlyDisciplines: readonly string[]) => ({ type: "set_view_properties", viewId: "v", props: { showOnlyDisciplines } });
const viewOf = (m: ModelState) => m.elements["v" as ViewElement["id"]] as ViewElement;
const own = (m: ModelState) => viewOf(m).props?.showOnlyDisciplines;

const empty: ModelState = { modelId: "show-only", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const base = run(empty, { type: "create_view", viewId: "v", name: "Section", viewType: "section", crop: { min: { x: 0, y: 0 }, max: { x: 9000, y: 3000 } }, props: { section: { start: { x: 0, y: 0 }, end: { x: 9000, y: 0 }, direction: 1, depthMm: 3000 } } });

it("is stored once per discipline, and an empty list clears it", () => {
  const plumbing = run(base, set(["plumbing", "mechanical", "plumbing"]));
  expect(own(plumbing)).toEqual(["plumbing", "mechanical"]);
  const cleared = run(plumbing, set([]));
  expect(viewOf(cleared).props ?? {}).not.toHaveProperty("showOnlyDisciplines");
});

it("refuses a discipline this model doesn't know, and names the closest", () => {
  expect(refusal(base, set(["plumbing", "structural"]))).toMatch(/structur/);
  expect(refusal(base, set(["guest:v"]))).not.toBe("");
});

it("is refused while the server or another page would lose it, and can still be left alone", () => {
  expect(refusal(base, set(["plumbing"]), OLD)).toMatch(/^Show only can't be saved on a view yet/);
  expect(refusal(base, { type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props: { showOnlyDisciplines: ["plumbing"] } }, OLD)).toMatch(/^Show only can't be saved/);
  const stored = run(base, set(["plumbing"]));
  const later = run(stored, { type: "set_view_properties", viewId: "v", props: { scale: 48 } }, OLD);
  expect(own(later)).toEqual(["plumbing"]);
  // Undo writes the record back whole.
  const undo = (from: ModelState, to: ModelState) => ({ type: "restore_document_elements", items: [{ elementId: "v", before: viewOf(to), expectedVersion: viewOf(from).version }] });
  const cleared = run(stored, set([]));
  expect(refusal(cleared, undo(cleared, stored), OLD)).toMatch(/^Show only can't be saved/);
  expect(refusal(later, undo(later, stored), OLD)).toBe("");
  expect(own(run(cleared, undo(cleared, stored)))).toEqual(["plumbing"]);
});

it("comes from the view's template where that holds the discipline group, everything included", () => {
  const props = (m: ModelState) => resolveViewProps(m.elements, viewOf(m)).props.showOnlyDisciplines;
  let m = run(run(base, set(["civil"])), { type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props: { showOnlyDisciplines: ["plumbing"] } });
  m = run(m, { type: "set_view_properties", viewId: "v", props: { viewTemplateId: "t" } });
  expect(props(m)).toEqual(["plumbing"]);
  m = run(m, { type: "update_view_template", viewTemplateId: "t", props: { showOnlyDisciplines: ["all"] } });
  expect(props(m)).toEqual(["all"]);
  // A template that says nothing leaves it to the view.
  m = run(m, { type: "update_view_template", viewTemplateId: "t", props: { showOnlyDisciplines: [] } });
  expect(props(m)).toEqual(["civil"]);
});

describe("whether objects of no known discipline show too", () => {
  const change = (props: object) => ({ type: "set_view_properties", viewId: "v", props });
  const pair = (m: ModelState) => { const { showOnlyDisciplines, showOnlyUnidentified } = resolveViewProps(m.elements, viewOf(m)).props; return [showOnlyDisciplines, showOnlyUnidentified]; };

  it("is kept while the list changes, and goes when that is cleared", () => {
    let m = run(base, change({ showOnlyDisciplines: ["plumbing"], showOnlyUnidentified: false }));
    m = run(m, set(["mechanical"]));
    expect(pair(m)).toEqual([["mechanical"], false]);
    expect(pair(run(m, change({ showOnlyUnidentified: true })))).toEqual([["mechanical"], true]);
    expect(pair(run(m, set([])))).toEqual([undefined, undefined]);
  });

  it("comes from the template that says it, each of the two for itself", () => {
    let m = run(run(base, change({ showOnlyDisciplines: ["plumbing"], showOnlyUnidentified: false })), { type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props: { showOnlyUnidentified: true } });
    m = run(m, change({ viewTemplateId: "t" }));
    expect(pair(m)).toEqual([["plumbing"], true]);
    m = run(m, { type: "update_view_template", viewTemplateId: "t", props: { showOnlyDisciplines: ["civil"], showOnlyUnidentified: false } });
    expect(pair(m)).toEqual([["civil"], false]);
  });

  it("is refused where an older page or server would lose it, by undo too", () => {
    const stored = run(base, set(["plumbing"])), off = run(stored, change({ showOnlyUnidentified: false }));
    expect(refusal(stored, change({ showOnlyUnidentified: false }), OLD)).toMatch(/^Show only can't be saved/);
    expect(refusal(base, { type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props: { showOnlyUnidentified: false } }, OLD)).toMatch(/^Show only can't be saved/);
    const on = run(off, change({ showOnlyUnidentified: true }));
    const undo = { type: "restore_document_elements", items: [{ elementId: "v", before: viewOf(off), expectedVersion: viewOf(on).version }] };
    expect(refusal(on, undo, OLD)).toMatch(/^Show only can't be saved/);
    expect(pair(run(on, undo))).toEqual([["plumbing"], false]);
  });
});

it("lets a stored discipline this model no longer knows be saved again, and no new one", () => {
  const view = viewOf(base), kept = { ...base, elements: { ...base.elements, v: { ...view, props: { ...view.props, showOnlyDisciplines: ["gone.trade"] } } } } as unknown as ModelState;
  expect(own(run(kept, set(["gone.trade", "plumbing"])))).toEqual(["gone.trade", "plumbing"]);
  expect(refusal(kept, set(["gone.other"]))).not.toBe("");
  expect(refusal(base, set(["gone.trade"]))).not.toBe("");
});

describe("an enlarged plan", () => {
  const plan = run(run(empty, { type: "create_level", levelId: "l", name: "Level 1", elevationMm: 0 }), { type: "create_view", viewId: "v", name: "Pipes", viewType: "floor_plan", props: { level: "Level 1", scale: 96 } });
  const enlarged = (m: ModelState) => {
    const commands = enlargedPlanCommands(m, { parentViewId: "v", viewId: "big", calloutId: "c", name: "Enlarged", box: { min: { x: 0, y: 0 }, max: { x: 3000, y: 3000 } } });
    if (typeof commands === "string") throw new Error(commands);
    const { showOnlyDisciplines, showOnlyUnidentified } = (commands.reduce<ModelState>((at, command) => run(at, command), m).elements["big" as ViewElement["id"]] as ViewElement).props ?? {};
    return { showOnlyDisciplines, showOnlyUnidentified };
  };
  const nothing = { showOnlyDisciplines: undefined, showOnlyUnidentified: undefined };

  it("shows only what the plan it is drawn on shows", () => {
    const pipes = run(plan, set(["plumbing"]));
    expect(enlarged(plan)).toEqual(nothing);
    expect(enlarged(pipes)).toEqual({ ...nothing, showOnlyDisciplines: ["plumbing"] });
    expect(enlarged(run(pipes, { type: "set_view_properties", viewId: "v", props: { showOnlyUnidentified: false } }))).toEqual({ showOnlyDisciplines: ["plumbing"], showOnlyUnidentified: false });
  });

  it("takes along what that plan's template says, as it has no template of its own", () => {
    const held = (props: object) => run(run(run(plan, set(["civil"])), { type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props }), { type: "set_view_properties", viewId: "v", props: { viewTemplateId: "t" } });
    expect(enlarged(held({ showOnlyDisciplines: ["plumbing"], showOnlyUnidentified: false }))).toEqual({ showOnlyDisciplines: ["plumbing"], showOnlyUnidentified: false });
    expect(enlarged(held({ showOnlyDisciplines: ["all"] }))).toEqual(nothing);
  });
});

it("counts as Everything, and as showing objects of no known discipline, when the record is damaged", () => {
  const damaged = (showOnlyDisciplines: unknown, showOnlyUnidentified?: unknown) => ({ showOnlyDisciplines, showOnlyUnidentified }) as ViewElement["props"];
  for (const bad of ["plumbing", 7, true, null, {}, { length: 1 }, [7], [null], ["plumbing", 7]]) expect([bad, showOnlyOf(damaged(bad)), hidesUnidentified(damaged(bad, false))]).toEqual([bad, null, false]);
  for (const bad of [null, 0, "", "false", {}]) expect([bad, hidesUnidentified(damaged(["plumbing"], bad))]).toEqual([bad, false]);
  // Nor does it keep the view from being put right.
  for (const bad of [7, null, "plumbing"]) {
    const m = { ...base, elements: { ...base.elements, v: { ...viewOf(base), props: { ...viewOf(base).props, showOnlyDisciplines: bad } } } } as unknown as ModelState;
    expect(own(run(m, set(["plumbing"])))).toEqual(["plumbing"]);
  }
});
