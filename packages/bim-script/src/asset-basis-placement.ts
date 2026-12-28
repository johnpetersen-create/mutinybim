// SPDX-License-Identifier: Apache-2.0
import { commandIssueMessage, commandSchema, executeCommand, planAssetMembers, planAssetRegeneration, type Command, type GeneratedAssetBasis } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { chunkEdits, type EditStep } from "./output";
import { markScriptRefusal } from "./refusal";
import { onWorking, sliceOf } from "./working";

/** Run the whole command sequence on a scratch copy of the working model and throw the first refusal. */
function preflight(model: Parameters<typeof executeCommand>[0], label: string, commands: readonly EditStep[]): void {
  let trial = model;
  for (const batch of chunkEdits(label, commands)) {
    const parsed = commandSchema.safeParse(batch);
    if (!parsed.success) throw new ScriptRunError(commandIssueMessage(parsed.error, batch));
    const result = executeCommand(trial, parsed.data, { actorId: "script-runner", actor: { id: "script-runner", name: "Script", kind: "human" } });
    if (!result.ok) throw markScriptRefusal(new ScriptRunError(result.error.message), result.error);
    trial = result.model;
  }
}

function plan<T>(read: () => T): T {
  try { return read(); }
  catch (error) { throw new ScriptRunError(error instanceof Error ? error.message : String(error)); }
}

export function regenerateAssetMembers(ctx: ScriptContext, previous: GeneratedAssetBasis, basis: GeneratedAssetBasis, levelId: string, hold?: readonly string[]) {
  ctx.model.get(levelId);
  const slice = sliceOf(ctx);
  if (!slice?.complete && !["grid", "part", "part_type", "organization"].every((kind) => slice?.reads.kinds?.includes(kind))) {
    throw new ScriptRunError('Read all "grid", "part", "part_type" and "organization" records before regenerating a saved candidate.');
  }
  const { commands, ...report } = onWorking(ctx, "placeAssetBasis", (model) => {
    const revision = plan(() => planAssetRegeneration(model, previous, basis, levelId, hold));
    preflight(model, "Regenerate asset basis", revision.commands);
    return revision;
  });
  for (const command of commands) ctx.edit(command);
  return report;
}

/** Check all datum lines and reviewed member bodies before staging any of them. */
export function placeAssetMembers(ctx: ScriptContext, proof: GeneratedAssetBasis, levelId: string,
  grids: readonly Extract<Command, { type: "create_element" }>[] = []): { placed: string[]; referenceOnly: string[] } {
  ctx.model.get(levelId);
  const { bodies, referenceOnly } = onWorking(ctx, "placeAssetMembers", (model) => {
    const fresh = plan(() => planAssetMembers(model, proof, levelId));
    preflight(model, "Place asset basis", [...grids, ...fresh.bodies]);
    return fresh;
  });
  for (const grid of grids) ctx.edit(grid);
  for (const command of bodies) ctx.edit(command);
  return { placed: bodies.map(({ partId }) => partId), referenceOnly };
}
