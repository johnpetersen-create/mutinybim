// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { inputDigest } from "../json-parts";
import { runWoodConnectedMember, type ConnectedMemberResult, type WoodConnectedMemberInput } from "../wood-connection/connected-member";
import { ndsBasisOf, ndsCodeOfRecord } from "../wood-design/nds-edition";
import { memberValuesIssue } from "../wood-products/member-catalog";
import { loadFactorOf, type ConnectorCheck, type ConnectorDemand } from "./connector-design";
import type { ConnectorDirection, ConnectorProduct, MemberSideSetting } from "./connector-settings";

/**
 * The wood member's side of a connection in a connector set. The engineer
 * states the member and its fasteners; the loads and the product's capacity
 * under each come from the set, on every read. A record keeps what it was
 * checked for: a reaction, product or member changed since makes it stale.
 */

/** What a connection reads from, without the reader that makes it. */
interface Side {
  readonly id: string;
  readonly product: ConnectorProduct | null;
  readonly points: readonly { readonly kind: string; readonly label: string; readonly widthIn: number | null; readonly depthIn: number | null; readonly demands: readonly ConnectorDemand[]; readonly noDemand: string | null }[];
  readonly checks: readonly ConnectorCheck[];
}

export interface MemberSideRead {
  readonly connection: string;
  readonly direction: ConnectorDirection;
  readonly status: "passes" | "fails" | "incomplete";
  readonly state: "unrecorded" | "current" | "stale";
  readonly result: ConnectedMemberResult | null;
  /** Why it is incomplete. */
  readonly open: readonly string[];
  /** What this would be recorded for now. */
  readonly signature: string;
  /** The calc's own input, to run or print it on its own. */
  readonly input: WoodConnectedMemberInput | null;
}

/** The member, as a set stores it: the calc's input less what the model gives. */
export type ConnectedMemberSpec = Omit<WoodConnectedMemberInput, "nds" | "method" | "demands" | "fastener" | "mark">;

export function memberSideOf(elements: Readonly<Record<string, BimElement>>, c: Side, s: MemberSideSetting): MemberSideRead {
  const open: string[] = [];
  // With a product, the loads its own checks keep: they leave out dead load where it can't govern.
  const pairs = c.product
    ? c.checks.filter((k) => k.demand.direction === s.direction).map((k) => ({ d: k.demand, cap: k.capacity }))
    : c.points.flatMap((p) => p.demands).filter((d) => d.direction === s.direction).map((d) => ({ d, cap: null }));
  if (!pairs.length) open.push(`it has no ${s.direction} load to check${c.points[0]?.noDemand ? `: ${c.points[0].noDemand}` : ""}`);
  const bases = new Set(pairs.map((x) => x.d.basis));
  if (bases.size > 1) open.push("its loads are part ASD and part LRFD: nothing is converted between them");
  if (pairs.some((x) => loadFactorOf(x.d.basis, x.d) === null)) open.push("a load states no load duration or time effect factor");
  for (const p of c.points) {
    const spec = s.member;
    const b = typeof spec.thickness_in === "number" ? spec.thickness_in * (typeof spec.plies === "number" ? spec.plies : 1) : null;
    if ((b !== null && p.widthIn !== null && Math.abs(b - p.widthIn) > 0.06) || (typeof spec.depth_in === "number" && p.depthIn !== null && Math.abs(spec.depth_in - p.depthIn) > 0.06)) { open.push(`the member stated is not the size of ${p.label} in the framing`); break; }
  }
  const code = ndsCodeOfRecord(elements);
  if (!code.ok) open.push(code.reason);
  const issue = memberValuesIssue(elements, s.member.values);
  // The worst place for each load: the most pounds, at the one capacity a product has for it.
  const by = new Map<string, { name: string; lb: number; load_factor: number; fastener_lb?: number; source: string }>();
  for (const { d, cap } of pairs) {
    const key = `${d.name}|${loadFactorOf(d.basis, d) ?? ""}|${cap ?? ""}`;
    const had = by.get(key);
    if (!had || d.lb > had.lb) by.set(key, { name: d.name, lb: Math.round(d.lb * 10) / 10, load_factor: loadFactorOf(d.basis, d) ?? 0, ...(cap === null ? {} : { fastener_lb: cap }), source: d.source });
  }
  const demands = [...by.values()].filter((d) => d.lb > 0).sort((a, b) => b.lb - a.lb).slice(0, 60);
  const signature = inputDigest([s.member, s.direction, code.ok ? code.record.edition : null, demands.map((d) => [d.name, Math.round(d.lb), d.load_factor, d.fastener_lb ?? null])]);
  const state = !s.checkedFor ? "unrecorded" : s.checkedFor === signature && !issue?.stale ? "current" : "stale";
  const base = { connection: c.id, direction: s.direction, state, signature } as const;
  if (open.length || !code.ok) return { ...base, status: "incomplete", result: null, open, input: null };
  const input = {
    ...s.member, mark: c.id, nds: ndsBasisOf(code.record), method: bases.has("lrfd") ? "LRFD" : "ASD", demands,
    ...(c.product ? { fastener: { what: c.product.model, source: c.product.source } } : {}),
  } as WoodConnectedMemberInput;
  const out = runWoodConnectedMember(input);
  if (!out.detail) return { ...base, status: "incomplete", result: null, open: out.issues.filter((x) => x.severity === "error").map((x) => x.message), input };
  return { ...base, status: out.detail.status, result: out.detail, open: out.detail.open, input };
}
