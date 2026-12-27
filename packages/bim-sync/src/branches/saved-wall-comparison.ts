import {
  SITE_ID, compareSavedWallRecords, savedWallComparisonInputProblem, savedWallComparisonUnavailable,
  type SavedVersion, type SavedWallComparison, type SavedWallComparisonSpec,
} from "@permitzip/bim-kernel";
import type { SyncClient } from "../client";

type Reader = Pick<SyncClient, "confirmedModel" | "request">;

function selection(versions: readonly SavedVersion[], versionId: string, modelId: string, head: number): SavedVersion | null {
  const [version, ...others] = versions.filter((candidate) => candidate.versionId === versionId);
  if (!version || others.length > 0) return null;
  return version.modelId === modelId && Number.isSafeInteger(version.revision) && version.revision >= 0 && version.revision <= head ? version : null;
}

/**
 * Read two registered versions through an already authorized native session.
 * Neither a client draft nor the live model supplies historic geometry. The
 * only two messages this emits are the existing version_list and state_at reads.
 */
export async function readSavedWallComparison(client: Reader, spec: SavedWallComparisonSpec): Promise<SavedWallComparison> {
  const problem = savedWallComparisonInputProblem(spec);
  if (problem) return problem;
  const connectionLost = () => savedWallComparisonUnavailable(spec, "connection", "Connect to the exact model whose saved revisions you want to compare.");
  if (client.confirmedModel()?.modelId !== spec.modelId) return connectionLost();
  try {
    const registered = await client.request({ type: "version_list" });
    if (client.confirmedModel()?.modelId !== spec.modelId) return connectionLost();
    if (registered.type !== "versions") {
      return savedWallComparisonUnavailable(spec, "registration", registered.type === "request_refused" ? registered.reason : "The model server did not return its named versions.");
    }
    const a = selection(registered.versions, spec.referenceVersionId, spec.modelId, registered.head);
    const b = selection(registered.versions, spec.observedVersionId, spec.modelId, registered.head);
    if (!a || !b || a.revision === b.revision) {
      return savedWallComparisonUnavailable(spec, "registration", "Choose two different revisions by their exact saved-version IDs on this model.");
    }
    const ids = [...new Set([SITE_ID, ...spec.wallIds])];
    const [reference, observed] = await Promise.all([
      client.request({ type: "state_at", revision: a.revision, ids }),
      client.request({ type: "state_at", revision: b.revision, ids }),
    ]);
    if (client.confirmedModel()?.modelId !== spec.modelId) return connectionLost();
    if (reference.type !== "state_at_result" || reference.revision !== a.revision) {
      return savedWallComparisonUnavailable(spec, "history", reference.type === "request_refused" ? reference.reason : "The reference version was not returned at the requested revision.");
    }
    if (observed.type !== "state_at_result" || observed.revision !== b.revision) {
      return savedWallComparisonUnavailable(spec, "history", observed.type === "request_refused" ? observed.reason : "The observed version was not returned at the requested revision.");
    }
    return compareSavedWallRecords(spec, { version: a, elements: reference.elements }, { version: b, elements: observed.elements });
  } catch (error) {
    if (client.confirmedModel()?.modelId !== spec.modelId) return connectionLost();
    return savedWallComparisonUnavailable(spec, "history", error instanceof Error ? error.message : "The model server could not read this history.");
  }
}
