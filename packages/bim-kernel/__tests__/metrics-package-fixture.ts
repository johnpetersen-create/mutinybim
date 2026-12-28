import { commandSchema, planCommit, withUpgradePolicy, type Actor, type Changeset, type MetricSet, type MetricValue, type ModelState } from "../src";
import { floor } from "./g7-fixtures";

const ENGINEER: Actor = { id: "user-a", name: "A. Example", kind: "human" };
export const ANALYSIS = "test.annual_energy";

let key = 0;
/** The changeset that made each model, so an undo names the one edit it undoes. */
export const madeBy = new WeakMap<ModelState, Changeset>();
export function commit(m: ModelState, command: unknown, history: readonly Changeset[] = []): ModelState {
  key += 1;
  const d = withUpgradePolicy(() => true, () => planCommit(m, history, { idempotencyKey: `metrics-${key}`, baseRevision: m.revision, actor: ENGINEER, command: commandSchema.parse(command) }, () => "2026-12-27T10:00:00.000Z"));
  if (!d.ok) throw new Error(d.error.message);
  madeBy.set(d.model, d.changeset);
  return d.model;
}

export const SUBJECT = "S101";
export const saveEnergy = (values: readonly unknown[]) => ({
  type: "save_analysis_result", subjectId: SUBJECT, analysis: ANALYSIS, source: "simulation", engine: "TestSim", engineVersion: "1.0", ranAt: "2026-12-01T09:00:00.000Z",
  watchedIds: [SUBJECT], values,
});

export function base(): ModelState {
  let m = floor("metrics-2298");
  m = commit(m, {
    type: "add_question",
    questions: [
      { questionId: "q-1", number: "Q-1", text: "Is office 101 an office?", askOf: "Architect", anchor: { elementIds: ["S101"] } },
      { questionId: "q-2", number: "Q-2", text: "Is the corridor 2 m wide?", askOf: "Architect", anchor: { elementIds: ["S100"] } },
    ],
  });
  return commit(m, saveEnergy([
    { key: "building", mode: "annual", quantity: "site_eui", value: 142.5, unit: "kWh/m2" },
    { key: "building", mode: "annual", quantity: "source_eui", value: null, unit: "kWh/m2", reason: "No source factors were given" },
    { key: "north", mode: "annual", quantity: "zone_load", value: 10, unit: "kW" },
    { key: "south", mode: "annual", quantity: "zone_load", value: 12, unit: "kW" },
  ]));
}

export const SET: MetricSet = {
  id: "ipd-test",
  label: "IPD test metrics",
  metrics: [
    { id: "space_area", read: "quantity.total", label: "Space floor area", kinds: ["space"], measure: "qto.area" },
    { id: "walls", read: "elements.count", kinds: ["wall"] },
    { id: "open_questions", read: "questions.count", statuses: ["open"] },
    { id: "questions", read: "questions.count" },
    { id: "eui", read: "analysis.value", subject: SUBJECT, analysis: ANALYSIS, quantity: "site_eui" },
  ],
};

export const byId = (values: readonly MetricValue[], id: string) => {
  const v = values.find((x) => x.id === id);
  if (!v) throw new Error(`no value ${id}`);
  return v;
};

export function watchPrivateQuestion(m: ModelState): ModelState {
  const notes = [{ partyId: "owner", text: "private test note" }];
  const elements = { ...m.elements, "q-1": { ...m.elements["q-1"]!, privateNotes: notes } } as ModelState["elements"];
  return commit({ ...m, elements }, {
    ...saveEnergy([{ key: "building", mode: "annual", quantity: "site_eui", value: 140, unit: "kWh/m2" }]),
    watchedIds: [SUBJECT, "q-1"],
  });
}
