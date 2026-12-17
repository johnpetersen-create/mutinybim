import { z } from "zod";
import { canonicalBytes, CONTENT_DIGEST_RE, payloadDigest } from "./authorship/canonical";
import { projectParameterId } from "./project-parameters";
import type { ModelState } from "./types";

/** Separate project identity and publication facts. No field is an alias for another. */
export const PUBLICATION_FIELDS = ["client_address", "site_location", "official_contact", "contract_id", "drawing_project_code"] as const;
export type PublicationField = (typeof PUBLICATION_FIELDS)[number];
export const PROJECT_PUBLICATION_FEATURE = "organization:project_publication";

const fieldSchema = z.enum(PUBLICATION_FIELDS);
const sourceSchema = z.object({
  documentId: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/),
  revision: z.string().regex(/^[A-Za-z0-9._:-]{1,60}$/),
  digest: z.string().regex(CONTENT_DIGEST_RE),
  locator: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("page"), page: z.number().int().min(1) }),
    z.object({ kind: z.literal("record"), key: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/) }),
  ]),
});
const sourceClaim = { field: fieldSchema, source: sourceSchema };

// For masked and unconfirmed evidence the schema intentionally discards a
// caller's raw value before it can enter any plan, report or model record.
export const projectPublicationClaimSchema = z.discriminatedUnion("state", [
  z.object({ ...sourceClaim, state: z.literal("confirmed"), value: z.string().trim().min(1).max(200),
    use: z.enum(["registry-only", "draft-paper"]), reviewRef: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/) }),
  z.object({ ...sourceClaim, state: z.literal("unconfirmed"), aliasOf: fieldSchema.optional() }),
  z.object({ ...sourceClaim, state: z.literal("masked") }),
]);
export const projectPublicationClaimsSchema = z.array(projectPublicationClaimSchema).max(PUBLICATION_FIELDS.length);
export type PublicationClaim = z.infer<typeof projectPublicationClaimSchema>;
export type StoredPublicationEvidence =
  | Omit<Extract<PublicationClaim, { state: "confirmed" }>, "value">
  | Exclude<PublicationClaim, { state: "confirmed" }>;

/** A colon is outside PROJECT_PARAMETER_KEY, keeping existing custom keys such as publication_contract_id editable. */
export const publicationRegistryKey = (field: PublicationField) => `publication:${field}`;
export function isPublicationRegistryKey(key: string): boolean {
  return PUBLICATION_FIELDS.some((field) => publicationRegistryKey(field) === key);
}

const publicationLabels: Record<PublicationField, string> = {
  client_address: "Client correspondence address", site_location: "Physical site location",
  official_contact: "Official project contact", contract_id: "Contract identifier", drawing_project_code: "Drawing project code",
};

/** Standard title block slots are used only for the two explicitly matching fields. */
const draftKeys: Record<PublicationField, string> = {
  client_address: "client_correspondence_address", site_location: "address",
  official_contact: "official_project_contact", contract_id: "contract_id", drawing_project_code: "project_number",
};

export function publicationLabel(field: PublicationField): string { return publicationLabels[field]; }

export function checkedPublicationClaims(input: unknown): readonly PublicationClaim[] {
  const parsed = projectPublicationClaimsSchema.safeParse(input);
  if (!parsed.success) throw new Error("Provide valid publication fields, sources and review references. Confirmed fields need a value and an explicit permitted use.");
  const fields = new Set<PublicationField>();
  for (const claim of parsed.data) {
    if (fields.has(claim.field)) throw new Error("Provide one disposition per publication field. Review competing facts separately.");
    if (claim.state === "unconfirmed" && claim.aliasOf === claim.field) throw new Error("An unconfirmed alias must name a different field.");
    fields.add(claim.field);
  }
  return parsed.data.sort((a, b) => PUBLICATION_FIELDS.indexOf(a.field) - PUBLICATION_FIELDS.indexOf(b.field));
}

export function projectPublicationMetadataOf(model: Pick<ModelState, "elements" | "connections">): readonly PublicationClaim[] {
  return PUBLICATION_FIELDS.flatMap((field) => {
    const key = publicationRegistryKey(field);
    const record = model.elements[projectParameterId(key)];
    if (record?.kind !== "organization" || record.deleted) return [];
    const { entry } = record;
    if (entry.type !== "project_parameter" || entry.key !== key || entry.publication?.field !== field) return [];
    const raw = { ...entry.publication, ...(entry.publication.state === "confirmed" ? { value: entry.value } : {}) };
    const parsed = projectPublicationClaimSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

export const publicationDraftSchema = z.object({
  number: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(120),
}).strict();
export type PublicationDraft = z.infer<typeof publicationDraftSchema>;

/** Shape the destination's printable values. The mask and pending aliases never produce a fallback. */
export function printablePublicationFields(claims: readonly PublicationClaim[]): Readonly<Record<string, string>> {
  const fields: Record<string, string> = {};
  for (const field of PUBLICATION_FIELDS) {
    const claim = claims.find((row) => row.field === field);
    // Nonblank placeholders suppress earlier project defaults and host fallbacks on this draft only.
    fields[draftKeys[field]] = claim?.state === "confirmed" && claim.use === "draft-paper" ? claim.value
      : claim?.state === "masked" || claim?.state === "confirmed" ? "WITHHELD" : "NOT CONFIRMED";
  }
  // The standard CONTRACT NO. cell reads a separate key. No claim here authorizes that project default.
  fields.contract_number = "WITHHELD";
  return fields;
}

/** Masking and pending are visible review states, not partial strings. */
function reviewRow(claim: PublicationClaim) {
  if (claim.state === "confirmed") {
    const { value, ...evidence } = claim;
    return { ...evidence, label: publicationLabel(claim.field), ...(claim.use === "draft-paper" ? { value } : {}) };
  }
  return { ...claim, label: publicationLabel(claim.field) };
}

export function preparePublicationReview(
  model: Pick<ModelState, "modelId" | "revision" | "elements" | "connections">,
  input: { readonly claims: unknown; readonly draft?: unknown },
) {
  const claims = checkedPublicationClaims(input.claims);
  const parsed = input.draft === undefined ? undefined : publicationDraftSchema.safeParse(input.draft);
  if (parsed && !parsed.success) throw new Error("Give a new draft sheet number and name.");
  const draft = parsed?.data;
  const current = projectPublicationMetadataOf(model);
  const effective = new Map(current.map((claim) => [claim.field, claim]));
  for (const claim of claims) effective.set(claim.field, claim);
  const next = PUBLICATION_FIELDS.flatMap((field) => effective.get(field) ?? []);
  const fields = printablePublicationFields(next);
  const digest = payloadDigest(canonicalBytes(["project-publication-review-v1", model.modelId, model.revision, current, claims, draft ? { ...draft, fields } : null]));
  return {
    claims,
    report: { status: "review-only" as const, modelId: model.modelId, baseRevision: model.revision, digest,
      fields: PUBLICATION_FIELDS.map((field) => {
        const row = effective.get(field);
        return row ? reviewRow(row) : { field, label: publicationLabel(field), state: "missing" as const };
      }),
      ...(draft ? { draft: { ...draft, fields } } : {}),
    },
  };
}
