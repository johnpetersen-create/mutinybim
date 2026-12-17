import { canonicalJson, sha256HexOf, type Vec2 } from "@permitzip/bim-kernel";
import { z } from "zod";

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
// Match the model slice and the native redraw command so every emitted ID can be read back.
const id = z.string().min(1).max(200);
const row = z.strictObject({ id, outlineDigest: digest });
const body = z.strictObject({ version: z.literal(1), modelId: id, revision: z.number().int().nonnegative(),
  scopeDigest: digest, moveOutlineDigest: digest, held: z.array(row).max(16) });
const basisSchema = body.extend({ digest });
const carrySchema = z.strictObject({ prior: basisSchema, reviewedRevision: z.number().int().nonnegative(), adoptHeldSpaceIds: z.array(id).max(16) });

export type SpaceRegionEditBasis = z.infer<typeof basisSchema>;
export interface SpaceRegionEditCarry {
  /** Basis emitted before the manual edits. This is snapshot evidence, not an authorization. */
  readonly prior: SpaceRegionEditBasis;
  /** Exact saved revision reviewed by the person selecting the changed spaces. */
  readonly reviewedRevision: number;
  readonly adoptHeldSpaceIds: readonly string[];
}

const hash = (value: unknown) => `sha256:${sha256HexOf(canonicalJson(value))}`;

// A different stored start point or winding is not a manual geometry edit.
function outlineHash(points: readonly Vec2[]): string {
  const ordered = points.map(({ x, y }) => [x, y] as const);
  const keys = [ordered, [...ordered].reverse()].flatMap((ring) => ring.map((_, at) => canonicalJson([...ring.slice(at), ...ring.slice(0, at)])));
  return hash(keys.sort()[0]);
}

export function spaceRegionEditBasis(modelId: string, revision: number, scope: unknown, moveOutline: readonly Vec2[],
  held: readonly { readonly id: string; readonly outline: readonly Vec2[] }[]): SpaceRegionEditBasis {
  const content = { version: 1 as const, modelId, revision, scopeDigest: hash(scope), moveOutlineDigest: outlineHash(moveOutline),
    held: held.map((space) => ({ id: space.id, outlineDigest: outlineHash(space.outline) })) };
  return { ...content, digest: hash(content) };
}

export function reviewSpaceRegionEditCarry(carry: SpaceRegionEditCarry, current: SpaceRegionEditBasis) {
  const stop = (reason: string, ids: readonly string[] = []) => ({ state: "conflict" as const, reason, ids });
  const parsed = carrySchema.safeParse(carry);
  if (!parsed.success) return stop("The earlier saved layout basis is invalid. Review the saved layout again.");
  const { digest: priorDigest, ...prior } = parsed.data.prior;
  if (hash(prior) !== priorDigest || prior.modelId !== current.modelId || prior.revision >= current.revision ||
    parsed.data.reviewedRevision !== current.revision || prior.scopeDigest !== current.scopeDigest ||
    prior.held.length !== current.held.length || prior.held.some(({ id: old }, i) => old !== current.held[i]?.id)) {
    return stop("The saved model, reviewed revision, level, layout region or selected spaces changed. Review the carry again.");
  }
  if (prior.moveOutlineDigest !== current.moveOutlineDigest) {
    return stop("The room this layout would move was edited by hand. Keep that saved outline or reopen the layout with a different room to move.");
  }
  const changed = current.held.filter((held, i) => held.outlineDigest !== prior.held[i]?.outlineDigest).map(({ id: changedId }) => changedId);
  if (canonicalJson([...parsed.data.adoptHeldSpaceIds].sort()) !== canonicalJson(changed)) {
    return stop("Select exactly the changed kept spaces before carrying their saved outlines into the next proposal.", changed);
  }
  return { state: "carried" as const, adoptedSpaceIds: changed, fromRevision: prior.revision, toRevision: current.revision, priorDigest };
}
