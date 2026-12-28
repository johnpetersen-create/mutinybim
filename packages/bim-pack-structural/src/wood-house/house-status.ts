// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { connectorSetOf } from "../connectors/connectors-from-model";
import { isConnectorSet } from "../connectors/connector-settings";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { hasFramingServices, serviceContactsOf } from "../framing-cuts/service-contacts";
import { pathMemberKeys } from "../gravity-transfer/path-members";
import { gravityTransferOf } from "../gravity-transfer/transfer-from-model";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { lateralSystemOf } from "../lateral/lateral-from-model";
import { isLateralSystem } from "../lateral/lateral-settings";
import { lumberOrderOf } from "../lumber-order/lumber-order-from-model";
import { isLumberOrder } from "../lumber-order/lumber-order-settings";
import { wallBracingOf } from "../wall-bracing/wall-bracing-from-model";
import { isWallBracing } from "../wall-bracing/wall-bracing-settings";
import { woodDesignRecords, woodDesignState, type WoodDesignRecord } from "../wood-design/design-record";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { woodPanelsOf } from "../wood-panels/panels-from-model";
import { isWoodPanels } from "../wood-panels/panel-settings";
import { woodPurchaseOf } from "../wood-purchase/purchase-from-model";
import { isWoodPurchase } from "../wood-purchase/purchase-settings";
import { woodFabricationOf } from "../wood-fabrication/fabrication-from-model";
import { isWoodFabrication } from "../wood-fabrication/fabrication-settings";
import { isWoodSet, type Elements } from "./house-scope";

/**
 * Where a wood house stands, stage by stage: what is done, what fails, what is
 * out of date and what was never started. It judges nothing itself. Every
 * state is read from the set, record or check that owns it, so this list and
 * that check can't disagree, and a stage with no set says so instead of being
 * left off.
 *
 * `pass` means every check made here is within its limit on the model as it is
 * now. It is not an approval, and `NOT_COVERED` says what no stage looks at.
 */
export type HouseState = "fail" | "stale" | "incomplete" | "unsupported" | "not_started" | "review_required" | "pass";
/** Worst first. */
export const HOUSE_STATES: readonly HouseState[] = ["fail", "stale", "incomplete", "unsupported", "not_started", "review_required", "pass"];
export const HOUSE_STATE_LABELS: Readonly<Record<HouseState, string>> = {
  fail: "FAIL", stale: "STALE", incomplete: "INCOMPLETE", unsupported: "NOT SUPPORTED", not_started: "NOT STARTED", review_required: "REVIEW REQUIRED", pass: "PASS",
};
export const HOUSE_STAGES = ["framing", "member_design", "gravity", "lateral", "connections", "anchors", "concealed_spaces", "services", "lumber", "panels", "purchase", "fabrication"] as const;
export type HouseStage = (typeof HOUSE_STAGES)[number];
export const HOUSE_STAGE_LABELS: Readonly<Record<HouseStage, string>> = {
  framing: "Framing laid out", member_design: "Members designed", gravity: "Gravity load path", lateral: "Wind and seismic", connections: "Connections", anchors: "Anchors in concrete",
  concealed_spaces: "Fire blocking and draftstopping", services: "Pipes, ducts and boxes in the framing", lumber: "Lumber order", panels: "Sheathing and fasteners laid out", purchase: "Purchase list and prices", fabrication: "Pieces to cut",
};
export const HOUSE_NOT_COVERED = "Foundations and soil, the strength of sheathing outside the shear walls stated, vibration, the strength of a member with a hole in it, and anything no set describes.";

export interface HouseStatusRow {
  readonly stage: HouseStage;
  /** The set it is read from; null for a stage with none. */
  readonly id: string | null;
  readonly state: HouseState;
  /** Why it isn't a pass, or what the pass covers. Never empty. */
  readonly reasons: readonly string[];
}
export interface HouseStatus {
  readonly rows: readonly HouseStatusRow[];
  /** The worst state of any row. */
  readonly state: HouseState;
  readonly dependsOn: readonly string[];
}

type Said = readonly [HouseState, string];
const rank = (s: HouseState) => HOUSE_STATES.indexOf(s);
export const worstState = (states: readonly HouseState[]): HouseState => [...states].sort((a, b) => rank(a) - rank(b))[0] ?? "not_started";
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const some = (names: readonly string[], n = 4) => `${names.slice(0, n).join(", ")}${names.length > n ? ` and ${names.length - n} more` : ""}`;

/** One row from everything said of it, worst first. With nothing against it, it passes, and `covers` says what that means. */
function rowOf(stage: HouseStage, id: string | null, said: readonly (Said | null | false)[], covers: string): HouseStatusRow {
  const all = said.filter((x): x is Said => !!x).sort((a, b) => rank(a[0]) - rank(b[0]));
  return { stage, id, state: all[0]?.[0] ?? "pass", reasons: all.length ? [...new Set(all.map((x) => x[1]))] : [covers] };
}
const found = (list: readonly { readonly severity: string; readonly message: string }[]): Said[] => list.flatMap((f): Said[] => (f.severity === "error" ? [["incomplete", f.message]] : f.severity === "warning" ? [["review_required", f.message]] : []));
const reviewed = (r: { readonly state: "none" | "current" | "stale"; readonly changed: readonly string[] }): Said | null =>
  r.state === "stale" ? ["stale", `The ${r.changed.join(" and ")} changed since the engineer's review was recorded.`] : r.state === "none" ? ["review_required", "No engineer's review is recorded on it."] : null;

function framingRow(elements: Elements, id: string, units: UnitSystem, deps: Set<string>): HouseStatusRow {
  const el = elements[id];
  if (!isWoodSet(el)) return rowOf("framing", id, [["incomplete", `${id} is not wood framing in the model now.`]], "");
  const roof = isWallFraming(el) || isFloorFraming(el) ? null : roofFramingOf(elements, el, units);
  const read = isWallFraming(el) ? wallFramingOf(elements, el, units) : isFloorFraming(el) ? floorFramingOf(elements, el, units) : roof;
  for (const d of read?.dependsOn ?? []) deps.add(d);
  if (!read) return rowOf("framing", id, [["incomplete", `${id} can't be read.`]], "");
  const n = roof?.system === "trusses" ? `${roof.trusses.length} trusses` : `${read.members.length} members`;
  return rowOf("framing", id, [
    read.duplicateOf !== null && ["incomplete", `It repeats ${read.duplicateOf}, which frames the same thing.`],
    read.stale && ["stale", "The model changed since its parts were saved."],
    !read.complete && !read.findings.some((f) => f.severity === "error") && ["incomplete", "Members are missing from it."],
    ...found(read.findings),
  ], `${n} laid out. Nothing here sizes them.`);
}

/** The path's name for the member a design is of, or null for a design the path has no name for. */
const pathKey = (r: WoodDesignRecord): string | null => (r.member === "path_member" ? r.memberKey ?? null : r.member === "floor_member" || r.member === "roof_member" ? `beam:${r.framingId}~${r.memberKey ?? ""}` : null);

function designSaid(elements: Elements, r: WoodDesignRecord & { readonly id: string }, units: UnitSystem): Said | null {
  const what = r.memberKey ?? (r.openingId ? `the header over ${r.openingId}` : "the studs");
  const now = woodDesignState(elements, r, units);
  if (now.stale) return ["stale", `${what}: ${now.reasons[0] ?? "the model changed since its design."}`];
  if (r.status === "fails" || r.status === "none_passes") return ["fail", `${what}: ${r.status === "fails" ? "the size drawn fails" : "no size tried passes"}${r.governing ? ` (${r.governing})` : ""}.`];
  if (r.status !== "passes" && r.status !== "selected") return ["incomplete", `${what}: its design is ${r.status}.`];
  return now.applied === false ? ["review_required", `${what}: its design chose ${r.selected ?? "another size"}, and the framing has ${now.currentSize ?? "none"}.`] : null;
}

const none = (stage: HouseStage, text: string): HouseStatusRow => ({ stage, id: null, state: "not_started", reasons: [text] });

/** Every stage of the house these framing sets are, in the order the work is done. */
export function woodHouseStatus(elements: Elements, framing: readonly string[], units: UnitSystem = "imperial"): HouseStatus {
  const ids = [...new Set(framing)];
  const deps = new Set<string>(ids);
  const rows: HouseStatusRow[] = ids.map((id) => framingRow(elements, id, units, deps));
  if (ids.length === 0) rows.push(none("framing", "No wood framing is listed."));
  // What belongs to this house reads one of its sets, or the wall, floor or roof one of them frames.
  const house = new Set(ids);
  for (const id of ids) {
    const el = elements[id];
    const read = !el ? null : isWallFraming(el) ? wallFramingOf(elements, el, units)?.wallId : isFloorFraming(el) ? floorFramingOf(elements, el, units)?.floorId : roofFramingOf(elements, el, units)?.roofId;
    if (read) house.add(read);
  }
  const mine = <T extends { readonly dependsOn: readonly string[] }>(is: (el: BimElement) => boolean, read: (el: BimElement) => T | null): { readonly id: string; readonly r: T }[] =>
    elementsOfKind(elements, "component").filter(is).sort((a, b) => (a.id < b.id ? -1 : 1)).flatMap((el) => {
      const r = read(el);
      if (!r || !r.dependsOn.some((d) => house.has(d))) return [];
      deps.add(el.id);
      for (const d of r.dependsOn) deps.add(d);
      return [{ id: el.id, r }];
    });

  const paths = mine(isGravityTransfer, (el) => gravityTransferOf(elements, el, units));
  const pathIds = new Set(paths.map((p) => p.id));
  const designs = woodDesignRecords(elements).filter((r) => house.has(r.framingId) || pathIds.has(r.framingId));
  for (const r of designs) deps.add(r.id);
  const designed = new Set(designs.map(pathKey));
  const said = designs.map((r) => designSaid(elements, r, units));
  for (const { id } of paths) {
    const el = elements[id];
    const keys = el ? pathMemberKeys(elements, el, units) : [];
    // The studs of a wall can be designed by their framing set instead of by the path.
    const byFraming = new Set(designs.filter((r) => r.member === "stud").flatMap((r) => { const set = elements[r.framingId]; const wall = set && isWallFraming(set) ? wallFramingOf(elements, set, units)?.wallId : null; return wall ? [`stud:${wall}`] : []; }));
    const left = keys.filter((k) => !designed.has(k) && !byFraming.has(k));
    if (left.length) said.push(["incomplete", `${left.length} of the ${keys.length} members on path ${id} have no design saved: ${some(left)}. The design of one never stands for another.`]);
  }
  const trusses = ids.flatMap((id) => { const el = elements[id]; const r = el && !isWallFraming(el) && !isFloorFraming(el) ? roofFramingOf(elements, el, units) : null; return r?.system === "trusses" ? r.trusses.map((t) => t.mark) : []; });
  if (trusses.length) said.push(["unsupported", `Trusses ${some([...new Set(trusses)])} are their supplier's design. They are not designed here: compare them with the supplier's drawings.`]);
  if (designs.length === 0 && paths.length === 0) rows.push(none("member_design", "No design is saved for any of its members, and no gravity path says what they carry."));
  else rows.push(rowOf("member_design", null, said, `${plural(designs.length, "design")} saved, each within its limits on the framing as it is now.`));

  for (const { id, r } of paths) rows.push(rowOf("gravity", id, [...found(r.findings), !r.complete && !r.findings.some((f) => f.severity === "error") && ["incomplete", "Loads do not all reach a foundation."], reviewed(r.review)], "Every load reaches a foundation or a member it is handed to, and the engineer's review is current."));
  if (paths.length === 0) rows.push(none("gravity", "No gravity load transfer lists this framing (structural.gravityTransfer)."));

  const lateral = mine(isLateralSystem, (el) => lateralSystemOf(elements, el, units));
  for (const { id, r } of lateral) {
    const by = (s: string) => r.capacity.filter((c) => c.status === s).map((c) => `${c.what.replace(/_/g, " ")} at ${c.subject}`);
    const [over, refused, unstated] = [by("over"), by("refused"), by("not_stated")];
    rows.push(rowOf("lateral", id, [
      over.length > 0 && ["fail", `Over its capacity: ${some(over)}.`], refused.length > 0 && ["incomplete", `Not worked out: ${some(refused)}.`], unstated.length > 0 && ["incomplete", `No capacity is stated: ${some(unstated)}.`],
      !r.codeOfRecord.ok && ["incomplete", r.codeOfRecord.text], !r.complete && !r.findings.some((f) => f.severity === "error") && ["incomplete", "Forces do not all reach a footing."], ...found(r.findings), reviewed(r.review),
    ], "Every stated force reaches a footing, every capacity checked is within its limit, and the engineer's review is current."));
  }
  const bracing = mine(isWallBracing, (el) => wallBracingOf(elements, el, units));
  for (const { id, r } of bracing) {
    const line = (s: string) => r.lines.filter((l) => l.status === s).map((l) => l.id);
    const [short, open, engineered] = [line("short"), line("not_worked_out"), line("engineered")];
    rows.push(rowOf("lateral", id, [
      short.length > 0 && ["fail", `Braced wall lines too short on panels: ${some(short)}.`], open.length > 0 && ["incomplete", `Braced wall lines not worked out: ${some(open)}.`],
      engineered.length > 0 && lateral.length === 0 && ["incomplete", `Lines ${some(engineered)} are designed instead, and no lateral system in this house does it.`], !r.record.ok && ["incomplete", r.record.reason], ...found(r.findings),
    ], "Every braced wall line has the panels its tables ask for."));
  }
  if (lateral.length + bracing.length === 0) rows.push(none("lateral", "Neither a lateral system nor prescriptive wall bracing lists this house (structural.lateralSystem, structural.wallBracing)."));

  const sets = mine(isConnectorSet, (el) => connectorSetOf(elements, el, units));
  for (const { id, r } of sets) {
    const by = (f: (c: (typeof r.connections)[number]) => boolean) => r.connections.filter(f).map((c) => c.id);
    const [over, open, stale, unrecorded] = [by((c) => c.overall === "over"), by((c) => c.overall === "incomplete" || c.overall === "not_chosen"), by((c) => c.choice === "stale" || c.memberSides.some((m) => m.state === "stale")), by((c) => c.choice === "unrecorded")];
    rows.push(rowOf("connections", id, [
      over.length > 0 && ["fail", `Over the product's or the wood's capacity: ${some(over)}.`], stale.length > 0 && ["stale", `The loads or members changed since these were chosen: ${some(stale)}.`],
      open.length > 0 && ["incomplete", `No product, or not every side checked: ${some(open)}.`], r.unconnected.length > 0 && ["incomplete", `Nothing connects ${some(r.unconnected)}.`],
      unrecorded.length > 0 && ["review_required", `The choice is not recorded: ${some(unrecorded)}.`], ...found(r.findings),
    ], `${plural(r.connections.length, "connection")}, each within the product's and the wood's capacity as stated.`));
  }
  if (sets.length === 0) rows.push(none("connections", "No connector set lists this framing (structural.connectors)."));
  const anchored = sets.filter((s) => s.r.anchorages.length > 0);
  for (const { id, r } of anchored) {
    const by = (f: (a: (typeof r.anchorages)[number]) => boolean) => r.anchorages.filter(f).map((a) => a.id);
    const [over, open, stale, unrecorded] = [by((a) => a.status === "fails"), by((a) => a.status === "incomplete"), by((a) => a.state === "stale"), by((a) => a.state === "unrecorded")];
    rows.push(rowOf("anchors", id, [
      over.length > 0 && ["fail", `Over the anchors' or the concrete's strength: ${some(over)}.`], stale.length > 0 && ["stale", `The loads or anchors changed since these were recorded: ${some(stale)}.`],
      open.length > 0 && ["incomplete", `Modes left open: ${some(open)}.`], unrecorded.length > 0 && ["review_required", `The result is not recorded: ${some(unrecorded)}.`],
    ], `${plural(r.anchorages.length, "anchorage")}, each within every strength worked out.`));
  }
  if (anchored.length === 0) rows.push(none("anchors", "No anchorage in concrete is stated on a connector set."));

  const fire = mine(isFireBlocking, (el) => fireBlockingOf(elements, el));
  for (const { id, r } of fire) {
    const ask = r.places.filter((p) => p.status === "input");
    rows.push(rowOf("concealed_spaces", id, [
      r.stale && ["stale", "The framing changed since its blocks were saved."], ask.length > 0 && ["incomplete", `${ask.length} places need the engineer's decision, the first: ${ask[0]?.text ?? ""}`],
      !r.record.ok && ["incomplete", r.record.reason], !r.complete && !ask.length && r.record.ok && !r.findings.some((f) => f.severity === "error") && ["incomplete", "Places are left open."], ...found(r.findings),
    ], `Each of the ${r.places.length} places found is closed as listed. No fire-resistance rating is claimed.`));
  }
  if (fire.length === 0) rows.push(none("concealed_spaces", "No fire blocking set lists this framing (structural.fireBlocking)."));

  const hosts = ids.filter((id) => isWoodSet(elements[id]));
  if (!hasFramingServices(elements)) rows.push(none("services", "No service runs, fittings or boxes are in what was read, so none were compared with the framing."));
  else {
    const c = serviceContactsOf(elements, hosts, units);
    for (const d of c.dependsOn) deps.add(d);
    const by = (k: string) => [...new Set(c.contacts.filter((x) => x.class === k).map((x) => `${x.serviceId} in ${x.hostId}`))];
    const [cut, clash, unknown, ask] = [by("prohibited_cut"), by("physical_clash"), by("insufficient"), by("review")];
    if (c.contacts.length === 0) rows.push(rowOf("services", null, [["review_required", "No pipe, duct or box modelled meets this framing. Check that this house's services are modelled."]], ""));
    else rows.push(rowOf("services", null, [
      cut.length > 0 && ["fail", `Cuts past the limit: ${some(cut)}.`], clash.length > 0 && ["fail", `Services inside a member: ${some(clash)}.`], unknown.length > 0 && ["incomplete", `Not enough is stated to judge: ${some(unknown)}.`],
      ask.length > 0 && ["review_required", `Allowed only with something the model doesn't show: ${some(ask)}.`],
    ], `${plural(c.contacts.length, "contact")}, each within a stated limit. The strength of a member with a hole in it is not worked out.`));
  }

  const orders = mine(isLumberOrder, (el) => lumberOrderOf(elements, el, units));
  const listed = new Set(orders.flatMap((o) => o.r.settings?.sets ?? []));
  const unlisted = orders.length ? hosts.filter((id) => !listed.has(id)) : [];
  for (const { id, r } of orders) rows.push(rowOf("lumber", id, [!r.complete && ["incomplete", `${r.count.leftOut} of ${r.count.framing} members are left out of it.`], unlisted.length > 0 && ["incomplete", `No order lists ${some(unlisted)}.`], ...found(r.findings)], `All ${r.count.framing} members of the framing it lists are in the plan.`));
  if (orders.length === 0) rows.push(none("lumber", "No lumber order lists this framing (structural.lumberOrder)."));

  const layouts = mine(isWoodPanels, (el) => woodPanelsOf(elements, el, units));
  const laid = new Set(layouts.flatMap((l) => l.r.faces.map((f) => f.set)));
  const bare = layouts.length ? hosts.filter((id) => !laid.has(id)) : [];
  for (const { id, r } of layouts) rows.push(rowOf("panels", id, [bare.length > 0 && ["incomplete", `No layout covers ${some(bare)}.`], ...found(r.findings)], `${plural(r.faces.length, "face")} laid out, every joint on framing or as stated. Their strength is not judged here.`));
  if (layouts.length === 0) rows.push(none("panels", "No panel layout lists this framing (structural.woodPanels)."));
  const lists = mine(isWoodPurchase, (el) => woodPurchaseOf(elements, el, units));
  for (const { id, r } of lists) {
    const by = (k: string) => r.lines.filter((l) => l.price.status === k).map((l) => l.key);
    rows.push(rowOf("purchase", id, [
      by("stale").length > 0 && ["stale", `Prices out of date: ${some(by("stale"))}.`], !r.prices && ["incomplete", "No prices are stated."],
      r.prices !== null && by("missing").length + by("wrong_unit").length > 0 && ["incomplete", `${by("missing").length + by("wrong_unit").length} of ${r.lines.length} lines have no price that can be used.`], ...found(r.findings.filter((f) => !f.code.startsWith("price-"))),
    ], `${plural(r.lines.length, "line")}, each counted from the model and priced as its supplier stated.`));
  }
  if (lists.length === 0) rows.push(none("purchase", "No purchase list lists this framing (structural.woodPurchase)."));
  const cutting = mine(isWoodFabrication, (el) => woodFabricationOf(elements, el, units));
  const cutSets = new Set(cutting.flatMap((c) => c.r.settings?.framing ?? []));
  const uncut = cutting.length ? hosts.filter((id) => !cutSets.has(id)) : [];
  for (const { id, r } of cutting) rows.push(rowOf("fabrication", id, [
    r.pieces.some((p) => p.design === "fails") && ["fail", `The design of ${some(r.pieces.filter((p) => p.design === "fails").map((p) => p.mark))} fails.`],
    r.stale && ["stale", `The framing changed since revision ${r.issued?.revision ?? ""} was issued to the shop.`],
    uncut.length > 0 && ["incomplete", `No piece list covers ${some(uncut)}.`], !r.issued && ["review_required", "Not issued to a shop yet."],
    ...found(r.findings.filter((f) => f.code !== "issued-stale" && f.code !== "design-fails")),
  ], `${plural(r.pieces.length, "mark")}, each with its cuts, as revision ${r.issued?.revision ?? ""} was issued.`));
  if (cutting.length === 0) rows.push(none("fabrication", "No piece list lists this framing (structural.woodPieces)."));

  const order = (r: HouseStatusRow) => HOUSE_STAGES.indexOf(r.stage);
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => order(a.r) - order(b.r) || a.i - b.i).map((x) => x.r);
  return { rows: sorted, state: worstState(sorted.map((r) => r.state)), dependsOn: [...deps].filter((id) => elements[id]).sort() };
}
