/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * Station 9 benchmark runner. Checks MutinyBIM's outputs against the input model and against printed
 * schedule values (answers.json), and reports per check.
 *
 *   node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts [--tier fast|all] [--json <out.json>] [--ci]
 *   node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts --output <envelope.json>
 *   node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts --write-output <envelope.json>
 *
 * --output checks an envelope result someone else produced (kinds, boundaries.spaces, audit.openingGeometryIssues)
 * against the model, instead of running the engine. The file must carry all three sections with the engine's
 * types and surface categories, or the run fails before any check. --write-output saves the engine's own result
 * in that format. --ci prints check ids, outcomes and totals only (no marks or values).
 *
 * Exit codes: 0 every check passed or failed as recorded; 1 a check failed that should pass, or an --output file
 * is malformed; 2 a recorded known gap now passes (close it in answers.json); 3 setup error (export missing, sha
 * mismatch, unknown or repeated flag, answers.json unreadable or out of step with the runner's check registry,
 * a report path that is an input, no check executed, engine threw). A known gap is accepted only with its recorded
 * symptom; any other failure of that check is an ordinary FAIL.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { ModelState } from "@permitzip/bim-kernel";
import { splitOpeningProblem, type OpeningFragment } from "./opening-fragments.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
type Outcome = "PASS" | "FAIL" | "XFAIL" | "XPASS" | "SKIP" | "TODO";
interface Check {
  id: string;
  tier: "fast" | "heavy";
  title: string;
  expected?: "fail";
  status?: "planned" | "documented" | "runnable";
  path?: string;
  basis?: string;
  knownGap?: { issue: string | null; related?: string };
  note?: string;
}
interface Result { id: string; outcome: Outcome; detail: string; ms?: number }

function fail(msg: string): never {
  console.error(`SETUP ERROR: ${msg}`);
  process.exit(3);
}

// Strict flags: an unknown, repeated or valueless flag is a setup error, never a quiet default.
const VALUE_FLAGS = new Set(["--tier", "--output", "--json", "--write-output"]);
const BOOL_FLAGS = new Set(["--ci"]);
const flags: Record<string, string | true> = {};
for (let i = 2; i < process.argv.length; i++) {
  const f = process.argv[i]!;
  if (f in flags) fail(`${f} given twice`);
  if (BOOL_FLAGS.has(f)) { flags[f] = true; continue; }
  if (!VALUE_FLAGS.has(f)) fail(`unknown argument "${f}"`);
  const v = process.argv[++i];
  if (v === undefined || v.startsWith("--")) fail(`${f} needs a value`);
  flags[f] = v;
}
const arg = (name: string) => flags[name] as string | undefined;

const answersDoc = (() => {
  try {
    return JSON.parse(readFileSync(join(HERE, "answers.json"), "utf8"));
  } catch (e) {
    return fail(`cannot read answers.json: ${(e as Error).message}`);
  }
})();
const A = answersDoc.answers ?? fail("answers.json has no answers");
const tol = answersDoc.tolerances ?? fail("answers.json has no tolerances");
for (const [k, v] of Object.entries(tol)) if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) fail(`tolerance ${k} is not a positive number`);
const tier = arg("--tier") ?? "fast";
const outputFile = arg("--output");
const jsonOut = arg("--json");
const writeOutput = arg("--write-output");
const ci = flags["--ci"] === true;
if (!["fast", "heavy", "all"].includes(tier)) fail(`unknown --tier "${tier}" (fast, heavy or all)`);
// A report never overwrites an input.
for (const [flag, target] of [["--json", jsonOut], ["--write-output", writeOutput]] as const) {
  if (!target) continue;
  const inputs = [join(HERE, "answers.json"), join(HERE, String(answersDoc.export?.file)), join(HERE, "opening-fragments.mts"),
    fileURLToPath(import.meta.url), outputFile && resolve(outputFile)];
  if (inputs.some((x) => x && resolve(x) === resolve(target))) fail(`${flag} would overwrite an input: ${target}`);
}

// The check inventory is fixed here as well as in answers.json, so dropping, duplicating, retiering, parking or
// waiving a check needs a change to both files (one reviewed commit), not a quiet edit of the answers.
const REGISTRY: Record<string, { tier: "fast" | "heavy"; status?: "planned" | "runnable" }> = {
  "export.integrity": { tier: "fast" }, "cross.spaces": { tier: "fast" }, "cross.floors": { tier: "fast" },
  "cross.openings": { tier: "fast" }, "cross.issues": { tier: "fast" }, "bay.watertight": { tier: "fast" },
  "bay.door-sizes": { tier: "fast" }, "bay.doors-in-envelope": { tier: "fast" }, "bay.door-host-placement": { tier: "fast" }, "bay.net-wall-area": { tier: "fast" },
  "m7.erv-airflow": { tier: "fast" }, "m7.erv-leaving-air": { tier: "fast" }, "m7.load-table": { tier: "fast", status: "planned" },
  "heavy.chain-rebuild": { tier: "heavy", status: "runnable" }, "heavy.five-door-energyplus": { tier: "heavy", status: "runnable" },
};
// A known gap is accepted only with its recorded symptom (for the bay checks, the doors found in the envelope, by
// mark); anything else is an ordinary failure. None is open: the bay-door gap (#433, symptom "D1117-A") closed with
// #435. To record a new gap, add its id and symptom here and mark its row "expected": "fail" in answers.json.
const KNOWN_GAPS: Record<string, string> = {};
{
  const rows: any[] = Array.isArray(answersDoc.checks) ? answersDoc.checks : [];
  const ids = rows.map((c) => c?.id);
  const problems = [
    ...(new Set(ids).size === ids.length ? [] : ["a check id repeats"]),
    ...Object.keys(REGISTRY).filter((id) => !ids.includes(id)).map((id) => `${id} missing`),
    ...ids.filter((id) => !(id in REGISTRY)).map((id) => `${id} not in the registry`),
    ...rows.filter((c) => c.id in REGISTRY && (c.tier !== REGISTRY[c.id]!.tier || c.status !== REGISTRY[c.id]!.status)).map((c) => `${c.id} tier or status changed`),
    ...rows.filter((c) => c.expected !== undefined && !(c.expected === "fail" && c.id in KNOWN_GAPS)).map((c) => `${c.id} marked as a known gap`),
  ];
  if (problems.length) fail(`answers.json checks differ from the runner's registry: ${problems.join("; ")}`);
}
const t0 = performance.now();

// --- Load and verify the export -------------------------------------------------------------------------------
const gz = (() => {
  try {
    return readFileSync(join(HERE, answersDoc.export.file));
  } catch {
    return fail(`export not found: ${answersDoc.export.file}`);
  }
})();
const sha = createHash("sha256").update(gz).digest("hex");
if (sha !== answersDoc.export.sha256) fail(`export sha256 ${sha.slice(0, 12)} is not the one answers.json was written for (${String(answersDoc.export.sha256).slice(0, 12)})`);
const model = (() => {
  try {
    return JSON.parse(gunzipSync(gz).toString("utf8")) as ModelState;
  } catch (e) {
    return fail(`export does not decompress to JSON: ${(e as Error).message}`);
  }
})();
const els = Object.values(model.elements) as any[];
const byId = model.elements as Record<string, any>;
const kinds: Record<string, number> = {};
for (const e of els) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;

// --- Produce (or read) the envelope result and the ERV ops ------------------------------------------------------
const ervParts = (["ERV-1", "ERV-2"] as const).map((mark) => ({
  mark,
  el: els.find((e) => e.kind === "part" && e.mark === mark),
  ans: A[`erv.${mark}`].value,
}));

async function runEngine() {
  const [
    { SITE_LOCATION_FEATURE },
    { PackSet, bindModelPacks },
    { MECHANICAL_PACK },
    { building, defineScript, mechanical, runScript, sliceModel },
  ] = await Promise.all([
    import("@permitzip/bim-kernel"),
    import("@permitzip/bim-pack"),
    import("@permitzip/bim-pack-mechanical"),
    import("@permitzip/bim-script"),
  ]);
  const packs = PackSet.create([MECHANICAL_PACK]);
  bindModelPacks(model.modelId, packs);
  // Results leave the script through this closure: ctx.report drops large values.
  const got: Record<string, any> = {};
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: Object.keys(kinds) as any, calc: ["mech.psychrometric_erv"] },
    parameters: {},
    run(ctx) {
      got.boundaries = building.spaceBoundaries(ctx);
      got.audit = building.envelopeAudit(ctx);
      ctx.report("spaces", (got.boundaries?.spaces ?? []).length);
      for (const p of ervParts) {
        // Only once the answers carry the schedule's effectiveness and temperatures (pending a read of M7.1).
        if (![p.ans.outdoorC, p.ans.sensiblePct, p.ans.latentPct].every((x) => Number.isFinite(x))) continue;
        const r = mechanical.psychrometrics(ctx, {
          op: "erv",
          // Outdoor at the schedule's -40 C; RH does not move the sensible leaving dry bulb.
          outdoor: { dryBulb: p.ans.outdoorC, relativeHumidityPct: 70 },
          // Exhaust: a 21 C / 30 % RH room. Design input, not from the schedule.
          exhaust: { dryBulb: 21, relativeHumidityPct: 30 },
          airflow: Number(p.el?.values?.outdoor_cfm ?? p.ans.outdoorCfm),
          sensibleEffectiveness: p.ans.sensiblePct / 100,
          latentEffectiveness: p.ans.latentPct / 100,
        });
        got[`erv:${p.mark}`] = { ok: r.ok, values: r.values, issues: r.issues };
      }
    },
  });
  const out: any = await runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], [SITE_LOCATION_FEATURE]),
    values: {},
    scriptHash: "station-9-benchmark",
    packs,
  });
  if (out.kind !== "edits") fail(`engine script did not run: ${out.kind} ${JSON.stringify(out.issues ?? out.error ?? "").slice(0, 300)}`);
  return {
    envelope: { kinds, boundaries: got.boundaries, audit: got.audit },
    erv: Object.fromEntries(ervParts.map((p) => [p.mark, got[`erv:${p.mark}`]])),
  };
}

// --- Evidence the checks rely on: complete before any coverage is reported --------------------------------------
const doorCount: number = A["bay.doors"].count;
const doorRows: any[] = A["bay.doors"].value ?? [];
const doorProblems = [
  ...(Number.isInteger(doorCount) && doorCount > 0 ? [] : ["answers.json bay.doors has no count"]),
  ...(doorRows.length === doorCount ? [] : [`${doorRows.length} door rows for ${doorCount} doors`]),
  ...(new Set(doorRows.map((d) => d.mark)).size === doorRows.length ? [] : ["door marks repeat"]),
  ...(doorRows.every((d) => Number(d.widthMm) > 0 && Number(d.heightMm) > 0) ? [] : ["a door row has no size"]),
];
const grossAnchor: number = A["bay.exteriorWallGross"]?.value?.m2;

// --- An --output file must be a whole result of the engine's shape --------------------------------------------
const CATEGORIES = new Set(["exterior_wall", "interior_wall", "air_wall", "floor_ground", "floor_interior", "floor_exterior", "roof", "ceiling", "shading"]);
function outputProblems(env: any): string[] {
  const p: string[] = [];
  const isStr = (x: unknown) => typeof x === "string" && x.length > 0;
  if (!env || typeof env !== "object") return ["not a JSON object"];
  if (!env.kinds || typeof env.kinds !== "object" || !Object.values(env.kinds).every((n) => Number.isInteger(n))) p.push("kinds missing or not counts");
  const spaces = env.boundaries?.spaces;
  if (!Array.isArray(spaces) || spaces.length === 0) p.push("boundaries.spaces missing or empty");
  if (!Array.isArray(env.audit?.openingGeometryIssues)) p.push("audit.openingGeometryIssues missing");
  let badSpace = 0, badCat = 0, badSub = 0, badIssue = 0, badNum = 0, dupSub = 0, badSurfaceId = 0, dupSurface = 0;
  const num = (x: unknown) => x === undefined || (typeof x === "number" && Number.isFinite(x));
  for (const s of Array.isArray(spaces) ? spaces : []) {
    if (!isStr(s?.spaceId) || !Array.isArray(s?.surfaces)) { badSpace++; continue; }
    // Numbers must be numbers: "0" is not a closure flux of zero.
    if (!["closureFluxM2", "exteriorWallGrossAreaM2", "exteriorWallNetAreaM2", "floorAreaM2"].every((k) => num(s[k])) ||
      !(s.watertight === undefined || typeof s.watertight === "boolean")) badNum++;
    // Since #435, an opening spanning collinear wall faces has one clipped piece on each face.
    const fragmentsByOpening = new Map<string, OpeningFragment[]>();
    const surfaceIds = new Set<string>();
    for (const su of s.surfaces) {
      if (!CATEGORIES.has(su?.category)) badCat++;
      if (!isStr(su?.id)) badSurfaceId++;
      else if (surfaceIds.has(su.id)) dupSurface++;
      else surfaceIds.add(su.id);
      if (su?.subSurfaces !== undefined && !Array.isArray(su.subSurfaces)) { badSub++; continue; }
      const seen = new Set<string>();
      for (const x of su?.subSurfaces ?? []) {
        if (!isStr(x?.elementId)) { badSub++; continue; }
        if (seen.has(x.elementId)) { dupSub++; continue; }
        seen.add(x.elementId);
        const fragments = fragmentsByOpening.get(x.elementId) ?? [];
        fragments.push({ id: x.id, hostSurfaceId: x.hostSurfaceId, verticesMm: x.verticesMm,
          surfaceId: su?.id, surfaceCategory: su?.category, surfaceVerticesMm: su?.verticesMm });
        fragmentsByOpening.set(x.elementId, fragments);
      }
    }
    for (const [id, fragments] of fragmentsByOpening) {
      const problem = splitOpeningProblem(fragments);
      if (problem) p.push(`opening ${id} in space ${s.spaceId}: ${problem}`);
    }
  }
  for (const x of Array.isArray(env.audit?.openingGeometryIssues) ? env.audit.openingGeometryIssues : []) if (!isStr(x?.elementId)) badIssue++;
  if (badSpace) p.push(`${badSpace} spaces without an id or surfaces`);
  if (badCat) p.push(`${badCat} surfaces with a category the engine doesn't emit`);
  if (badSub) p.push(`${badSub} sub-surfaces without an element id`);
  if (badIssue) p.push(`${badIssue} issues without an element id`);
  if (badNum) p.push(`${badNum} spaces with a non-numeric area or flux, or a non-boolean watertight flag`);
  if (dupSub) p.push(`${dupSub} openings repeated on one surface`);
  if (badSurfaceId) p.push(`${badSurfaceId} surfaces without an id`);
  if (dupSurface) p.push(`${dupSurface} surface ids repeated within one space`);
  return p;
}

// --- Checks ----------------------------------------------------------------------------------------------------
// [ok, detail, invalid]: invalid means the evidence is incomplete, which fails even a check recorded as a known gap.
// A fourth element, the symptom, is compared with KNOWN_GAPS before a failure is accepted as the recorded gap.
type Verdict = [boolean, string] | [boolean, string, boolean] | [boolean, string, boolean, string];
const near = (a: number, b: number, t: number) => Math.abs(a - b) <= t;

// The bay is bound to its model element, not to the number a result prints: exactly one record with the bay's
// model id, carrying the bay's number, and no other record claiming that number.
const bayNumber: string = A["bay.space"].value.number;
const bayModel = els.filter((e) => e.kind === "space" && String(e.number) === bayNumber);
function bayProblem(env: any): string | null {
  if (bayModel.length !== 1) return `${bayModel.length} model spaces numbered ${bayNumber}`;
  const recs: any[] = env.boundaries?.spaces ?? [];
  const mine = recs.filter((s) => s.spaceId === bayModel[0].id);
  const claim = recs.filter((s) => String(s.spaceNumber) === bayNumber);
  if (mine.length !== 1) return `${mine.length} records for the bay's model space`;
  if (claim.length !== 1 || claim[0] !== mine[0]) return `room ${bayNumber} is claimed by ${claim.length} records, not only the bay's`;
  return null;
}
function bay(env: any) {
  return bayProblem(env) ? undefined : (env.boundaries?.spaces ?? []).find((s: any) => s.spaceId === bayModel[0].id);
}
function bayDoorIdsInExterior(env: any): Map<string, string> {
  const doorsByMark = new Map<string, string>(); // element id -> mark
  for (const d of doorRows) {
    const el = els.find((e) => e.kind === "opening" && e.mark === d.mark);
    if (el) doorsByMark.set(el.id, d.mark);
  }
  const found = new Map<string, string>();
  for (const su of bay(env)?.surfaces ?? []) {
    if (su.category !== "exterior_wall") continue;
    for (const x of su.subSurfaces ?? []) if (doorsByMark.has(x.elementId)) found.set(x.elementId, doorsByMark.get(x.elementId)!);
  }
  return found;
}

// This pinned bay fixture has one unsplit rectangle per scheduled door. Other openings may legitimately
// span several faces. Construct the expected corners independently from the saved model, not the output's
// reported span, vertices or bay elevations. This is a model-fidelity check, not a second tender survey.
function bayHostPlacementProblems(env: any): string[] {
  const b = bay(env), level = byId[bayModel[0]?.levelId];
  const base = level?.kind === "level" ? level.elevationMm : undefined;
  if (typeof base !== "number" || !Number.isFinite(base)) return ["saved bay level elevation is unavailable"];
  const problems: string[] = [];
  const tolMm = 0.1;
  for (const d of doorRows) {
    const matches = els.filter((e) => e.kind === "opening" && e.mark === d.mark);
    if (matches.length !== 1) { problems.push(`${d.mark} is missing or ambiguous in the saved model`); continue; }
    const opening = matches[0], savedHost = byId[opening.hostId];
    const parts = (b.surfaces ?? []).flatMap((surface: any) => (surface.subSurfaces ?? [])
      .filter((piece: any) => piece.elementId === opening.id).map((piece: any) => ({ surface, piece })));
    if (parts.length !== 1) { problems.push(`${d.mark} has ${parts.length} pieces, expected one`); continue; }
    const { surface, piece } = parts[0]!;
    if (savedHost?.kind !== "wall" || surface.category !== "exterior_wall" ||
        surface.sourceElementId !== savedHost.id || piece.hostSurfaceId !== surface.id) {
      problems.push(`${d.mark} is not on its saved exterior wall`);
      continue;
    }
    const dx = savedHost.end?.x - savedHost.start?.x, dy = savedHost.end?.y - savedHost.start?.y;
    const length = Math.hypot(dx, dy), x = opening.position?.x, y = opening.position?.y;
    if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
      problems.push(`${d.mark} has no readable saved host axis or opening position`);
      continue;
    }
    const half = d.widthMm / 2, top = base + d.heightMm, ux = dx / length, uy = dy / length;
    // Each expected corner keeps its side (s: -1 or 1 along the host) and edge (z: bottom or top).
    const expected = [-1, 1].flatMap((s) => [0, 1].map((t) =>
      ({ s, t, at: [x + s * half * ux, y + s * half * uy, t ? top : base] })));
    const points = piece.verticesMm;
    if (!Array.isArray(points) || points.length !== 4 || points.some((point: unknown) =>
        !Array.isArray(point) || point.length !== 3 || point.some((v) => typeof v !== "number" || !Number.isFinite(v)))) {
      problems.push(`${d.mark} has unreadable opening vertices`);
      continue;
    }
    const corners: { s: number; t: number }[] = [];
    for (const point of points as number[][]) {
      const match = expected.findIndex((other) => other.at.every((v, i) => near(point[i]!, v, tolMm)));
      if (match >= 0) corners.push(expected.splice(match, 1)[0]!);
    }
    // The right four corners in a crossed order (a bow tie) enclose no area. Each corner must share a
    // side or an edge with the next one, which holds for any start corner and either direction.
    const crossed = corners.length === 4 && corners.some((c, i) => {
      const next = corners[(i + 1) % 4]!;
      return (c.s !== next.s) === (c.t !== next.t);
    });
    if (crossed) {
      problems.push(`${d.mark} lists its corners in a crossed order, so the outline encloses no area`);
      continue;
    }
    if (expected.length !== 0 || ![piece.widthMm, piece.heightMm, piece.grossAreaM2].every(Number.isFinite) ||
      !near(piece.widthMm, d.widthMm, tolMm) ||
      !near(piece.heightMm, d.heightMm, tolMm) || !near(piece.grossAreaM2, d.widthMm * d.heightMm / 1e6, 1e-6)) {
      problems.push(`${d.mark} has a different opening position or dimensions`);
    }
  }
  return problems;
}

function makeChecks(env: any, erv: any): Record<string, () => Verdict> {
  const spaces: any[] = env.boundaries?.spaces ?? [];
  return {
    "export.integrity": () => {
      const bad = Object.keys({ ...kinds, ...answersDoc.export.kinds }).filter((k) => kinds[k] !== answersDoc.export.kinds[k]);
      const okSha = sha === answersDoc.export.sha256; // a mismatch already stopped the run (exit 3)
      const okN = els.length === answersDoc.export.elements;
      return [okSha && okN && bad.length === 0,
        `sha ${okSha ? "ok" : "differs"}; ${els.length} elements; ${bad.length} kinds differ`];
    },
    "cross.spaces": () => {
      const modelSpaces = els.filter((e) => e.kind === "space").map((e) => e.id).sort();
      const outSpaces = spaces.map((s) => s.spaceId).sort();
      const kindsDiffer = env.kinds ? Object.keys({ ...kinds, ...env.kinds }).filter((k) => kinds[k] !== env.kinds[k]).length : 0;
      const same = JSON.stringify(modelSpaces) === JSON.stringify(outSpaces);
      return [same && kindsDiffer === 0, `${outSpaces.length} boundary records for ${modelSpaces.length} model spaces; ${kindsDiffer} kind counts differ`];
    },
    "cross.floors": () => {
      const FLOORS = new Set(["floor_ground", "floor_interior", "floor_exterior"]);
      const noFloor = spaces.filter((s) => !(s.surfaces ?? []).some((su: any) => FLOORS.has(su.category)));
      return [spaces.length > 0 && noFloor.length === 0, `${noFloor.length} of ${spaces.length} spaces have no floor`];
    },
    "cross.openings": () => {
      const subs = spaces.flatMap((s) => (s.surfaces ?? []).flatMap((su: any) => (su.subSurfaces ?? []).map((x: any) => x.elementId)));
      const unknown = subs.filter((i: string) => byId[i]?.kind !== "opening");
      return [subs.length > 0 && unknown.length === 0, `${unknown.length} of ${subs.length} sub-surface ids are not openings in the model`];
    },
    "cross.issues": () => {
      const issues = (env.audit?.openingGeometryIssues ?? []).map((x: any) => x.elementId);
      const unknown = issues.filter((i: string) => byId[i]?.kind !== "opening");
      return [spaces.length > 0 && unknown.length === 0, `${unknown.length} of ${issues.length} opening issue ids are not openings in the model`];
    },
    "bay.watertight": () => {
      const bp = bayProblem(env);
      if (bp) return [false, bp, true];
      const b = bay(env);
      const cats = new Set<string>((b.surfaces ?? []).map((s: any) => String(s.category)));
      const floor = ["floor_ground", "floor_interior", "floor_exterior"].some((c) => cats.has(c));
      const top = cats.has("roof") || cats.has("ceiling");
      const ok = b.watertight === true && Math.abs(b.closureFluxM2 ?? 1) <= tol.closureFluxM2 && floor && top;
      return [ok, `watertight ${b.watertight}, closure ${Number(b.closureFluxM2).toExponential(1)} m2, floor ${floor}, roof ${top}, floor area ${Number(b.floorAreaM2).toFixed(1)} m2`];
    },
    "bay.door-sizes": () => {
      if (doorProblems.length) return [false, `answers incomplete: ${doorProblems.join("; ")}`, true];
      const bad: string[] = [];
      for (const d of doorRows) {
        const found = els.filter((e) => e.kind === "opening" && e.mark === d.mark);
        if (found.length !== 1 || found[0].width !== d.widthMm || found[0].height !== d.heightMm) bad.push(d.mark);
      }
      const ok = doorCount - bad.length;
      return [bad.length === 0, bad.length ? `${ok} of ${doorCount}; wrong, missing or repeated: ${bad.join(", ")}` : `${ok} of ${doorCount} distinct marks at their scheduled size`];
    },
    "bay.doors-in-envelope": () => {
      if (doorProblems.length) return [false, `answers incomplete: ${doorProblems.join("; ")}`, true];
      const bp = bayProblem(env);
      if (bp) return [false, bp, true];
      const f = bayDoorIdsInExterior(env);
      const marks = [...f.values()].sort().join(", ");
      return [f.size === doorCount, `${f.size} of ${doorCount} bay doors on the bay's exterior wall faces (${marks || "none"})`, false, marks];
    },
    "bay.door-host-placement": () => {
      if (doorProblems.length) return [false, `answers incomplete: ${doorProblems.join("; ")}`, true];
      const bp = bayProblem(env);
      if (bp) return [false, bp, true];
      const problems = bayHostPlacementProblems(env);
      return [problems.length === 0, problems.length ? problems.join("; ") : `${doorCount} bay doors on their saved hosts at their saved positions`];
    },
    "bay.net-wall-area": () => {
      if (doorProblems.length) return [false, `answers incomplete: ${doorProblems.join("; ")}`, true];
      if (!Number.isFinite(grossAnchor)) return [false, "answers.json has no bay.exteriorWallGross anchor", true];
      const bp = bayProblem(env);
      if (bp) return [false, bp, true];
      const b = bay(env);
      const gross = b.exteriorWallGrossAreaM2;
      const net = b.exteriorWallNetAreaM2;
      if (typeof gross !== "number" || typeof net !== "number") return [false, "the bay record has no gross or net wall area", true];
      if (!near(gross, grossAnchor, tol.areaM2)) return [false, `gross ${gross.toFixed(2)} m2 is not the anchored ${grossAnchor.toFixed(2)} m2`, true];
      const area = (d: any) => (d.widthMm * d.heightMm) / 1e6;
      const doorM2 = doorRows.reduce((s: number, d: any) => s + area(d), 0);
      const want = grossAnchor - doorM2;
      // The net must deduct exactly the doors the result puts in the envelope: one door present and five deducted
      // (or the reverse) is inconsistent, whatever the known gap says. Bay windows are not modelled on these walls.
      const f = bayDoorIdsInExterior(env);
      const foundM2 = doorRows.filter((d) => [...f.values()].includes(d.mark)).reduce((s: number, d: any) => s + area(d), 0);
      if (!near(net, grossAnchor - foundM2, tol.areaM2)) return [false, `net ${net.toFixed(2)} m2 does not deduct the ${f.size} doors in the envelope (${(grossAnchor - foundM2).toFixed(2)} m2)`, true];
      return [near(net, want, tol.areaM2),
        `net ${net.toFixed(2)} m2; anchored gross ${grossAnchor.toFixed(2)} less ${doorCount} doors ${doorM2.toFixed(2)} = ${want.toFixed(2)} m2`, false, [...f.values()].sort().join(", ")];
    },
    "m7.erv-airflow": () => {
      const bad = ervParts.filter((p) => Number(p.el?.values?.outdoor_cfm) !== p.ans.outdoorCfm).map((p) => p.mark);
      return [bad.length === 0, ervParts.map((p) => `${p.mark} ${p.el?.values?.outdoor_cfm ?? "missing"} cfm (M7.1 ${p.ans.outdoorCfm})`).join("; ")];
    },
    "m7.erv-leaving-air": () => {
      if (!erv) return [false, "no ERV result from the engine"];
      const parts = ervParts.map((p) => {
        const v = erv[p.mark]?.values ?? {};
        const t = v.supply_leaving_dry_bulb_c;
        // The op must have succeeded with no error; a warning (frost risk at -40 C) is expected and allowed.
        const errors = (erv[p.mark]?.issues ?? []).filter((x: any) => x?.severity === "error").length;
        const warnings = (erv[p.mark]?.issues ?? []).filter((x: any) => x?.severity === "warning").length;
        const ran = erv[p.mark]?.ok === true && errors === 0;
        return { mark: p.mark, t, ran, warnings, ok: ran && typeof t === "number" && near(t, p.ans.leavingC, tol.ervLeavingC), want: p.ans.leavingC };
      });
      return [parts.every((p) => p.ok), parts.map((p) => `${p.mark} ${typeof p.t === "number" ? p.t.toFixed(2) : "none"} C (M7.1 ${p.want} C)${p.ran ? "" : ", op failed"}${p.warnings ? `, ${p.warnings} warning` : ""}`).join("; ")];
    },
  };
}

async function main() {
  const checks: Check[] = answersDoc.checks;
  const wanted = checks.filter((c) => tier === "all" || c.tier === tier || (outputFile && c.tier === "fast"));
  let env: any;
  let erv: any;
  const tE = performance.now();
  if (outputFile) {
    try {
      env = JSON.parse(readFileSync(outputFile, "utf8"));
    } catch (e) {
      fail(`cannot read --output: ${(e as Error).message}`);
    }
    const bad = outputProblems(env);
    if (bad.length) {
      console.log(`\nOUTPUT INVALID (${outputFile}): ${bad.join("; ")}\n`);
      process.exit(1);
    }
  } else if (wanted.some((c) => c.tier === "fast")) {
    try {
      ({ envelope: env, erv } = await runEngine());
      if (writeOutput) writeFileSync(writeOutput, JSON.stringify(env) + "\n");
    } catch (e) {
      fail(`engine threw: ${(e as Error).stack ?? e}`);
    }
  }
  const engineMs = Math.round(performance.now() - tE);
  const impl = env ? makeChecks(env, erv) : {};
  const results: Result[] = [];
  for (const c of wanted) {
    if (c.status === "planned") { results.push({ id: c.id, outcome: "TODO", detail: c.note ?? "planned" }); continue; }
    if (c.tier === "heavy" || c.status === "documented") { results.push({ id: c.id, outcome: "SKIP", detail: `heavy tier, not run here${c.path ? `; run ${c.path}` : ""}. ${c.note ?? ""}`.trim() }); continue; }
    if (outputFile && c.id === "m7.erv-leaving-air") { results.push({ id: c.id, outcome: "SKIP", detail: "needs the engine; --output checks a file" }); continue; }
    const fn = (impl as any)[c.id];
    if (!fn) { results.push({ id: c.id, outcome: "FAIL", detail: "no implementation for this check id" }); continue; }
    const s = performance.now();
    let ok: boolean, detail: string, invalid = false, symptom: string | undefined;
    try { [ok, detail, invalid = false, symptom] = fn(); } catch (e) { ok = false; detail = `threw: ${(e as Error).message}`; invalid = true; }
    const notTheGap = c.expected === "fail" && !ok && !invalid && symptom !== KNOWN_GAPS[c.id];
    if (notTheGap) detail += ` | not the recorded gap (expected ${KNOWN_GAPS[c.id]} only)`;
    const outcome: Outcome = invalid || notTheGap ? "FAIL" : c.expected === "fail" ? (ok ? "XPASS" : "XFAIL") : ok ? "PASS" : "FAIL";
    if (c.expected === "fail") detail += ` | known gap: ${c.knownGap?.issue ?? "issue not filed yet"}${c.knownGap?.related ? `, see ${c.knownGap.related}` : ""}`;
    results.push({ id: c.id, outcome, detail, ms: Math.round(performance.now() - s) });
  }

  const color = process.stdout.isTTY;
  const paint = (o: Outcome) => !color ? o : o === "PASS" || o === "XFAIL" ? `\x1b[32m${o}\x1b[0m` : o === "FAIL" || o === "XPASS" ? `\x1b[31m${o}\x1b[0m` : `\x1b[33m${o}\x1b[0m`;
  const count = (o: Outcome) => results.filter((r) => r.outcome === o).length;
  const executed = results.filter((r) => ["PASS", "FAIL", "XFAIL", "XPASS"].includes(r.outcome)).length;
  const totalMs = Math.round(performance.now() - t0);
  const totals = `${executed} executed: ${count("PASS")} pass, ${count("XFAIL")} known gaps, ${count("FAIL")} fail, ${count("XPASS")} gaps now passing; ${count("SKIP")} skipped, ${count("TODO")} planned`;
  if (ci) {
    for (const r of results) console.log(`${r.id} ${r.outcome}`);
    console.log(totals);
  } else {
    console.log(`\nStation 9 benchmark, tier ${outputFile ? `fast (checking ${outputFile})` : tier}; export ${sha.slice(0, 12)}, ${els.length} elements\n`);
    for (const r of results) console.log(`  ${paint(r.outcome).padEnd(color ? 14 : 5)} ${r.id.padEnd(24)} ${r.detail}`);
    // The runner's clock starts after Node and its modules have loaded: process start and npm ci are not in "total".
    console.log(`\n  ${totals}; engine ${engineMs} ms, total ${totalMs} ms (after module load)\n`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ export: sha, tier, outputFile: outputFile ?? null, engineMs, totalMs, executed,
    results: ci ? results.map(({ id, outcome }) => ({ id, outcome })) : results }, null, 2));
  if (executed === 0) fail(`no check executed for tier ${tier}${tier === "heavy" ? ": the heavy jobs run from heavy/chain and heavy/energyplus" : ""}`);
  process.exit(count("FAIL") ? 1 : count("XPASS") ? 2 : 0);
}

main().catch((e) => fail(String((e as Error).stack ?? e)));
