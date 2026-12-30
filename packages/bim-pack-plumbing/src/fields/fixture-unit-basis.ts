// SPDX-License-Identifier: Apache-2.0
import { connectionTypeOf, connectionTypeOfLoadPoint, loadPointQuantities, loadPointsOfPart, partConnectionTypeName, type BimElement, type ConnectionFieldRow, type ConnectionTypeEntry, type LoadPointElement } from "@permitzip/bim-kernel";

/**
 * Where a fixture's fixture units come from (#259).
 *
 * A connection type can state a source for its water supply units and one for its drainage units: the document, its
 * edition, how the value was worked out, the table and row, and the values it was stated for. A fixture that carries
 * its own value reads as an override. Nothing here holds a code table, and nothing is taken from a fixture's name: a
 * value with no stated source reads "Not stated".
 */

type Elements = Readonly<Record<string, BimElement>>;

export const FIXTURE_UNIT_KEYS = ["wsfu_cold", "wsfu_hot", "wsfu_total", "dfu"] as const;
export type FixtureUnitKey = (typeof FIXTURE_UNIT_KEYS)[number];
export const isFixtureUnitKey = (q: string): q is FixtureUnitKey => (FIXTURE_UNIT_KEYS as readonly string[]).includes(q);

export interface FixtureUnitSource {
  /** The document: "IPC", "Smith plumbing calculation". */
  readonly document: string;
  readonly edition: string;
  /** How the value was read or worked out: "public use", "by fixture type". */
  readonly method: string;
  /** The table and row, or the page. */
  readonly table: string;
}

export interface FixtureUnitBasis extends FixtureUnitSource {
  /** The values the source was stated for. A later change to one makes the source stale for it. */
  readonly values: Readonly<Partial<Record<FixtureUnitKey, number>>>;
}

const PARTS = ["document", "edition", "method", "table"] as const;
const PART_WORDS = { document: "the document", edition: "its edition", method: "the method", table: "the table and row" } as const;
export const FIXTURE_UNIT_SOURCE_PART_MAX = 80;

/** Why a source can't be stored, in words; null when it can. */
export function fixtureUnitSourceProblem(source: FixtureUnitSource): string | null {
  for (const part of PARTS) {
    const text: unknown = source[part];
    if (typeof text !== "string" || text.trim().length === 0) return `give ${PART_WORDS[part]}`;
    if (text.trim().length > FIXTURE_UNIT_SOURCE_PART_MAX) return `keep ${PART_WORDS[part]} to ${FIXTURE_UNIT_SOURCE_PART_MAX} characters`;
    if (/[|\r\n]/.test(text)) return `leave "|" and line breaks out of ${PART_WORDS[part]}`;
  }
  return null;
}

/** The stored text: `document | edition | method | table | wsfu_cold=1.5, wsfu_total=2`. */
export function fixtureUnitBasisText(basis: FixtureUnitBasis): string {
  const values = FIXTURE_UNIT_KEYS.flatMap((k) => (basis.values[k] === undefined ? [] : [`${k}=${basis.values[k]}`]));
  return [...PARTS.map((p) => basis[p].trim()), values.join(", ")].join(" | ");
}

/** Reads the stored text; a string that says why when it can't. */
export function parseFixtureUnitBasis(text: string): FixtureUnitBasis | string {
  const cells = text.split("|").map((c) => c.trim());
  if (cells.length !== 5) return 'must read "document | edition | method | table and row | values"';
  const [document = "", edition = "", method = "", table = "", list = ""] = cells;
  const problem = fixtureUnitSourceProblem({ document, edition, method, table });
  if (problem) return problem;
  const values: Partial<Record<FixtureUnitKey, number>> = {};
  for (const item of list.split(",")) {
    const [key = "", raw = ""] = item.split("=").map((s) => s.trim());
    const value = raw === "" ? NaN : Number(raw);
    if (!isFixtureUnitKey(key) || !Number.isFinite(value) || value < 0 || values[key] !== undefined) return 'must list each value once, such as "wsfu_cold=1.5, wsfu_total=2"';
    values[key] = value;
  }
  return { document, edition, method, table, values };
}

const basisField = (id: string, key: string, label: string, dfu: boolean): ConnectionFieldRow => ({
  id, key, label, valueType: "text", defaultValue: null,
  check: (v) => {
    if (v === null) return null;
    const basis = parseFixtureUnitBasis(String(v));
    if (typeof basis === "string") return basis;
    return Object.keys(basis.values).every((k) => (k === "dfu") === dfu) ? null : dfu ? "can only state drainage fixture units (dfu)" : "can only state water supply fixture units";
  },
});

export const SUPPLY_UNIT_BASIS_KEY = "supplyUnitBasis";
export const DRAINAGE_UNIT_BASIS_KEY = "drainageUnitBasis";

/** The two fields on the shared connection type: water supply and drainage units come from different tables. */
export const FIXTURE_UNIT_CONNECTION_FIELDS: readonly ConnectionFieldRow[] = [
  basisField("plumbing.supply_unit_basis", SUPPLY_UNIT_BASIS_KEY, "Water supply fixture unit source", false),
  basisField("plumbing.drainage_unit_basis", DRAINAGE_UNIT_BASIS_KEY, "Drainage fixture unit source", true),
];

/** `stated`: a source is given for this value. `override`: the fixture's own value. `stale`: the source was given for another value. `not_stated`: a value with no source. `no_value`: no value, no source. */
export type FixtureUnitBasisStatus = "stated" | "override" | "stale" | "not_stated" | "no_value";

export interface FixtureUnitBasisReading {
  readonly status: FixtureUnitBasisStatus;
  /** As a schedule prints it; "" with no value. */
  readonly text: string;
  readonly value: number | null;
  /** The source the connection type states, whether or not it is stale. Null for an override. */
  readonly source: FixtureUnitSource | null;
  /** The value the source was stated for. */
  readonly statedFor: number | null;
}

const n2 = (v: number): string => String(Math.round(v * 100) / 100);
const NONE: FixtureUnitBasisReading = { status: "no_value", text: "", value: null, source: null, statedFor: null };

/** Where one of a fixture's or load point's fixture-unit values comes from. Null for anything else. */
export function fixtureUnitBasisOf(elements: Elements, el: BimElement, q: FixtureUnitKey): FixtureUnitBasisReading | null {
  let point: LoadPointElement | null = null;
  let type: ConnectionTypeEntry | null = null;
  if (el.kind === "load_point") point = el;
  else if (el.kind === "part") point = loadPointsOfPart(elements, el.id)[0] ?? null;
  else return null;
  if (point) type = connectionTypeOfLoadPoint(elements, point);
  else if (el.kind === "part") {
    const name = partConnectionTypeName(elements, el);
    type = name ? connectionTypeOf(elements, name) : null;
  }
  const own = point?.values[q];
  if (own !== undefined) {
    const why = point?.source ? ` (${point.source.kind.replace(/_/g, " ")}: ${point.source.ref})` : ", with no reason given";
    return { status: "override", text: `Set on this fixture${why}`, value: own, source: null, statedFor: null };
  }
  const value = point ? loadPointQuantities(elements, point)[q] : type?.quantities?.[q];
  const fromType = type?.quantities?.[q] !== undefined;
  const raw: unknown = type ? (type as Readonly<Record<string, unknown>>)[q === "dfu" ? DRAINAGE_UNIT_BASIS_KEY : SUPPLY_UNIT_BASIS_KEY] : undefined;
  const basis = typeof raw === "string" ? parseFixtureUnitBasis(raw) : null;
  if (value !== undefined && !fromType) return { status: "not_stated", text: "From a load template; source not stated", value, source: null, statedFor: null };
  if (basis === null || typeof basis === "string") return value === undefined ? NONE : { status: "not_stated", text: "Not stated", value, source: null, statedFor: null };
  const statedFor = basis.values[q];
  const { document, edition, method, table } = basis;
  const source = { document, edition, method, table };
  const cite = `${document} ${edition}, ${table}, ${method}`;
  if (statedFor === undefined) return value === undefined ? NONE : { status: "not_stated", text: "Not stated", value, source: null, statedFor: null };
  if (value === statedFor) return { status: "stated", text: cite, value, source, statedFor };
  return { status: "stale", text: `Check: ${cite} was given for ${n2(statedFor)}${value === undefined ? ", and there is no value now" : ""}`, value: value ?? null, source, statedFor };
}
