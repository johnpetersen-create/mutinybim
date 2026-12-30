import {
  buildingStories,
  elementsOfKind,
  floorAt,
  levelElevationOf,
  levelOf,
  resolveFieldAt,
  runNeighbours,
  type BimElement,
  type ElementId,
  type FieldOptions,
  type FieldPathInfo,
  type FieldScalar,
  type Level,
  type RiserSegment,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { pipeCarriesQuantity, plumbingQuantity } from "../fields/plumbing";
import { bottomEnd, chainAt, endHeightMm, verticalRunIndex, type VerticalChain, type VerticalRunFilter } from "./chains";
import { STACK_MIN_RISE_MM, inchText, stackAt, stackTagText, stacksOf, type StackView } from "./stacks";
import { stackVentedByOf, ventServedStacksOf, ventedDfuOf } from "./vent-stacks";

type Elements = Readonly<Record<string, BimElement>>;

const IN = 25.4;
const MAX_BRANCH_WALK = 4000;
const CO_LOCATED_TOL_MM = 150;
const CO_LOCATED_CELL_MM = 300;

const WATER_SYSTEM_KINDS: ReadonlySet<string> = new Set([
  "domestic_cold_water",
  "domestic_hot_water",
  "domestic_hot_water_recirc",
]);

const DRAINAGE_RISER_SERVICES: ReadonlySet<string> = new Set([
  "sanitary",
  "vent",
  "storm",
  "condensate",
]);

function riserSystemKind(service: RiserSegment["service"]): string {
  // The generic water service uses the same CW convention as its tag.
  if (service === "water" || service === "cold_water") return "domestic_cold_water";
  if (service === "hot_water") return "domestic_hot_water";
  return service;
}

const RISER_SERVICE_CODE: Readonly<Record<string, string>> = {
  sanitary: "S",
  vent: "V",
  storm: "ST",
  condensate: "CD",
  water: "CW",
  cold_water: "CW",
  hot_water: "HW",
  domestic_cold_water: "CW",
  domestic_hot_water: "HW",
  domestic_hot_water_recirc: "HWR",
  gas: "G",
};

const PLUMBING_RISER_SERVICES: ReadonlySet<string> = new Set(Object.keys(RISER_SERVICE_CODE));

const waterRiserFilter: VerticalRunFilter = (elements, seg) => {
  if (seg.domain !== "pipe") return false;
  const sys = elements[seg.systemId];
  return sys?.kind === "mep_system" && WATER_SYSTEM_KINDS.has(sys.systemKind);
};

/**
 * Stack fields on any piece of a stack (a pipe, an offset, a joint, or a
 * plumbing riser segment), so a tag on the stack prints `{stack.tag}` or its
 * own arrangement of the parts (`{stack.size}//{stack.system_code}/{stack.serves}//{stack.number}`),
 * and a schedule lists stacks by number, level range, DFU, and WSFU.
 */

export const STACK_FIELD_PATHS: readonly FieldPathInfo[] = [
  { path: "stack.tag", label: "Stack tag (size // system / rooms // number)", on: "pipe", example: '4"//S/K/L//19' },
  { path: "stack.number", label: "Stack number", on: "pipe", example: "19" },
  { path: "stack.name", label: "Stack name", on: "pipe", example: "Kitchen stack" },
  { path: "stack.size", label: "Stack size at its base", on: "pipe", example: '4"' },
  { path: "stack.system_code", label: "Stack system letter", on: "pipe", example: "S" },
  { path: "stack.serves", label: "Rooms the stack serves (code)", on: "pipe", example: "K/L" },
  { path: "stack.rooms", label: "Rooms the stack serves", on: "pipe", example: "Kitchen, Laundry" },
  { path: "stack.dfu", label: "Drainage fixture units at the stack's base", on: "pipe", example: "30" },
  {
    path: "stack.vented_dfu",
    label: "Drainage fixture units vented by the vent stack, header or VTR",
    on: "class",
    classes: ["mep.pipe", "mep.run_fitting", "mep.riser", "mep.pipe_accessory"],
    example: "24",
  },
  { path: "stack.wsfu", label: "Water supply fixture units served by the stack", on: "pipe", example: "39" },
  { path: "stack.floors", label: "Floors the stack runs through", on: "pipe", example: "3" },
  { path: "stack.level_range", label: "Levels spanned by the stack", on: "pipe", example: "Level 1 – Level 3" },
];

const PATHS: ReadonlySet<string> = new Set(STACK_FIELD_PATHS.map((p) => p.path));

const round2 = (n: number): number => Math.round(n * 100) / 100;

interface ChainFieldCache {
  readonly branchWsfu: Map<string, number | null>;
  readonly waterWsfu: Map<string, number | null>;
  readonly waterLevelRange: Map<string, { readonly levelRange: string | null; readonly floorCount: number }>;
  levels: Level[] | null;
}

const chainFieldCache = new WeakMap<Elements, ChainFieldCache>();

function getChainFieldCache(elements: Elements): ChainFieldCache {
  let cache = chainFieldCache.get(elements);
  if (!cache) {
    cache = {
      branchWsfu: new Map(),
      waterWsfu: new Map(),
      waterLevelRange: new Map(),
      levels: null,
    };
    chainFieldCache.set(elements, cache);
  }
  return cache;
}

function formatLevelRange(names: readonly string[]): string | null {
  const unique: string[] = [];
  for (const raw of names) {
    const trimmed = raw.trim();
    if (trimmed && !unique.includes(trimmed)) unique.push(trimmed);
  }
  if (unique.length === 0) return null;
  if (unique.length === 1) return unique[0] ?? null;
  return `${unique[0]} – ${unique[unique.length - 1]}`;
}

/** The building stories low to high (#1290): a datum level is never a floor a stack spans or counts. */
function storiesLowToHigh(elements: Elements): Level[] {
  const cache = getChainFieldCache(elements);
  if (!cache.levels) {
    cache.levels = buildingStories([...elementsOfKind(elements, "level")].sort((a, b) => a.elevationMm - b.elevationMm));
  }
  return cache.levels;
}

function midHeight(elements: Elements, seg: RunSegment): number {
  return (endHeightMm(elements, seg, "start") + endHeightMm(elements, seg, "end")) / 2;
}

function elementWsfu(elements: Elements, el: BimElement): number | null {
  const total = plumbingQuantity(elements, el, "wsfu_total");
  if (total !== undefined && Number.isFinite(total)) return total;
  const cold = plumbingQuantity(elements, el, "wsfu_cold");
  const hot = plumbingQuantity(elements, el, "wsfu_hot");
  if (cold !== undefined || hot !== undefined) {
    const sum = (cold !== undefined && Number.isFinite(cold) ? cold : 0) + (hot !== undefined && Number.isFinite(hot) ? hot : 0);
    return sum;
  }
  return null;
}

function chainBranchWsfu(elements: Elements, chain: VerticalChain): number | null {
  const cache = getChainFieldCache(elements).branchWsfu;
  if (cache.has(chain.key)) return cache.get(chain.key) ?? null;

  const inChain = new Set<string>([...chain.pieces, ...chain.offsets, ...chain.fittings]);
  const seenNodes = new Set<string>(inChain);
  const seenElements = new Set<string>();
  let budget = MAX_BRANCH_WALK;
  let total = 0;
  let found = false;

  const inspect = (el: BimElement | undefined) => {
    if (!el || seenElements.has(el.id)) return;
    seenElements.add(el.id);
    if (el.kind !== "part" && el.kind !== "load_point") return;
    const wsfu = elementWsfu(elements, el);
    if (wsfu !== null) {
      total += wsfu;
      found = true;
    }
  };

  for (const pid of chain.pieces) {
    const piece = elements[pid];
    if (piece?.kind !== "run_segment") continue;
    for (const branchId of piece.branches) {
      if (seenNodes.has(branchId)) continue;
      const stack: string[] = [branchId];
      seenNodes.add(branchId);
      while (stack.length > 0 && budget-- > 0) {
        const n = stack.pop() as string;
        const hash = n.indexOf("#");
        inspect(elements[hash >= 0 ? n.slice(0, hash) : n]);
        for (const m of runNeighbours(elements, n)) {
          if (seenNodes.has(m)) continue;
          seenNodes.add(m);
          stack.push(m);
        }
      }
    }
  }
  const result = found ? round2(total) : null;
  cache.set(chain.key, result);
  return result;
}

function waterChainWsfu(elements: Elements, chain: VerticalChain): number | null {
  const cache = getChainFieldCache(elements).waterWsfu;
  if (cache.has(chain.key)) return cache.get(chain.key) ?? null;

  const sys = elements[chain.systemId];
  const sysKind = sys?.kind === "mep_system" ? sys.systemKind : null;
  const pieces = chain.pieces
    .map((id) => elements[id])
    .filter((e): e is RunSegment => e?.kind === "run_segment")
    .sort((a, b) => endHeightMm(elements, a, bottomEnd(elements, a)) - endHeightMm(elements, b, bottomEnd(elements, b)));
  const lowest = pieces[0];
  let result: number | null;
  if (lowest && sysKind) {
    const q = sysKind === "domestic_cold_water" ? "wsfu_cold" : "wsfu_hot";
    const carried = pipeCarriesQuantity(elements, lowest, q);
    result = carried !== undefined && Number.isFinite(carried) ? round2(carried) : chainBranchWsfu(elements, chain);
  } else {
    result = chainBranchWsfu(elements, chain);
  }
  cache.set(chain.key, result);
  return result;
}

function waterChainLevelRange(elements: Elements, chain: VerticalChain): { readonly levelRange: string | null; readonly floorCount: number } {
  const cache = getChainFieldCache(elements).waterLevelRange;
  const hit = cache.get(chain.key);
  if (hit) return hit;

  const levels = storiesLowToHigh(elements);
  const byLevel = new Map<string, { readonly name: string; readonly elevationMm: number }>();
  for (const id of chain.pieces) {
    const seg = elements[id];
    if (seg?.kind !== "run_segment") continue;
    const lvl = floorAt(levels, midHeight(elements, seg)) ?? (elements[seg.levelId]?.kind === "level" ? (elements[seg.levelId] as Level) : null);
    const key = lvl?.id ?? seg.levelId;
    if (!byLevel.has(key)) {
      byLevel.set(key, {
        name: lvl?.name ?? "",
        elevationMm: lvl ? levelElevationOf(elements, lvl.id) : 0,
      });
    }
  }
  const ordered = [...byLevel.values()].sort((a, b) => a.elevationMm - b.elevationMm);
  const result = {
    levelRange: formatLevelRange(ordered.map((l) => l.name)),
    floorCount: ordered.length,
  };
  cache.set(chain.key, result);
  return result;
}

interface RiserStackSummary {
  readonly number: string;
  readonly name: string | null;
  readonly sizeIn: number | null;
  readonly systemCode: string | null;
  readonly servesCode: string | null;
  readonly rooms: readonly string[];
  readonly dfu: number | null;
  readonly ventedDfu: number | null;
  readonly wsfu: number | null;
  readonly floors: number;
  readonly levelRange: string | null;
  readonly tag: string | null;
  /** The stack its values are read from: the drawn stack or water riser it stands in, else the riser itself. */
  readonly owner: string;
}

const riserSummaryCache = new WeakMap<Elements, ReadonlyMap<string, RiserStackSummary>>();

function cellKey(x: number, y: number): string {
  return `${Math.floor(x / CO_LOCATED_CELL_MM)},${Math.floor(y / CO_LOCATED_CELL_MM)}`;
}

function putGrid<T>(grid: Map<string, T[]>, x: number, y: number, item: T): void {
  const k = cellKey(x, y);
  const list = grid.get(k);
  if (list) list.push(item);
  else grid.set(k, [item]);
}

function queryNearby<T>(grid: Map<string, T[]>, x: number, y: number): T[] {
  const gx = Math.floor(x / CO_LOCATED_CELL_MM);
  const gy = Math.floor(y / CO_LOCATED_CELL_MM);
  const out: T[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const list = grid.get(`${gx + dx},${gy + dy}`);
      if (list) out.push(...list);
    }
  }
  return out;
}

function chainAnchorXY(elements: Elements, chain: VerticalChain): { readonly x: number; readonly y: number } | null {
  for (const id of chain.pieces) {
    const seg = elements[id];
    if (seg?.kind === "run_segment") return { x: (seg.start.x + seg.end.x) / 2, y: (seg.start.y + seg.end.y) / 2 };
  }
  return null;
}

function riserStackSummaryOf(elements: Elements, riserId: string): RiserStackSummary | undefined {
  let index = riserSummaryCache.get(elements);
  if (!index) {
    const byRiser = new Map<string, RiserSegment[]>();
    for (const seg of elementsOfKind(elements, "riser_segment")) {
      const list = byRiser.get(seg.riserId);
      if (list) list.push(seg);
      else byRiser.set(seg.riserId, [seg]);
    }

    // Index co-located plumbing stacks and water risers once per model state (O(S + W)).
    const drainageGrid = new Map<string, { readonly x: number; readonly y: number; readonly stack: StackView }[]>();
    for (const s of stacksOf(elements).stacks) {
      const pt = chainAnchorXY(elements, s.chain);
      if (pt) putGrid(drainageGrid, pt.x, pt.y, { ...pt, stack: s });
    }
    const waterGrid = new Map<string, { readonly x: number; readonly y: number; readonly chain: VerticalChain }[]>();
    for (const c of verticalRunIndex(elements, waterRiserFilter).chains) {
      const pt = chainAnchorXY(elements, c);
      if (pt) putGrid(waterGrid, pt.x, pt.y, { ...pt, chain: c });
    }

    // Index load points directly anchored to riser segments once per model state (O(L)).
    const loadsByAnchor = new Map<string, { dfu: number; hasDfu: boolean; wsfu: number; hasWsfu: boolean }>();
    for (const lp of elementsOfKind(elements, "load_point")) {
      const anchor = lp.anchor;
      const targetId =
        anchor?.kind === "run_end"
          ? anchor.hostId
          : anchor?.kind === "part"
            ? anchor.partId
            : (lp.host?.elementId ?? null);
      if (!targetId) continue;
      let acc = loadsByAnchor.get(targetId);
      if (!acc) {
        acc = { dfu: 0, hasDfu: false, wsfu: 0, hasWsfu: false };
        loadsByAnchor.set(targetId, acc);
      }
      const d = plumbingQuantity(elements, lp, "dfu");
      if (d !== undefined && Number.isFinite(d)) {
        acc.dfu += d;
        acc.hasDfu = true;
      }
      const w = elementWsfu(elements, lp);
      if (w !== null) {
        acc.wsfu += w;
        acc.hasWsfu = true;
      }
    }

    const built = new Map<string, RiserStackSummary>();
    for (const [id, pieces] of byRiser) {
      const levelEntries = new Map<string, { readonly name: string; readonly elevationMm: number }>();
      let maxDiamIn: number | null = null;
      let directDfu = 0;
      let hasDirectDfu = false;
      let directWsfu = 0;
      let hasDirectWsfu = false;

      const stories = storiesLowToHigh(elements);
      for (const seg of pieces) {
        // A piece on a datum level ("U.S. 4TH FLOOR BEAM") counts under the story it is in (#1290).
        const own = levelOf(elements, seg);
        const lvl = own ? (floorAt(stories, own.elevationMm) ?? own) : null;
        const name = lvl?.name.trim() || seg.partition?.level?.trim() || "";
        if (name) {
          const key = lvl?.id ?? name.toLowerCase();
          if (!levelEntries.has(key)) {
            levelEntries.set(key, {
              name,
              elevationMm: lvl ? levelElevationOf(elements, lvl.id) : Number.POSITIVE_INFINITY,
            });
          }
        }
        if (seg.profile.shape === "round") {
          const dIn = Math.round((seg.profile.diameter / IN) * 1000) / 1000;
          if (maxDiamIn === null || dIn > maxDiamIn) maxDiamIn = dIn;
        }
        const direct = loadsByAnchor.get(seg.id);
        if (direct) {
          if (direct.hasDfu) {
            directDfu += direct.dfu;
            hasDirectDfu = true;
          }
          if (direct.hasWsfu) {
            directWsfu += direct.wsfu;
            hasDirectWsfu = true;
          }
        }
      }

      const ordered = [...levelEntries.values()].sort(
        (a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
      const levelNames = ordered.map((l) => l.name);
      const levelRange = formatLevelRange(levelNames);
      const sample = pieces[0];
      if (!sample || !PLUMBING_RISER_SERVICES.has(sample.service)) continue;
      const serviceCode = RISER_SERVICE_CODE[sample.service] ?? null;

      // In a shared chase, compare distances only among matching services.
      const systemKind = riserSystemKind(sample.service);
      const isDrainage = DRAINAGE_RISER_SERVICES.has(systemKind);
      const isWater = WATER_SYSTEM_KINDS.has(systemKind);
      let matchedStack: StackView | null = null;
      let matchedWater: VerticalChain | null = null;
      const px = sample.position.x;
      const py = sample.position.y;
      if (isDrainage) {
        let bestD = CO_LOCATED_TOL_MM;
        for (const cand of queryNearby(drainageGrid, px, py)) {
          const system = elements[cand.stack.systemId];
          if (system?.kind !== "mep_system" || system.systemKind !== systemKind) continue;
          const dist = Math.hypot(cand.x - px, cand.y - py);
          if (dist <= bestD) {
            bestD = dist;
            matchedStack = cand.stack;
          }
        }
      }
      if (isWater) {
        let bestW = CO_LOCATED_TOL_MM;
        for (const cand of queryNearby(waterGrid, px, py)) {
          const system = elements[cand.chain.systemId];
          if (system?.kind !== "mep_system" || system.systemKind !== systemKind) continue;
          const dist = Math.hypot(cand.x - px, cand.y - py);
          if (dist <= bestW) {
            bestW = dist;
            matchedWater = cand.chain;
          }
        }
      }

      const dfu = hasDirectDfu ? round2(directDfu) : (matchedStack?.dfuAtBase ?? null);
      const ventedDfu =
        systemKind === "vent" && matchedStack ? ventedDfuOf(elements, matchedStack.key) : null;
      // An explicit riser load takes precedence. Only a supply chain can
      // contribute inferred water demand, even when a fixture has several ports.
      const wsfu = hasDirectWsfu
        ? round2(directWsfu)
        : matchedWater
          ? waterChainWsfu(elements, matchedWater)
          : null;
      const sizeIn = matchedStack?.sizeIn ?? maxDiamIn;
      const systemCode = matchedStack?.systemCode || serviceCode;
      const servesCode = matchedStack?.servesCode || null;
      const rooms = matchedStack?.rooms ?? [];
      const number = matchedStack?.number ?? id;
      const name = matchedStack?.name ?? null;
      const tag = systemCode ? stackTagText({ sizeIn, systemCode, servesCode: servesCode ?? "", number }) : null;

      built.set(id, {
        number,
        name,
        sizeIn,
        systemCode,
        servesCode,
        rooms,
        dfu,
        ventedDfu,
        wsfu,
        floors: levelNames.length,
        levelRange,
        tag,
        owner: matchedStack ? `stack:${matchedStack.key}` : matchedWater ? `water:${matchedWater.key}` : `riser:${id}`,
      });
    }

    index = built;
    riserSummaryCache.set(elements, index);
  }
  return index.get(riserId);
}

function readRiserSummary(summary: RiserStackSummary, path: string): FieldScalar {
  switch (path) {
    case "stack.tag":
      return summary.tag;
    case "stack.number":
      return summary.number;
    case "stack.name":
      return summary.name;
    case "stack.size":
      return summary.sizeIn;
    case "stack.system_code":
      return summary.systemCode;
    case "stack.serves":
      return summary.servesCode;
    case "stack.rooms":
      return summary.rooms.length > 0 ? summary.rooms.join(", ") : null;
    case "stack.dfu":
      return summary.dfu;
    case "stack.vented_dfu":
      return summary.ventedDfu;
    case "stack.wsfu":
      return summary.wsfu;
    case "stack.floors":
      return summary.floors;
    case "stack.level_range":
      return summary.levelRange;
    default:
      return null;
  }
}

function readStack(s: StackView, path: string): FieldScalar {
  switch (path) {
    case "stack.tag":
      return s.tag;
    case "stack.number":
      return s.number;
    case "stack.name":
      return s.name;
    case "stack.size":
      return s.sizeIn;
    case "stack.system_code":
      return s.systemCode || null;
    case "stack.serves":
      return s.servesCode || null;
    case "stack.rooms":
      return s.rooms.length > 0 ? s.rooms.join(", ") : null;
    case "stack.dfu":
      return s.dfuAtBase;
    case "stack.vented_dfu":
      return null;
    case "stack.wsfu":
      // StackView covers waste, vent, storm and condensate. A fixture on
      // one of these branches draws its water through a separate supply.
      return null;
    case "stack.floors":
      return s.floors.length;
    case "stack.level_range":
      return formatLevelRange(s.floors.map((f) => f.levelName));
    default:
      return null;
  }
}

function formatFieldResult(path: string, value: FieldScalar): { readonly value: FieldScalar; readonly text: string } {
  if (value === null) return { value: null, text: "" };
  const text =
    path === "stack.size" && typeof value === "number"
      ? inchText(value)
      : typeof value === "number"
        ? String(round2(value))
        : String(value);
  return { value, text };
}

/**
 * The stack an element's `stack.*` values belong to (#1291): every pipe, joint and riser segment of
 * one stack carries the same DFU and WSFU, so a combined schedule row and a total count them once per
 * key, never once per piece. A riser standing in a drawn stack shares the drawn stack's key. Null
 * when the element is on no stack.
 */
export function stackOwnerOf(elements: Elements, elementId: string): string | null {
  const el = elements[elementId];
  if (el?.kind === "riser_segment") {
    if (!PLUMBING_RISER_SERVICES.has(el.service)) return null;
    return riserStackSummaryOf(elements, el.riserId)?.owner ?? `riser:${el.riserId}`;
  }
  const s = stackAt(elements, elementId as ElementId);
  if (s) return `stack:${s.key}`;
  const waterChain = chainAt(elements, elementId as ElementId, waterRiserFilter);
  return waterChain ? `water:${waterChain.key}` : null;
}

const VENT_HOP_PREFIXES = ["vents_stacks.", "vented_by."] as const;

/** Whether a tag or template path is a vent-stack relationship hop (`vents_stacks.<field>`, `vented_by.<field>`). */
export function isResolvableStackFieldPath(path: string): boolean {
  return VENT_HOP_PREFIXES.some((prefix) => path.startsWith(prefix) && path.length > prefix.length);
}

/** Related stack elements a vent-stack tag template reads (for invalidation). */
export function stackFieldReads(elements: Elements, elementId: string): readonly ElementId[] {
  const served = ventServedStacksOf(elements, elementId);
  if (served.length > 0) return served;
  return stackVentedByOf(elements, elementId);
}

/** A `stack.*` path (or `vents_stacks.<field>` / `vented_by.<field>` hop for tags) on an element, or null when another resolver owns it. */
export function resolveStackField(
  elements: Elements,
  elementId: string,
  path: string,
  opts: FieldOptions = {},
  depth = 0,
): { readonly value: FieldScalar; readonly text: string } | null {
  if (isResolvableStackFieldPath(path)) {
    if (depth >= 4) return { value: null, text: "" };
    const dot = path.indexOf(".");
    const rel = path.slice(0, dot);
    const tail = path.slice(dot + 1);
    const targets = rel === "vents_stacks" ? ventServedStacksOf(elements, elementId) : stackVentedByOf(elements, elementId);
    if (targets.length === 0) return { value: null, text: "" };
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const targetId of targets) {
      const text = resolveFieldAt(elements, targetId, tail, opts, depth + 1).text.trim();
      if (text && !seen.has(text)) {
        seen.add(text);
        parts.push(text);
      }
    }
    if (parts.length === 0) return { value: null, text: "" };
    const joined = parts.join(", ");
    return { value: joined, text: joined };
  }
  if (!PATHS.has(path)) return null;
  const el = elements[elementId];
  if (path === "stack.vented_dfu") {
    if (!el) return { value: null, text: "" };
    if (el.kind === "riser_segment") {
      if (!PLUMBING_RISER_SERVICES.has(el.service)) return null;
      const summary = riserStackSummaryOf(elements, el.riserId);
      return formatFieldResult(path, summary ? summary.ventedDfu : null);
    }
    return formatFieldResult(path, ventedDfuOf(elements, elementId));
  }
  if (el?.kind === "riser_segment") {
    if (!PLUMBING_RISER_SERVICES.has(el.service)) return null;
    const summary = riserStackSummaryOf(elements, el.riserId);
    return formatFieldResult(path, summary ? readRiserSummary(summary, path) : null);
  }
  const s = stackAt(elements, elementId as ElementId);
  if (s) {
    return formatFieldResult(path, readStack(s, path));
  }
  // Vertical domestic water risers also expose `stack.level_range` and `stack.wsfu` without claiming drainage stack numbers/tags.
  if (path === "stack.level_range" || path === "stack.wsfu") {
    const waterChain = chainAt(elements, elementId as ElementId, waterRiserFilter);
    if (waterChain) {
      const info = waterChainLevelRange(elements, waterChain);
      const qualifies = waterChain.topMm - waterChain.bottomMm >= STACK_MIN_RISE_MM - 1 || info.floorCount >= 2;
      if (qualifies) {
        const value = path === "stack.level_range" ? info.levelRange : waterChainWsfu(elements, waterChain);
        return formatFieldResult(path, value);
      }
    }
  }
  return { value: null, text: "" };
}
