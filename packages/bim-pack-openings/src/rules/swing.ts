/**
 * A door's leaf swing overlaps furniture or casework in plan. Height is not checked: a component keeps no height or
 * base offset, so a wall-hung cabinet above the door head overlaps in plan just as a floor cabinet that blocks the leaf
 * does. The finding says so; it is a plan-overlap warning until height is checked. The sweep
 * follows the Architecture add-on's door drawing: the leaf is hinged at the jamb on the side the door opens to, as
 * wide as the clear opening, and turns 90 degrees. Both sides for a double-acting door, half leaves for a pair, the
 * active leaf of a swing-and-fixed door.
 *
 * Not assessed, so never flagged: doors that slide, fold, lift, roll or revolve (no sweep), a pair whose leaves swing
 * opposite ways (which leaf goes which way isn't stored), and an operation that doesn't read or doesn't say how the
 * door moves. Only furniture and casework count: a run or a part in the sweep or the landing is the Architecture
 * add-on's door clearance rule's business (`architecture.door_clearance`, which reads the sweep from the drawing this
 * one mirrors), and a wall is the clash rules'.
 */
import { componentPlanOutline, hostLineOf, type BimElement, type Component, type Vec2 } from "@permitzip/bim-kernel";
import { emitNotChecked, type RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf, doorOperation, readHanding, type Door } from "../door-facts";
import { doorSwing } from "../exit";
import { LAYOUT_RULE_IDS, PACK_ID } from "../ids";
import { clip, quoted } from "../text";
import { feetOf } from "../units";

/** The jamb the Architecture add-on draws (graphics.ts JAMB_MM), so the sweep checked is the one drawn. */
const JAMB_MM = 45;
/** Overlap below this is a touch, not a blocked leaf (a cabinet set tight against the leaf's open position). */
const TOUCH_MM = 5;
const BLOCKING_CATEGORIES = new Set(["furniture", "casework"]);

/** One leaf's sweep: a quarter disc at `hinge`, between the closed leaf (`toward`) and the open one (`out`). */
interface Sweep {
  readonly hinge: Vec2;
  readonly toward: Vec2;
  readonly out: Vec2;
  readonly r: number;
}

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;

/** The leaves' sweeps the plan draws for the door, null when the door doesn't swing or its swing can't be read, or "unread" when the handing that picks its hinge fails. */
export function doorSweeps(elements: Readonly<Record<string, BimElement>>, door: Door, only?: Component): readonly Sweep[] | "unread" | null {
  const host = elements[door.hostId];
  const line = host ? hostLineOf(host, elements) : null;
  if (!line) return null;
  if (only) {
    // On a component-only edit, even a double-acting pair fits this loose plan
    // reach: half the opening to its jamb, half the host to its face, then a leaf.
    const far = door.width / 2 + Math.abs(line.widthMm) / 2 + Math.max(100, door.width) + Math.hypot(only.size.x, only.size.y) / 2;
    if (Math.abs(only.position.x - door.position.x) > far || Math.abs(only.position.y - door.position.y) > far) return null;
  }
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (len === 0 || !(door.width > 0)) return null;
  const swing = doorSwing(elements, door);
  if (swing.s !== "one_way" && swing.s !== "both_ways") return null;
  const { op } = doorOperation(elements, door);
  const u = { x: (line.end.x - line.start.x) / len, y: (line.end.y - line.start.y) / len };
  // INWARD is the wall's left normal (the Architecture add-on's side +1). A double-acting door sweeps both sides.
  const sides = swing.s === "both_ways" ? [1, -1] : [swing.side === "OUTWARD" ? -1 : 1];
  const face = line.widthMm / 2;
  const jamb = Math.min(JAMB_MM, door.width * 0.12);
  const clear = Math.max(100, door.width - 2 * jamb);
  const innerA = add(door.position, mul(u, -door.width / 2 + jamb));
  const innerB = add(door.position, mul(u, door.width / 2 - jamb));
  const negU = mul(u, -1);
  // With no operation the handing says which jamb it hangs on. Unread, either jamb would be a guess.
  const handing = op === null ? readHanding(elements, door) : null;
  if (handing?.s === "error") return "unread";
  const right = op !== null ? op.endsWith("RIGHT") : handing?.s === "ok" && handing.handing.startsWith("R");
  const pair = op !== null && op.startsWith("DOUBLE_DOOR");
  const active = op === "SWING_FIXED_LEFT" || op === "SWING_FIXED_RIGHT" ? clear * 0.6 : clear;
  const out: Sweep[] = [];
  for (const side of sides) {
    const n = { x: -u.y * side, y: u.x * side };
    const at = (p: Vec2): Vec2 => add(p, mul(n, face));
    if (pair) {
      out.push({ hinge: at(innerA), toward: u, out: n, r: clear / 2 }, { hinge: at(innerB), toward: negU, out: n, r: clear / 2 });
    } else if (right) {
      out.push({ hinge: at(innerB), toward: negU, out: n, r: active });
    } else {
      out.push({ hinge: at(innerA), toward: u, out: n, r: active });
    }
  }
  return out;
}

/** The polygon's part on the kept side of the line through `p` with inward normal `n` (Sutherland-Hodgman). */
function clip1(poly: readonly Vec2[], p: Vec2, n: Vec2): Vec2[] {
  const out: Vec2[] = [];
  const count = poly.length;
  if (count === 0) return out;
  const first = poly[0];
  if (first === undefined) throw new Error("Corner 1 of an outline by a door is missing.");
  // Each edge starts where the last one ended, so its start and distance carry over.
  let a = first;
  let da = dot(sub(a, p), n);
  for (let i = 1; i <= count; i++) {
    const b = i === count ? first : poly[i];
    if (b === undefined) throw new Error(`Corner ${i + 1} of an outline by a door is missing.`);
    const db = dot(sub(b, p), n);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) out.push(add(a, mul(sub(b, a), da / (da - db))));
    a = b;
    da = db;
  }
  return out;
}

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return Math.hypot(...((d) => [d.x, d.y])(sub(p, add(a, mul(ab, t)))));
}

/** True when the outline reaches more than a touch into the sweep. */
export function blocksSweep(outline: readonly Vec2[], s: Sweep): boolean {
  // Keep the part of the outline inside the leaf's quadrant, a touch in from both of its straight edges.
  const inQuadrant = clip1(clip1(outline, add(s.hinge, mul(s.toward, TOUCH_MM)), s.toward), add(s.hinge, mul(s.out, TOUCH_MM)), s.out);
  if (inQuadrant.length < 3) return false;
  // The hinge is outside that part (it sits on the quadrant's corner), so the part's nearest point is on an edge.
  let near = Infinity;
  for (let i = 0; i < inQuadrant.length; i++) {
    const a = inQuadrant[i];
    const b = inQuadrant[(i + 1) % inQuadrant.length];
    if (a === undefined || b === undefined) throw new Error("A corner of an outline inside a door's swing is missing.");
    near = Math.min(near, distToSegment(s.hinge, a, b));
  }
  return near < s.r - TOUCH_MM;
}

const doorSwingPlanOverlap: RuleDef = {
  id: LAYOUT_RULE_IDS.swingPlanOverlap,
  version: 1,
  pack: PACK_ID,
  severity: "warning",
  title: "Door leaf swing overlaps furniture or casework in plan (height not checked)",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "component", "element_type"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    // Each finding belongs to a door/piece pair. On a one-piece edit, only
    // pairs with that piece can be new or cleared, even when it is added/deleted.
    let candidate: Component | undefined;
    if (ctx.pairsFrom !== null && ctx.changed.size === 1 && ctx.changedKinds?.size === 1 && ctx.changedKinds.has("component")) {
      const [id] = ctx.changed;
      const edited = id === undefined ? undefined : ctx.model.elements[id];
      if (edited?.kind !== "component" || !BLOCKING_CATEGORIES.has(edited.category)) return;
      candidate = edited;
    }
    const sweeps = doorSweeps(ctx.model.elements, door, candidate);
    if (!sweeps || sweeps.length === 0) return;
    if (sweeps === "unread") {
      return emitNotChecked(ctx, LAYOUT_RULE_IDS.swingPlanOverlap, door.id, `${doorName(ctx, door)}'s leaf swing not checked`, "its handing couldn't be read");
    }
    const level = ctx.levelNameOf(door);
    const reach = Math.max(...sweeps.map((sw) => Math.hypot(sw.hinge.x - door.position.x, sw.hinge.y - door.position.y) + sw.r));
    const hits = new Map<string, Component>();
    const min = { x: door.position.x - reach, y: door.position.y - reach };
    const max = { x: door.position.x + reach, y: door.position.y + reach };
    for (const c of candidate ? [candidate] : ctx.componentsNear(min, max)) {
      if (!BLOCKING_CATEGORIES.has(c.category)) continue;
      // A leaf reaches no farther from the door's centre than its hinge's distance plus its length; skip pieces beyond.
      if (Math.hypot(c.position.x - door.position.x, c.position.y - door.position.y) > reach + Math.hypot(c.size.x, c.size.y) / 2) continue;
      if (ctx.levelNameOf(c) !== level) continue;
      // A component keeps no height or base offset, so an overhead piece overlaps in plan like a floor one (see the message).
      const outline = componentPlanOutline(c);
      if (sweeps.some((s) => blocksSweep(outline, s))) hits.set(c.id, c);
    }
    for (const c of hits.values()) {
      const what = quoted(c.typeName?.trim() || c.category, 32);
      const message = `${doorName(ctx, door)}: ${what} ${quoted(c.id, 32)} overlaps the door's leaf swing in plan; height not checked, so if it stands on the floor the leaf can't open fully.`;
      ctx.emit({ rule: LAYOUT_RULE_IDS.swingPlanOverlap, severity: "warning", elementIds: [door.id, c.id], at: { level, x_ft: feetOf(door.position.x), y_ft: feetOf(door.position.y), z_ft: 0 }, message: clip(message) });
    }
  },
};

export const SWING_RULES: readonly RuleDef[] = [doorSwingPlanOverlap];
