import { convert, to, type Quantity, type UnitCode, type UnitFor } from "@permitzip/bim-units";
import {
  departsFromTable,
  elementsOfKind,
  occupancyOf,
  registeredVentilationReader,
  spacesOfZone,
  spacesOnLevel,
  VENTILATION_NOT_LOADED,
  VENTILATION_STANDARD_IDS,
  zonesOfSpace,
  type BimElement,
  type ElementId,
  type GoverningStandard,
  tableUnits,
  type BlockTableModel,
  type RenderedBlock,
  type Space,
  type SpaceOccupancy,
  type SpaceVentilation,
  type VentilationReader,
  type VentilationStandardId,
  type VentilationTableSpec,
  type Zone,
  type ZoneServingUnit,
  type ZoneVentilation,
} from "@permitzip/bim-kernel";
import { systemZoneReads } from "../calc/ventilation/system-zones";

/**
 * The live ventilation table (ROADMAP M1, KERNEL-REQUIREMENTS-MODEL §3.6): one
 * row per space (use, people, area, Rp, Ra, Vbz, Ez, Voz, exhaust, both
 * standards), then each zone's total and its serving unit's outdoor air
 * against what that unit's whole system needs. The same rows
 * feed the Ventilation panel, the sheet block and the agent.
 *
 * `renderVentilationTable` returns a `RenderedBlock` (text, unresolved,
 * dependsOn), so k4's hash, freeze-at-issue and "changed since" work on it
 * unchanged. Field blocks are text templates read from one subject and can't
 * repeat a line per space; this renderer is the table they lack. Until the
 * block spec can name a table, `ZONE_VENTILATION_TEMPLATE` prints one zone's
 * summary through the ordinary field block.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type VentilationScope = { readonly kind: "model" } | { readonly kind: "level"; readonly levelId: ElementId } | { readonly kind: "zone"; readonly zoneId: ElementId };

/** The zone purposes a ventilation table lists (ASHRAE 62.1 ventilation zones; HVAC thermal zones served by a unit). */
export const VENTILATION_ZONE_PURPOSES: ReadonlySet<Zone["purpose"]> = new Set(["ventilation", "thermal"]);

export interface VentilationTotals {
  readonly voz: Quantity<"flow_air"> | null;
  readonly exhaust: Quantity<"flow_air"> | null;
  /** Spaces that couldn't be calculated under this standard. */
  readonly missing: number;
}

export interface VentilationTable {
  readonly scope: VentilationScope;
  readonly governing: GoverningStandard | null;
  readonly spaces: readonly SpaceVentilation[];
  readonly zones: readonly ZoneVentilation[];
  /** Sum over the spaces. `voz` null when any space is missing (never a partial total). */
  readonly totals: Readonly<Record<VentilationStandardId, VentilationTotals>>;
  /**
   * The rooms whose typed count departs from (or can't be compared with) their use's table count, by space id. Each
   * prints both counts and a footnote with the reason and approval. Absent when there are none.
   */
  readonly overrides?: Readonly<Record<string, SpaceOccupancy>>;
  /** Set when there is nothing to show, in words. */
  readonly empty: string | null;
}

const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
const bySpace = (a: Space, b: Space): number => collator.compare(a.number, b.number) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byZone = (a: Zone, b: Zone): number => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The spaces and zones a scope covers, read from the space index (no model scan beyond the kind index). */
export function ventilationScopeMembers(elements: Elements, scope: VentilationScope): { readonly spaces: readonly Space[]; readonly zones: readonly Zone[] } {
  let spaces: Space[];
  let zones: Zone[];
  switch (scope.kind) {
    case "model":
      spaces = elementsOfKind(elements, "space");
      zones = elementsOfKind(elements, "zone").filter((z) => VENTILATION_ZONE_PURPOSES.has(z.purpose));
      break;
    case "level": {
      spaces = spacesOnLevel(elements, scope.levelId);
      const seen = new Map<ElementId, Zone>();
      for (const s of spaces) for (const z of zonesOfSpace(elements, s.id)) if (VENTILATION_ZONE_PURPOSES.has(z.purpose)) seen.set(z.id, z);
      zones = [...seen.values()];
      break;
    }
    case "zone": {
      const z = elements[scope.zoneId];
      zones = z?.kind === "zone" ? [z] : [];
      spaces = z?.kind === "zone" ? spacesOfZone(elements, z.id) : [];
      break;
    }
  }
  return { spaces: [...spaces].sort(bySpace), zones: [...zones].sort(byZone) };
}

function sum(values: ReadonlyArray<Quantity<"flow_air"> | null>): Quantity<"flow_air"> | null {
  let total = 0;
  for (const v of values) {
    if (v === null) return null;
    total += v;
  }
  return total as Quantity<"flow_air">;
}

/** The table for a scope, through `reader` (the registered engine by default). */
export function ventilationTableOf(elements: Elements, scope: VentilationScope, reader: VentilationReader | null = registeredVentilationReader()): VentilationTable {
  const members = ventilationScopeMembers(elements, scope);
  const noTotals = Object.fromEntries(VENTILATION_STANDARD_IDS.map((id) => [id, { voz: null, exhaust: null, missing: members.spaces.length }])) as Record<VentilationStandardId, VentilationTotals>;
  if (!reader) return { scope, governing: null, spaces: [], zones: [], totals: noTotals, empty: VENTILATION_NOT_LOADED };
  const spaces = members.spaces.flatMap((s) => {
    const r = reader.space(elements, s.id);
    return r ? [r] : [];
  });
  const zones = members.zones.flatMap((z) => {
    const r = reader.zone(elements, z.id);
    return r ? [r] : [];
  });
  const totals = Object.fromEntries(
    VENTILATION_STANDARD_IDS.map((id) => {
      const rows = spaces.map((s) => s.standards[id]);
      const missing = rows.filter((r) => r.status === "missing").length;
      const exhaust = rows.reduce((t, r) => t + (r.exhaust ?? 0), 0) as Quantity<"flow_air">;
      return [id, { voz: missing > 0 ? null : sum(rows.map((r) => r.voz)), exhaust: rows.some((r) => r.exhaust !== null) ? exhaust : null, missing }];
    }),
  ) as Record<VentilationStandardId, VentilationTotals>;
  const empty = spaces.length > 0 ? null : scope.kind === "zone" ? "This zone has no spaces yet. Add spaces to it in the Spaces panel." : "No spaces yet. Draw, trace or make spaces from rooms in the Spaces panel, then give each a use.";
  const overrides = Object.fromEntries(
    spaces.flatMap((s): Array<[string, SpaceOccupancy]> => {
      const o = occupancyOf(elements, s.spaceId);
      return o && departsFromTable(o) ? [[s.spaceId, o]] : [];
    }),
  );
  return { scope, governing: spaces[0]?.governing ?? zones[0]?.governing ?? null, spaces, zones, totals, ...(Object.keys(overrides).length > 0 ? { overrides } : {}), empty };
}

// ------------------------------------------------------------------ text

export const VENTILATION_TABLE_TITLE = "VENTILATION: OUTDOOR AIR AND EXHAUST";
/** Rows a sheet block prints before saying how many more there are. */
export const VENTILATION_TABLE_MAX_ROWS = 60;

const n = (v: number | null, digits = 0): string => (v === null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: digits }));

/**
 * The units a ventilation table prints in: cfm, ft², cfm/person and cfm/ft²,
 * read through the shared pairing rule, so a metric model prints L/s, m²,
 * L/s/person and L/s·m². `word` is the airflow unit in running text
 * (`cfm` / `L/s`).
 */
export interface VentilationUnits {
  readonly flow: UnitFor<"flow_air">;
  readonly area: UnitCode;
  readonly perPerson: UnitFor<"airflow_per_person">;
  readonly perArea: UnitFor<"airflow_per_area">;
  readonly word: string;
  readonly areaSymbol: string;
  readonly header: string;
}

const HEADER = "Space | Use | Area | People | Rp cfm/person | Ra cfm/ft² | Vbz cfm | Ez | Voz cfm | Exhaust cfm | Voz by standard";

/** The ventilation units for `model`; with none, the US units the table always printed. */
export function ventilationUnits(model?: BlockTableModel): VentilationUnits {
  const unitOf = tableUnits(model ?? { elements: {} });
  const flow = unitOf("cfm", "flow_air", 0);
  if (flow.same) return { flow: "cfm", area: "ft2", perPerson: "cfm/occ", perArea: "cfm/ft2", word: "cfm", areaSymbol: "ft²", header: HEADER };
  const area = unitOf("ft2", "area", 0);
  const perPerson = unitOf("cfm/occ", "airflow_per_person", 2);
  const perArea = unitOf("cfm/ft2", "airflow_per_area", 2);
  const header = `Space | Use | Area | People | Rp ${perPerson.symbol} | Ra ${perArea.symbol} | Vbz ${flow.symbol} | Ez | Voz ${flow.symbol} | Exhaust ${flow.symbol} | Voz by standard`;
  return { flow: flow.unit, area: area.unit, perPerson: perPerson.unit, perArea: perArea.unit, word: flow.symbol, areaSymbol: area.symbol, header };
}

const US = ventilationUnits();
const air = (v: Quantity<"flow_air"> | null | undefined, u: VentilationUnits): string => (v === null || v === undefined ? "—" : n(to(v, u.flow)));
const SHORT: Readonly<Record<VentilationStandardId, string>> = { imc: "IMC", ashrae_62_1: "62.1" };

/** What a row prints beside its numbers when it has a footnote: the People cell whole, and a mark after Ez. */
export interface VentilationRowNotes {
  readonly people?: string;
  readonly ez?: string;
}

/** "[2] 103 Gym: ..." for each entered count and stored Ez, numbered down the table. */
function footnotes(table: VentilationTable, spaces: readonly SpaceVentilation[]): { readonly lines: readonly string[]; readonly of: (r: SpaceVentilation) => VentilationRowNotes } {
  const lines: string[] = [];
  const bySpace = new Map<string, VentilationRowNotes>();
  const add = (r: SpaceVentilation, text: string): string => {
    const mark = `[${lines.length + 1}]`;
    lines.push(`${mark} ${r.label}: ${text}`);
    return ` ${mark}`;
  };
  for (const r of spaces) {
    const o = table.overrides?.[r.spaceId];
    const cases = r.standards[r.governing.standard].ezCases;
    const people = o ? `${n(r.occupants)}${o.tablePeople === null ? "" : ` (table ${n(o.tablePeople)})`}${add(r, o.statement)}` : undefined;
    const one = (name: string, c: { readonly ez: number; readonly reason: string | null }): string => `${name} ${n(c.ez, 2)}${c.reason === null ? " (default)" : ` (${c.reason})`}`;
    const ez = cases ? add(r, `Ez ${one("cooling", cases.cooling)}, ${one("heating", cases.heating)}. ${cases.cooling.ez === cases.heating.ez ? "Both give the same outdoor air" : `${cases.governing === "heating" ? "Heating" : "Cooling"} supply governs`}.`) : undefined;
    if (people !== undefined || ez !== undefined) bySpace.set(r.spaceId, { ...(people !== undefined ? { people } : {}), ...(ez !== undefined ? { ez } : {}) });
  }
  return { lines, of: (r) => bySpace.get(r.spaceId) ?? {} };
}

/** One printed line per space: "101 Dining | Restaurant dining rooms | 1,000 ft² | 70 | 7.5 | 0.18 | 705 | 1 | 705 | — | IMC 705 / 62.1 705". */
export function ventilationRowText(r: SpaceVentilation, u: VentilationUnits = US, notes: VentilationRowNotes = {}): string {
  const g = r.standards[r.governing.standard];
  const area = r.areaM2 === null ? null : convert(r.areaM2, "m2", u.area);
  const head = `${r.label} | ${r.useName ?? "no use"} | ${n(area, u.area === "ft2" ? 0 : 1)} ${u.areaSymbol} | ${notes.people ?? n(r.occupants)}`;
  if (g.status === "missing") return `${head} | can't calculate (${g.label}): ${g.reasons.join(" ")}`;
  const rp = g.rp ? n(to(g.rp.value, u.perPerson), 2) : "—";
  const ra = g.ra ? n(to(g.ra.value, u.perArea), 2) : "—";
  const both = VENTILATION_STANDARD_IDS.map((id) => `${SHORT[id]} ${air(r.standards[id].voz, u)}`).join(" / ");
  return `${head} | ${rp} | ${ra} | ${air(g.vbz, u)} | ${n(to(g.ez.value, "1"), 2)}${notes.ez ?? ""} | ${air(g.voz, u)} | ${air(g.exhaust, u)} | ${both}`;
}

const VERDICT = { meets: "enough", short: "SHORT", unknown: "not compared" } as const;

/** What a unit's outdoor air is compared with: "840", "at least 840", or "840 (946 with warm supply air)". */
function unitNeedText(unit: ZoneServingUnit, u: VentilationUnits): string {
  if (unit.required === undefined || unit.required === null) return "—";
  // Two numbers that print the same but aren't need one more decimal to show why the unit is short.
  const same = (oa: Quantity<"flow_air"> | null | undefined, need: Quantity<"flow_air">): boolean => oa != null && air(oa, u) === air(need, u);
  const close = unit.comparison === "short" && (same(unit.outdoorAir, unit.required) || same(unit.outdoorAirWarm, unit.requiredWarm ?? unit.required));
  const one = (v: Quantity<"flow_air">): string => (close ? n(to(v, u.flow), 1) : air(v, u));
  return `${unit.requiredAtLeast ? "at least " : ""}${one(unit.required)}${unit.requiredWarm ? ` (${one(unit.requiredWarm)} with warm supply air)` : ""}`;
}

/** "900", or "900 (700 with warm supply air)" for a unit that states another for heating. */
const unitOutdoorAirText = (unit: ZoneServingUnit, u: VentilationUnits): string => `${air(unit.outdoorAir, u)}${unit.outdoorAirWarm !== undefined ? ` (${air(unit.outdoorAirWarm, u)} with warm supply air)` : ""}`;

export function ventilationZoneText(z: ZoneVentilation, u: VentilationUnits = US): string {
  const g = z.standards[z.governing.standard];
  const both = VENTILATION_STANDARD_IDS.map((id) => `${SHORT[id]} ${air(z.standards[id].voz, u)}`).join(" / ");
  const s = z.servedBy;
  const needs = s ? unitNeedText(s, u) : "—";
  const unit = s ? `; ${s.mark} outdoor air ${unitOutdoorAirText(s, u)} ${u.word}${s.outdoorAir === null && s.outdoorAirWarm === undefined ? "" : `, ${VERDICT[s.comparison]}`}${needs === "—" ? "" : `, needs ${needs} ${u.word}`}` : "; no serving unit";
  const missing = g.missing.length > 0 ? ` (${g.missing.length} space${g.missing.length === 1 ? "" : "s"} can't be calculated)` : "";
  return `${z.name}: total Voz ${air(g.voz, u)} ${u.word}${missing} (${both})${unit}. ${z.systemNote}`;
}

/** The zones and their units as a second table under the rooms', then one line for each unit on how its need was found. */
function zoneLines(zones: readonly ZoneVentilation[], u: VentilationUnits): { readonly rows: readonly string[]; readonly notes: readonly string[] } {
  if (zones.length === 0) return { rows: [], notes: [] };
  const rows = zones.map((z) => {
    const s = z.servedBy;
    const both = VENTILATION_STANDARD_IDS.map((id) => `${SHORT[id]} ${air(z.standards[id].voz, u)}`).join(" / ");
    const result = !s ? "no serving unit" : s.outdoorAir === null && s.outdoorAirWarm === undefined ? "outdoor air not stated" : VERDICT[s.comparison];
    return `${z.name} | ${air(z.standards[z.governing.standard].voz, u)} | ${both} | ${s?.mark ?? "—"} | ${s ? unitOutdoorAirText(s, u) : "—"} | ${s ? unitNeedText(s, u) : "—"} | ${result}`;
  });
  const missing = zones.flatMap((z) => {
    const count = z.standards[z.governing.standard].missing.length;
    return count > 0 ? [`${z.name}: ${count} space${count === 1 ? "" : "s"} can't be calculated, so the zone has no total.`] : [];
  });
  return {
    rows: ["Section: Zones and their units", `Zone | Total Voz ${u.word} | Voz by standard | Unit | Unit outdoor air ${u.word} | Unit needs ${u.word} | Result`, ...rows],
    notes: [...missing, ...new Set(zones.map((z) => z.systemNote))],
  };
}

/** The table as printed lines (deterministic for the same elements), in `u` (US units by default). */
export function ventilationTableLines(table: VentilationTable, u: VentilationUnits = US): string[] {
  if (table.empty) return [table.empty];
  const lines = [table.governing?.text ?? "", u.header];
  const shown = table.spaces.slice(0, VENTILATION_TABLE_MAX_ROWS);
  const notes = footnotes(table, shown);
  for (const r of shown) lines.push(ventilationRowText(r, u, notes.of(r)));
  const zones = zoneLines(table.zones, u);
  lines.push(...zones.rows);
  if (table.spaces.length > shown.length) lines.push(`… and ${table.spaces.length - shown.length} more spaces. Use a schedule of spaces for the whole list.`);
  lines.push(...zones.notes);
  const g = table.governing?.standard ?? "imc";
  const t = table.totals[g];
  lines.push(t.voz === null ? `Total: ${t.missing} space${t.missing === 1 ? "" : "s"} can't be calculated yet, so there is no total.` : `Total outdoor air ${air(t.voz, u)} ${u.word}; exhaust ${air(t.exhaust, u)} ${u.word} (${table.spaces[0]?.standards[g].label ?? ""}).`);
  lines.push(...notes.lines);
  lines.push("Rates: IMC 2021 Table 403.3.1.1 and ASHRAE 62.1-2019 Table 6-1 via the space-use library (not verified against a code library record).");
  return lines.filter((l) => l !== "");
}

function dependencies(elements: Elements, table: VentilationTable, scope: VentilationScope): ElementId[] {
  const out = new Set<ElementId>();
  if (scope.kind === "level") out.add(scope.levelId);
  if (scope.kind === "zone") out.add(scope.zoneId);
  for (const s of table.spaces) {
    out.add(s.spaceId);
    const space = elements[s.spaceId];
    if (space?.kind === "space" && space.bounds.kind === "rooms") for (const r of space.bounds.roomIds) out.add(r);
  }
  const units = new Set<ElementId>();
  for (const z of table.zones) {
    out.add(z.zoneId);
    if (z.servedBy) {
      out.add(z.servedBy.id);
      const unit = elements[z.servedBy.id];
      if (unit?.kind === "part") out.add(unit.typeId);
      if (unit && !units.has(unit.id)) {
        units.add(unit.id);
        // Its verdict covers its whole system: every room it serves, and what else supplies them.
        for (const id of systemZoneReads(elements, unit.id)) out.add(id);
      }
    }
  }
  return [...out].sort();
}

/** The table as a block value: text, what couldn't be calculated, and every element it read. */
export function renderVentilationTable(model: BlockTableModel, spec: VentilationTableSpec, reader: VentilationReader | null = registeredVentilationReader()): RenderedBlock {
  const table = ventilationTableOf(model.elements, spec.scope, reader);
  const unresolved = table.empty && !reader ? ["ventilation"] : table.spaces.filter((s) => s.standards[s.governing.standard].status === "missing").map((s) => s.label);
  return { text: ventilationTableLines(table, ventilationUnits(model)).join("\n"), unresolved, dependsOn: dependencies(model.elements, table, spec.scope) };
}

/**
 * One zone's ventilation summary as an ordinary field block (subject: the
 * zone). Renders with k4's existing block machinery once the ventilation
 * field provider is registered.
 */
export const ZONE_VENTILATION_TEMPLATE = [
  "{name}: outdoor air {ventilation.oa_required_cfm} cfm ({ventilation.governing} governs)",
  "IMC {ventilation.imc_oa_cfm} cfm · ASHRAE 62.1 {ventilation.ashrae_oa_cfm} cfm · exhaust {ventilation.exhaust_cfm|—} cfm",
  "{served_by|No serving unit}: outdoor air {ventilation.unit_oa_cfm|—} cfm",
  "{ventilation.basis}",
].join("\n");
export const ZONE_VENTILATION_TITLE = "ZONE VENTILATION";
