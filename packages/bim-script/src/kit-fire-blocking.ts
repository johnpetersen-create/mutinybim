// SPDX-License-Identifier: Apache-2.0
import type { BimElement, Command } from "@permitzip/bim-kernel";
import { FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, fireBlockCuts, fireBlockingOf, fireBlockingSets, fireBlockingValues, highestLevelOf, isFireBlocking, planFireBlockingSave, planFireBlockingUnsave, type FireBlockingDecision, type FireBlockingFloor, type FireBlockingScope } from "@permitzip/bim-pack-structural";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.fireBlocking / fireBlockingOf / saveFireBlocking /
 * unsaveFireBlocking: residential fireblocking coordination by IRC 2021
 * R302.11 and R302.12, from the wall and floor framing. It cuts a block only
 * where the framing leaves no doubt, asks for the engineer's decision
 * everywhere else, and states no fire-resistance rating.
 */
export interface FireBlockingSpec extends FireBlockingScope {
  readonly decisions?: readonly FireBlockingDecision[];
  readonly floors?: readonly FireBlockingFloor[];
  /** Change this set; leave out to create one. */
  readonly id?: string;
}
export interface FireBlockingInfo {
  readonly id: string;
  readonly codeOfRecord: { readonly ok: boolean; readonly text: string };
  readonly complete: boolean;
  readonly places: readonly { readonly at: string; readonly kind: string; readonly section: string; readonly status: "met" | "blocked" | "input" | "noted"; readonly text: string; readonly spaces: number }[];
  readonly blocks: readonly { readonly id: string; readonly key: string; readonly place: string; readonly wall: string; readonly size: string; readonly length: Measure }[];
  readonly cutList: readonly { readonly size: string; readonly length: Measure; readonly count: number }[];
  /** Laid out beside the joists where the engineer decided "block" at a floor's draftstop place (R302.12). */
  readonly draftstops: readonly { readonly place: string; readonly length: Measure; readonly height: Measure }[];
  /** Face area of the fireblocking material over every place blocked. */
  readonly materialArea: Measure;
  readonly structuralBlocking: number;
  readonly saved: boolean;
  readonly stale: boolean;
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const SPEC = knownOptionKeys<FireBlockingSpec>({ framing: true, dwelling: true, material: true, amendments: true, decisions: true, floors: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const mm = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
function setElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isFireBlocking(el) ? el : fail(call, `there is no fire blocking set ${id}. Read components in the script's reads.`);
}
function info(ctx: ScriptContext, el: BimElement): FireBlockingInfo {
  const r = fireBlockingOf(elementsOf(ctx), el) ?? fail("structural.fireBlockingOf", `${el.id} is not a fire blocking set.`);
  return {
    id: r.id, complete: r.complete, saved: r.saved, stale: r.stale, structuralBlocking: r.structuralBlocking,
    codeOfRecord: { ok: r.record.ok, text: r.record.ok ? `IRC ${r.record.record.edition} (${r.record.record.source})` : r.record.reason },
    places: r.places.map((p) => ({ at: p.key, kind: p.kind, section: p.section, status: p.status, text: p.text, spaces: p.spaces })),
    blocks: r.blocks.map((b) => ({ id: b.id, key: b.key, place: b.place, wall: b.wallId, size: b.size, length: mm(b.lengthMm) })),
    cutList: fireBlockCuts(r.blocks).map((c) => ({ size: c.size, length: mm(c.lengthMm), count: c.count })),
    draftstops: r.draftstops.map((d) => ({ place: d.place, length: mm(d.lengthMm), height: mm(d.top - d.under) })),
    materialArea: measure("area", Math.round(r.materialFaceMm2) / 1e6, "m2"),
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}
const edits = (ctx: ScriptContext, commands: readonly Command[]) => { for (const c of commands) ctx.edit(c as Parameters<ScriptContext["edit"]>[0]); };

export const fireBlocking = {
  /** State a fire blocking set: the framing it coordinates, what the building is, the material, and what was decided where the model can't settle it. With the id of a set, rewrites it. Returns its id. */
  fireBlocking(ctx: ScriptContext, spec: FireBlockingSpec): string {
    const call = "structural.fireBlocking";
    assertKnownOptions(spec, SPEC, call);
    const { decisions, floors, id: given, ...scope } = spec;
    const encoded = fireBlockingValues({ scope, ...(decisions ? { decisions } : {}), ...(floors ? { floors } : {}) });
    if ("refused" in encoded) return fail(call, encoded.refused);
    const elements = elementsOf(ctx);
    const had = given === undefined ? undefined : elements[given];
    if (had) {
      if (!isFireBlocking(had)) fail(call, `${had.id} is a ${had.kind}, not a fire blocking set.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const at = spec.framing.map((f) => elements[f]).find((e) => e?.kind === "component" && e.placement?.kind === "point");
    if (at?.kind !== "component" || at.placement?.kind !== "point") return fail(call, "framing names no wall, floor or roof framing set in the model. Frame it first, and read components.");
    const id = given ?? ctx.id("fire-blocking");
    ctx.edit({
      type: "create_element", elementId: id, levelId: highestLevelOf(elements, spec.framing) ?? at.placement.levelId, kind: "component", category: FIRE_BLOCKING_CATEGORY, classId: FIRE_BLOCKING_CLASS,
      placement: { kind: "point", position: at.placement.position, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a set: each place and how it is met, the blocks and their cut list, what is left to decide, and findings. */
  fireBlockingOf(ctx: ScriptContext, id: string): FireBlockingInfo { return info(ctx, setElement(ctx, "structural.fireBlockingOf", id)); },
  /** Every fire blocking set in the model. */
  fireBlockingSets(ctx: ScriptContext): FireBlockingInfo[] { return fireBlockingSets(elementsOf(ctx)).map((el) => info(ctx, el)); },
  /** Save the blocks as parts a person owns. Saving again replaces the ones this set saved, and nothing else. Returns the parts' ids. */
  saveFireBlocking(ctx: ScriptContext, id: string): readonly string[] {
    const call = "structural.saveFireBlocking";
    const plan = planFireBlockingSave(elementsOf(ctx), setElement(ctx, call, id));
    if (!plan.ok) return fail(call, plan.reason);
    edits(ctx, plan.commands);
    return plan.placed;
  },
  /** Delete the parts a set saved, and work its blocks out from the framing again. */
  unsaveFireBlocking(ctx: ScriptContext, id: string): void { edits(ctx, planFireBlockingUnsave(elementsOf(ctx), setElement(ctx, "structural.unsaveFireBlocking", id))); },
};
