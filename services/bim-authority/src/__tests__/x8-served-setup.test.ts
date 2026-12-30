/**
 * @jest-environment node
 *
 * Round 8 lane X, model server: a served model's set follows its own add-on
 * switches and pinned firm disciplines, on the commit path (the registered
 * binder) and for reads by id after the server rebinds from the head. Fails
 * on round 7: the server shipped no add-ons and bound only `settings.packs`.
 */
import { DEFAULT_SETTINGS, DISCIPLINE_POINT, addonSetupId, commandSchema, installModelSetupHost, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet, definePack, unbindModelPacks, withModelPacks } from "@permitzip/bim-kernel/packs";
import { installedPacks, bindServedModelState, ensureFirstPartyAddOns } from "../packs";
import { touchesModelSetup } from "@permitzip/bim-sync";

const TEST_PREVIEW_PACK = definePack({ id: "zz", name: "Preview test", version: "0.1.0", kernel: "^1.0.0" }, []);

const actor = { id: "avery", name: "Avery", kind: "human" as const };
let seq = 0;

function commit(head: ModelState, command: unknown, peers: (f: string) => boolean = () => true) {
  seq += 1;
  const d = withUpgradePolicy(peers, () => planCommit(head, [], { idempotencyKey: `x8-served-${seq}`, baseRevision: head.revision, actor, command: commandSchema.parse(command) }, () => "2026-10-31T00:00:00.000Z"));
  if (!d.ok) throw new Error(d.error.message);
  return d;
}

function model(modelId: string): ModelState {
  const empty: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return commit(empty, { type: "create_level", levelId: "lvl-1", name: "L1", elevationMm: 0 }).model;
}

beforeAll(() => {
  ensureFirstPartyAddOns();
  installModelSetupHost(() => [TEST_PREVIEW_PACK]);
});
afterAll(() => {
  installModelSetupHost(installedPacks);
});
afterEach(() => {
  unbindModelPacks("x8-served");
  unbindModelPacks("x8-served-other");
});

it("x8-preview-switch (server): a committed switch rebinds the served model; a model without one stays without", () => {
  const head = model("x8-served");
  bindServedModelState(head, [TEST_PREVIEW_PACK]);
  expect(withModelPacks("x8-served", () => activePackSet().has("zz"))).toBe(false);
  const on = commit(head, { type: "set_model_addon", packId: "zz", version: "0.1.0", on: true });
  expect(touchesModelSetup(on.changeset)).toBe(true);
  expect(touchesModelSetup({ ...on.changeset, elements: [], removedIds: on.changeset.elements.map((e) => e.id) })).toBe(true);
  expect(touchesModelSetup({ ...on.changeset, elements: [], settings: DEFAULT_SETTINGS })).toBe(true);
  expect(touchesModelSetup({ ...on.changeset, elements: [] })).toBe(false);
  expect(on.changeset.elements.map((e) => e.id)).toEqual([addonSetupId("zz")]);
  bindServedModelState(on.model, [TEST_PREVIEW_PACK]);
  expect(withModelPacks("x8-served", () => activePackSet().has("zz"))).toBe(true);

  const other = model("x8-served-other");
  bindServedModelState(other, [TEST_PREVIEW_PACK]);
  expect(withModelPacks("x8-served-other", () => activePackSet().has("zz"))).toBe(false);
});

it("x8-firm-discipline-pin (server binder): the commit path stores a view under the pinned firm discipline", () => {
  const pinned = commit(model("x8-served"), { type: "pin_firm_discipline", discipline: { id: "firm:low_voltage", label: "Low voltage", parent: "electrical", display: { colour: "#7c3aed" } } }).model;
  const viewed = commit(pinned, { type: "create_view", viewId: "v-lv", name: "LV plan", viewType: "floor_plan", props: { level: "L1", scale: 48, discipline: "firm:low_voltage" } }).model;
  expect(viewed.elements["v-lv"]?.partition?.discipline).toBe("firm:low_voltage");
  bindServedModelState(viewed);
  expect(withModelPacks("x8-served", () => activePackSet().firmItems(DISCIPLINE_POINT).map((d) => d.id))).toEqual(["firm:low_voltage"]);
});

it("x8-setup-entries-mixed-version (server): with an older client connected the switch is refused, never stored", () => {
  const head = model("x8-served");
  expect(() => commit(head, { type: "set_model_addon", packId: "zz", version: "0.1.0", on: true }, (f) => f !== "organization:setup")).toThrow(/older version that doesn't store add-on and discipline settings/);
});
