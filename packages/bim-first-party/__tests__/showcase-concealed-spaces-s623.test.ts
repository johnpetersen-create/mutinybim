/**
 * @jest-environment node
 *
 * Showcase S-623: a soffit, a chimney, a chase and a stair's stringers the model doesn't draw, stated and measured
 * against the framing (IRC 2021 R302.11, R1003.18, R1003.19), and the closet under the stair (R302.7).
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, commandSchema, executeCommand, playCopy, sceneToSvg, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { fireBlockingOf } from "@permitzip/bim-pack-structural";
import { GUEST_STUDY, guestStudy } from "../testing/showcase";
import { CONCEALED_SPACES_GROUP, CONCEALED_SPACES_IDS as ids, CONCEALED_SPACES_SHEET, concealedSpacesValues } from "../src/seed/showcase-concealed-spaces";

const model = guestStudy("showcase-s623", CONCEALED_SPACES_GROUP);
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const read = (m: ModelState) => withModelStatePacks(m, () => fireBlockingOf(m.elements, m.elements[ids.fireBlocking]!)!);
const lint = (m: ModelState) => withModelStatePacks(m, () => { const e = new LintEngine(); e.build(m, []); return e.check({ config: DEFAULT_LINT_CONFIG }); }).filter((f) => f.elementIds.includes(ids.fireBlocking));

describe("Showcase S-623: concealed spaces", () => {
  it("closes every space it states, each with its own kind of closure", () => {
    const r = read(model);
    expect(r.findings.filter((f) => f.severity !== "info").map((f) => f.message)).toEqual([]);
    expect(r.places.filter((p) => p.status === "blocked").map((p) => [p.kind, p.closure, p.spaces]).sort()).toEqual([["chase", "fireblocking", 1], ["chimney", "noncombustible", 1], ["soffit", "fireblocking", 8], ["stairs", "fireblocking", 6]]);
    // 28 in. square opening less a 24 in. square chimney: 208 sq in.
    expect(r.chimneyRings.map((c) => Math.round(c.areaMm2 / 645.16))).toEqual([208]);
    expect(lint(model)).toEqual([]);
  });
  it("lines the closet under its stair on the inside faces, and asks again when nothing is stated or its door goes", () => {
    const u = read(model).underStairs[0]!;
    expect(u).toMatchObject({ stair: ids.stair, applies: true, requiredIn: 0.5 });
    expect(u.faces.map((f) => [f.wall, f.faces, f.access]).sort()).toEqual([[ids.closet.end, "west", []], [ids.closet.side, "north", [ids.closet.door]], ["s623-closet-foot", "east", []], [ids.walls.north, "south", []]].sort());
    expect(u.covers.map((c) => [c.surface, c.problem])).toEqual([["walls", null], ["underside", null]]);
    const bare = run(model, { type: "set_element_values", elementIds: [ids.fireBlocking], values: concealedSpacesValues(24, false) } as Command);
    expect(read(bare).findings.filter((f) => f.severity !== "info").map((f) => f.code)).toEqual(["input-under_stair"]);
    expect(lint(bare).map((f) => f.rule)).toEqual(["struct.fire_blocking_review"]);
    const shut = run(model, { type: "delete_elements", ids: [ids.closet.door], policy: "disconnect" } as Command);
    expect(read(shut).findings.filter((f) => f.severity !== "info").map((f) => f.code)).toEqual(["access-lost"]);
  });
  it("prints areas in the model's own units", () => {
    const metric = run(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" } as Command);
    expect(sheetProof(metric, CONCEALED_SPACES_SHEET, { projectName: "T" }).findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
  });
  it("draws the chimney 2 in. larger, and the model check reports the framing inside its clearance", () => {
    const big = run(model, { type: "set_element_values", elementIds: [ids.fireBlocking], values: concealedSpacesValues(26) } as Command);
    expect(read(big).findings.filter((f) => f.severity !== "info").map((f) => f.code)).toEqual(["chimney-clearance"]);
    expect(lint(big).map((f) => [f.rule, f.severity])).toEqual([["struct.fire_blocking_review", "warning"]]);
  });
  it("states the same bay wrong beside it, and passes none of it", () => {
    const r = withModelStatePacks(model, () => fireBlockingOf(model.elements, model.elements[ids.wrong]!)!);
    const said = (kind: string) => r.places.find((p) => p.kind === kind)!;
    expect(["under_stair_enclosure", "under_stair", "chase"].map((k) => said(k).status)).toEqual(["input", "input", "input"]);
    expect(r.complete).toBe(false);
    // Outlined from x = 10 ft: the closet's side wall starts 2.25 in. before 14 ft, so 3 ft 9 3/4 in. of the south side and all of the west end are open.
    const gaps = r.underStairs[0]!.regions.flatMap((x) => x.gaps);
    expect(gaps.map((g) => [g.kind, g.side, Math.round(g.lengthMm / 25.4 * 100) / 100])).toEqual([["no_wall", "south", 45.75], ["no_wall", "west", 48]]);
    expect(said("under_stair").text).toMatch(/3\/8" .* thick, under the 1\/2".*16" .* apart, over the 12"/);
    expect(r.findings.find((f) => f.code === "input-chase")?.message).toMatch(/ran out on 2026-06-30, before 2026-12-26/);
    const svg = withModelStatePacks(model, () => sceneToSvg(buildSheetSceneFor(model, CONCEALED_SPACES_SHEET, { projectName: "Showcase" })));
    expect(["GAP 1", "GAP 2", "LINING TO DECIDE"].map((t) => svg.split(`>${t}<`).length - 1)).toEqual([1, 1, 1]);
  });
  it("prints clean on its sheet, and a guest's copy holds no statement", () => {
    expect(sheetProof(model, CONCEALED_SPACES_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
    // No column is so narrow that its heading breaks inside a word.
    const svg = withModelStatePacks(model, () => sceneToSvg(buildSheetSceneFor(model, CONCEALED_SPACES_SHEET, { projectName: "Showcase" })));
    for (const head of ["PLACE", "SECTION", "CLOSED BY", "STATUS", "SPACES", "SURFACE", "WHERE", "COVERED BY"]) expect(svg).toContain(`>${head}<`);
    const guest = playCopy(model, GUEST_STUDY).model;
    expect(JSON.stringify(guest)).not.toMatch(/26 gauge sheet steel|under_stair|SYNTHETIC 000/);
    // The guest still sees the blocks, and a refreshed copy follows the stair.
    const drawn = (m: ModelState) => JSON.parse(String((m.elements[ids.fireBlocking] as { values?: Record<string, unknown> }).values?.["struct.fire_blocks_drawn"] ?? "[]")) as number[][];
    expect(drawn(guest)).toHaveLength(14);
    const taller = run(model, { type: "set_element_values", elementIds: [ids.stair], values: { "architecture.risers": 20 } } as Command);
    expect(drawn(playCopy(taller, GUEST_STUDY).model)).not.toEqual(drawn(guest));
  });
});
