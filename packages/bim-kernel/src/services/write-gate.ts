import { isReadonlyArray } from "../is-readonly-array";
import { sameCanonicalJson } from "../canonical";
import { PARTS_SAVED_SLIDER_FEATURE, savedSliderProblem, sliderOwners, storedSliderParentRef } from "../straight-slider";
import { PARTS_SAVED_OPERATIONS_FEATURE } from "../saved-operations";
import { refuse, registerEditHook } from "../command-core";
import { stepAllowed, writerReads, type SchemaStep } from "../schema-version/registry";
import { legacyLinkShape, type ServiceLink } from "../connections/types";
import { isHungHosting, PARTS_HUNG_HOSTING_FEATURE, LEGACY_PART_CONNECTOR_LIMIT, LEGACY_PART_GEOMETRY_LIMIT, PARTS_EXTENDED_CONNECTORS_FEATURE, PARTS_EXTENDED_GEOMETRY_FEATURE, hasMeasuredIfcSource, PARTS_IFC_MEASURED_GEOMETRY_FEATURE, PARTS_DATUM_FRAMES_FEATURE, PARTS_SUPPORT_SOLIDS_FEATURE, marksSupports, storedFormulas, type PartConnector } from "../parts";
import type { BimElement, ElementId, PartTypeElement } from "../types";
import { PARTS_FORMULA_INVERSE_TRIG_FEATURE, usesInverseTrig } from "../part-model/formula";
import { activeServiceRegistry, connectorDomainIds, isBearingPort, isMemberPort, isKnownLoadService, isKnownSystemKind, loadServiceIds, serviceLabel, serviceWriteFeature, systemKindIds, type ServiceRegistry } from "./registry";
import { peerReads } from "../elements/feature";
import { CONNECTOR_END_TYPES_FEATURE, CONNECTOR_ROLE_FEATURE, LINKS_DESIGN_FEATURE, PARTS_CONNECTOR_DISPOSITIONS_FEATURE, PARTS_CONNECTOR_VALUES_FEATURE } from "./types";
import { BUILTIN_CONNECTOR_IDS, BUILTIN_SERVICES, BUILTIN_SYSTEM_KIND_IDS } from "./builtin";
import { BUILTIN_LIBRARY_VERSION } from "../library/builtin";
import { GEOMETRY_PART_SKIN_1_FEATURE, GEOMETRY_PART_SKIN_2_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE } from "../part-model/schema-2";
import { GEOMETRY_PART_MECHANISM_1_FEATURE, isPartModel3, isSolidProgramModel, partModelHasFileSkins, partModelHasSkins } from "../part-model/schema-3";
import { PARTS_POSITION_VALUES_FEATURE } from "../part-model/clearance";
import { hasEmissionFields, MATERIALS_EMISSION_FEATURE } from "../materials/material-fields";
import { MATERIALS_PAINT_2_FEATURE } from "../materials/painting";
import { materialsNeedPaint2, PARTS_MATERIALS_FEATURE } from "../materials/part-materials";
import { PARTS_INTERACTION_GRIPS_FEATURE } from "../part-model/grips";
import { PARTS_BEHAVIORS_FEATURE } from "../part-model/behaviors";
import { interactionNeedsFeature2, interactionNeedsFeature3, PARTS_INTERACTIONS_2_FEATURE, PARTS_INTERACTIONS_3_FEATURE, PARTS_INTERACTIONS_FEATURE } from "../part-model/interactions";

/**
 * Writers validate services at command time (MIGRATION-PLAN §3, §6
 * "Services"): every command's `finish` runs this hook over the records it
 * touched. A service id a record did not carry before must be a row of the
 * registry, and a row new to that view (grease waste as a system) is written
 * only when the peer advertises the row's feature, through the same upgrade
 * policy gated record steps use (`schema-version/registry.ts`). Ids a record
 * already carried pass untouched, so a newer peer's kind round-trips.
 *
 * Undo restores stored records exactly and is decided with no upgrades.
 * Capability checks stand aside, but undo cannot strand a saved slider.
 */

/** Probe the upgrade policy for one feature through its public step check. A null feature answers "not inside undo". */
function probe(feature: string | null): SchemaStep {
  return { kind: "mep_system", from: 1, to: 2, name: `services:${feature ?? "ungated"}`, feature };
}

/** Whether the command being decided may write a shape gated on `feature`: the server advertised it (client) or every peer did (server). */
export function peerReadsServiceFeature(feature: string): boolean {
  return stepAllowed(probe(feature));
}

function decidingUndo(): boolean {
  return !stepAllowed(probe(null));
}

let gateRegistry: ServiceRegistry | null = null;

/** The registry writes are checked against: a firm's when a host wrapped the command, else the model's pack set in force (built-ins outside any). */
const registryInForce = (): ServiceRegistry => gateRegistry ?? activeServiceRegistry();

/** Decide `fn` against a firm's registry (`withFirmServices`), so its `firm:` rows are writable. */
export function withServiceRegistry<T>(registry: ServiceRegistry, fn: () => T): T {
  const previous = gateRegistry;
  gateRegistry = registry;
  try {
    return fn();
  } finally {
    gateRegistry = previous;
  }
}

type View = "system" | "load";

function servicesOf(el: BimElement | undefined, out: Map<string, View>): void {
  if (!el) return;
  switch (el.kind) {
    case "mep_system":
      out.set(el.systemKind, "system");
      return;
    case "part_type": {
      const reg = el.definition.source.kind === "builtin" ? registryInForce() : null;
      for (const c of el.definition.connectors) {
        if (isBearingPort(c, registryInForce())) continue;
        if (reg && !reg.rows.some((r) => r.asSystem && r.connector === c.domain)) continue;
        out.set(c.systemKind, "system");
      }
      return;
    }
    case "load_point":
      if (el.service !== undefined) out.set(el.service, "load");
      return;
    case "service_catalog": {
      // Add-on catalog record types (round 12): read their system lists by name, tolerant of shape.
      const e: object = el.entry;
      const type = "type" in e ? e.type : undefined;
      if (type === "pipe_type" && "systemKinds" in e) for (const k of stringsOf(e.systemKinds)) out.set(k, "system");
      if (type === "plumbing_settings" && "pipeInsulation" in e && isReadonlyArray(e.pipeInsulation)) {
        for (const row of e.pipeInsulation) if (typeof row === "object" && row !== null && "systemKinds" in row) for (const k of stringsOf(row.systemKinds)) out.set(k, "system");
      }
      return;
    }
    default:
      return;
  }
}

function recordName(el: BimElement): string {
  if (el.kind === "mep_system") return el.name;
  if (el.kind === "part_type") return `${el.definition.familyName} ${el.definition.typeName}`;
  if (el.kind === "load_point") return el.mark?.trim() || el.id;
  if (el.kind === "service_catalog") {
    const e: object = el.entry;
    const type = "type" in e ? e.type : undefined;
    if (type === "pipe_type" || type === "plumbing_settings") return type === "pipe_type" ? `Pipe type ${"name" in e && typeof e.name === "string" ? e.name : el.id}` : "The project's plumbing settings";
  }
  return el.id;
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** What an older server already stores that is closest to a new row, for the refusal's advice; absent: no honest stand-in. */
const OLDER_STAND_IN: Readonly<Record<string, string>> = {
  grease_waste: "sanitary",
  indirect_waste: "sanitary",
  chilled_water_supply: "hydronic supply",
  chilled_water_return: "hydronic return",
  heating_water_supply: "hydronic supply",
  heating_water_return: "hydronic return",
  compressed_air: "other",
  vacuum: "other",
  process_water: "other",
};

/** `"a", "b" or "c"` from the services this registry holds in a view: the choices a refusal offers are the ones a write would accept. Quoted, since a label may hold a comma ("fire protection, wet"), with the exact id in parens whenever the id differs from the lowercased label (e.g. `"storm (site)" (civil.storm)`). */
function choicesIn(ids: readonly string[], registry: ServiceRegistry): string | null {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const lower = serviceLabel(id, registry).toLowerCase();
    labels.push(lower === id ? `"${id}"` : `"${lower}" (${id})`);
  }
  if (labels.length === 0) return null;
  return labels.length === 1 ? (labels[0] ?? null) : `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`;
}

/** Why a record may not newly carry `id` in this view, in plain words; null when it may. */
export function serviceWriteRefusal(id: string, view: View, recordWords: string, registry: ServiceRegistry = registryInForce()): string | null {
  const known = view === "system" ? isKnownSystemKind(id, registry) : isKnownLoadService(id, registry);
  const label = serviceLabel(id, registry);
  if (!known) {
    const choices = choicesIn(view === "system" ? systemKindIds(registry) : loadServiceIds(registry), registry);
    const next = choices ? `Choose ${choices}` : "None are on for this model; turn on the add-on that adds them";
    return view === "system"
      ? `${recordWords} can't carry "${label}": it isn't a system this version of the model knows. ${next}`
      : `${recordWords} can't need "${label}": it isn't a load service this version of the model knows. ${next}`;
  }
  const feature = serviceWriteFeature(id, view, registry);
  if (feature !== null && !peerReadsServiceFeature(feature)) {
    const standIn = OLDER_STAND_IN[id];
    return `${label} can't be saved yet: the model server this model is open on is an older version that doesn't store ${label.toLowerCase()} systems. ${standIn ? `Draw it as ${standIn} for now, or try again` : "Try again"} once the server is updated`;
  }
  return null;
}

/** Whether `def` is a shipped starter/showcase type whose connector `endType`, `role`, or `openAsDesigned` may downgrade cleanly for an older peer (matching `linkForPeer`). */
export function downgradeShippedBuiltinEndTypes(typeId: string, def: Extract<BimElement, { kind: "part_type" }>["definition"]): Extract<BimElement, { kind: "part_type" }>["definition"] {
  const dropEndType = !peerReads(CONNECTOR_END_TYPES_FEATURE);
  const dropRole = !peerReads(CONNECTOR_ROLE_FEATURE);
  const dropOpen = !peerReads(PARTS_CONNECTOR_DISPOSITIONS_FEATURE);
  if (!dropEndType && !dropRole && !dropOpen) return def;
  const isShipped = def.source.kind === "builtin" && (def.source.libraryVersion === BUILTIN_LIBRARY_VERSION || typeId.startsWith("builtin:") || typeId.startsWith("showcase:"));
  if (!isShipped) return def;
  const needsDrop = def.connectors.some((c) => (dropEndType && c.endType !== undefined) || (dropRole && c.role !== undefined) || (dropOpen && c.openAsDesigned !== undefined));
  if (!needsDrop) return def;
  return {
    ...def,
    connectors: def.connectors.map((c) => {
      const next: Record<string, unknown> = { ...c };
      if (dropEndType) delete next.endType;
      if (dropRole) delete next.role;
      if (dropOpen) delete next.openAsDesigned;
      return next as PartConnector;
    }),
  };
}

/** Validate member service identity on both new connectors and new joins of stored connectors.
 * A routed member service from another pack must match its own domain too. */
export function memberPortRefusal(
  port: { readonly domain: string; readonly systemKind?: string; readonly shape?: string },
  registry?: ServiceRegistry,
): string | null {
  if (!isMemberPort(port)) return null;
  const services = registry ?? registryInForce();
  if (isBearingPort(port, services)) return null;
  const row = port.systemKind ? services.byId.get(port.systemKind) : undefined;
  if (row?.connector === "member" && row.asSystem) return null;
  return `A member connector can't use "${port.systemKind ?? ""}". Enable the add-on for its bearing service and use a face with shape "none".`;
}

/** Connectors named in full by one refusal; the rest are counted. */
const LOST_CONNECTORS_NAMED = 6;
/** Connector values named for one connector; it can hold 40. */
const LOST_VALUES_NAMED = 4;

/** The refusal of a save that would drop what its older app or script server never read. */
const droppedUnread = (name: string, what: string): string =>
  `${name} can't be saved from this older version, because it would drop ${what}. Nothing was saved. Update the app or script server you are saving from, then save again`;

/** `values (plumb.bowl_length, param.air_gap)`, with the rest counted. */
function lostValuesText(values: NonNullable<PartConnector["values"]>): string {
  const keys = Object.keys(values);
  const more = keys.length - LOST_VALUES_NAMED;
  return `values (${keys.slice(0, LOST_VALUES_NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""})`;
}

/**
 * What this save would take off the stored connectors without anyone asking. An app or script server from before a
 * connector field drops it when it reads the type, then saves the whole type. Leaving out a value the writer can't read
 * is that loss, whoever else is connected. A writer that reads the field may clear it, and a connector left out
 * altogether is the person's own edit.
 */
function lostConnectorValues(next: readonly PartConnector[], before: ReadonlyMap<string, PartConnector>): string | null {
  const readsRole = writerReads(CONNECTOR_ROLE_FEATURE);
  const readsEndType = writerReads(CONNECTOR_END_TYPES_FEATURE);
  const readsOpen = writerReads(PARTS_CONNECTOR_DISPOSITIONS_FEATURE);
  const readsValues = writerReads(PARTS_CONNECTOR_VALUES_FEATURE);
  if (readsRole && readsEndType && readsOpen && readsValues) return null;
  const lost = next.flatMap((c) => {
    const was = before.get(c.id);
    if (!was) return [];
    const values = [
      ...(!readsRole && was.role !== undefined && c.role === undefined ? [`role (${was.role})`] : []),
      ...(!readsEndType && was.endType !== undefined && c.endType === undefined ? [`end type (${was.endType})`] : []),
      ...(!readsOpen && was.openAsDesigned === true && c.openAsDesigned === undefined ? ["open-as-designed mark"] : []),
      ...(!readsValues && was.values !== undefined && Object.keys(was.values).length > 0 && c.values === undefined ? [lostValuesText(was.values)] : []),
    ];
    return values.length > 0 ? [`${was.label}: ${values.join(", ")}`] : [];
  });
  if (lost.length === 0) return null;
  const more = lost.length - LOST_CONNECTORS_NAMED;
  return lost.slice(0, LOST_CONNECTORS_NAMED).join("; ") + (more > 0 ? `; and ${more} more connector${more === 1 ? "" : "s"}` : "");
}

/** A part type's connectors this command added or changed: their domain must be drawable, and new `values` / `endType` / `role` / `openAsDesigned` need the peer to read them. Leaving out a stored one needs the writer to. Shipped starter/showcase types downgrade cleanly for older peers, matching `linkForPeer`. */
function checkConnectors(working: Record<string, BimElement>, next: Extract<BimElement, { kind: "part_type" }>, prior: BimElement | undefined): void {
  const before = new Map<string, PartConnector>(prior?.kind === "part_type" ? prior.definition.connectors.map((c) => [c.id, c]) : []);
  // The kernel's own connector domains draw whichever add-ons are on; a row may add a domain of its own.
  const domains: readonly string[] = [...BUILTIN_CONNECTOR_IDS, ...connectorDomainIds(registryInForce())];
  const name = recordName(next);
  const downgraded = prior === undefined ? downgradeShippedBuiltinEndTypes(next.id, next.definition) : next.definition;
  for (const c of downgraded.connectors) {
    const was = before.get(c.id);
    const bearing = isBearingPort(c, registryInForce());
    const changed = !was || was.domain !== c.domain || (isMemberPort(c) && !sameCanonicalJson(was, c));
    const memberProblem = changed && memberPortRefusal(c);
    if (memberProblem) refuse("invalid_value", `${name} (${c.label}). ${memberProblem}`, [next.id]);
    if (changed && bearing) {
      const feature = serviceWriteFeature(c.systemKind, "system", registryInForce());
      if (feature && !peerReadsServiceFeature(feature)) refuse("invalid_value", `${name}'s ${c.label} needs a newer model server`, [next.id]);
    }
    if (changed && !bearing && !domains.includes(c.domain)) {
      refuse("invalid_value", `${name}'s ${c.label} connects to "${c.domain}", which this version of the model can't draw. Use a duct, pipe or electrical connection`, [next.id]);
    }
    if (c.values !== undefined && !sameCanonicalJson(c.values, was?.values) && !peerReadsServiceFeature(PARTS_CONNECTOR_VALUES_FEATURE)) {
      refuse("invalid_value", `${name}'s ${c.label} values can't be saved yet: the model server this model is open on is an older version that doesn't store connector values. Try again once the server is updated`, [next.id]);
    }
    const endTypeRefused = endTypeWriteRefusal(name, c.label, c.endType, was?.endType);
    if (endTypeRefused) refuse("invalid_value", endTypeRefused, [next.id]);
    if (c.role !== undefined && c.role !== was?.role && !peerReads(CONNECTOR_ROLE_FEATURE)) {
      refuse("invalid_value", `${name}'s ${c.label} role can't be saved yet: the model server this model is open on is an older version that doesn't store connector roles. Try again once the server is updated`, [next.id]);
    }
    if (c.openAsDesigned !== undefined && c.openAsDesigned !== was?.openAsDesigned && !peerReads(PARTS_CONNECTOR_DISPOSITIONS_FEATURE)) {
      refuse("invalid_value", `${name}'s ${c.label} open-as-designed setting can't be saved yet: the model server this model is open on is an older version that doesn't store connector dispositions. Try again once the server is updated`, [next.id]);
    }
  }
  const lost = lostConnectorValues(downgraded.connectors, before);
  if (lost) {
    refuse("invalid_value", droppedUnread(name, `connector settings it doesn't store. ${lost}`), [next.id]);
  }
  if (downgraded !== next.definition) working[next.id] = { ...next, definition: downgraded };
}

interface PartFeatureGate {
  /** A restored record carrying this field must be held before commit.
   * Other readable-history features keep their existing per-reader denial. */
  readonly guardUndo?: boolean;
  readonly feature: string;
  readonly needed: (def: PartTypeElement["definition"], prior?: PartTypeElement["definition"]) => boolean;
  readonly unchanged: (next: PartTypeElement["definition"], prior: PartTypeElement["definition"]) => boolean;
  readonly cant: string;
  /** What this save leaves out of the stored type, in words, or null. Refused when its writer doesn't read the feature. */
  readonly drops?: (def: PartTypeElement["definition"], prior: PartTypeElement["definition"]) => string | null;
}

type PartDefinition = PartTypeElement["definition"];

/** Each solid of a type: its feature id where it has one, whether it is marked a support, and the rest of it. */
function supportSolids(def: PartDefinition): readonly { readonly id: string | null; readonly marked: boolean; readonly solid: object }[] {
  const read = (from: object, id: string | null) => {
    const { support, ...solid } = from as { readonly support?: boolean };
    return { id, marked: support === true, solid };
  };
  return [...def.geometry.map((g) => read(g, null)), ...(def.model?.features ?? []).map((f) => read(f, f.id))];
}

/** How many stored support marks a save leaves out. A solid with no id is only known to be the same one while nothing about it changed. */
function lostSupports(next: PartDefinition, prior: PartDefinition): number {
  const kept = supportSolids(next).filter((s) => s.marked);
  return supportSolids(prior).filter((s) => {
    if (!s.marked) return false;
    const same = kept.findIndex((k) => (s.id === null ? k.id === null && sameCanonicalJson(k.solid, s.solid) : k.id === s.id));
    if (same >= 0) kept.splice(same, 1);
    return same < 0;
  }).length;
}

/** The stored frames a save leaves out, by name. */
const lostDatumFrames = (next: PartDefinition, prior: PartDefinition) =>
  (prior.datumFrames ?? []).filter((was) => !next.datumFrames?.some((f) => f.name === was.name));

const PART_FEATURE_GATES: readonly PartFeatureGate[] = [
  {
    feature: PARTS_DATUM_FRAMES_FEATURE,
    guardUndo: true,
    // A frame added, moved or put in another order. Taking one off writes nothing new.
    needed: (d, prior) => !sameCanonicalJson(d.datumFrames ?? [], (prior?.datumFrames ?? []).filter((was) => d.datumFrames?.some((f) => f.name === was.name))),
    unchanged: (n, p) => sameCanonicalJson(n.datumFrames ?? [], p.datumFrames ?? []),
    cant: "doesn't store named datum frames",
    drops: (d, prior) => {
      const lost = lostDatumFrames(d, prior).map((f) => f.name);
      return lost.length ? `its named datum frame${lost.length === 1 ? "" : "s"} (${lost.slice(0, LOST_VALUES_NAMED).join(", ")}${lost.length > LOST_VALUES_NAMED ? ` and ${lost.length - LOST_VALUES_NAMED} more` : ""})` : null;
    },
  },
  {
    feature: PARTS_HUNG_HOSTING_FEATURE,
    guardUndo: true,
    needed: (d) => isHungHosting(d.hosting),
    unchanged: (n, p) => n.hosting === p.hosting,
    cant: "doesn't store parts that hang below a ceiling or go above it",
    // Old whole-record editors may omit the mounting. Permit an explicit
    // change to a familiar mode, never an implicit loss of the saved one.
    drops: (d, prior) => (d.hosting === undefined && isHungHosting(prior.hosting) ? `how it is mounted (${prior.hosting})` : null),
  },
  {
    feature: PARTS_SUPPORT_SOLIDS_FEATURE,
    needed: (d) => marksSupports(d),
    unchanged: (n, p) => sameCanonicalJson(p.model, n.model) && sameCanonicalJson(p.geometry, n.geometry),
    cant: "doesn't store which solids are supports",
    // A whole replacement from an older editor can omit every support mark.
    drops: (d, prior) => {
      const lost = lostSupports(d, prior);
      return lost > 0 ? `the mark${lost === 1 ? "" : "s"} saying which solids are supports (${lost})` : null;
    },
  },
  {
    feature: PARTS_IFC_MEASURED_GEOMETRY_FEATURE,
    guardUndo: true,
    needed: hasMeasuredIfcSource,
    unchanged: (n, p) => sameCanonicalJson(n.source, p.source),
    cant: "doesn't store measured IFC part sources",
  },
  {
    feature: PARTS_EXTENDED_CONNECTORS_FEATURE,
    needed: (d) => d.connectors.length > LEGACY_PART_CONNECTOR_LIMIT,
    unchanged: (n, p) => sameCanonicalJson(n.connectors, p.connectors),
    cant: `stores at most ${LEGACY_PART_CONNECTOR_LIMIT} connectors per part`,
  },
  {
    feature: PARTS_EXTENDED_GEOMETRY_FEATURE,
    guardUndo: true,
    needed: (d) => d.geometry.length > LEGACY_PART_GEOMETRY_LIMIT,
    unchanged: (n, p) => sameCanonicalJson(n.geometry, p.geometry),
    cant: `stores at most ${LEGACY_PART_GEOMETRY_LIMIT} simple solids per part`,
  },
  {
    feature: GEOMETRY_SOLID_PROGRAM_2_FEATURE,
    needed: (d) => (d.model !== undefined && isSolidProgramModel(d.model)) || d.source.kind === "script",
    unchanged: (n, p) => sameCanonicalJson(p.model, n.model) && sameCanonicalJson(p.source, n.source),
    cant: "doesn't store parts made with sweeps, lofts and patterns or by scripts",
  },
  {
    feature: PARTS_FORMULA_INVERSE_TRIG_FEATURE,
    needed: (d) => storedFormulas(d).some(usesInverseTrig),
    unchanged: (_n, p) => storedFormulas(p).some(usesInverseTrig),
    cant: "can't work out formulas with asin, acos, atan or atan2",
  },
  {
    feature: GEOMETRY_PART_MECHANISM_1_FEATURE,
    needed: (d) => d.model !== undefined && isPartModel3(d.model),
    unchanged: (n, p) => sameCanonicalJson(p.model, n.model),
    cant: "doesn't store parts that move (bodies and joints)",
  },
  {
    feature: GEOMETRY_PART_SKIN_1_FEATURE,
    needed: (d) => partModelHasSkins(d.model),
    unchanged: (n, p) => sameCanonicalJson(p.model, n.model),
    cant: "doesn't store smooth skins that follow a part's bodies",
  },
  {
    feature: GEOMETRY_PART_SKIN_2_FEATURE,
    needed: (d) => partModelHasFileSkins(d.model),
    unchanged: (n, p) => sameCanonicalJson(p.model, n.model),
    cant: "doesn't store skins whose surface is in a file",
  },
  {
    feature: PARTS_POSITION_VALUES_FEATURE,
    needed: (d) => Boolean(d.positions?.some((p) => p.values !== undefined || p.sweep !== undefined)),
    unchanged: (n, p) => sameCanonicalJson(p.positions, n.positions),
    cant: "doesn't store positions that set values or sweep a range",
  },
  {
    feature: PARTS_INTERACTIONS_FEATURE,
    needed: (d) => d.interactions !== undefined,
    unchanged: (n, p) => sameCanonicalJson(p.interactions, n.interactions),
    cant: "doesn't store what people can do with a part while walking",
  },
  {
    feature: PARTS_INTERACTION_GRIPS_FEATURE,
    needed: (d) => Boolean(d.interactions?.some((i) => i.grip)),
    unchanged: (n, p) => sameCanonicalJson(p.interactions, n.interactions),
    cant: "doesn't store how a hand holds a part while walking",
  },
  {
    feature: PARTS_INTERACTIONS_2_FEATURE,
    needed: (d) => Boolean(d.interactions?.some(interactionNeedsFeature2)),
    unchanged: (n, p) => sameCanonicalJson(p.interactions, n.interactions),
    cant: "doesn't store parts with a level to turn, a wait or a mover",
  },
  {
    feature: PARTS_INTERACTIONS_3_FEATURE,
    needed: (d) => Boolean(d.interactions?.some(interactionNeedsFeature3)),
    unchanged: (n, p) => sameCanonicalJson(p.interactions, n.interactions),
    cant: "doesn't store parts where using one thing moves another on the same part",
  },
  {
    feature: PARTS_BEHAVIORS_FEATURE,
    needed: (d) => d.behaviors !== undefined,
    unchanged: (n, p) => sameCanonicalJson(p.behaviors, n.behaviors),
    cant: "doesn't store what a part does while people walk, such as being driven or worn",
  },
  {
    feature: PARTS_MATERIALS_FEATURE,
    needed: (d) => d.materials !== undefined,
    unchanged: (n, p) => sameCanonicalJson(p.materials, n.materials),
    cant: "doesn't store parts with materials of their own",
  },
  {
    feature: MATERIALS_EMISSION_FEATURE,
    needed: (d) => d.materials?.some(hasEmissionFields) ?? false,
    unchanged: (n, p) => sameCanonicalJson(p.materials, n.materials),
    cant: "doesn't store light emitted by materials",
  },
  {
    feature: MATERIALS_PAINT_2_FEATURE,
    needed: (d) => materialsNeedPaint2(d.materials),
    unchanged: (n, p) => sameCanonicalJson(p.materials, n.materials),
    cant: "doesn't store materials with normal or shine paintings or a cutout",
  },
];

/** Check the actual part-type transition, including inverses restored by
 * Undo. The caller supplies the negotiated policy because schema upgrades
 * are disabled while the inverse is constructed. `writer`: what the app that
 * wrote the edit reads; an undo has no writer of its own. */
export function partTypeFeatureRefusal(next: BimElement | undefined, prior: BimElement | undefined, reads: (feature: string) => boolean, operation: "write" | "undo" = "write", writer: (feature: string) => boolean = reads): string | null {
  const before = prior?.kind === "part_type" ? prior.definition : undefined;
  const after = next?.kind === "part_type" ? next.definition : undefined;
  if (!before && !after) return null;
  // Undoing the save that made a type takes its frames with it, so an older app may not.
  if (!after && before?.datumFrames?.length && !reads(PARTS_DATUM_FRAMES_FEATURE)) {
    return "This type's named datum frames can't be removed while an older app or model server is connected. Update it, then try again";
  }
  if (!after || !next) return null;
  for (const gate of PART_FEATURE_GATES) {
    if (operation === "undo" && !gate.guardUndo) continue;
    const dropped = before && gate.drops?.(after, before);
    // Leaving a stored value out is the writer's to do. Anything new in the same save still asks everyone.
    if (dropped && operation === "write" && !writer(gate.feature)) return droppedUnread(recordName(next), dropped);
    if (!((dropped && operation === "undo") || gate.needed(after, before)) || (before && gate.unchanged(after, before)) || reads(gate.feature)) continue;
    return `${recordName(next)} can't be saved yet: the model server this model is open on is an older version that ${gate.cant}. Try again once the server is updated`;
  }
  return null;
}

/** A link written with `adapter` / `design` to a peer that doesn't read them goes out in the old shape, or is refused when the old shape can't say it. */
function linkForPeer(working: Record<string, BimElement>, next: ServiceLink, prior: BimElement | undefined): void {
  if (next.adapter === undefined && next.design === undefined) return;
  if (prior?.kind === "service_link" && prior.adapter === next.adapter && sameCanonicalJson(prior.design, next.design)) return;
  if (peerReadsServiceFeature(LINKS_DESIGN_FEATURE)) return;
  const legacy = legacyLinkShape(next);
  if (typeof legacy === "string") refuse("invalid_value", legacy, [next.id]);
  working[next.id] = legacy;
}

function checkTouched(base: Readonly<Record<string, BimElement>>, working: Record<string, BimElement>, touchedIds: readonly ElementId[]): void {
  const undo = decidingUndo();
  // Check the edited draft: paired removal and explicit detach are allowed.
  // A newer child may reference a part an earlier undo would remove.
  const removedParts = new Set(touchedIds.filter(id => base[id]?.kind === "part" && working[id]?.kind !== "part"));
  let owners: ReturnType<typeof sliderOwners> | undefined;
  for (const ref of removedParts) {
    owners ??= sliderOwners(working);
    const child = owners.get(ref)?.[0];
    if (child) {
      refuse(undo ? "undo_refused" : "has_dependents", `Detach "${child.id}"'s saved slider before deleting its parent "${ref}".`, [ref, child.id]);
    }
  }
  if (undo) {
    // An inverse can reclaim a frame now in use or turn a later edge into
    // a cycle. Check changed edges against the complete restored draft,
    // leaving unrelated edits to historic unresolved records undoable.
    for (const id of touchedIds) {
      const restored = working[id];
      if (restored?.kind !== "part" || !restored.straightSlider) continue;
      const ref = storedSliderParentRef(restored);
      if (typeof ref?.partId !== "string") continue;
      const prior = base[id];
      const old = prior?.kind === "part" ? storedSliderParentRef(prior) : null;
      if (old && old.partId === ref.partId && old.frame === ref.frame) continue;
      const guide = ref.partId as ElementId;
      if (working[guide]?.kind !== "part") {
        refuse("undo_refused", `Can't restore "${id}"'s saved slider because its guide "${guide}" is missing. Restore the guide first.`, [guide, id]);
      }
      owners ??= sliderOwners(working);
      const issue = savedSliderProblem({ elements: working }, id, restored.straightSlider, owners);
      if (issue) {
        const conflict = "partId" in issue ? issue.partId as ElementId : guide;
        refuse("undo_refused", `Can't restore "${id}"'s saved slider: ${issue.reason}. Undo the conflicting attachment first.`, [...new Set([guide, id, conflict])]);
      }
    }
    return;
  }
  const before = new Map<string, View>();
  const after = new Map<string, View>();
  for (const id of touchedIds) {
    const next = working[id];
    if (!next) continue;
    if (next.kind === "part_type") {
      checkConnectors(working, next, base[id]);
      const refusal = partTypeFeatureRefusal(next, base[id], peerReadsServiceFeature, "write", writerReads);
      if (refusal) refuse("invalid_value", refusal, [id]);
    }
    if (next.kind === "part") {
      const prior = base[id];
      if (!sameCanonicalJson(next.straightSlider,prior?.kind === "part" ? prior.straightSlider : undefined) && !peerReads(PARTS_SAVED_SLIDER_FEATURE)) {
        refuse("invalid_value",`${recordName(next)}'s named slider can't be changed by this older model version.`,[next.id]);
      }
      if (!sameCanonicalJson(next.savedOperations, prior?.kind === "part" ? prior.savedOperations : undefined) && !peerReads(PARTS_SAVED_OPERATIONS_FEATURE)) {
        refuse("invalid_value", `${recordName(next)}'s saved operations can't be changed by this older model version.`, [next.id]);
      }
    }
    if (next.kind === "part" && next.connectorDispositions !== undefined) {
      const prior = base[id];
      const priorDisps = prior?.kind === "part" ? prior.connectorDispositions : undefined;
      if (!sameCanonicalJson(next.connectorDispositions, priorDisps) && !peerReads(PARTS_CONNECTOR_DISPOSITIONS_FEATURE)) {
        refuse("invalid_value", `${recordName(next)}'s connector dispositions can't be saved yet: the model server this model is open on is an older version that doesn't store connector dispositions. Try again once the server is updated`, [next.id]);
      }
    }
    if (next.kind === "service_link") linkForPeer(working, next, base[id]);
    after.clear();
    servicesOf(next, after);
    if (after.size === 0) continue;
    before.clear();
    servicesOf(base[id], before);
    for (const [service, view] of after) {
      if (before.get(service) === view) continue;
      const why = serviceWriteRefusal(service, view, recordName(next));
      if (why) refuse("invalid_value", why, [next.id]);
    }
  }
}

registerEditHook("services", (base, working, touchedIds) => {
  checkTouched(base.elements, working, touchedIds);
});

/**
 * Why a part type's connector may not newly carry `endType` here, in plain
 * words; null when it may (unchanged, removed, or every peer reads end types).
 */
export function endTypeWriteRefusal(recordName: string, connectorLabel: string, endType: string | undefined, was: string | undefined): string | null {
  if (endType === undefined || endType === was || peerReads(CONNECTOR_END_TYPES_FEATURE)) return null;
  return `${recordName}'s ${connectorLabel} end type can't be saved yet: the model server this model is open on is an older version that doesn't store connector end types. Try again once the server is updated`;
}

/**
 * Validate a part type's connectors against the service registry — the same
 * domain and `systemKind` membership rules the edit write-gate enforces when
 * the part type is saved or placed in a model. Reports exact valid IDs so
 * part scripts and library checks fail before an unplaceable type is saved.
 */
export function partConnectorServiceProblems(
  def: {
    readonly familyName: string;
    readonly typeName: string;
    readonly connectors: readonly { readonly id: string; readonly label: string; readonly domain: string; readonly systemKind: string; readonly shape?: string }[];
    readonly source?: { readonly kind?: string };
  },
  registry: ServiceRegistry = registryInForce(),
): readonly { readonly field: string; readonly message: string }[] {
  const issues: { readonly field: string; readonly message: string }[] = [];
  const name = `${def.familyName} ${def.typeName}`.trim() || "Part";
  const domains: readonly string[] = [...BUILTIN_CONNECTOR_IDS, ...connectorDomainIds(registry)];
  const packsLoaded = registry.rows.length > BUILTIN_SERVICES.length;
  const allValidIds: readonly string[] = packsLoaded ? systemKindIds(registry) : BUILTIN_SYSTEM_KIND_IDS;
  const isBuiltin = def.source?.kind === "builtin";
  for (const c of def.connectors) {
    const field = `connectors.${c.id}`;
    const memberProblem = memberPortRefusal(c, registry);
    if (memberProblem) {
      issues.push({ field, message: memberProblem });
      continue;
    }
    if (isBearingPort(c, registry)) continue;
    if (!domains.includes(c.domain)) {
      issues.push({
        field,
        message: `${name}'s ${c.label} connects to "${c.domain}", which isn't a known connector domain. Valid domains: ${domains.join(", ")}.`,
      });
      continue;
    }
    if (isBuiltin && packsLoaded && !registry.rows.some((r) => r.asSystem && r.connector === c.domain)) continue;
    const known = packsLoaded
      ? isKnownSystemKind(c.systemKind, registry)
      : (BUILTIN_SYSTEM_KIND_IDS as readonly string[]).includes(c.systemKind);
    if (!known) {
      const domainIds = packsLoaded
        ? allValidIds.filter((id) => {
            const row = registry.byId.get(id);
            return row?.connector === c.domain || id === "other";
          })
        : allValidIds;
      const validIds = domainIds.length > 0 ? domainIds : allValidIds;
      issues.push({
        field,
        message: `${name}'s ${c.label} can't carry systemKind "${c.systemKind}": it isn't a registered system kind. Valid systemKind ids for ${c.domain}: ${validIds.join(", ")}.`,
      });
    }
  }
  return issues;
}
