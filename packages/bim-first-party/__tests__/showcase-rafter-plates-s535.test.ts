/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase S-535: R-1 comes down through the plates on the stud under each end, R-2 rests between two studs that share its load, and nothing is reported until something moves. */
import { buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { structuralLoadPath } from "@permitzip/bim-pack-structural";
import { to } from "@permitzip/bim-units";
import { createShowcaseDemoModel } from "../src/seed";
import { RAFTER_PLATES_IDS, RAFTER_PLATES_SHEET } from "../src/seed/showcase-rafter-plates";

const model: ModelState = createShowcaseDemoModel("showcase-s535");
const mine = new Set<string>(Object.values(RAFTER_PLATES_IDS).flat());
const [first] = RAFTER_PLATES_IDS.rafters;

const findings = (m: ModelState, onlyRules?: readonly string[]) => withModelStatePacks(m, () => {
  const engine = new LintEngine();
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG, ...(onlyRules ? { onlyRules } : {}) }).filter((f) => onlyRules || f.elementIds.some((id) => mine.has(id))).map((f) => `${f.rule}: ${f.message}`);
});

it("gives each rafter end to the stud the note names", () => {
  const path = structuralLoadPath(model);
  const studs = path.beams.filter((b) => (RAFTER_PLATES_IDS.rafters as readonly string[]).includes(b.id)).map((b) => [b.id, b.startColumnId, b.endColumnId]).sort();
  expect(studs).toEqual([
    ["s535-rafter-1", "s535-stud-low-1", "s535-stud-high-1"],
    ["s535-rafter-2", null, null],
  ]);
  expect(path.unsupportedBeamEnds.filter((u) => mine.has(u.beamId))).toEqual([]);
});

it("shares each end of R-2 between its two studs, as the note says", () => {
  const path = structuralLoadPath(model);
  const lb = (rows: typeof path.columns | typeof path.footings, id: string) => Number(to(rows.find((r) => r.id === id)!.load.total, "lbf").toFixed(3));
  const rafter = path.beams.find((b) => b.id === "s535-rafter-2")!;
  for (const [wall, reaction] of [["low", rafter.startReaction], ["high", rafter.endReaction]] as const) {
    expect([0, 1, 2, 3].map((x) => lb(path.columns, `s535-stud-${wall}-${x}`))).toEqual([0, 0, 80, 40]);
    expect(Number(to(reaction.total, "lbf").toFixed(3))).toBe(120);
    expect(lb(path.footings, `s535-ftg-${wall}`)).toBe(120);
  }
});

it("reports nothing as drawn, and both ends of a rafter raised off the plates", () => {
  expect(findings(model)).toEqual([]);
  const rafter = model.elements[first];
  if (rafter?.kind !== "beam" || rafter.placement?.kind !== "line") throw new Error("The rafter is missing");
  const placement = { ...rafter.placement, startOffsetMm: rafter.placement.startOffsetMm + 100, endOffsetMm: rafter.placement.endOffsetMm + 100 };
  const raised = findings({ ...model, elements: { ...model.elements, [first]: { ...rafter, placement } } });
  expect(raised).toHaveLength(2);
  for (const said of raised) expect(said).toMatch(/^struct\.bearing_length: S[LH]-2 is .+ from R-1 at its (start|end) but stops too low to carry it/);
});

it("names the plate and the stud where a stud is short, and the plate where one side of an end has no stud", () => {
  const short = ["s535-stud-low-1", "s535-stud-high-1"].map((id) => {
    const stud = model.elements[id];
    if (stud?.kind !== "column" || stud.height === undefined) throw new Error("The stud is missing");
    return [id, { ...stud, height: stud.height - 6.35 }] as const;
  });
  expect(findings({ ...model, elements: { ...model.elements, ...Object.fromEntries(short) } }).sort()).toEqual([
    "struct.bearing_length: SH-2 stops 0.25\" short of PH-1, the plate under R-1 at its end: it doesn't carry that end",
    "struct.bearing_length: SL-2 stops 0.25\" short of PL-1, the plate under R-1 at its start: it doesn't carry that end",
  ]);
  const { "s535-stud-low-3": _low, "s535-stud-high-3": _high, ...open } = model.elements;
  const said = findings({ ...model, elements: open });
  for (const [end, plate, stud] of [["start", "PL-2", "SL-3"], ["end", "PH-2", "SH-3"]]) expect(said).toContain(`struct.beam_end_unsupported: R-2's ${end} rests on ${plate}, which only ${stud} carries: nothing is under it on the other side within 4'-0\"`);
});

it("names the phase that leaves an end of R-2 open, in the check and the load path", () => {
  const changed = Object.fromEntries([...mine].flatMap((id) => {
    const el = model.elements[id];
    return el ? [[id, { ...el, phaseCreated: "phase-existing", ...(/^s535-stud-(low|high)-3$/.test(id) ? { phaseDemolished: "phase-new" } : {}) }] as const] : [];
  }));
  const phased = { ...model, elements: { ...model.elements, ...changed } } as ModelState;
  const said = findings(phased);
  const { problems } = structuralLoadPath(phased);
  for (const [end, plate, near, far] of [["start", "PL-2", "SL-3", "SL-4"], ["end", "PH-2", "SH-3", "SH-4"]]) {
    expect(said).toContain(`struct.beam_end_unsupported: R-2's ${end} rests on ${plate}, which only ${near} carries in New construction: nothing is under it on the other side within 4'-0"`);
    expect(problems).toContain(`R-2's ${end} has no support the load path can read in New construction and 2 more phases, but the only support taken is ${near} and ${far}`);
  }
});

it("names R-1, not the stud below, for a block nailed to R-1's side, and the stud once the block stands clear", () => {
  const [rafter, stud] = [model.elements[first], model.elements["s535-stud-low-1"]];
  if (rafter?.kind !== "beam" || rafter.placement?.kind !== "line" || stud?.kind !== "column" || stud.placement?.kind !== "point") throw new Error("S-535 is not as expected");
  const IN = 25.4;
  // A 2x4 along R-1 near midspan, level, and a stud 2 in. short of its start.
  const block = (clearIn: number) => {
    const [x, y, topMm] = [rafter.start.x + (1.5 + clearIn) * IN, rafter.start.y + 40 * IN, 112 * IN];
    const [start, end] = [{ x, y }, { x, y: y + 12 * IN }];
    const position = { x, y: y + 0.75 * IN };
    return findings({ ...model, elements: {
      ...model.elements,
      "bk-1": { ...rafter, id: "bk-1", start, end, widthMm: 1.5 * IN, depthMm: 3.5 * IN, values: { ...rafter.values, mark: "BK-1" }, placement: { ...rafter.placement, start, end, startOffsetMm: topMm, endOffsetMm: topMm } },
      "st-9": { ...stud, id: "st-9", position, height: topMm - 5 * IN, values: { ...stud.values, mark: "ST-9" }, placement: { ...stud.placement, position } },
    } } as unknown as ModelState, ["struct.bearing_length", "struct.beam_end_unsupported"]).filter((f) => f.includes("BK-1") && f.includes("start"));
  };
  expect(block(0)).toEqual(['struct.beam_end_unsupported: BK-1 has no verified support at its start. Candidate member R-1 is at its side. The load path takes ST-9, 1.5" away, as its support.']);
  expect(block(2)).toEqual(['struct.bearing_length: BK-1 is 1.5" above ST-9 at its start: the load path takes it as the support, but nothing carries it']);
});

it("prints S-535 with its marks and no layout finding", () => {
  const page = sceneToSvg(buildSheetSceneFor(model, RAFTER_PLATES_SHEET, { projectName: "Showcase" }));
  for (const text of ["R-1", "R-2", "U-1", "SL-2", "SH-2", "PL-2", "PH-2", "SECTION ALONG RAFTER R-1", "R-1 ON THE HIGH PLATES"]) expect(page).toContain(text);
  expect(page.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")).toContain("ASSUMED TO WEIGH 240 LB");
  expect(sheetProof(model, RAFTER_PLATES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});
