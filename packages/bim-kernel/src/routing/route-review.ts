// SPDX-License-Identifier: Apache-2.0
import { reviewPartition } from "../responsibility/context";
import { asElementId, type BimElement, type ModelState } from "../types";
import { linksOf, segmentAxisLengthMm } from "./geometry";
import { systemRules } from "./rules";
import type { RunFitting, RunSegment, RunSize } from "./types";
import { routingIssues, routingNeighbours, type RunIssue } from "./validate";

type Piece = RunSegment | RunFitting;
const deleted = (element: BimElement) => "deleted" in element && element.deleted === true;
function piece(element: BimElement | undefined): element is Piece {
  return !!element && !deleted(element) && (element.kind === "run_segment" || element.kind === "run_fitting");
}

export interface RouteReviewPort { readonly elementId: string; readonly port: string }
export interface RouteReviewInput {
  readonly system: string;
  readonly members: readonly string[];
  /** Deliberately open ports, such as the ends of the scope being reviewed. */
  readonly expectedOpen?: readonly RouteReviewPort[];
}

const portKey = (p: RouteReviewPort) => JSON.stringify([p.elementId, p.port]);
const textOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const size = (input: RunSize) => {
  if ("tradeSizeMm" in input) return { kind: input.shape, nominal: mm(input.tradeSizeMm) };
  switch (input.shape) {
    case "rect": return { kind: input.shape, width: mm(input.width), height: mm(input.height),
      ...(input.openWallMm === undefined ? {} : { openWall: mm(input.openWallMm) }) };
    case "oval": return { kind: input.shape, width: mm(input.width), height: mm(input.height) };
    case "round": return { kind: input.shape, diameter: mm(input.diameter) };
    case "pipe": return { kind: input.shape, nominal: mm(input.nominalMm), material: input.material, spec: input.spec ?? null,
      materialId: input.materialId ?? null };
  }
};
const mm = (value: number) => ({ kind: "length" as const, value: value / 1000, unit: "m" as const });

/** One deliberately bounded selection, not an installed-stock, capacity, or export claim. */
export function reviewRouteSelection(model: Pick<ModelState, "revision" | "elements" | "settings">, input: RouteReviewInput,
  observe: (id: string) => void = () => undefined) {
  if (!input.members.length || input.members.length > 2000) throw new Error("Select between one and 2,000 route members.");
  if (new Set(input.members).size !== input.members.length) throw new Error("Select each route member once.");
  if ((input.expectedOpen?.length ?? 0) > input.members.length * 2) throw new Error("Select only the intentionally open ports in the route.");
  const expected = new Map((input.expectedOpen ?? []).map((p) => [portKey(p), p]));
  if (expected.size !== (input.expectedOpen?.length ?? 0)) throw new Error("List each intentionally open port once.");
  const { elements } = model;
  const read = (id: string) => {
    const element = elements[id];
    if (element && !deleted(element)) observe(id);
    return element;
  };
  const sys = read(input.system);
  if (sys?.kind !== "mep_system" || deleted(sys)) throw new Error("Select an existing system by its exact id.");
  const excluded: { id: string; reason: "missing" | "not_a_route_piece" | "different_system" }[] = [];
  const members: Piece[] = [];
  for (const id of [...input.members].sort(textOrder)) {
    const row = read(id);
    if (!row || deleted(row)) excluded.push({ id, reason: "missing" });
    else if (!piece(row)) excluded.push({ id, reason: "not_a_route_piece" });
    else if (row.systemId !== sys.id) excluded.push({ id, reason: "different_system" });
    else members.push(row);
  }
  const ids = new Set(members.map((row) => row.id));
  const adjacency = new Map(members.map((row) => [row.id, new Set<string>()]));
  const outside: { here: RouteReviewPort; there: RouteReviewPort }[] = [];
  const open: RouteReviewPort[] = [];
  const intentional: RouteReviewPort[] = [];
  const checks: RunIssue[] = [];
  const join = (a: Piece, b: Piece) => {
    adjacency.get(a.id)?.add(b.id);
    adjacency.get(b.id)?.add(a.id);
  };
  for (const row of members) {
    read(row.levelId);
    for (const id of routingNeighbours(row)) {
      const neighbor = read(id);
      if (neighbor?.kind === "part") { read(neighbor.typeId); read(neighbor.levelId); }
      if (piece(neighbor)) read(neighbor.levelId);
    }
    routingIssues(elements, row, model.settings, checks);
    const given = new Map(linksOf(row));
    const allPorts = row.kind === "run_segment" ? ["start", "end"] : row.ports.map(({ id }) => id);
    for (const port of allPorts) {
      const here = { elementId: row.id, port };
      const target = given.get(port);
      if (!target) {
        if (expected.delete(portKey(here))) intentional.push(here);
        else open.push(here);
        continue;
      }
      const other = read(target.elementId);
      if (!ids.has(target.elementId)) outside.push({ here, there: target });
      if (!piece(other) || !ids.has(other.id)) continue;
      if (linksOf(other).some(([p, linked]) => p === target.port && linked.elementId === row.id && linked.port === port)) join(row, other);
    }
    if (row.kind === "run_fitting" && row.host) {
      const host = read(row.host.segmentId);
      if (host?.kind === "run_segment" && ids.has(host.id) && host.branches.includes(row.id)) join(row, host);
      else if (host?.kind === "run_segment" && !ids.has(host.id)) outside.push({ here: { elementId: row.id, port: "host" }, there: { elementId: host.id, port: "branch" } });
    }
    if (row.kind === "run_segment") for (const id of row.branches) {
      if (!ids.has(id)) outside.push({ here: { elementId: row.id, port: "branch" }, there: { elementId: id, port: "host" } });
    }
  }
  const seen = new Set<string>();
  const components: string[][] = [];
  for (const root of ids) {
    if (seen.has(root)) continue;
    const stack: string[] = [root], visited: string[] = [];
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      visited.push(id);
      for (const next of adjacency.get(asElementId(id)) ?? []) if (!seen.has(next)) stack.push(next);
    }
    components.push(visited.sort(textOrder));
  }
  const issues = [...new Map(checks.map((issue) => [JSON.stringify([issue.code, issue.message, [...issue.elementIds].sort(textOrder)]), issue])).values()];
  const incomplete = components.length !== 1 || !!(issues.length || outside.length || open.length || expected.size || excluded.length);
  const rules = systemRules(sys.systemKind);
  return {
    kind: "native_route_review" as const, revision: model.revision,
    system: { id: sys.id, name: sys.name, kind: sys.systemKind, domain: sys.domain, discipline: rules.discipline, reviewDiscipline: reviewPartition(sys).discipline },
    members: members.map((row) => row.kind === "run_segment" ? {
      id: row.id, kind: row.kind, levelId: row.levelId, size: size(row.size), axisLength: mm(segmentAxisLengthMm(row)),
    } : { id: row.id, kind: row.kind, levelId: row.levelId, fitting: row.fittingType, family: row.family ?? null,
      ports: row.ports.map(({ id, size: portSize }) => ({ id, size: size(portSize) })), turnDegrees: row.angleDeg ?? null }),
    standing: incomplete ? "incomplete" as const : "continuous_selection" as const,
    components, intentionalOpen: intentional, unexpectedOpen: open, expectedOpenNotFound: [...expected.values()], outside, excluded, issues,
    unassessed: ["clearance", "load_and_capacity", "stock_and_fabrication", "export_and_readback"] as const,
  };
}
