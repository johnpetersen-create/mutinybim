// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { solveGraph } from "./joint-graph";
import { auditGraph, evaluateGraph, type Band, type GraphWitness } from "./joint-graph-witness";
import { canonicalJson, copyPlainData, sha384Digest } from "@permitzip/bim-kernel";
import { dockLevellerFixtureSchema, dockLevellerQuestion, readDockLevellerSeat, sameDockLeveller, type DockLevellerFixture, type DockLevellerPhase } from "./dock-leveller-witness";
export type { DockLevellerFixture } from "./dock-leveller-witness";

const dockLevellerSha = (value: unknown) => sha384Digest(new TextEncoder().encode(canonicalJson(value)));
const snapshot = <T>(input: T): T => copyPlainData(input, () => { throw Error("invalid dock-leveller wire data"); });
function parseFixture(input: unknown): DockLevellerFixture {
  const parsed = dockLevellerFixtureSchema.safeParse(snapshot(input));
  if (!parsed.success) throw Error("invalid dock-leveller fixture");
  return parsed.data;
}

export function dockLevellerFixture(changes: Partial<DockLevellerFixture> = {}): DockLevellerFixture {
  return { liftDeg: 12, springNmRad: [1100, 1130], pivotMu: [.1, .2], lipWeightN: [400, 404],
    camThroughDeg: 16, anchorChartEnd: 2, footLimitN: 700, deckSeatLimitN: 910, lipSeatLimitN: 230,
    camLimitN: 550, depth: 6, ...changes };
}
export const DOCK_LEVELLER_PRESETS = {
  met: dockLevellerFixture(), short: dockLevellerFixture({ lipSeatLimitN: 155 }),
  unknown: dockLevellerFixture({ camThroughDeg: 8 }), partial: dockLevellerFixture({ anchorChartEnd: 1.5 }),
};
const schema = "mutiny.spatial/3", kind = "dock-leveller/v1";
type Native = { walk: GraphWitness; transfer: GraphWitness | null };
type Failed = { phase: DockLevellerPhase; id: string; cell: Band; value: Band; limit: number; relation: string };

function evidence(f: DockLevellerFixture, phase: DockLevellerPhase, w: unknown) {
  const { request, metrics } = dockLevellerQuestion(f, phase);
  const check = auditGraph(w, request);
  if (check.status !== "ok") throw Error(check.reason);
  if (check.unpaired.length) throw Error("unpaired declared moving bodies");
  const { summary } = check;
  // Keep the native proof's driver cells and the exact deciding cell; never
  // promote an unresolved cell or reconstruct a different proof partition.
  const ranges = check.cells.map(c => {
    const driver = c.drivers[0];
    if (!driver) throw Error("missing native driver cell");
    return driver;
  });
  function measure(cell: Band, fields = metrics) {
    const { expr } = evaluateGraph(request.graph, [cell], []);
    return Object.fromEntries(Object.entries(fields).map(([key, e]) => [key, expr(e).v])) as Record<keyof typeof metrics, Band>;
  }
  const cells = ranges.slice(0, summary.prefix).map(cell => {
    const values = measure(cell);
    // The two verified gap derivatives have one sign on the whole walk.
    // Intersect dependent frame enclosures with their endpoint hulls.
    if (phase === "walk") {
      const first = evaluateGraph(request.graph, [[cell[0], cell[0]]], []);
      const last = evaluateGraph(request.graph, [[cell[1], cell[1]]], []);
      for (const key of ["deckGapM", "lipGapM"] as const) {
        values[key] = [cell[1] === 1 ? 0 : last.expr(metrics[key]).v[0], first.expr(metrics[key]).v[1]];
      }
    }
    return { cell, values };
  });
  let failure: Failed | null = null;
  if (summary.failure) {
    const r = request.graph.hooks.require.find(k => k.id === summary.failure);
    if (!r) throw Error("unexpected non-hook failure");
    const { id, limit, relation } = r;
    const hit = check.hit === null ? undefined : check.cells[check.hit];
    const cell = hit?.drivers[0];
    if (!cell || hit.outcome !== "limit") throw Error("missing native failure witness");
    const { expr } = evaluateGraph(request.graph, [cell], []);
    const value = expr(r.value).v;
    if (!(relation === ">" ? value[1] <= limit : relation === ">=" ? value[1] < limit : value[0] > limit))
      throw Error("missing limit failure witness");
    failure = { phase, id, cell, value, limit, relation };
  }
  const arrival = phase === "transfer" && cells.length ? measure([1,1], dockLevellerQuestion(f, phase, "arrival").metrics) : null;
  const settled = phase === "transfer" && summary.verdict === "clear"
    ? measure([2,2], dockLevellerQuestion(f, phase, "settled").metrics) : null;
  if (settled && (!arrival || !readDockLevellerSeat(f, arrival, settled))) throw Error("seat balance did not replay");
  return { summary, cells, failure, arrival, settled };
}

function answerOf(f: DockLevellerFixture, native: { walk: unknown; transfer: unknown }) {
  const walk = evidence(f, "walk", native.walk);
  if ((walk.summary.verdict === "clear") !== !!native.transfer || (!native.transfer && native.transfer !== null)) {
    throw Error("handover requires exactly one full approach");
  }
  const transfer = native.transfer === null ? null : evidence(f, "transfer", native.transfer);
  const last = transfer ?? walk;
  const verified = last.summary.verified?.[0]?.[1] ?? (transfer ? 1 : null);
  const verdict = last.summary.verdict === "clear" ? "met" : last.failure ? "short" : "not proven";
  return { requested: [0,2] as Band, verified: verified === null ? null : [0, verified] as Band, verdict,
    stop: last.failure?.id ?? last.summary.stop, walk, transfer } as const;
}
type Declaration = { schema: typeof schema; kind: typeof kind; fixture: DockLevellerFixture; answer: ReturnType<typeof answerOf> };
export function sealDockLeveller({ schema, kind, fixture, answer, native }: Declaration & { native: Native }) {
  const declared = { schema, kind, fixture, answer };
  return { ...declared, native, declaredDigest: dockLevellerSha(declared), storedDigest: dockLevellerSha(native) };
}
export type DockLevellerReceipt = ReturnType<typeof sealDockLeveller>;
// Graph witnesses remain unknown to this boundary; auditGraph validates the
// nested proof against the freshly authored request before any use. Answer
// fields remain untyped and are compared against independently replayed values.
const receiptRecord = z.record(z.string(), z.unknown());
const receiptDigest = z.string().regex(/^sha384:[0-9a-f]{96}$/u);
// New producers can attach metadata. Never use envelope extras as evidence.
const dockLevellerReceiptSchema = z.looseObject({
  schema: z.literal(schema), kind: z.literal(kind), fixture: dockLevellerFixtureSchema,
  answer: receiptRecord, native: z.looseObject({ walk: receiptRecord, transfer: receiptRecord.nullable() }),
  declaredDigest: receiptDigest, storedDigest: receiptDigest,
});

/** Bounded synthetic fixed-profile deck/lip and anchor discharge only. The
 * authored load bands and limits are not actual equipment ratings; the native
 * graph checks only the declared pit-floor pairs. There is no site, truck,
 * occupant, obstruction-inventory or structural-capacity claim. */
export function solveDockLeveller(input: DockLevellerFixture): DockLevellerReceipt {
  const fixture = parseFixture(input);
  const walk = solveGraph(dockLevellerQuestion(fixture, "walk").request);
  const native = { walk, transfer: walk.summary.verdict === "clear"
    ? solveGraph(dockLevellerQuestion(fixture, "transfer").request) : null };
  return sealDockLeveller({ schema, kind, fixture, native, answer: answerOf(fixture, native) });
}

/** Bind the authored fixture before replaying both native graph proofs;
 * never solve again or accept unverified digest-only summaries. */
export function readDockLeveller(input: unknown, expected?: DockLevellerFixture) {
  try {
    const parsed = dockLevellerReceiptSchema.safeParse(snapshot(input));
    if (!parsed.success) throw Error("receipt shape");
    const w = parsed.data;
    if (expected !== undefined && !sameDockLeveller(parseFixture(expected), w.fixture)) throw Error("wrong fixture");
    const answer = answerOf(w.fixture, w.native);
    if (!sameDockLeveller(answer, w.answer)) throw Error("inconsistent force, gap or coverage");
    const declared = { schema: w.schema, kind: w.kind, fixture: w.fixture, answer };
    if (w.declaredDigest !== dockLevellerSha(declared) || w.storedDigest !== dockLevellerSha(w.native)) throw Error("receipt digest");
    // A valid serialized receipt answers some question. Without the caller's
    // independently retained fixture it is only suitable for display.
    return expected === undefined ? { status: "unbound" as const, answer, reason: "no expected fixture" }
      : { status: "ok" as const, answer };
  } catch (e) { return { status: "rejected" as const, reason: String(e) }; }
}
