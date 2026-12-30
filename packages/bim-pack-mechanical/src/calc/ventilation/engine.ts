import { convert, qty, type Quantity } from "@permitzip/bim-units";
import { elementsOfKind, pinnedUse, spaceBasis, spaceLabel, spaceMeasure, spacesOfZone, type BimElement, type ElementId, type Space } from "@permitzip/bim-kernel";
import { contribute, type ErasedContribution } from "@permitzip/bim-kernel/packs";
import {
  OUTDOOR_AIR_READER_POINT,
  ventilationTableOf,
  VENTILATION_STANDARD_IDS,
  type GoverningStandard,
  type SpaceStandardVentilation,
  type SpaceVentilation,
  type VentilationReader,
  type VentilationScope,
  type VentilationStandardId,
  type VentilationTable,
  type ZoneServingUnit,
  type ZoneStandardVentilation,
  type ZoneVentilation,
} from "./kernel-seam";
import { storedEz, type StoredEz } from "../../fields/ventilation-inputs";
import { evaluateMultiZoneSystemFromModel, type MultiZoneVentilationResult } from "./multi-zone";
import { useRowCite, ventilateUnderStandard, type SpaceVentilationOverrides, type VentilationUseRow, type VentilationUseSource } from "./space";
import { servedAirZone, servedAirZonesOf } from "./system-zones";
import { DEFAULT_EZ, resolveGoverningStandard, standardCite, VENTILATION_PACK_VERSION, VENTILATION_STANDARDS } from "./standards";

/**
 * Outdoor air on a model's spaces and zones, incrementally. A space's result
 * depends only on its area (from the space index), its occupants, its pinned
 * use and its overrides; it is kept against a fingerprint of exactly those,
 * so any read after an unrelated edit returns the kept value. `advance`
 * re-checks only the spaces a command changed (and the spaces built on a
 * changed room), the way the requirements engine moves along by changed ids.
 * Zones sum their spaces' kept results on read, and a zone's serving unit is
 * compared by the multi-zone calculation, so the two never disagree.
 */

type Elements = Readonly<Record<string, BimElement>>;
type SpaceCore = Omit<SpaceVentilation, "governing">;

interface ServingUnit {
  readonly unit: ZoneServingUnit;
  readonly note: string;
}

export interface VentilationEngineOptions {
  readonly uses: VentilationUseSource;
  /** Which standard is marked governing. Absent: IMC by default, said so. */
  readonly governing?: GoverningStandard;
  /** Per space id. Each carries its reason. */
  readonly overrides?: Readonly<Record<string, SpaceVentilationOverrides>>;
}

/** What a space's stored Ez values read as in the inputs list ("Ez cooling 1 (default), heating 0.8 (warm ceiling supply): heating governs"). */
export function ezCasesText(stored: StoredEz): string {
  const one = (name: string, v: StoredEz["cooling"]): string => `${name} ${v ? `${v.value} (${v.reason || "no reason given"})` : `${DEFAULT_EZ} (default, none stored)`}`;
  const governs = (stored.heating?.value ?? DEFAULT_EZ) < (stored.cooling?.value ?? DEFAULT_EZ) ? "heating" : "cooling";
  return `Ez ${one("cooling", stored.cooling)}, ${one("heating", stored.heating)}: ${governs} governs`;
}

const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const fmtFt2 = (m2: number): string => WHOLE.format(convert(m2, "m2", "ft2"));

export class VentilationEngine implements VentilationReader {
  readonly id = `bim-calc ventilation ${VENTILATION_PACK_VERSION} (${VENTILATION_STANDARDS.imc.label}, ${VENTILATION_STANDARDS.ashrae_62_1.label})`;
  readonly governing: GoverningStandard;
  private readonly uses: VentilationUseSource;
  private readonly overrides: Readonly<Record<string, SpaceVentilationOverrides>>;
  private readonly kept: Map<ElementId, { readonly key: string; readonly value: SpaceCore }>;
  private readonly fingerprints = new WeakMap<Space, { readonly areaM2: number | null; readonly key: string }>();
  private readonly counter: { evaluations: number };
  private readonly servingUnits = new WeakMap<Elements, Map<ElementId, ServingUnit>>();

  constructor(opts: VentilationEngineOptions, shared?: { readonly kept: Map<ElementId, { readonly key: string; readonly value: SpaceCore }>; readonly counter: { evaluations: number } }) {
    this.uses = opts.uses;
    this.governing = opts.governing ?? resolveGoverningStandard();
    this.overrides = opts.overrides ?? {};
    this.kept = shared?.kept ?? new Map<ElementId, { readonly key: string; readonly value: SpaceCore }>();
    this.counter = shared?.counter ?? { evaluations: 0 };
  }

  /** How many space evaluations have run (tests and the perf case prove an edit re-evaluates one space). */
  get evaluations(): number {
    return this.counter.evaluations;
  }

  /** The same kept results with another standard marked governing (the engineer's switch). Nothing is recomputed. */
  withGoverning(governing: GoverningStandard): VentilationEngine {
    return new VentilationEngine({ uses: this.uses, governing, overrides: this.overrides }, { kept: this.kept, counter: this.counter });
  }

  /** The library row a space's use reads now, or null when it has none here (no use, another library, or a row that changed since it was pinned). */
  useRowOf(space: Space): VentilationUseRow | null {
    if (!space.use || space.use.libraryId !== this.uses.libraryId) return null;
    const row = this.uses.get(space.use.useId) ?? null;
    const pinned = pinnedUse(space);
    if (!row || (pinned?.revision !== undefined && pinned.revision !== row.revision)) return null;
    return row;
  }

  private fingerprint(space: Space, areaM2: number | null): string {
    const hit = this.fingerprints.get(space);
    if (hit && hit.areaM2 === areaM2) return hit.key;
    const use = pinnedUse(space);
    const ez = storedEz(space);
    const key = JSON.stringify([areaM2 === null ? null : Math.round(areaM2 * 1e6), space.occupants ?? null, space.use?.libraryId ?? null, space.use?.useId ?? null, use?.revision ?? null, use?.occupantsPerM2 ?? null, this.overrides[space.id] ?? null, spaceLabel(space), ...(ez ? [ez] : [])]);
    this.fingerprints.set(space, { areaM2, key });
    return key;
  }

  private evaluate(elements: Elements, space: Space): SpaceCore {
    this.counter.evaluations += 1;
    const basis = spaceBasis(elements, space);
    const pinned = pinnedUse(space);
    const label = spaceLabel(space);
    const inputs: string[] = [basis.areaM2 === null ? "area: not drawn yet" : `area ${fmtFt2(basis.areaM2)} ft² from the ${space.bounds.kind === "rooms" ? "rooms it covers" : "outline"}`];
    const useName = pinned?.name ?? null;
    let row: VentilationUseRow | null = null;
    let why: string | null = null;
    if (!space.use) why = "No use set. Pick what the space is used for in the Spaces panel.";
    else if (space.use.libraryId !== this.uses.libraryId) why = `Its use comes from the library "${space.use.libraryId}", which isn't loaded here (${this.uses.libraryId} is). Set the use again.`;
    else {
      row = this.uses.get(space.use.useId) ?? null;
      if (!row) why = `The use "${useName ?? space.use.useId}" isn't in the space-use library any more. Pick another use.`;
      else if (pinned?.revision !== undefined && pinned.revision !== row.revision) {
        why = `The library's "${row.name}" row changed since this use was set (pinned revision ${pinned.revision}, now ${row.revision}). Set the use again to take the new rates.`;
        row = null;
      }
    }
    if (row) inputs.push(`use ${row.name} (${this.uses.libraryId}, revision ${row.revision})`);
    if (row?.recirculation) {
      const limit = row.recirculation;
      inputs.push(`recirculation: ${limit.maxSupplyFraction === 0 ? "none of its air may be recirculated to other rooms" : `at most ${Math.round(limit.maxSupplyFraction * 1000) / 10}% of a supply airstream shared with other rooms may be its air`} (${useRowCite(limit.cite).text})`);
    }
    if (basis.occupants === null) inputs.push("occupants: none typed and no default density");
    else if (basis.occupantsBasis === "typed") inputs.push(`occupants ${basis.occupants} (typed)`);
    else inputs.push(`occupants ${basis.occupants} from the use's default density${row?.occupantsPer1000Ft2 ? ` of ${row.occupantsPer1000Ft2.value} per 1,000 ft² (${row.occupantsPer1000Ft2.cite.code}${row.occupantsPer1000Ft2.cite.edition ? ` ${row.occupantsPer1000Ft2.cite.edition}` : ""} ${row.occupantsPer1000Ft2.cite.clause})` : ""}`);
    const stored = storedEz(space);
    const given = this.overrides[space.id];
    const overrides = stored ? { ...given, ezCases: stored } : given;
    if (overrides?.ez) inputs.push(`Ez ${overrides.ez.value} (override: ${overrides.ez.reason})`);
    else if (stored) inputs.push(ezCasesText(stored));

    const standards = Object.fromEntries(
      VENTILATION_STANDARD_IDS.map((id): [VentilationStandardId, SpaceStandardVentilation] => {
        if (!row) return [id, missingStandard(id, why ?? "The use can't be read.")];
        return [id, ventilateUnderStandard(id, { useName: row.name, areaM2: basis.areaM2, occupants: basis.occupants, row, ...(overrides ? { overrides } : {}) })];
      }),
    ) as Record<VentilationStandardId, SpaceStandardVentilation>;
    return { spaceId: space.id, label, useName, areaM2: basis.areaM2, occupants: basis.occupants, occupantsBasis: basis.occupantsBasis, standards, inputs };
  }

  private core(elements: Elements, space: Space): SpaceCore {
    const areaM2 = spaceMeasure(elements, space.id)?.areaM2 ?? null;
    const key = this.fingerprint(space, areaM2);
    const hit = this.kept.get(space.id);
    if (hit && hit.key === key) return hit.value;
    const value = this.evaluate(elements, space);
    this.kept.set(space.id, { key, value });
    return value;
  }

  space(elements: Elements, spaceId: ElementId): SpaceVentilation | null {
    const space = elements[spaceId];
    if (space?.kind !== "space") return null;
    return { ...this.core(elements, space), governing: this.governing };
  }

  zone(elements: Elements, zoneId: ElementId): ZoneVentilation | null {
    const zone = this.zoneTotals(elements, zoneId);
    if (!zone) return null;
    const servedBy = this.servingUnit(elements, zoneId);
    return { ...zone, servedBy: servedBy?.unit ?? null, systemNote: servedBy?.note ?? NO_UNIT };
  }

  private zoneTotals(elements: Elements, zoneId: ElementId): ZoneVentilation | null {
    const zone = elements[zoneId];
    if (zone?.kind !== "zone") return null;
    const spaces = spacesOfZone(elements, zone.id).map((s) => this.core(elements, s));
    const standards = Object.fromEntries(VENTILATION_STANDARD_IDS.map((id) => [id, zoneStandard(id, spaces)])) as Record<VentilationStandardId, ZoneStandardVentilation>;
    return { zoneId: zone.id, name: zone.name, spaceIds: spaces.map((s) => s.spaceId), standards, governing: this.governing, servedBy: null, systemNote: "" };
  }

  /** The unit's outdoor air against its whole system's need, from the multi-zone calculation. One run per unit and model state. */
  private servingUnit(elements: Elements, zoneId: ElementId): ServingUnit | null {
    const zone = elements[zoneId];
    const unit = zone?.kind === "zone" && servedAirZone(zone) ? elements[zone.servedBy] : undefined;
    if (!unit) return null;
    let units = this.servingUnits.get(elements);
    if (!units) this.servingUnits.set(elements, (units = new Map<ElementId, ServingUnit>()));
    const kept = units.get(unit.id);
    if (kept) return kept;
    // The calculation reads rooms and zone totals here, never `zone`, which would ask for the unit again.
    const reader: VentilationReader = { id: this.id, space: (els, id) => this.space(els, id), zone: (els, id) => this.zoneTotals(els, id) };
    const standard = this.governing.standard;
    const system = evaluateMultiZoneSystemFromModel(elements, unit.id, { engine: reader, standard });
    const flow = (cfm: number | null | undefined): Quantity<"flow_air"> | null => (cfm === null || cfm === undefined ? null : qty("flow_air", cfm, "cfm"));
    const check = system.unitCheck;
    const zoneCount = servedAirZonesOf(elements, unit.id).length;
    const found: ServingUnit = {
      unit: {
        id: unit.id,
        mark: system.systemLabel,
        outdoorAir: flow(system.unitOutdoorAirCfm),
        ...(check?.heating ? { outdoorAirWarm: qty("flow_air", check.heating.outdoorCfm, "cfm") } : {}),
        zoneCount,
        // The zone table shows an unsettled comparison as "not compared", with the reason in systemNote.
        comparison: system.unitComparison === "insufficient_data" ? "unknown" : system.unitComparison,
        required: flow(check?.coolVotCfm),
        ...(check?.warmVotCfm !== undefined && check.warmVotCfm !== check.coolVotCfm ? { requiredWarm: flow(check.warmVotCfm) } : {}),
        ...(check?.atLeast ? { requiredAtLeast: true as const } : {}),
      },
      note: systemNote(system, zoneCount, VENTILATION_STANDARDS[standard]),
    };
    units.set(unit.id, found);
    return found;
  }

  /** Re-check the spaces a command changed; returns the ones whose result was recomputed. */
  advance(elements: Elements, changedIds: Iterable<string>): { readonly recomputed: readonly ElementId[] } {
    const candidates = new Set<ElementId>();
    let rooms: Set<string> | null = null;
    for (const id of changedIds) {
      const el = elements[id];
      if (el?.kind === "space") candidates.add(el.id);
      else if (!el) this.kept.delete(id as ElementId);
      else if (el.kind === "room") (rooms ??= new Set()).add(id);
    }
    if (rooms) for (const s of this.spacesOnRooms(elements, rooms)) candidates.add(s);
    const recomputed: ElementId[] = [];
    for (const id of candidates) {
      const space = elements[id];
      if (space?.kind !== "space") continue;
      const n = this.counter.evaluations;
      this.core(elements, space);
      if (this.counter.evaluations > n) recomputed.push(id);
    }
    return { recomputed: recomputed.sort() };
  }

  private spacesOnRooms(elements: Elements, rooms: ReadonlySet<string>): ElementId[] {
    // A room edit is rare; spaces built on rooms are found from the space kind index.
    return elementsOfKind(elements, "space")
      .filter((s) => s.bounds.kind === "rooms" && s.bounds.roomIds.some((r) => rooms.has(r)))
      .map((s) => s.id);
  }

  table(elements: Elements, scope: VentilationScope): VentilationTable {
    return ventilationTableOf(elements, scope, this);
  }
}

function missingStandard(id: VentilationStandardId, reason: string): SpaceStandardVentilation {
  const s = VENTILATION_STANDARDS[id];
  return { standard: id, label: s.label, status: "missing", reasons: [reason], rp: null, ra: null, ez: { value: qty("ratio", DEFAULT_EZ, "1"), from: "default", cite: standardCite(s, "ez", "ceiling supply of cool air") }, vbz: null, voz: null, exhaust: null, exhaustReason: reason, arithmetic: null, cites: [] };
}

function zoneStandard(id: VentilationStandardId, spaces: readonly SpaceCore[]): ZoneStandardVentilation {
  const missing: Array<{ spaceId: ElementId; label: string; reason: string }> = [];
  let voz = 0;
  let exhaust = 0;
  let anyExhaust = false;
  for (const s of spaces) {
    const r = s.standards[id];
    if (r.status === "missing" || r.voz === null) missing.push({ spaceId: s.spaceId, label: s.label, reason: r.reasons.join(" ") });
    else voz += r.voz;
    if (r.exhaust !== null) {
      exhaust += r.exhaust;
      anyExhaust = true;
    }
  }
  return { standard: id, label: VENTILATION_STANDARDS[id].label, voz: missing.length > 0 || spaces.length === 0 ? null : (voz as Quantity<"flow_air">), exhaust: anyExhaust ? (exhaust as Quantity<"flow_air">) : null, missing };
}

const NO_UNIT = "Assign a thermal or ventilation zone to equipment in the Spaces panel to compare its outdoor air.";

/** How the unit's need was worked out, and why it wasn't compared when it wasn't. Its numbers print beside it, in the model's units. */
function systemNote(system: MultiZoneVentilationResult, zoneCount: number, s: (typeof VENTILATION_STANDARDS)[VentilationStandardId]): string {
  const mark = system.systemLabel;
  const check = system.unitCheck;
  const how = system.isSingleZone
    ? `${mark} serves ${zoneCount === 1 ? "this zone only" : "one ventilation zone"}: single-zone system, Vot = Voz (${s.code} ${s.edition} ${s.clauses.singleZone}).`
    : system.ev !== null && !check?.atLeast
      ? `${mark} serves ${system.zones.length} ventilation zones: Vot = Vou / Ev, with Ev ${Math.round(system.ev * 1000) / 1000} and D ${system.occupantDiversityD} (${s.code} ${s.edition} ${s.clauses.multiZone}).`
      : `${mark} serves several ventilation zones, so it needs Vot = Vou / Ev (${s.code} ${s.edition} ${s.clauses.multiZone}).`;
  const least = check?.atLeast ? ["Its need here is only the uncorrected outdoor air Vou, the least it can be: the rooms' supply airflows don't give Ev."] : [];
  const undecided = system.unitOutdoorAirCfm === null && !check?.heating ? [] : (check?.undecided ?? []);
  // The table prints one verdict for the unit. With two airflows, say which of them it is.
  const heating = check?.heating && check.heating.comparison !== "unknown" ? [`Its outdoor air for heating is ${check.heating.comparison === "short" ? "short of" : "enough for"} the need with warm supply air.`] : [];
  return [how, ...(system.zoningNotes ?? []), ...least, ...heating, ...undecided].join(" ");
}

/**
 * The engine as a row of the kernel's `OUTDOOR_AIR_READER_POINT`: a pack (the
 * Mechanical pack, through `@permitzip/bim-first-party`) contributes it, and
 * every space and zone field, the Ventilation panel and the table block of a
 * model whose set holds that pack read through it.
 */
export function ventilationReaderContribution(engine: VentilationEngine): ErasedContribution {
  return contribute(OUTDOOR_AIR_READER_POINT, [engine]);
}
