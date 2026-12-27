import {
  buildFederationFrame, exportFederationFrame, FederationError, isFederationDate, prepareFederationMilestone,
  readFederationMilestone, reopenFederationSource, sha256HexOf,
  type FederationFrame, type FederationFrameMode, type FederationMilestone, type FederationModelInput, type ModelState,
} from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

type Frame = "retained" | "current";
type Pair = readonly [string, string];

export interface FederationReviewSpec {
  readonly retainedMilestone: string;
  readonly currentMilestone: string;
  readonly retainedModels: Pair;
  readonly currentModels: Pair;
  readonly date?: string;
  readonly mode: FederationFrameMode;
  readonly output?: { readonly frame: Frame; readonly path: string };
}

async function bytes(io: MutinyIo, path: string): Promise<Uint8Array> {
  const content = await io.readFileIfExists(path);
  if (!content) throw new FederationError(`The selected federation file is unavailable: ${path}`);
  return content;
}

async function milestone(io: MutinyIo, path: string): Promise<FederationMilestone> {
  try {
    return readFederationMilestone(JSON.parse(new TextDecoder().decode(await bytes(io, path))));
  } catch (error) {
    throw new FederationError(`Could not read milestone "${path}". ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function prepareNativeFederation(io: MutinyIo, planPath: string, previousPath?: string): Promise<FederationMilestone> {
  try {
    const plan: unknown = JSON.parse(new TextDecoder().decode(await bytes(io, planPath)));
    return prepareFederationMilestone(plan, previousPath ? await milestone(io, previousPath) : undefined);
  } catch (error) {
    throw new FederationError(`Could not prepare milestone. ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function reopen(io: MutinyIo, record: FederationMilestone, paths: Pair): Promise<FederationModelInput> {
  const sources = record.plan.sources;
  const [first, second] = sources;
  if (!first || !second || sources.length !== 2 || new Set(sources.map((source) => source.discipline.toLowerCase())).size !== 2
    || new Set(sources.map((source) => source.modelId)).size !== 2) {
    throw new FederationError("Choose exactly two pinned native models for two separate disciplines.");
  }
  const [firstPath, secondPath] = paths;
  const [firstBytes, secondBytes] = await Promise.all([bytes(io, firstPath), bytes(io, secondPath)]);
  const inputs = new Map([
    [first.id, { bytes: firstBytes, path: firstPath }],
    [second.id, { bytes: secondBytes, path: secondPath }],
  ]);
  const snapshots = new Map<string, ModelState>();
  const input: FederationModelInput = {
    bytesFor: (source) => inputs.get(source.id)?.bytes,
    modelFrom: (raw, source) => {
      const snapshot = snapshots.get(source.id);
      if (snapshot) return snapshot;
      const file = inputs.get(source.id);
      if (!file) throw new FederationError(`Pinned source "${source.id}" could not be reopened.`);
      return parseModelFile(new TextDecoder().decode(raw), file.path);
    },
  };
  // Verify every source, including those filtered out of the selected date and mode.
  for (const source of sources) {
    const model = reopenFederationSource(input, source);
    if (!model) throw new FederationError(`Pinned source "${source.id}" could not be reopened.`);
    snapshots.set(source.id, model);
  }
  return input;
}

function frameReceipt(frame: FederationFrame) {
  const { scene, ...receipt } = frame;
  return {
    ...receipt,
    geometry: {
      boundsMm: scene.boundsMm, vertices: scene.vertexCount, triangles: scene.triangleCount, warnings: scene.warnings,
    },
  };
}

/** Reopen a direct milestone transition using only four file paths chosen by the caller. */
export async function reviewNativeFederation(io: MutinyIo, spec: FederationReviewSpec) {
  if (spec.date !== undefined && !isFederationDate(spec.date)) throw new FederationError("Choose a real calendar date (YYYY-MM-DD).");
  const [retained, current] = await Promise.all([milestone(io, spec.retainedMilestone), milestone(io, spec.currentMilestone)]);
  if (current.previousSha256 !== retained.sha256 || prepareFederationMilestone(current.plan, retained).sha256 !== current.sha256) {
    throw new FederationError("The current milestone is not the direct successor of the retained milestone.");
  }
  const [oldInput, nextInput] = await Promise.all([reopen(io, retained, spec.retainedModels), reopen(io, current, spec.currentModels)]);
  const oldFrame = buildFederationFrame(retained, spec.date ?? retained.plan.reviewedOn, spec.mode, oldInput);
  const nextFrame = buildFederationFrame(current, spec.date ?? current.plan.reviewedOn, spec.mode, nextInput);
  let exported: { readonly frame: Frame; readonly sha256: string } | undefined;
  if (spec.output) {
    if (!io.writeNewFile || !/\.glb$/i.test(spec.output.path)) throw new FederationError("Choose a new .glb output on a host that can publish without overwriting.");
    const output = exportFederationFrame(spec.output.frame === "retained" ? oldFrame : nextFrame).glb;
    if (!await io.writeNewFile(spec.output.path, output)) throw new FederationError("That GLB already exists. Choose a new output file.");
    exported = { frame: spec.output.frame, sha256: sha256HexOf(output) };
  }
  return {
    format: "mutiny-native-federation-review/v1" as const,
    projectId: current.plan.projectId, frameId: current.plan.frameId, mode: spec.mode,
    retained: frameReceipt(oldFrame), current: frameReceipt(nextFrame),
    ...(exported && { exported }),
  };
}
