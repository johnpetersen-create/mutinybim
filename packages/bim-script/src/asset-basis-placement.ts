// SPDX-License-Identifier: Apache-2.0
import { commandIssueMessage, commandSchema, executeCommand, planAssetEnvelopes, planAssetEnvelopeWalls, planAssetMembers, planAssetRegeneration, type AssetEnvelopeReferenceReason, type AssetEnvelopeWallReferenceReason, type Command, type GeneratedAssetBasis } from "@permitzip/bim-kernel";
import { assetCoverSpec, ROOF_KIND } from "@permitzip/bim-pack-architecture";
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

/** A floor or cover the basis keeps as reference only, and why. */
export interface AssetEnvelopeReferenceOnly { readonly id: string; readonly reason: AssetEnvelopeReferenceReason; readonly detail: string }

/** An envelope wall the basis keeps as reference only, and why. */
export interface AssetEnvelopeWallReferenceOnly { readonly id: string; readonly reason: AssetEnvelopeWallReferenceReason; readonly detail: string }

/** Check all datum lines, reviewed member bodies, envelopes and envelope walls before staging any of them. */
export function placeAssetMembers(ctx: ScriptContext, proof: GeneratedAssetBasis, levelId: string,
  grids: readonly Extract<Command, { type: "create_element" }>[] = []): {
    placed: string[]; referenceOnly: string[]; envelopes: string[]; envelopeReferenceOnly: AssetEnvelopeReferenceOnly[];
    walls: string[]; wallReferenceOnly: AssetEnvelopeWallReferenceOnly[];
  } {
  ctx.model.get(levelId);
  // A fresh floor, roof or wall must not land on an id the script cannot see.
  const needed = [...new Set([
    ...(proof.envelopes ?? []).flatMap(({ body }) => body ? [body.kind === "floor" ? "slab" : ROOF_KIND] : []),
    ...((proof.envelopeWalls ?? []).some(({ body }) => body !== null) ? ["wall"] : []),
  ])];
  const slice = sliceOf(ctx);
  const unread = slice && !slice.complete ? needed.filter((kind) => !slice.reads.kinds?.includes(kind)) : [];
  if (unread.length) throw new ScriptRunError(`Read all ${unread.map((kind) => `"${kind}"`).join(" and ")} records before placing floors, covers and envelope walls.`);
  const { bodies, referenceOnly, envelopes, walls } = onWorking(ctx, "placeAssetMembers", (model) => {
    const fresh = plan(() => planAssetMembers(model, proof, levelId));
    const covers = plan(() => planAssetEnvelopes(model, proof, levelId, assetCoverSpec));
    const edgeWalls = plan(() => planAssetEnvelopeWalls(model, proof, levelId));
    preflight(model, "Place asset basis", [...grids, ...fresh.bodies, ...covers.commands, ...edgeWalls.commands]);
    return { ...fresh, envelopes: covers, walls: edgeWalls };
  });
  for (const grid of grids) ctx.edit(grid);
  for (const command of bodies) ctx.edit(command);
  for (const command of envelopes.commands) ctx.edit(command);
  for (const command of walls.commands) ctx.edit(command);
  return {
    placed: bodies.map(({ partId }) => partId),
    referenceOnly,
    envelopes: envelopes.commands.map(({ elementId }) => elementId),
    envelopeReferenceOnly: envelopes.referenceOnly,
    walls: walls.commands.map(({ elementId }) => elementId),
    wallReferenceOnly: walls.referenceOnly,
  };
}
