/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { compareSharedSiteClashes } from "@permitzip/bim-lint";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (model: ModelState) => new TextEncoder().encode(modelFileText(model));
function wall(id: string, start: Vec2, end: Vec2): Command {
  return { type: "create_element", kind: "wall", elementId: id, levelId: "ground", placement: { kind: "line", start, end }, size: { thicknessMm: 200, heightMm: 3000 } };
}
function model(id: string, e: number, n: number, angle: number, elements: readonly Command[], verticalDatum = "Local height") {
  const commands: Command[] = [
    { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 },
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: e, northSouth: n, elevation: 10_000 } },
    ...(angle === 0 ? [] : [{ type: "set_true_north", angleDeg: angle } as const]),
    { type: "set_site_crs", crsCode: "LOCAL:1", horizontalDatum: "Local grid", verticalDatum, linearUnit: "m" },
    ...elements,
  ];
  return commands.reduce<ModelState>((current, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(current.revision + 1) };
  }, { modelId: id, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

it("reopens two exact native snapshots and distinguishes shared-site overlap, gap, bounds and missing geometry", async () => {
  const a = encode(model("architecture", 500_000_000, 1_000_000_000, 0,
    [wall("wall", { x: 0, y: 0 }, { x: 3000, y: 0 })]));
  const structure = [
    wall("wall", { x: 0, y: 0 }, { x: 2000, y: 0 }),
    wall("gap", { x: 100, y: -700 }, { x: 2100, y: -700 }),
    wall("wall-with-opening", { x: 0, y: 500 }, { x: 2000, y: 500 }),
    { type: "create_hosted", kind: "opening", openingType: "door", elementId: "door", hostId: "wall-with-opening", s: 1000, side: 1, size: { widthMm: 900 } } as const,
  ];
  const b = encode(model("structure", 500_001_500, 1_000_000_020, 90, structure));
  const otherDatum = encode(model("structure", 500_001_500, 1_000_000_020, 90, structure, "Alternate height"));
  const disk = new Map<string, Uint8Array>([["a.json", a], ["b.json", b]]);
  async function invoke(secondSha256 = payloadDigest(b), section = "1500") {
    let stdout = "", stderr = "";
    const io: MutinyIo = {
      repoRoot: "not-used", readFile: async () => { throw new Error("Unscoped read"); }, readFileIfExists: async (name) => disk.get(name) ?? null,
      writeFile: async () => { throw new Error("A clash review must not write"); },
      stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
    };
    const code = await runMutiny(["site-clashes", "a.json", "b.json", "--first-sha256", payloadDigest(a), "--second-sha256", secondSha256,
      "--first-ids", "wall", "--second-ids", "wall,gap,wall-with-opening,missing", "--search-mm", "100", "--section-z-mm", section, "--json"], io);
    return { code, stdout, stderr };
  }
  const result = await invoke();
  expect(result).toMatchObject({ code: 0, stderr: "" });
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({
    scope: "selected_cross_source_candidates_not_clearance",
    sectionZMm: 1500,
    frame: { referenceModelId: "architecture", secondOriginMm: { x: 1500, y: 20, z: 0 }, rotationDeg: 90 },
    first: { modelId: "architecture", sha256: payloadDigest(a), coverage: [{ id: "wall", precision: "native_solids" }] },
    second: { modelId: "structure", sha256: payloadDigest(b), coverage: [
      { id: "gap", precision: "native_solids" }, { id: "missing", precision: "unavailable", reason: "not_in_snapshot" },
      { id: "wall", precision: "native_solids" }, { id: "wall-with-opening", precision: "bounds_only" },
    ] },
    pairs: { exact: 2, boundsOnly: 1, unavailable: 1 },
    candidates: [
      { firstId: "wall", secondId: "gap", relation: "gap", section: "both_bounds" },
      { firstId: "wall", secondId: "wall", relation: "overlap" },
      { firstId: "wall", secondId: "wall-with-opening", relation: "possible_proximity" },
    ],
  });
  expect(report.candidates[0].gapMm).toBeCloseTo(20, 6);
  expect(report.candidates[1].depthMm).toBeCloseTo(80, 6);
  expect(report.candidates[2]).not.toHaveProperty("depthMm");
  expect(report.first.coverage[0].boundsMm).toEqual({ min: { x: 0, y: -100, z: 0 }, max: { x: 3000, y: 100, z: 3000 } });
  const upper = JSON.parse((await invoke(payloadDigest(b), "4000")).stdout);
  expect(upper.candidates).toHaveLength(3);
  expect(upper.candidates.every((candidate: { section: string }) => candidate.section === "neither_bounds")).toBe(true);
  expect(await invoke(payloadDigest(b), "infinity")).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("finite section") });
  expect(disk.get("a.json")).toEqual(a);
  expect(disk.get("b.json")).toEqual(b);
  disk.set("b.json", otherDatum);
  expect(await invoke()).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("do not match the selected source hash") });
  expect(await invoke(payloadDigest(otherDatum))).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("datums or units differ") });
});

it("reports a wall with a recess by its bounds, never as an exact body", () => {
  const plain = model("architecture", 0, 0, 0, [wall("wall", { x: 0, y: 0 }, { x: 3000, y: 0 })]);
  const other = model("structure", 0, 0, 0, [wall("wall", { x: 0, y: 150 }, { x: 3000, y: 150 })]);
  const own = plain.elements.wall;
  if (own?.kind !== "wall") throw new Error("no wall");
  const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 0, toMm: 3000, bottomMm: 0, topMm: 3000, depthMm: 60 }] as const;
  const cut: ModelState = { ...plain, elements: { ...plain.elements, wall: { ...own, cuts } } };
  const relation = (first: ModelState) => compareSharedSiteClashes(first, other, ["wall"], ["wall"], 100).candidates.map((c) => c.relation);
  expect(relation(plain)).toEqual(["overlap"]);
  expect(relation(cut)).toEqual(["possible_proximity"]);
});
