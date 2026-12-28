// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { canonicalJson } from "@permitzip/bim-kernel";
import { evaluateLoadedHandoverCell, LOADED_HANDOVER_PRESETS, proveLoadedHandover, sealLoadedHandover, type LoadHandoverInput } from "../src/geometry/loaded-handover";
import { checkLoadedHandoverForRequest, checkLoadedHandoverWitness } from "../src/geometry/loaded-handover-witness";

const { met, short, unknown } = LOADED_HANDOVER_PRESETS;
const read = checkLoadedHandoverWitness;
test.each([[met, "met", [0, 10]], [short, "short", null], [unknown, "not_proven", [0, 4]]] as const)(
  "closed support with separate overlapping holder evidence %#", (q, verdict, verified) => {
    const result = proveLoadedHandover(q);
    expect(result.result).toMatchObject({ verdict, verified });
    expect(read(result).accepted).toBe(true);
  });

test("independent redundant holders may not sum two inadequate capacities into one adequate load path", () => {
  const q: LoadHandoverInput = { domain: [0, 2], loadN: [100, 100], holders: [
    { id: "one", engages: [0, 0], releases: [2, 2], capacityN: [55, 60] },
    { id: "two", engages: [0, 0], releases: [2, 2], capacityN: [55, 60] },
  ] };
  const x = proveLoadedHandover(q);
  expect(x.result).toMatchObject({ verdict: "short", failure: { kind: "drop", range: [0, 2] } });
  expect(x.result.cells[0]!.supportN).toEqual([55, 60]);
  expect(read(x).accepted).toBe(true);
});
test("point handover is not positive overlap, does not fabricate an open-interval drop", () => {
  const q: LoadHandoverInput = { ...met, holders: met.holders.map((h, i) => i === 1 ? { ...h, engages: [4, 4] } : h) };
  const x = proveLoadedHandover(q);
  expect(x.result.cells.every(c => c.status === "met")).toBe(true);
  expect(x.result).toMatchObject({ verdict: "short", failure: { kind: "no_overlap", from: "pawl", to: "brake-wedge" }, verified: null });
  expect(read(x).accepted).toBe(true);
});
test("uncertain timing cannot inherit a capacity or a successful handover", () => {
  const q: LoadHandoverInput = { ...met, holders: met.holders.map((h, i) => i === 1 ? { ...h, engages: [3, 5] } : h) };
  const x = proveLoadedHandover(q);
  expect(x.result).toMatchObject({ verdict: "not_proven", verified: null });
  expect(x.result.transfers[0]!.status).toBe("not_proven");
  expect(read(x).accepted).toBe(true);
  expect(evaluateLoadedHandoverCell(q, [-1, 1])).toBeNull();
});
test("two closed-form one-phase controls: exact capacity meets, 1 N deficit is short", () => {
  const q: LoadHandoverInput = { domain: [0, 1], loadN: [100, 100], holders: [
    { id: "only", engages: [-1, -1], releases: [2, 2], capacityN: [100, 100] },
  ] };
  const pass = proveLoadedHandover(q);
  const fail = proveLoadedHandover({ ...q, loadN: [101, 101] });
  expect(pass.result.verdict).toBe("met");
  expect(fail.result.verdict).toBe("short");
  expect(read(pass).accepted && read(fail).accepted).toBe(true);
});
type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Witness = ReturnType<typeof proveLoadedHandover>;
type Edit = [string, keyof typeof LOADED_HANDOVER_PRESETS, (q: Mutable<LoadHandoverInput>, r: Mutable<Witness["result"]>) => void];
const edits: Edit[] = [
  ["tiling lost", "met", (_q, r) => { r.cells.pop(); }],
  ["tiling duplicated", "met", (_q, r) => { r.cells.push(r.cells[0]!); }],
  ["tiling gap", "met", (_q, r) => { r.cells[0]!.range[1] -= .25; }],
  ["capacity exaggerated", "met", (_q, r) => { r.cells[0]!.supportN[0] += 1; }],
  ["guaranteed holder invented", "met", (_q, r) => { r.cells[0]!.guaranteed.push("brake-wedge"); }],
  ["possible holder suppressed", "met", (_q, r) => { r.cells[0]!.possible = []; }],
  ["coupling allowed fraudulently", "met", (_q, r) => { r.cells[1]!.supportN = [235, 255]; }],
  ["overlap fake bounds", "met", (_q, r) => { r.transfers[0]!.overlap = [2, 2]; }],
  ["overlap wrong id", "met", (_q, r) => { r.transfers[0]!.to = "loaded-lever"; }],
  ["overlap check deleted", "met", (_q, r) => { r.transfers.pop(); }],
  ["new load leaves old evidence", "met", (q) => { q.loadN = [130, 150]; }],
  ["new contact timing leaves old evidence", "met", (q) => { q.holders[1]!.engages = [5, 5]; }],
  ["new capacity leaves old evidence", "met", (q) => { q.holders[1]!.capacityN = [50, 60]; }],
  ["witness moved outside failing region", "short", (_q, r) => { r.failure = { kind: "drop", range: [0, 1] }; }],
  ["witness dropped", "short", (_q, r) => { r.failure = null; }],
  ["verified range fabricated", "short", (_q, r) => { r.verified = [0, 10]; }],
  ["early stop altered", "unknown", (_q, r) => { r.stop = null; }],
  ["unknown promoted to met", "unknown", (_q, r) => { r.verdict = "met"; r.verified = [0, 10]; }],
];
test.each(edits)("re-sealed tamper rejected: %s", (_name, key, edit) => {
  const w = proveLoadedHandover(LOADED_HANDOVER_PRESETS[key]);
  const q = JSON.parse(JSON.stringify(w.request));
  const r = JSON.parse(JSON.stringify(w.result));
  edit(q, r);
  const outcome = read(sealLoadedHandover(q, r));
  expect(outcome.accepted).toBe(false);
  expect(outcome.reason).not.toBe("digest");
});

test("incomplete or malformed JSON declarations never produce a supported proof", () => {
  for (const q of [
    null, {},
    { ...met, holders: [null] },
    { ...met, holders: [{ ...met.holders[0], id: ["pawl"] }] },
    { ...met, holders: [{ id: ["one"], engages: [0, 0], releases: [10, 10], capacityN: [100, 110] }] },
    { ...met, holders: [...met.holders, met.holders[0]] },
    { ...met, domain: [0, Infinity] },
    { ...met, loadN: [0, 100] },
    { ...met, holders: [{ ...met.holders[0], engages: [3, 4], releases: [2, 3] }] },
  ]) {
    const w=proveLoadedHandover(q as LoadHandoverInput);
    expect(w.result).toMatchObject({verdict:"not_proven",stop:"unsupported_input",verified:null,failure:null,cells:[],transfers:[]});
    expect(read(w).accepted).toBe(true);
  }
});

test("unknown claims cannot ride inside a resealed proof envelope", () => {
  const w=proveLoadedHandover(met);
  expect(read({ ...w, certifiedForActualLoad: true }).accepted).toBe(false);
  expect(read(sealLoadedHandover({ ...met, forceSharing: true },w.result)).accepted).toBe(false);
  expect(read(sealLoadedHandover({ ...met, holders: [{ ...met.holders[0], approved:true },...met.holders.slice(1)] },w.result)).accepted).toBe(false);
  const unexpected = proveLoadedHandover({ ...met, forceSharing: true } as LoadHandoverInput);
  expect(unexpected.result.verdict).toBe("not_proven");
  expect(read(unexpected).accepted).toBe(false);
  expect(read(sealLoadedHandover(w.request,{ ...w.result, approvedForActualLoad:true })).accepted).toBe(false);
  const r=JSON.parse(JSON.stringify(w.result));
  r.transfers[0].bothHoldFullLoadCertified=true;
  expect(read(sealLoadedHandover(w.request,r)).accepted).toBe(false);
});

test("positive temporal overlap is clipped to the requested closed domain", () => {
  const q: LoadHandoverInput={domain:[0,1],loadN:[100,100],holders:[
    {id:"outside",engages:[-4,-4],releases:[0,0],capacityN:[100,100]},
    {id:"inside",engages:[-1,-1],releases:[1,1],capacityN:[100,100]},
  ]};
  const w=proveLoadedHandover(q);
  expect(w.result.cells.every(c=>c.status==="met")).toBe(true);
  expect(w.result).toMatchObject({verdict:"short",failure:{kind:"no_overlap",from:"outside",to:"inside"},verified:null});
  expect(read(w).accepted).toBe(true);
});

test("tiny positive overlap is ordered by endpoints, not the padded numeric enclosure", () => {
  const q: LoadHandoverInput={domain:[0,2],loadN:[100,100],holders:[
    {id:"first",engages:[0,0],releases:[1+Number.EPSILON,1+Number.EPSILON],capacityN:[100,100]},
    {id:"second",engages:[1,1],releases:[2,2],capacityN:[100,100]},
  ]};
  const w=proveLoadedHandover(q);
  expect(w.result).toMatchObject({verdict:"met",verified:[0,2]});
  expect(w.result.transfers[0]?.status).toBe("met");
  expect(read(w).accepted).toBe(true);
});

test("handover never checks a different load or drops a named declaration from an array", () => {
  const serialize = jest.fn(() => [95, 100]);
  for (const input of [
    { ...met, loadN: Object.assign([200, 200] as const, { toJSON: serialize }) },
    { ...met, holders: Object.assign([...met.holders], { forceSharing: true }) },
    { ...met, loadN: Object.defineProperty([200, 200] as const, "toJSON", { value: serialize }) },
  ]) {
    const proof = proveLoadedHandover(input);
    expect(proof.result).toMatchObject({ verdict: "not_proven", stop: "unsupported_input", verified: null });
    expect(read(proof).accepted).toBe(true);
    expect(checkLoadedHandoverForRequest(proveLoadedHandover(met), input).accepted).toBe(false);
  }
  expect(serialize).not.toHaveBeenCalled();
});

test("non-JSON values fail closed rather than coercing into admissible declarations", () => {
  const cyclic: { cycle?: unknown } = {};
  cyclic.cycle = cyclic;
  for (const authored of [undefined, 1n, cyclic, { ...met, forceSharing: undefined }]) {
    const w = proveLoadedHandover(authored as LoadHandoverInput);
    expect(w.request).toBeNull();
    expect(w.result).toMatchObject({ verdict: "not_proven", stop: "unsupported_input", verified: null });
    expect(read(w).accepted).toBe(true);
  }
  const w = proveLoadedHandover(met);
  // Resealing a non-JSON unknown claim must not make it readable.
  expect(read({ ...w, result: { ...w.result, approvedForActualLoad: undefined } }).accepted).toBe(false);
});

test("a separate capable holder can satisfy the support envelope while weak adjacent holders only overlap in time", () => {
  const q: LoadHandoverInput = { domain: [0, 10], loadN: [100, 100], holders: [
    { id: "weak-a", engages: [0, 0], releases: [5, 5], capacityN: [20, 30] },
    { id: "weak-b", engages: [3, 3], releases: [10, 10], capacityN: [30, 40] },
    { id: "support", engages: [0, 0], releases: [10, 10], capacityN: [110, 120] },
  ] };
  const w = proveLoadedHandover(q);
  expect(w.result.verdict).toBe("met");
  expect(w.result.transfers[0]).toMatchObject({ from: "weak-a", to: "weak-b", status: "met" });
  expect(w.result.cells.every(c => c.supportN[0] === 110)).toBe(true);
  expect(read(w).accepted).toBe(true);
});

test("embedded validity is not currentness; separately supplied declaration must agree", () => {
  const w = proveLoadedHandover(met);
  expect(read(w).accepted).toBe(true);
  expect(checkLoadedHandoverForRequest(w, JSON.parse(JSON.stringify(met))).accepted).toBe(true);
  expect(checkLoadedHandoverForRequest(w, { ...met, loadN: [96, 100] })).toEqual({ accepted: false, reason: "request-mismatch" });
  expect(checkLoadedHandoverForRequest(w, { ...met, holders: [...met.holders].reverse() }).accepted).toBe(false);
  expect(checkLoadedHandoverForRequest(w, undefined).accepted).toBe(false);
  const unsupported = proveLoadedHandover(null as unknown as LoadHandoverInput);
  expect(checkLoadedHandoverForRequest(unsupported, null).accepted).toBe(true);
});

test("package entry exposes the solver and the separately bound reader, not the sealing helper", async () => {
  const api = await import("../src");
  expect(typeof api.proveLoadedHandover).toBe("function");
  expect(typeof api.checkLoadedHandoverForRequest).toBe("function");
  expect(api).not.toHaveProperty("sealLoadedHandover");
  const w = api.proveLoadedHandover(met);
  expect(w).toEqual(proveLoadedHandover(met));
  expect(api.checkLoadedHandoverForRequest(w, met).accepted).toBe(true);
});

test("declared load and evidence replay with independently computed SHA-384 digests", () => {
  const hash = (value: unknown) => "sha384:" + createHash("sha384").update(canonicalJson(value)).digest("hex");
  for (const input of [met, short, unknown]) {
    const { digest, storedDigest, ...body } = proveLoadedHandover(input);
    const { schema, kind, travelDigest, obstacleDigest } = body;
    const { verdict, stop, failure, verified } = body.result;
    expect(travelDigest).toBe(hash(input));
    expect(obstacleDigest).toBe(hash({ verdict, stop, failure, verified }));
    expect(digest).toBe(hash({ schema, kind, travelDigest, obstacleDigest }));
    expect(storedDigest).toBe(hash(body));
    expect(checkLoadedHandoverForRequest(JSON.parse(JSON.stringify({ ...body, digest, storedDigest })), input).accepted).toBe(true);
  }
});

test("receipts and requests from the script realm replay while inherited and computed claims fail", () => {
  const w = proveLoadedHandover(met);
  const foreign = (value: unknown): unknown => runInNewContext("JSON.parse(text)", { text: JSON.stringify(value) });
  expect(checkLoadedHandoverForRequest(foreign(w), foreign(met))).toEqual({ accepted: true, reason: null });
  expect(checkLoadedHandoverForRequest(w, foreign({ ...met, loadN: [96, 100] })).accepted).toBe(false);
  const inherited: unknown = Object.assign(Object.create({ extension: 1 }), met);
  expect(checkLoadedHandoverForRequest(w, inherited).accepted).toBe(false);
  expect(checkLoadedHandoverForRequest(w, { ...met, get domain() { return met.domain; } }).accepted).toBe(false);
  expect(checkLoadedHandoverForRequest(w, Object.assign(new Date(), met)).accepted).toBe(false);
});

test("loading and replay reject nested fields, array accessors and hidden claims", () => {
  const computed = jest.fn(() => 95);
  const ordinary = proveLoadedHandover(met);
  expect(ordinary.result).toMatchObject({ verdict: "met", verified: [0, 10] });
  expect(checkLoadedHandoverForRequest(ordinary, met).accepted).toBe(true);
  const inputs: LoadHandoverInput[] = [
    { ...met, loadN: Object.defineProperty([95, 100] as const, "0", { get: computed }) },
    { ...met, holders: Object.defineProperty([...met.holders], "extra", { value: true }) },
    { ...met, domain: Object.assign([0, 10] as const, { [Symbol("extra")]: true }) },
    { ...met, holders: met.holders.map(h => ({ ...h, capacityN: Object.assign([...h.capacityN] as const, { extra: true }) })) },
  ];
  for (const input of inputs) {
    const w = proveLoadedHandover(input);
    expect(w.result).toMatchObject({ verdict: "not_proven", stop: "unsupported_input", verified: null, failure: null, cells: [], transfers: [] });
    expect(w.request).toBeNull();
    expect(read(w).accepted).toBe(true);
    expect(read({ ...ordinary, request: input }).accepted).toBe(false);
    expect(checkLoadedHandoverForRequest(ordinary, input).accepted).toBe(false);
  }
  expect(computed).not.toHaveBeenCalled();
});

test("checks the request descriptor before comparing the declaration", () => {
  const receipt = proveLoadedHandover(met);
  const request = jest.fn(() => receipt.request);
  const unreadable = Object.defineProperty({ ...receipt }, "request", { get: request, enumerable: true });
  expect(checkLoadedHandoverForRequest(unreadable, met)).toEqual({ accepted: false, reason: "shape" });
  expect(request).not.toHaveBeenCalled();
});

test("matching a replay does not call array methods from the script realm", () => {
  const counter = { reads: 0 };
  const foreign = (value: unknown): unknown => runInNewContext(`
    const data = JSON.parse(text);
    const original = Array.prototype.map;
    Object.defineProperty(Array.prototype, "map", {
      get() { counter.reads++; return original; },
    });
    data;
  `, { text: JSON.stringify(value), counter });
  const witness = proveLoadedHandover(met);
  expect(checkLoadedHandoverForRequest(foreign(witness), foreign(met)).accepted).toBe(true);
  expect(checkLoadedHandoverForRequest(foreign(witness), foreign({ ...met, loadN: [96, 100] })).accepted).toBe(false);
  expect(counter.reads).toBe(0);
});
