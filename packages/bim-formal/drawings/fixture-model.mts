import { asRevision, commandSchema, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";

export const seed: ModelState = {
  modelId: "drawing-verification",
  revision: asRevision(0),
  elements: {},
  settings: DEFAULT_SETTINGS,
  connections: [],
};

/** Use the native commit planner, unbranched and with every current feature available. */
export function attempt(model: ModelState, command: unknown) {
  const parsed = commandSchema.parse(command);
  return withUpgradePolicy(() => true, () => planCommit(model, [], {
    idempotencyKey: `drawing-${model.revision}-${parsed.type}`,
    baseRevision: model.revision,
    actor: { id: "user:verification", name: "Fixture reviewer", kind: "human" },
    command: parsed,
  }, () => "2026-01-01T00:00:00.000Z"));
}

export function commit(model: ModelState, command: unknown): ModelState {
  const result = attempt(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
