// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { codeOfRecordOf, elementsOfKind, isDeterminationRecord, type BimElement } from "@permitzip/bim-kernel";
import { isNdsEdition, NDS_EDITIONS, type NdsEdition } from "./nds-cite";
import { requireStructuralRule, resolveStructuralEdition } from "@permitzip/bim-pack/runtime";

/**
 * The NDS edition a wood design runs under.
 *
 * Every run names the edition it is for, as the project's NDS Code of Record
 * states it, and goes ahead only for an edition listed here as implemented.
 * Two are: 2018 and 2024. The 2024 edition was read against the 2018 one for
 * every clause these calcs use (see `nds-cite.ts`). The equations and limits
 * came out the same; some clauses moved, and a 2024 run cites the 2024 numbers.
 * Design values are always the engineer's, from the supplement that goes with
 * the project's edition: these calcs hold none, so they can't swap one.
 *
 * In a model the edition comes from the confirmed NDS Code of Record
 * (`code_of_record.structural.nds`, status recorded) with its source
 * reference. A draft is not confirmed. A missing record is refused.
 */

export const NDS_CODE_OF_RECORD_KEY = "code_of_record.structural.nds";

/** The calcs that design wood under the project's NDS Code of Record. */
const NDS_CALCS = [
  "struct.wood_beam", "struct.wood_header_design", "struct.wood_stud", "struct.wood_floor_member", "struct.wood_roof_member",
  "struct.wood_connection", "struct.wood_connected_member", "struct.wood_bearing", "struct.wood_member", "struct.wood_beam_column",
  "struct.wood_cut_section", "struct.wood_sloped_member", "struct.wood_fastener_group", "struct.wood_member_splice", "struct.wood_truss_analysis", "struct.wood_truss_fabrication",
] as const;

/** The calcs and the NDS editions they implement. `nds-cite.ts` holds what was read to add 2024. */
export const NDS_WOOD_DESIGN_RULES = NDS_CALCS.flatMap((rule) => NDS_EDITIONS.map((edition) => ({ family: "nds" as const, edition, rule })));

const needed = (what: string) => ({ error: `State ${what}` });

/** The NDS basis every wood design input carries: the project's Code of Record, as confirmed. */
export const ndsBasisSchema = z.object({
  edition: z.string(needed("the NDS edition of the project's Code of Record, for example \"2018\"")).trim().min(1).max(20),
  source_reference: z.string(needed("the source of the NDS Code of Record: its adoption basis")).trim().min(1, "State the source of the NDS Code of Record").max(300),
}, needed("nds: the NDS edition and source of the project's Code of Record, { edition, source_reference }")).strict();
export type NdsBasis = z.output<typeof ndsBasisSchema>;

export type NdsRuleCheck = { readonly ok: true; readonly edition: NdsEdition; readonly source: string } | { readonly ok: false; readonly reason: string };

/** Whether `calcId` runs for this NDS edition. Fails closed: an edition the calc does not implement is refused, never replaced. */
export function ndsRuleFor(basis: NdsBasis, calcId: string): NdsRuleCheck {
  const resolved = resolveStructuralEdition("nds", { instrument: "NDS", edition: basis.edition, confirmed: true, sourceReference: basis.source_reference });
  const rule = requireStructuralRule(resolved, calcId, NDS_WOOD_DESIGN_RULES);
  if (!resolved.ok) return resolved;
  if (!rule.ok) return { ok: false, reason: `${rule.reason} This release designs wood to NDS 2018 and 2024 only.` };
  if (!isNdsEdition(resolved.edition)) return { ok: false, reason: `No wood design here is written to NDS ${resolved.edition}.` };
  return { ok: true, edition: resolved.edition, source: resolved.source };
}

/** The project's NDS Code of Record as a wood design reads it. */
export interface NdsCodeOfRecord {
  readonly determinationId: string;
  readonly version: number;
  readonly edition: string;
  readonly source: string;
}

export type NdsCodeOfRecordRead =
  | { readonly ok: true; readonly record: NdsCodeOfRecord }
  | { readonly ok: false; readonly state: "missing" | "unconfirmed" | "ambiguous" | "incomplete"; readonly reason: string };

function inputText(inputs: readonly { readonly key: string; readonly value?: unknown }[] | undefined, key: string): string | undefined {
  const v = inputs?.find((i) => i.key === key)?.value;
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/**
 * The confirmed NDS Code of Record of a model: exactly one recorded (not draft,
 * not superseded) model-wide determination with an instrument, an edition and a
 * source reference. Which editions a design runs for is `ndsRuleFor`'s question.
 */
export function ndsCodeOfRecord(elements: Readonly<Record<string, BimElement>>): NdsCodeOfRecordRead {
  const recorded: NdsCodeOfRecord[] = [];
  let drafts = 0;
  let incomplete: string | null = null;
  for (const el of elementsOfKind(elements, "determination")) {
    if (!isDeterminationRecord(el)) continue;
    const d = el.determination;
    if (d.key !== NDS_CODE_OF_RECORD_KEY || d.subject.kind !== "model") continue;
    if (d.status === "draft") { drafts += 1; continue; }
    if (d.status !== "recorded") continue;
    const code = codeOfRecordOf(el);
    const source = inputText(d.inputs, "source_reference");
    if (!code || code.instrument !== "NDS") { incomplete = `The NDS Code of Record ${el.id} names no NDS edition. Record the instrument "NDS" and its edition.`; continue; }
    if (!source) { incomplete = `The NDS Code of Record (NDS ${code.edition}) has no source reference. Record its adoption basis first.`; continue; }
    recorded.push({ determinationId: el.id, version: el.version, edition: code.edition, source });
  }
  const only = recorded[0];
  if (recorded.length > 1) return { ok: false, state: "ambiguous", reason: `The project has ${recorded.length} confirmed NDS Codes of Record (${recorded.map((r) => `NDS ${r.edition}`).join(", ")}). Supersede all but one.` };
  if (only) return { ok: true, record: only };
  if (incomplete) return { ok: false, state: "incomplete", reason: incomplete };
  if (drafts > 0) return { ok: false, state: "unconfirmed", reason: "The project's NDS Code of Record is a draft, not confirmed. Confirm its edition and source before designing wood members." };
  return { ok: false, state: "missing", reason: "The project has no NDS Code of Record. Record and confirm the NDS edition and its source (Codes of Record, Structural, NDS) before designing wood members." };
}

/** Whether an element is a determination the project's NDS Code of Record is read from, whatever its status. */
export const isNdsCodeOfRecord = (el: BimElement): boolean => isDeterminationRecord(el) && el.determination.key === NDS_CODE_OF_RECORD_KEY && el.determination.subject.kind === "model";

/**
 * Every determination the project's NDS Code of Record is read from, whatever
 * its status: confirming a draft, or superseding one of two confirmed records,
 * changes the answer without touching the record a design ran under.
 */
export function ndsCodeOfRecordIds(elements: Readonly<Record<string, BimElement>>): string[] {
  const out: string[] = [];
  for (const el of elementsOfKind(elements, "determination")) {
    if (isNdsCodeOfRecord(el)) out.push(el.id);
  }
  return out;
}

/** The `nds` input a design takes from a confirmed record. */
export const ndsBasisOf = (r: NdsCodeOfRecord): NdsBasis => ({ edition: r.edition, source_reference: r.source });
