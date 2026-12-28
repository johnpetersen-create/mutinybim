// SPDX-License-Identifier: Apache-2.0
import { codeOfRecordOf, elementsOfKind, isDeterminationRecord, type BimElement } from "@permitzip/bim-kernel";
import { requireStructuralRule, resolveStructuralEdition, STRUCTURAL_CODE_IDENTITIES, type StructuralCodeFamily } from "@permitzip/bim-pack/runtime";

/**
 * One structural Code of Record read from the model, by family: the same
 * reading the NDS record has (`nds-edition.ts`), for the standards that came
 * after it. A design runs only under exactly one recorded, model-wide
 * determination that names the instrument, an edition and a source, and only
 * for an edition the caller lists as implemented. A draft is not confirmed,
 * two confirmed records are ambiguous, and no edition stands in for another.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface CodeRecord {
  readonly determinationId: string;
  readonly edition: string;
  readonly source: string;
}

export type CodeRecordRead =
  | { readonly ok: true; readonly record: CodeRecord }
  | { readonly ok: false; readonly state: "missing" | "unconfirmed" | "ambiguous" | "incomplete" | "unsupported"; readonly reason: string };

export const codeRecordKey = (family: StructuralCodeFamily): string => `code_of_record.${STRUCTURAL_CODE_IDENTITIES[family].discipline}`;

/** Whether an element is a project-wide decision the family's Code of Record is read from. */
export const isCodeRecordOf = (el: BimElement, family: StructuralCodeFamily): boolean =>
  isDeterminationRecord(el) && el.determination.key === codeRecordKey(family) && el.determination.subject.kind === "model";

/** Every determination the family's record is read from, whatever its status: confirming a draft changes the answer too. */
export function codeRecordIds(elements: Elements, family: StructuralCodeFamily): string[] {
  return elementsOfKind(elements, "determination").filter((el) => isCodeRecordOf(el, family)).map((el) => el.id);
}

/** The family's one confirmed record, for an edition `rule` is implemented for; or why there is none. */
export function codeRecordFor(
  elements: Elements,
  family: StructuralCodeFamily,
  rule: string,
  implemented: readonly { readonly family: StructuralCodeFamily; readonly edition: string; readonly rule: string }[],
): CodeRecordRead {
  const { instrument, label } = STRUCTURAL_CODE_IDENTITIES[family];
  const recorded: CodeRecord[] = [];
  let drafts = 0;
  let incomplete: string | null = null;
  for (const el of elementsOfKind(elements, "determination")) {
    if (!isCodeRecordOf(el, family) || !isDeterminationRecord(el)) continue;
    const d = el.determination;
    if (d.status === "draft") { drafts += 1; continue; }
    if (d.status !== "recorded") continue;
    const code = codeOfRecordOf(el);
    const raw = d.inputs.find((i) => i.key === "source_reference")?.value;
    const source = typeof raw === "string" ? raw.trim() : "";
    if (!code || code.instrument !== instrument) incomplete = `The ${label} Code of Record ${el.id} names no ${label} edition. Record the instrument "${instrument}" and its edition.`;
    else if (!source) incomplete = `The ${label} Code of Record (${label} ${code.edition}) has no source reference. Record its adoption basis first.`;
    else recorded.push({ determinationId: el.id, edition: code.edition, source });
  }
  const only = recorded[0];
  if (recorded.length > 1) return { ok: false, state: "ambiguous", reason: `The project has ${recorded.length} confirmed ${label} Codes of Record (${recorded.map((r) => `${label} ${r.edition}`).join(", ")}). Supersede all but one.` };
  if (!only) {
    if (incomplete) return { ok: false, state: "incomplete", reason: incomplete };
    if (drafts > 0) return { ok: false, state: "unconfirmed", reason: `The project's ${label} Code of Record is a draft, not confirmed. Confirm its edition and source.` };
    return { ok: false, state: "missing", reason: `The project has no ${label} Code of Record. Record and confirm its edition and source (Codes of Record, Structural, ${label}).` };
  }
  const resolved = resolveStructuralEdition(family, { instrument, edition: only.edition, confirmed: true, sourceReference: only.source });
  const allowed = requireStructuralRule(resolved, rule, implemented);
  if (!allowed.ok) return { ok: false, state: "unsupported", reason: allowed.reason };
  return { ok: true, record: only };
}
