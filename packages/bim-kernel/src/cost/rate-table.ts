// SPDX-License-Identifier: Apache-2.0
import { contentDigestOfSync, parseContentDigest, utf8Bytes } from "@permitzip/bim-authorship";
import { UnitError, money, currencyMinorDigits, decimalRatio, isCurrencyCode, isUnitCode, roundMinorRatio, unitAllowed, type Kind } from "@permitzip/bim-units";
import { z } from "zod";
import { csvCells } from "../csv-cells";
import type { CostBasis, CostBasisLevel, CostParty, CostRate, CostSourceDef, CostVisibility, MeasureDef } from "../qto/types";

/**
 * A price list from a table of unit rates the caller pastes (#2305): CSV or tab-separated text with a
 * header row, one rate per row. Every unit is checked against the measure it prices, every row it can't
 * use is listed with its row number and why, and the result is pinned to the table's digest. Nothing is
 * stored in the model: the source lives in the reader's process, like any other `ReaderCostSources`.
 */

/** The table's column names for each field. `description` and `currency` are optional. */
export interface CostRateTableColumns {
  readonly code: string;
  readonly measure: string;
  readonly per: string;
  readonly rate: string;
  readonly description?: string;
  /** A row whose currency differs from the source's is rejected; a blank cell means the source's. */
  readonly currency?: string;
}

/** What the code column holds: codes in one classification system, or one native selector's values. */
export type CostRateTableTarget =
  | { readonly system: string }
  | { readonly selector: "classId" | "groupKey" | "typeId" | "sizeGroup" | "systemKind" };

export interface CostRateTableSpec {
  readonly id: string;
  readonly party: CostParty;
  readonly basis: CostBasis;
  readonly basisLevel?: CostBasisLevel;
  /** ISO 4217, like USD. Rates are read to this currency's minor units. */
  readonly currency: string;
  /** ISO 8601 date, like 2027-03-01. */
  readonly effectiveDate: string;
  readonly visibility: CostVisibility;
  readonly columns: CostRateTableColumns;
  /** What the code column holds. */
  readonly target: CostRateTableTarget;
  /** The caller's own spellings for units, mapped to bim-units codes (`{ LF: "ft", SF: "ft2" }`). Nothing else is guessed. */
  readonly unitSpellings?: Readonly<Record<string, string>>;
  /** "comma" or "tab". Left out: tab when the header row has a tab, else comma. */
  readonly delimiter?: "comma" | "tab";
  /** A digest recorded earlier (`sha384:` or `sha512:` and lowercase hex). A table that doesn't match is refused. */
  readonly digest?: string;
}

/** A row the import left out, by its row number in the table (the header is row 1). */
export interface CostRateTableRejection {
  readonly row: number;
  readonly code: string;
  readonly why: string;
}

export interface CostRateTableReport {
  /** Data rows read (blank rows aside). */
  readonly rows: number;
  readonly accepted: number;
  /** Accepted rates that had more decimals than the currency's minor unit, rounded half away from zero. */
  readonly rounded: number;
  readonly delimiter: "comma" | "tab";
  /** `sha384:` of the table text with line endings made `\n`, a leading byte-order mark and trailing newlines removed. */
  readonly digest: string;
  readonly rejected: readonly CostRateTableRejection[];
  /** Rows that repeat an earlier row's code, measure and rate exactly: left out, the earlier row prices. */
  readonly repeated: readonly { readonly row: number; readonly sameAs: number }[];
  /** Each caller spelling the table used, and the rows it was read on. */
  readonly spellings: readonly { readonly from: string; readonly to: string; readonly rows: readonly number[] }[];
}

export interface CostRateTableImport {
  /** `rates()` returns the accepted rows. Pass it in `{ sources: [source] }` to price. */
  readonly source: CostSourceDef;
  readonly report: CostRateTableReport;
}

/** The table or the spec can't be read at all (as opposed to a row, which is listed and left out). */
export class CostRateTableError extends Error {
  override readonly name = "CostRateTableError";
}

export const COST_RATE_TABLE_MAX_CHARS = 1_048_576;
export const COST_RATE_TABLE_MAX_ROWS = 10_000;

const RATE_TEXT = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const ISO_DATE = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]);

/** The table text the digest covers. */
export function costRateTableCanonicalText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

function cellsOf(text: string, delimiter: "comma" | "tab"): string[][] {
  const cells = csvCells(text, delimiter === "tab" ? "\t" : ",");
  if (!Array.isArray(cells)) throw new CostRateTableError(`The table's row ${cells.row} ${cells.why}.`);
  return cells;
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new CostRateTableError(`Give ${what} as text.`);
  return value;
}

/** A rate cell in major units ("42.5", "1,250.00") to whole minor units, and whether it was rounded. Null: not a rate. */
function minorOf(cell: string, digits: number): { readonly minor: number; readonly ratio: ReturnType<typeof decimalRatio>; readonly rounded: boolean } | null {
  if (!RATE_TEXT.test(cell)) return null;
  let ratio: ReturnType<typeof decimalRatio>;
  try {
    ratio = decimalRatio(cell.replace(/,/g, ""));
  } catch (err) {
    if (err instanceof UnitError && err.code === "parse") return null;
    throw err;
  }
  const { numerator, denominator } = ratio;
  const scaled = numerator * 10n ** BigInt(digits);
  const minor = roundMinorRatio(scaled, denominator, "half-away-from-zero");
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { ratio, minor: Number(minor), rounded: scaled % denominator !== 0n };
}

/**
 * Read a pasted table of unit rates into a private `CostSourceDef` and an import report. `measures` are the
 * measures the model can take (`measureDefs()`): a row's measure must be one of them, and its unit must fit
 * that measure's kind. Rows that can't be used are listed in `report.rejected` and left out; a code and
 * measure given two different rates leaves out every row for it, so the model line shows as unpriced
 * rather than taking one of them silently.
 */
export function costSourceFromTable(text: string, spec: CostRateTableSpec, measures: ReadonlyMap<string, Pick<MeasureDef, "kind">>): CostRateTableImport {
  if (typeof text !== "string") throw new CostRateTableError("Give the table as text: CSV or tab-separated, with a header row.");
  if (text.length > COST_RATE_TABLE_MAX_CHARS) throw new CostRateTableError(`The table is ${text.length} characters; the most read at once is ${COST_RATE_TABLE_MAX_CHARS}.`);
  const { currency, party } = spec;
  const owner = party?.id;
  requireText(spec.id, "the source's id");
  requireText(spec.basis, "the source's basis");
  if (typeof owner !== "string" || owner.trim() === "") throw new CostRateTableError("Give the party that owns the rates, with its id.");
  if (!isCurrencyCode(currency)) throw new CostRateTableError(`"${String(currency)}" isn't a currency code (three capital letters, like USD).`);
  if (!ISO_DATE.safeParse(spec.effectiveDate).success) throw new CostRateTableError("Give effectiveDate as an ISO 8601 date, like 2027-03-01.");
  const sharing = spec.visibility;
  if (!sharing || (sharing.kind !== "party_only" && !(sharing.kind === "shared_with" && Array.isArray(sharing.parties)))) {
    throw new CostRateTableError('Give visibility as { kind: "party_only" } or { kind: "shared_with", parties: [...] }.');
  }
  // A caller may reuse the input array for another import. Keep this reader's
  // price list bound to the parties it was shared with at intake.
  const visibility: CostVisibility = sharing.kind === "party_only" ? Object.freeze({ kind: "party_only" }) :
    Object.freeze({ kind: "shared_with", parties: Object.freeze(sharing.parties.map((id) => requireText(id, "a party id"))) });
  const target = spec.target;
  if (target && typeof target === "object" && "system" in target && "selector" in target) {
    throw new CostRateTableError("Choose just one code target, either a classification system or a selector.");
  }
  const system = target && typeof target === "object" && "system" in target ? requireText(target.system, "target.system") : null;
  const selector = target && typeof target === "object" && "selector" in target ? target.selector : null;
  if (!system && (typeof selector !== "string" || !["classId", "groupKey", "typeId", "sizeGroup", "systemKind"].includes(selector))) {
    throw new CostRateTableError('Say what the code column holds: target: { system: "<classification system>" } or target: { selector: "classId" | "groupKey" | "typeId" | "sizeGroup" | "systemKind" }.');
  }
  const spellings = new Map<string, string>();
  const spellingRows = new Map<string, { readonly to: string; readonly rows: number[] }>();
  for (const [from, to] of Object.entries(spec.unitSpellings ?? {})) {
    if (typeof to !== "string" || !isUnitCode(to)) throw new CostRateTableError(`unitSpellings maps "${from}" to "${String(to)}", which isn't a bim-units code.`);
    const key = from.trim();
    const previous = spellings.get(key);
    if (!key || (isUnitCode(key) && key !== to) || (previous !== undefined && previous !== to)) {
      throw new CostRateTableError(`unitSpellings needs an unambiguous spelling for "${from}" without changing an existing unit code.`);
    }
    spellings.set(key, to);
  }

  const canonical = costRateTableCanonicalText(text);
  const digest = contentDigestOfSync(utf8Bytes(canonical), "sha384");
  if (spec.digest !== undefined) {
    const pin = parseContentDigest(spec.digest);
    if (!pin || pin.alg === "sha256") throw new CostRateTableError("Give the recorded digest as sha384: or sha512: and lowercase hex.");
    const now = pin.alg === "sha384" ? digest : contentDigestOfSync(utf8Bytes(canonical), "sha512");
    if (now !== spec.digest) throw new CostRateTableError(`This table's digest is ${now}, not the recorded ${spec.digest}: the table has changed.`);
  }

  const firstLine = canonical.split("\n", 1)[0] ?? "";
  const delimiter = spec.delimiter ?? (firstLine.includes("\t") ? "tab" : "comma");
  if (delimiter !== "comma" && delimiter !== "tab") throw new CostRateTableError('delimiter is "comma" or "tab".');
  const table = cellsOf(canonical, delimiter);
  const header = (table[0] ?? []).map((cell) => cell.trim());
  if (header.every((cell) => cell === "")) throw new CostRateTableError("The table has no header row.");
  const columns = spec.columns ?? ({} as CostRateTableColumns);
  const optionalColumn = (field: keyof CostRateTableColumns): number | null => (columns[field] === undefined ? null : columnOf(field));
  const columnOf = (field: keyof CostRateTableColumns): number => {
    const name = columns[field];
    const wanted = requireText(name, `columns.${field}`).trim();
    const at = header.indexOf(wanted);
    if (at < 0) throw new CostRateTableError(`columns.${field} names "${wanted}", which isn't in the header row (${header.filter(Boolean).map((h) => `"${h}"`).join(", ")}).`);
    if (header.indexOf(wanted, at + 1) >= 0) throw new CostRateTableError(`The header row has "${wanted}" twice.`);
    return at;
  };
  const at = {
    code: columnOf("code"), measure: columnOf("measure"), per: columnOf("per"), rate: columnOf("rate"),
    description: optionalColumn("description"), currency: optionalColumn("currency"),
  };
  const mappedColumns = Object.values(at).filter((index) => index !== null);
  if (new Set(mappedColumns).size !== mappedColumns.length) throw new CostRateTableError("Use a distinct column for each price list field.");
  if (table.length - 1 > COST_RATE_TABLE_MAX_ROWS) throw new CostRateTableError(`The table has ${table.length - 1} rows; the most read at once is ${COST_RATE_TABLE_MAX_ROWS}.`);

  const digits = currencyMinorDigits(currency);
  const rejected: CostRateTableRejection[] = [];
  const repeated: { row: number; sameAs: number }[] = [];
  type Candidate = { readonly row: number; readonly code: string; readonly rate: CostRate; readonly ratio: ReturnType<typeof decimalRatio>; readonly rounded: boolean };
  const byKey = new Map<string, Candidate[]>();
  let rows = 0;
  const provenance = Object.freeze({ ownedBy: Object.freeze({ party: owner }), source: spec.id, date: spec.effectiveDate });

  for (let i = 1; i < table.length; i++) {
    const cells = (table[i] ?? []).map((cell) => cell.trim());
    if (cells.every((cell) => cell === "")) continue;
    rows++;
    const row = i + 1;
    const cell = (index: number | null) => (index === null ? "" : (cells[index] ?? ""));
    const code = cell(at.code);
    const reject = (why: string) => rejected.push({ row, code, why });
    if (cells.length !== header.length) {
      reject(`row has ${cells.length} cells but the header has ${header.length}. Check the separators${delimiter === "comma" ? " and quote values containing commas" : ""}.`);
      continue;
    }
    if (code === "") { reject("code is blank"); continue; }
    const measure = cell(at.measure);
    const def = measures.get(measure);
    if (measure === "") { reject("measure is blank"); continue; }
    if (!def) { reject(`measure "${measure}" isn't one the model measures (like qto.length, qto.area or qto.count)`); continue; }
    const written = cell(at.per);
    if (written === "") { reject("unit is blank"); continue; }
    const mapped = spellings.get(written);
    const per = mapped ?? written;
    if (!mapped && !isUnitCode(per)) { reject(`unit "${written}" isn't a bim-units code and isn't in unitSpellings`); continue; }
    if (!unitAllowed(def.kind as Kind, per)) { reject(`unit "${written}"${mapped ? ` (${mapped})` : ""} isn't a ${def.kind}, which ${measure} is`); continue; }
    const rowCurrency = cell(at.currency);
    if (rowCurrency !== "" && rowCurrency !== currency) { reject(`currency ${rowCurrency} isn't the source's ${currency}`); continue; }
    const rateText = cell(at.rate);
    if (rateText === "") { reject("rate is blank"); continue; }
    const amount = minorOf(rateText, digits);
    if (!amount) { reject(`rate "${rateText}" isn't a number (digits and an optional decimal point, no currency sign, not negative)`); continue; }
    if (mapped) {
      const used = spellingRows.get(written) ?? { to: mapped, rows: [] };
      used.rows.push(row);
      spellingRows.set(written, used);
    }
    const description = cell(at.description);
    const rate: CostRate = {
      ...(system ? { classification: Object.freeze({ system, code }) } : { [selector as string]: code }),
      unitRate: money(amount.minor, currency),
      ...(description ? { description } : {}),
      measure,
      per,
      provenance,
    };
    const key = `${code}\u0000${measure}`;
    const list = byKey.get(key) ?? [];
    list.push({ row, code, rate, ratio: amount.ratio, rounded: amount.rounded });
    byKey.set(key, list);
  }

  const accepted: CostRate[] = [];
  let rounded = 0;
  for (const list of byKey.values()) {
    const first = list[0];
    if (!first) continue;
    // Two rates for one code and measure: neither is taken, so the line shows unpriced instead of guessing.
    // Distinct pasted prices can round to the same minor unit.
    const conflict = list.find((c) => c.rate.per !== first.rate.per ||
      c.ratio.numerator * first.ratio.denominator !== first.ratio.numerator * c.ratio.denominator);
    if (conflict) {
      // Name a conflicting pair once. Each rejected row already has its own number.
      const why = `${first.rate.measure} for this code has different rates on rows ${first.row}, ${conflict.row}`;
      for (const c of list) rejected.push({ row: c.row, code: c.code, why });
      continue;
    }
    accepted.push(first.rate);
    if (first.rounded) rounded++;
    for (const c of list.slice(1)) repeated.push({ row: c.row, sameAs: first.row });
  }
  rejected.sort((a, b) => a.row - b.row);
  repeated.sort((a, b) => a.row - b.row);

  const rates = Object.freeze(accepted.map((r) => Object.freeze(r)));
  const source: CostSourceDef = Object.freeze({
    id: spec.id,
    party: Object.freeze({ kind: party.kind, id: owner, label: party.label }),
    basis: spec.basis,
    ...(spec.basisLevel !== undefined ? { basisLevel: spec.basisLevel } : {}),
    currency,
    effectiveDate: spec.effectiveDate,
    visibility,
    rates: () => rates,
  });
  return {
    source,
    report: {
      rows,
      accepted: rates.length,
      rounded,
      delimiter,
      digest,
      rejected,
      repeated,
      spellings: [...spellingRows].map(([from, used]) => ({ from, to: used.to, rows: used.rows })),
    },
  };
}
