/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS, GEOMETRY_SOLID_PROGRAM_2_FEATURE, asRevision, canonicalJson, executeCommand, generateAssetBasis, withUpgradePolicy,
  type AssetDesignBasis, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, parts, runScript, sliceModel, units } from "../src";

const LEVEL = "asset-level";
const FEATURES = [...new Set([...serverProtocol().features, GEOMETRY_SOLID_PROGRAM_2_FEATURE])];
const specified = { state: "specified" as const, basis: `sha256:${"b".repeat(64)}` };
const n = (x: string, y: string, height: number) => ({ x, y, height });

/** A frame with a graded edge member and a brace, plus an annex on its own stations. Nothing here is specific to one asset type. */
function basis(): AssetDesignBasis {
  const series = (axis: string, marks: number[]) => marks.map((at, i) => ({ id: `${axis}${i}`, label: `${axis.toUpperCase()}${i + 1}`, at }));
  return { assetId: "frame-annex", revision: "r1", name: "Frame with annex", unit: "m", datum: { mode: "local" },
    grid: { x: series("x", [0, 6, 12, 16]), y: series("y", [0, 8, 12]) },
    zones: [
      { id: "frame", label: "Main frame", x0: "x0", x1: "x2", y0: "y0", y1: "y1", floor: 0, top: 6, reference: specified },
      { id: "annex", label: "Side annex", x0: "x2", x1: "x3", y0: "y1", y1: "y2", floor: 0.15, top: 3.5, reference: specified },
    ],
    members: [
      { id: "edge", label: "Graded edge", a: n("x0", "y1", 4.2), b: n("x2", "y1", 4.1), section: { width: 0.15, depth: 0.25 }, reference: specified },
      { id: "brace", label: "Frame brace", a: n("x0", "y0", 0.5), b: n("x1", "y1", 4), section: { width: 0.1, depth: 0.1 }, reference: specified },
      { id: "post", label: "Frame post", a: n("x1", "y0", 0), b: n("x1", "y0", 4.5), section: { width: 0.2, depth: 0.2 }, reference: specified },
      { id: "annex-beam", label: "Annex beam", a: n("x2", "y2", 3.2), b: n("x3", "y2", 3.2), section: { width: 0.12, depth: 0.2 }, reference: specified },
    ],
    sections: [{ id: "cut", axis: "x", station: "x1" }],
  };
}

/** Regrade the edge member at both ends and swing the brace to another station; the annex and post stay as they were. */
function revised(): AssetDesignBasis {
  const value = basis();
  return { ...value, revision: "r2", members: value.members.map((m) =>
    m.id === "edge" ? { ...m, a: n("x0", "y1", 4.35), b: n("x2", "y1", 4.05) } :
      m.id === "brace" ? { ...m, b: n("x2", "y1", 4.5) } : m) };
}

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}

function level(): ModelState {
  return apply({ modelId: "asset-regenerate", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Asset level", elevationMm: 250 });
}

async function place(model: ModelState, input: AssetDesignBasis, extra: { previous?: AssetDesignBasis; locked?: string[] } = {}) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["grid", "part", "part_type", "organization"] }, parameters: {},
    run(ctx) {
      ctx.report("placement", building.placeAssetBasis(ctx, input, { level: LEVEL, reviewedSha256: generateAssetBasis(input).sha256, ...extra }) as never);
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: `sha256:${"c".repeat(64)}` });
  if (out.kind !== "edits") throw new Error(`expected edits: ${JSON.stringify(out)}`);
  return { model: out.batches.reduce(apply, model), batches: out.batches, report: out.report?.[0]?.value as Record<string, unknown> };
}

const native = (model: ModelState, id: string) => {
  const part = model.elements[`asset-candidate:frame-annex-member-${id}`];
  const type = model.elements[`asset-candidate-type:frame-annex-member-${id}`];
  if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error(`missing ${id}`);
  return { part: canonicalJson({ position: part.position, offsetMm: part.offsetMm, rotationDeg: part.rotationDeg, levelId: part.levelId }),
    definition: canonicalJson(type.definition), whole: canonicalJson([part, type]) };
};

describe("regenerating part of a placed asset basis", () => {
  it("retains the exact saved type from the original script part builder", async () => {
    const { model } = await place(level(), basis());
    const legacy = parts.part("Asset basis candidate", { category: "generic", type: "Frame post" })
      .extrude(parts.polygon(([[-100, 0], [100, 0], [100, 4500], [-100, 4500]] as const).map(([x, z]) => [units.mm(x), units.mm(z)])),
        { on: "side", from: units.mm(-100), to: units.mm(100), id: "candidate" }).build();
    expect(native(model, "post").definition).toBe(canonicalJson(legacy));
  });

  it("rebuilds only the regraded and swung members under their stable IDs, matching a fresh generation exactly", async () => {
    const first = await place(level(), basis());
    const grids = Object.values(first.model.elements).filter((el) => el.kind === "grid").map((el) => canonicalJson(el));
    const result = await place(first.model, revised(), { previous: basis(), locked: ["frame-annex-zone-annex", "frame-annex-member-annex-beam"] });
    expect(result.report).toMatchObject({
      gridIds: [], placed: [], locked: ["frame-annex-zone-annex", "frame-annex-member-annex-beam"],
      regenerated: ["asset-candidate:frame-annex-member-edge", "asset-candidate:frame-annex-member-brace"],
      retained: ["asset-candidate:frame-annex-member-post", "asset-candidate:frame-annex-member-annex-beam"],
    });
    expect(result.report.changed).toEqual(expect.arrayContaining(["frame-annex-member-edge", "frame-annex-member-brace", "frame-annex-section-cut"]));
    // Every staged command names only the two changed members.
    const flat = (commands: readonly Command[]): Command[] => commands.flatMap((c) => c.type === "batch_edits" ? flat(c.commands as Command[]) : [c]);
    const steps = flat(result.batches);
    const touched = new Set(steps.flatMap((command) => "ids" in command ? command.ids
      : command.type === "save_part_types" ? command.types.map((t) => t.typeId) : [`other:${command.type}`]));
    expect([...touched].sort()).toEqual(["asset-candidate-type:frame-annex-member-brace", "asset-candidate-type:frame-annex-member-edge",
      "asset-candidate:frame-annex-member-brace", "asset-candidate:frame-annex-member-edge"]);
    expect(steps.map((c) => c.type)).toEqual(expect.arrayContaining(["move_elements", "rotate_elements"]));
    // Untouched geometry and datum lines are byte-for-byte the earlier records.
    for (const id of ["post", "annex-beam"]) expect(native(result.model, id).whole).toBe(native(first.model, id).whole);
    expect(Object.values(result.model.elements).filter((el) => el.kind === "grid").map((el) => canonicalJson(el))).toEqual(grids);
    // The regenerated members equal a fresh placement of the revision.
    const fresh = await place(level(), revised());
    for (const id of ["edge", "brace", "post", "annex-beam"]) {
      expect(native(result.model, id).part).toBe(native(fresh.model, id).part);
      expect(native(result.model, id).definition).toBe(native(fresh.model, id).definition);
    }
  }, 120_000);

  it("refuses a revision that moves a locked annex or a datum line, and stages nothing", async () => {
    const first = await place(level(), basis());
    const annexMoved = { ...revised(), members: revised().members.map((m) => m.id === "annex-beam" ? { ...m, b: n("x3", "y2", 3.3) } : m) };
    await expect(place(first.model, annexMoved, { previous: basis(), locked: ["frame-annex-member-annex-beam"] })).rejects.toThrow(/changes locked frame-annex-member-annex-beam/);
    const gridMoved = { ...revised(), grid: { ...revised().grid, x: revised().grid.x.map((s) => s.id === "x3" ? { ...s, at: 17 } : s) } };
    await expect(place(first.model, gridMoved, { previous: basis() })).rejects.toThrow(/datum line/);
    await expect(place(first.model, revised(), { previous: basis(), locked: ["annex"] })).rejects.toThrow(/Not found: annex/);
    await expect(place(level(), revised(), { previous: basis() })).rejects.toThrow(/not placed on this level/);
  }, 120_000);

  it("keeps a metadata-only basis revision out of the native edit list", async () => {
    const prior = basis();
    const { model } = await place(level(), prior);
    const next = { ...prior, revision: "metadata-only", members: prior.members.map((member) => member.id === "edge"
      ? { ...member, reference: { ...specified, basis: `sha256:${"d".repeat(64)}` } } : member) };
    const result = await place(model, next, { previous: prior });
    expect(result.batches).toEqual([]);
    expect(result.report.regenerated).toEqual([]);
    expect(result.report.retained).toContain("asset-candidate:frame-annex-member-edge");
    expect(result.model).toBe(model);
  }, 120_000);

  it("stages nothing when a script catches a refusal partway through one member's regeneration", async () => {
    const prior = basis();
    const { model } = await place(level(), prior);
    // A new section stages save_part_types first. Lifting the whole member 101 m then needs a move past
    // the native 100 m vertical step, which the kernel refuses. Neither step may be left staged.
    const lifted = { ...prior, revision: "lifted", members: prior.members.map((m) => m.id === "edge"
      ? { ...m, a: n("x0", "y1", 105.2), b: n("x2", "y1", 105.1), section: { width: 0.18, depth: 0.3 } } : m) };
    const script = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["grid", "part", "part_type", "organization"] }, parameters: {},
      run(ctx) {
        try {
          building.placeAssetBasis(ctx, lifted, { level: LEVEL, reviewedSha256: generateAssetBasis(lifted).sha256, previous: prior });
          ctx.report("outcome", "staged");
        } catch (error) {
          ctx.report("outcome", (error as Error).message);
        }
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: `sha256:${"c".repeat(64)}` });
    if (out.kind !== "edits") throw new Error(`expected edits: ${JSON.stringify(out)}`);
    expect(out.report?.[0]?.value).not.toBe("staged");
    expect(out.batches).toEqual([]);
  }, 120_000);

  it("refuses if the previous basis no longer matches the saved geometry", async () => {
    const { model } = await place(level(), basis());
    const changed = apply(model, { type: "move_elements", ids: ["asset-candidate:frame-annex-member-edge"], delta: { x: 25, y: 0 } });
    await expect(place(changed, revised(), { previous: basis() })).rejects.toThrow(/no longer matches the previous basis/);
  }, 120_000);

  it("refuses a shared library type or a native lock on the changed member", async () => {
    const { model } = await place(level(), basis());
    const reused = apply(model, { type: "place_part", partId: "unrelated-repeat", typeId: "asset-candidate-type:frame-annex-member-edge",
      levelId: LEVEL, position: { x: 20000, y: 22000 } });
    await expect(place(reused, revised(), { previous: basis() })).rejects.toThrow(/shared by other instances/);
    const locked = apply(model, { type: "set_element_locks", ids: ["asset-candidate:frame-annex-member-edge"], locked: true });
    await expect(place(locked, revised(), { previous: basis() })).rejects.toThrow(/locked/i);
  }, 120_000);
});
