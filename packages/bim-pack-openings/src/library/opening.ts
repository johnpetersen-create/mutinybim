/**
 * Batch 15: checking one opening against the library. An opening names library codes (door type, frame type,
 * hardware set, security type, weathering set, finish set) and states six requirements as yes, no or unknown. The
 * check gathers the component lines its records own, then runs the gates: each gate is one claim, at one level.
 *
 * - hold: something contradicts, is missing from the library, or may not be assigned. Lint reports it as an error.
 * - unknown: something the check needs isn't known, so it can't decide. Lint reports it as info, a "not checked".
 * - review: the library can't approve it; a person must. Lint reports it as a warning, which a person can accept.
 *
 * There is no pass: an opening the gates find nothing against is still only ready for review. The gates are those of
 * the owner's Batch 41 workbook (its rule numbers are kept beside each one, for tracing), worded and built here
 * afresh. Gates only the left-out records could trigger are not ported (see README).
 */
import { COMPONENTS, COMPONENT_MAPPINGS, DOOR_TYPES, FINISH_SETS, FRAME_TYPES, HARDWARE_SETS, MODEL_REGISTER, SECURITY_TYPES, WEATHERING_SETS } from "./data";
import type { ComponentRow, DoorTypeRow, FrameTypeRow, HardwareSetRow, Owner, SecurityTypeRow, WeatheringSetRow, FinishSetRow } from "./types";
import { hasToken, isHeld, isUnresolved, readTri, type Tri } from "./words";

/** One opening's selection, as typed: codes and requirements. Blank requirements are unknown. */
export interface OpeningInput {
  readonly doorType?: string;
  readonly frameType?: string;
  readonly hardwareSet?: string;
  readonly securityType?: string;
  readonly weatheringSet?: string;
  readonly finishSet?: string;
  readonly fire?: unknown;
  /** The rating the opening needs, as text ("60 min"). */
  readonly fireRating?: string;
  readonly egress?: unknown;
  readonly accessible?: unknown;
  readonly electrified?: unknown;
  readonly securityDevices?: unknown;
  readonly weathering?: unknown;
}

export const REQUIREMENTS = ["fire", "egress", "accessible", "electrified", "securityDevices", "weathering"] as const;
export type Requirement = (typeof REQUIREMENTS)[number];
const REQUIREMENT_WORDS: Readonly<Record<Requirement, string>> = { fire: "fire", egress: "egress", accessible: "accessibility", electrified: "electrification", securityDevices: "security devices", weathering: "weathering" };

export type Bucket = "base" | "conditional" | "option" | "blocked" | "excluded" | "unresolved";

/** One component line of the opening: which record owns it, its quantity per opening and how it is counted. */
export interface ComponentLine {
  readonly component: ComponentRow;
  readonly owner: Owner;
  readonly ownerCode: string;
  /** Per opening; null when the workbook gives none or two records both supply the component. */
  readonly quantity: number | null;
  readonly bucket: Bucket;
  /** Manufacturer, model or finish is left open. */
  readonly open: boolean;
  /** More than one selected record supplies this component. */
  readonly overlap: boolean;
}

export type Level = "hold" | "unknown" | "review";

export interface GateResult {
  readonly gate: GateKey;
  readonly level: Level;
  /** What the gate found, without the opening's name. */
  readonly text: string;
}

export interface OpeningCheck {
  readonly results: readonly GateResult[];
  /** HOLD over UNKNOWN over REVIEW; never a pass. */
  readonly status: "HOLD" | "UNKNOWN" | "REVIEW";
  readonly lines: readonly ComponentLine[];
}

/** The workbook's code reading: spaces at the ends dropped, inner runs made one, letters upper case. */
export function libraryCode(v: unknown): string {
  return typeof v === "string" ? v.replace(/^ +| +$/g, "").replace(/ {2,}/g, " ").toUpperCase() : "";
}

const byCode = <T extends { readonly code: string }>(rows: readonly T[]) => new Map(rows.map((r) => [r.code, r]));
const DOORS = byCode(DOOR_TYPES);
const FRAMES = byCode(FRAME_TYPES);
const SETS = byCode(HARDWARE_SETS);
const SECURITY = byCode(SECURITY_TYPES);
const WEATHERING = byCode(WEATHERING_SETS);
const FINISHES = byCode(FINISH_SETS);
const PARTS = byCode(COMPONENTS);

/** How a component line counts, from its status, its include-in-base and its separate-price columns. */
export function bucketOf(c: ComponentRow): Bucket {
  if (isHeld(c.status)) return "blocked";
  if (/^yes$/i.test(c.separatePrice.trim()) || /\boptional\b/i.test(c.status)) return "option";
  if (/conditional|allowance/i.test(`${c.status} ${c.includeBase}`)) return "conditional";
  if (/^yes$/i.test(c.includeBase.trim())) return "base";
  if (/^no$/i.test(c.includeBase.trim())) return "excluded";
  return "unresolved";
}

const ACTUATOR = /\belectrified mortise\b|\belectric strike\b|\belectrified (?:lock|exit)\b|\bQEL\b|\bEL exit\b/i;
const ELECTRIC = /\bwire transfer\b|\block harness\b|\btransfer cable\b|\bdoor loop\b/i;
const SECURITY_ACTUATOR = /^(?:yes|electric strike(?: interface)?|electrified mortise|QEL exit device|EL exit device)$/i;

interface Selected {
  readonly door?: DoorTypeRow;
  readonly frame?: FrameTypeRow;
  readonly set?: HardwareSetRow;
  readonly security?: SecurityTypeRow;
  readonly weathering?: WeatheringSetRow;
  readonly finish?: FinishSetRow;
}

interface Facts {
  readonly given: Readonly<Record<"door" | "frame" | "set" | "security" | "weathering" | "finish", string>>;
  readonly sel: Selected;
  readonly req: Readonly<Record<Requirement, Tri>>;
  readonly fireRating: string;
  readonly lines: readonly ComponentLine[];
  /** Selected records that may not be assigned, with the status that says so. */
  readonly held: readonly string[];
  readonly conflicts: readonly string[];
  readonly notOrderable: readonly string[];
  readonly actuator: boolean;
  readonly electric: boolean;
}

function linesOf(sel: Selected): ComponentLine[] {
  const owners: [Owner, string | undefined][] = [
    ["door_type", sel.door?.code],
    ["frame_type", sel.frame?.code],
    ["hardware_set", sel.set?.code],
    ["security_type", sel.security?.code],
    ["weathering_set", sel.weathering?.code],
    ["finish_set", sel.finish?.code],
  ];
  const raw = owners.flatMap(([owner, code]) => (code === undefined ? [] : COMPONENT_MAPPINGS.filter((m) => m.owner === owner && m.ownerCode === code)));
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const m of raw) (seen.has(m.component) ? repeated : seen).add(m.component);
  return raw.map((m) => {
    const component = PARTS.get(m.component);
    if (!component) throw new Error(`The door library has no component ${m.component}, which ${m.ownerCode} uses.`);
    const overlap = repeated.has(m.component);
    return {
      component,
      owner: m.owner,
      ownerCode: m.ownerCode,
      quantity: overlap ? null : m.quantity,
      bucket: bucketOf(component),
      open: [component.manufacturer, component.model, component.finish].some(isUnresolved),
      overlap,
    };
  });
}

/** The model strings a selection names, for the register's conflict and basis marks. */
function namedModels(sel: Selected, lines: readonly ComponentLine[]): string[] {
  const s = sel.set;
  return [s?.lockModel, s?.hingeModel, s?.closerModel, s?.exitDevice, s?.otherHardware, ...lines.map((l) => l.component.model)].filter((t): t is string => !!t);
}

function factsOf(input: OpeningInput): Facts {
  const given = {
    door: libraryCode(input.doorType),
    frame: libraryCode(input.frameType),
    set: libraryCode(input.hardwareSet),
    security: libraryCode(input.securityType),
    weathering: libraryCode(input.weatheringSet),
    finish: libraryCode(input.finishSet),
  };
  const sel: Selected = {
    door: DOORS.get(given.door),
    frame: FRAMES.get(given.frame),
    set: SETS.get(given.set),
    security: SECURITY.get(given.security),
    weathering: WEATHERING.get(given.weathering),
    finish: FINISHES.get(given.finish),
  };
  const req = Object.fromEntries(REQUIREMENTS.map((k) => [k, readTri(input[k])])) as Record<Requirement, Tri>;
  const lines = linesOf(sel);
  const statusOf: [string | undefined, string][] = [
    [sel.door?.code, sel.door?.status ?? ""],
    [sel.frame?.code, sel.frame?.status ?? ""],
    [sel.security?.code, sel.security?.status ?? ""],
    // Batch 19 (policy, 4 Dec): a SUSPENDED weathering lifecycle holds by itself, whatever assignment and procurement
    // say. Only that lifecycle word: LEGACY and PROJECT SPECIFIC don't hold.
    [sel.weathering?.code, `${isSuspended(sel.weathering?.lifecycle) ? "SUSPENDED | " : ""}${sel.weathering?.assignment ?? ""} | ${sel.weathering?.procurement ?? ""}`],
  ];
  const held = statusOf.flatMap(([code, status]) => (code !== undefined && isHeld(status) ? [code] : []));
  // A blocked component line counts too, unless its owner is already held.
  for (const l of lines) if (l.bucket === "blocked" && !held.includes(l.ownerCode) && !held.includes(l.component.code)) held.push(l.component.code);
  const models = namedModels(sel, lines);
  const conflicts = MODEL_REGISTER.filter((r) => /conflict/i.test(r.standing) && models.some((m) => hasToken(m, r.model))).map((r) => r.model);
  const notOrderable = MODEL_REGISTER.filter((r) => /not procurement/i.test(r.procurement) && models.some((m) => hasToken(m, r.model))).map((r) => r.model);
  const set = sel.set;
  const setActuator = !!set && (/electrified mortise|electric strike|\bQEL\b|\bEL exit\b/i.test(`${set.lockFunction} ${set.exitDevice}`) || /\bL9492(?:EL|EU)\b/i.test(set.lockModel));
  const securityActuator = !!sel.security && SECURITY_ACTUATOR.test(sel.security.electrifiedLock.trim());
  const lineActuator = lines.some((l) => ACTUATOR.test(`${l.component.description} | ${l.component.model}`));
  const actuator = setActuator || securityActuator || lineActuator;
  const electric = actuator || lines.some((l) => ELECTRIC.test(l.component.description));
  return { given, sel, req, fireRating: typeof input.fireRating === "string" ? input.fireRating.trim() : "", lines, held, conflicts, notOrderable, actuator, electric };
}

/** A weathering lifecycle that is the word SUSPENDED, in any case and spacing. */
const isSuspended = (lifecycle: string | undefined): boolean => (lifecycle ?? "").trim().replace(/\s+/g, " ").toUpperCase() === "SUSPENDED";

interface Gate {
  /** The workbook's rule number, for tracing. */
  readonly source: string;
  readonly level: Level;
  readonly title: string;
  /** What the gate finds, or null when it finds nothing. */
  readonly find: (f: Facts) => string | null;
}

const lineText = (l: ComponentLine) => `${l.component.description} | ${l.component.manufacturer} | ${l.component.model}`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const isNonRated = (rating: string) => /\bNR\b|non[- ]rated|fire\s+TBD/i.test(rating);

/** The gates, in the workbook's order. Keys are frozen once a model holds an acceptance of them. */
export const GATES = {
  set_unknown: {
    source: "B41-001",
    level: "hold",
    title: "Opening without a library hardware set",
    find: (f) => (f.sel.set ? null : f.given.set === "" ? "no library hardware set" : `library hardware set ${f.given.set} isn't in the library`),
  },
  door_type_missing: { source: "B41-002", level: "unknown", title: "Opening without a door type", find: (f) => (f.given.door === "" ? "no door type, so construction and preparation aren't checked" : null) },
  door_type_unknown: { source: "B41-003", level: "hold", title: "Door type not in the library", find: (f) => (f.given.door !== "" && !f.sel.door ? `door type ${f.given.door} isn't in the library` : null) },
  frame_type_missing: { source: "B41-004", level: "unknown", title: "Opening without a frame type", find: (f) => (f.given.frame === "" ? "no frame type, so frame preparation isn't checked" : null) },
  frame_type_unknown: { source: "B41-005", level: "hold", title: "Frame type not in the library", find: (f) => (f.given.frame !== "" && !f.sel.frame ? `frame type ${f.given.frame} isn't in the library` : null) },
  security_type_missing: {
    source: "B41-006",
    level: "unknown",
    title: "Opening without a security type",
    find: (f) => (f.given.security === "" ? "no security type; SEC-NONE records a reviewed choice of none" : null),
  },
  security_type_unknown: { source: "B41-007", level: "hold", title: "Security type not in the library", find: (f) => (f.given.security !== "" && !f.sel.security ? `security type ${f.given.security} isn't in the library` : null) },
  weathering_set_unknown: { source: "B41-008", level: "hold", title: "Weathering set not in the library", find: (f) => (f.given.weathering !== "" && !f.sel.weathering ? `weathering set ${f.given.weathering} isn't in the library` : null) },
  finish_set_unknown: { source: "B41-008", level: "hold", title: "Finish set not in the library", find: (f) => (f.given.finish !== "" && !f.sel.finish ? `finish set ${f.given.finish} isn't in the library` : null) },
  requirement_unknown: {
    source: "B41-011",
    level: "unknown",
    title: "Opening requirement not known",
    find: (f) => {
      const open = REQUIREMENTS.filter((k) => f.req[k] === "unknown").map((k) => REQUIREMENT_WORDS[k]);
      return open.length ? `not known whether it needs ${open.join(", ")}` : null;
    },
  },
  set_unmapped: {
    source: "B41-013",
    level: "hold",
    title: "Library hardware set with no component lines",
    find: ({ sel: { set } }) => (set && !COMPONENT_MAPPINGS.some((m) => m.owner === "hardware_set" && m.ownerCode === set.code) ? `library set ${set.code} has no component lines; a blank list isn't an empty set` : null),
  },
  quantity_unknown: {
    source: "B41-014",
    level: "hold",
    title: "Component line with no quantity",
    find: (f) => {
      const n = f.lines.filter((l) => l.quantity === null && !l.overlap).length;
      return n ? `${count(n, "component line")} with no quantity; totals withheld` : null;
    },
  },
  component_overlap: {
    source: "B41-015",
    level: "hold",
    title: "Component supplied by two records",
    find: (f) => {
      const n = new Set(f.lines.filter((l) => l.overlap).map((l) => l.component.code)).size;
      return n ? `${count(n, "component")} supplied by more than one record; quantity withheld` : null;
    },
  },
  product_open: {
    source: "B41-016",
    level: "review",
    title: "Component product left open",
    find: (f) => {
      const n = f.lines.filter((l) => l.open).length;
      return n ? `${count(n, "component line")} leave manufacturer, model or finish open` : null;
    },
  },
  f15_conflict: {
    source: "B41-019",
    level: "hold",
    title: "L9485 named as the F15 basis",
    find: (f) => (f.sel.set && /\bF15\b/i.test(f.sel.set.lockFunction) && hasToken(f.sel.set.lockModel, "L9485") ? `library set ${f.sel.set.code} names L9485 as its F15 lock, which the workbook doesn't accept; resolve the function, no automatic L9486` : null),
  },
  model_conflict: {
    source: "B41-020",
    level: "hold",
    title: "Model in conflict in the workbook's register",
    find: (f) => (f.conflicts.length ? `${f.conflicts.join(", ")}: the workbook's register marks a nomenclature conflict; no silent substitute` : null),
  },
  model_not_orderable: {
    source: "B41-021",
    level: "hold",
    title: "Model is a basis, not an orderable model",
    find: (f) => (f.notOrderable.length ? `${f.notOrderable.join(", ")} is a basis, not an orderable model; resolve the exact device` : null),
  },
  legacy_closer: {
    source: "B41-022",
    level: "review",
    title: "Legacy 4041 closer kept",
    find: (f) => {
      const texts = [f.sel.set?.closerModel ?? "", ...f.lines.map((l) => l.component.model)];
      return texts.some((t) => hasToken(t, "4041") || hasToken(t, "4041LP")) ? "a legacy 4041 or 4041LP closer is kept; the workbook doesn't establish a 4040XP replacement" : null;
    },
  },
  not_assignable: {
    source: "B41-023",
    level: "hold",
    title: "Library record that may not be assigned",
    find: (f) => (f.held.length ? `${f.held.join(", ")}: held by its library status (blocked, suspended, non-assignable or non-procurement)` : null),
  },
  weathering_state_unrecorded: {
    source: "B41-023",
    level: "unknown",
    title: "Weathering set whose assignment or procurement state is lost",
    find: (f) => {
      const w = f.sel.weathering;
      const lost = w ? (["assignment", "procurement"] as const).filter((k) => w[k] === "") : [];
      return w && lost.length ? `${w.code}: the workbook row runs past its last column, so its ${lost.join(" and ")} state is lost and assignability isn't checked` : null;
    },
  },
  transfer_ep10c: {
    source: "B41-024",
    level: "hold",
    title: "EP10C transfer unresolved",
    find: (f) => ([f.sel.security?.wireTransfer ?? "", ...f.lines.map(lineText)].some((t) => hasToken(t, "EP10C")) ? "names an EP10C transfer, which stays unresolved; confirm the drawing and the exact product, never rewrite it as EPT10C" : null),
  },
  scramble_stop: {
    source: "B41-025",
    level: "hold",
    title: "Security type on STOP: SEC-G-SCRAMBLE or ABLOY 8810100000",
    find: (f) => (f.sel.security?.code === "SEC-G-SCRAMBLE" || [f.sel.security?.wireTransfer ?? "", ...f.lines.map(lineText)].some((t) => hasToken(t, "8810100000")) ? "SEC-G-SCRAMBLE or ABLOY 8810100000 is on STOP; resolve the product identity and the whole security design" : null),
  },
  electrified_contradiction: {
    source: "B41-026",
    level: "hold",
    title: "Opening says not electrified, records say electrified",
    find: (f) => (f.req.electrified === "no" && f.electric ? "says not electrified, but its records name an electrified lock, strike or transfer" : null),
  },
  electrified_no_actuator: {
    source: "B41-027",
    level: "unknown",
    title: "Electrified opening with no electrified lock or strike",
    find: (f) => (f.req.electrified === "yes" && !f.actuator ? "needs electrification, but no record names an electrified lock or strike" : null),
  },
  security_devices_none: {
    source: "B41-028",
    level: "hold",
    title: "Security devices needed, security type SEC-NONE",
    find: (f) => (f.req.securityDevices === "yes" && f.given.security === "SEC-NONE" ? "needs security devices, but its security type SEC-NONE records none" : null),
  },
  set_not_default: {
    source: "B41-029",
    level: "review",
    title: "Hardware set differs from the security type's default",
    find: ({ sel: { set, security } }) => {
      const def = security?.defaultSet ?? "";
      return set && security && SETS.has(def) && def !== set.code ? `library set ${set.code} differs from security type ${security.code}'s default ${def}; coordinate the override, no equivalence is assumed` : null;
    },
  },
  electrified_review: {
    source: "B41-030",
    level: "review",
    title: "Electrified or controlled opening",
    find: (f) => (f.req.electrified === "yes" || f.req.securityDevices === "yes" || f.electric ? "electrified or controlled: products, power, fail states, wiring and fire response need review" : null),
  },
  fire_door_not_rated: {
    source: "B41-031",
    level: "hold",
    title: "Fire rating needed, door type not rated",
    find: (f) => (f.req.fire === "yes" && f.sel.door && isNonRated(f.sel.door.fireRating) ? `needs a fire rating, but door type ${f.sel.door.code} is non-rated; a schedule rating can't change that` : null),
  },
  fire_assembly_review: {
    source: "B41-032",
    level: "review",
    title: "Fire-rated opening needs one listed assembly",
    find: (f) => (f.req.fire === "yes" ? "fire-rated: needs one complete listed assembly; a parent, a label or a panic device isn't enough" : null),
  },
  fire_closer_unknown: {
    source: "B41-033",
    level: "unknown",
    title: "Fire-rated opening, no closer declared",
    find: (f) => (f.sel.set && f.req.fire === "yes" && !(Number(f.sel.set.closerQty) > 0 && !isUnresolved(f.sel.set.closerModel)) ? `fire-rated, but library set ${f.sel.set.code} declares no closer model` : null),
  },
  fire_smoke_review: {
    source: "B41-034",
    level: "review",
    title: "Fire rating doesn't settle smoke",
    find: (f) => (f.req.fire === "yes" ? "a fire rating doesn't make it a smoke door; smoke needs its own seals, bottom and review" : null),
  },
  egress_review: {
    source: "B41-035",
    level: "review",
    title: "Egress opening needs an operation review",
    find: (f) => (f.req.egress === "yes" ? "egress: its operation needs review; REX, credentials or software don't replace mechanical egress" : null),
  },
  accessible_review: {
    source: "B41-036",
    level: "review",
    title: "Accessible opening needs sourced criteria",
    find: (f) => (f.req.accessible === "yes" ? "accessible: needs sourced criteria and installed checks; the library holds no limits" : null),
  },
  weathering_set_missing: {
    source: "B41-037",
    level: "unknown",
    title: "Weathering needed, no weathering set",
    find: (f) => (f.req.weathering === "yes" && f.given.weathering === "" ? "needs weathering, but names no weathering set" : null),
  },
  weathering_review: {
    source: "B41-038",
    level: "review",
    title: "Weathering needs exposure and compatibility review",
    find: (f) => (f.req.weathering === "yes" || f.given.weathering !== "" ? "weathering: exposure, fit, threshold, seals and drainage need review; no tested whole is assumed" : null),
  },
  conditional_review: {
    source: "B41-039",
    level: "review",
    title: "Conditional or optional component lines",
    find: (f) => {
      const n = f.lines.filter((l) => l.bucket !== "base" && l.bucket !== "excluded" && l.bucket !== "blocked").length;
      return n ? `${count(n, "component line")} conditional, optional or unclassed: allowances until resolved` : null;
    },
  },
  compatibility_review: {
    source: "B41-040",
    level: "review",
    title: "Door, frame and hardware fit needs review",
    find: (f) => (f.sel.set && f.sel.door && f.sel.frame ? "door, frame and hardware fit together only by review for this opening" : null),
  },
  fire_rating_missing: {
    source: "B41-042",
    level: "unknown",
    title: "Fire rating needed, rating not recorded",
    find: (f) => (f.req.fire === "yes" && f.fireRating === "" ? "needs a fire rating, but the rating it needs isn't recorded" : null),
  },
} as const satisfies Record<string, Gate>;

export type GateKey = keyof typeof GATES;
export const GATE_KEYS = Object.keys(GATES) as GateKey[];

/** Check one opening against the library. */
export function checkOpening(input: OpeningInput): OpeningCheck {
  const f = factsOf(input);
  const results: GateResult[] = [];
  for (const key of GATE_KEYS) {
    const gate: Gate = GATES[key];
    const text = gate.find(f);
    if (text !== null) results.push({ gate: key, level: gate.level, text });
  }
  const status = results.some((r) => r.level === "hold") ? "HOLD" : results.some((r) => r.level === "unknown") ? "UNKNOWN" : "REVIEW";
  return { results, status, lines: f.lines };
}

export interface LineTotal {
  readonly component: string;
  readonly bucket: Bucket;
  /** Per opening, summed; null when any line is withheld. */
  readonly quantity: number | null;
}

/** The opening's component quantities, base, conditional and option lines kept apart; a withheld line stays null. */
export function componentTotals(lines: readonly ComponentLine[]): LineTotal[] {
  const out = new Map<string, LineTotal>();
  for (const l of lines) {
    const key = `${l.component.code}|${l.bucket}`;
    const was = out.get(key);
    const q = was === undefined ? l.quantity : was.quantity === null || l.quantity === null ? null : was.quantity + l.quantity;
    out.set(key, { component: l.component.code, bucket: l.bucket, quantity: q });
  }
  return [...out.values()];
}
