import type { ExportDetail, ExportUnit } from "./mesh-scene";

export type MeshExclusion = "missing" | "planned" | "no-geometry" | "no-provider" | "non-physical" | "void-only";

export interface MeshIdSample {
  /** Exact count. IDs are a deterministic sample, shorter than this count if capped. */
  readonly count: number;
  readonly ids: readonly string[];
}

export interface MeshSceneFacts {
  readonly detail: ExportDetail;
  readonly centered: boolean;
  /** Source coordinates of the exported zero, before rotation and scaling. Null if nothing was written. */
  readonly originMm: readonly [number, number, number] | null;
  /** A part type definition uses its own coordinates; placed parts use model coordinates. */
  readonly sourceFrame: "model" | "part-type-local" | "mixed" | "empty";
  readonly included: MeshIdSample;
  /** Skipped in-scope geometry. Non-physical and void-only records appear only if explicitly named. */
  readonly excluded: readonly (MeshIdSample & { readonly reason: MeshExclusion })[];
}

/** JSON-safe description of a mesh written in the same pass, next to the artifact's scope, revision and digest. */
export interface MeshArtifactManifest extends MeshSceneFacts {
  readonly version: 1;
  readonly unit: ExportUnit;
  /** Y-up writes source (x, z, -y). Z-up preserves the source axes. */
  readonly upAxis: "y" | "z";
  readonly handedness: "right";
  /** Physical model size divided by this value; omitted for unscaled mesh formats. */
  readonly scaleDenominator?: 1 | 10 | 20 | 30 | 50;
}

const ID_SAMPLE_LIMIT = 8;
const ID_SAMPLE_MAX_LENGTH = 96;

/** Exact counts, bounded evidence. Do not truncate an ID and present it as a different element. */
export function meshIdSample() {
  const ids: string[] = [];
  let count = 0;
  return {
    add(id: string) {
      count += 1;
      if (ids.length < ID_SAMPLE_LIMIT && id.length <= ID_SAMPLE_MAX_LENGTH) ids.push(id);
    },
    read(): MeshIdSample {
      return { count, ids };
    },
  };
}
