import { recordedCodeOutsideNec, recordedCodeWords, resolveNecEdition, type NecEditionYear, type ProjectElectricalAdoption } from "@permitzip/bim-calc";
import { readActiveCodeAdoptions, recordSlots, type ModelState } from "@permitzip/bim-kernel";

export interface ModelElectricalCodeRecord {
  readonly adoption: ProjectElectricalAdoption | null;
  readonly jurisdiction: string | null;
}

/**
 * Reads active model-level `code_of_record.electrical` and `jurisdiction` determinations
 * (ignoring superseded/rejected records), matching `ctx.calc`.
 */
export function readModelElectricalCodeRecord(model: Pick<ModelState, "elements">): ModelElectricalCodeRecord {
  const { jurisdiction, byDomain } = readActiveCodeAdoptions(model, { electrical: "Electrical" });
  const hit = byDomain.electrical;
  const adoption: ProjectElectricalAdoption | null = hit
    ? { codeName: hit.codeName, edition: hit.edition, status: hit.status, ...(hit.instrument ? { instrument: hit.instrument } : {}), ...(jurisdiction ? { jurisdiction } : {}) }
    : null;
  return { adoption, jurisdiction };
}

export interface ModelElectricalCodeContext {
  readonly outsideNec: string | null;
  /** Recorded NEC edition that MutinyBIM has no tables for (e.g. "NEC 2017"), else null. */
  readonly unsupportedNec: string | null;
  readonly jurisdiction: string | null;
  /** Resolved NEC edition from `code_of_record.electrical`, else `jurisdiction`, when established; null otherwise. */
  readonly necEdition: NecEditionYear | null;
  /** Where `necEdition` came from. */
  readonly necSource: "code_of_record" | "jurisdiction" | null;
  /** Human-readable recorded code name (e.g. "NEC 2023", "Virginia Electrical Code 2020"), when resolved from the model. */
  readonly recordedLabel: string | null;
}

const codeContexts = new WeakMap<ModelState["elements"], ModelElectricalCodeContext>();

/**
 * Keep the place and recorded NEC edition together so schedules, tags, reads
 * and the live panel view all resolve the same electrical code for the same
 * model. Cached per immutable model state (`WeakMap` on `model.elements`).
 */
export function modelElectricalCodeContext(model: Pick<ModelState, "elements">): ModelElectricalCodeContext {
  const known = codeContexts.get(model.elements);
  if (known) return known;
  const { adoption, jurisdiction } = readModelElectricalCodeRecord(model);
  const outsideNec = adoption ? recordedCodeOutsideNec(adoption) : null;
  let unsupportedNec: string | null = null;
  let necEdition: NecEditionYear | null = null;
  let necSource: "code_of_record" | "jurisdiction" | null = null;
  let recordedLabel: string | null = null;
  if (adoption && !outsideNec) {
    const fromAdoption = resolveNecEdition({ projectAdoption: adoption });
    if (fromAdoption.ok) {
      necEdition = fromAdoption.edition.edition;
      necSource = "code_of_record";
      recordedLabel = recordedCodeWords(adoption);
    } else if (fromAdoption.reason.includes("This project's electrical code is")) {
      unsupportedNec = recordedCodeWords(adoption);
    }
  }
  if (!necEdition && !outsideNec && !unsupportedNec && jurisdiction) {
    const fromJurisdiction = resolveNecEdition({ jurisdiction });
    if (fromJurisdiction.ok) {
      necEdition = fromJurisdiction.edition.edition;
      necSource = "jurisdiction";
      recordedLabel = `NEC ${fromJurisdiction.edition.edition}`;
    }
  }
  const context: ModelElectricalCodeContext = { outsideNec, unsupportedNec, jurisdiction, necEdition, necSource, recordedLabel };
  if (recordSlots(model.elements)) codeContexts.set(model.elements, context);
  return context;
}

/** The model's recorded electrical code when its NEC basis cannot be established, else null. */
export function modelCodeOutsideNec(model: Pick<ModelState, "elements">): string | null {
  return modelElectricalCodeContext(model).outsideNec;
}

/** The NEC edition recorded on the model (`code_of_record.electrical`, else `jurisdiction`), or null. */
export function modelRecordedNecEdition(model: Pick<ModelState, "elements">): NecEditionYear | null {
  return modelElectricalCodeContext(model).necEdition;
}
