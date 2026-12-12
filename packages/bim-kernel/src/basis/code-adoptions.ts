import { elementsOfKind } from "../store";
import type { ModelState } from "../types";

/** One active `code_of_record.<domain>` determination read from the model. */
export interface ActiveCodeAdoption {
  readonly domain: string;
  readonly codeName: string;
  readonly edition: string;
  readonly status: "confirmed";
}

/** Active model-level `jurisdiction` and `code_of_record.<domain>` determinations (ignoring superseded/rejected records). */
export interface ModelCodeAdoptionRecords {
  readonly jurisdiction: string | null;
  readonly byDomain: Readonly<Record<string, ActiveCodeAdoption>>;
}

const CODE_OF_RECORD_PREFIX = "code_of_record.";

/**
 * Reads active model-level `jurisdiction` and `code_of_record.<domain>`
 * determinations (skipping superseded and rejected records). Uses `edition`
 * when present, falling back to `value` when an adoption stores its edition
 * string in `value`. Callers may supply per-domain default code names for
 * records that omit `value`.
 */
export function readActiveCodeAdoptions(
  model: Pick<ModelState, "elements">,
  defaultCodeName?: Readonly<Record<string, string>>,
): ModelCodeAdoptionRecords {
  let jurisdiction: string | null = null;
  const byDomain: Record<string, ActiveCodeAdoption> = {};

  for (const el of elementsOfKind(model.elements, "determination")) {
    const det = el.determination;
    if (!det || det.status === "superseded" || det.status === "rejected") continue;
    if (typeof det.key !== "string") continue;

    if (det.key === "jurisdiction") {
      if (!jurisdiction && typeof det.value === "string" && det.value.trim()) {
        jurisdiction = det.value.trim();
      }
      continue;
    }

    if (!det.key.startsWith(CODE_OF_RECORD_PREFIX)) continue;
    const domain = det.key.slice(CODE_OF_RECORD_PREFIX.length);
    if (!domain || byDomain[domain]) continue;

    const valueText = typeof det.value === "string" ? det.value.trim() : "";
    const editionText = (typeof det.edition === "string" ? det.edition.trim() : "") || valueText;
    if (!editionText) continue;

    byDomain[domain] = {
      domain,
      codeName: valueText || defaultCodeName?.[domain] || domain.toUpperCase(),
      edition: editionText,
      status: "confirmed",
    };
  }

  return { jurisdiction, byDomain };
}
