/**
 * @jest-environment node
 *
 * #2332: `ifc.fittingInsulation` reads how an IFC export writes each fitting's insulation, from the same kernel check
 * the writer uses, so its reasons are exactly the ends of the export's warnings. A conical tap on a bare flat trunk
 * face gets a shell; one on a wrapped trunk names the wrap; a bare fitting reads empty; a non-fitting id, a missing
 * id and a read that leaves out the runs a shell depends on are refused.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";
import { asElementId, type BimElement, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { PROJECT_ID, syntheticModel, TIME_STAMP } from "../../bim-ifc/__tests__/c5i-model";
import { defineScript, ifc, runScript, sliceModel, type IfcFittingInsulationRead } from "../src";

beforeAll(() => installFirstPartyAddOns());

const base = { version: 1, authoredRev: {} };
const system = { ...base, id: asElementId("ducts"), kind: "mep_system", name: "Ducts", systemKind: "supply_air", domain: "duct" } as BimElement;

/** A 500 × 500 trunk with a conical tap out of its side; `trunkWrap` puts a wrap on the trunk, `tapWrap` on the tap. */
function tapPair(label: string, trunkWrap: number | null, tapWrap: number | null): [RunSegment, RunFitting] {
  const pos = { x: 2000, y: 2000 + 3000 * label.length, z: 2500 };
  const hostId = asElementId(`${label}-host`), tapId = asElementId(label);
  const fitting: RunFitting = {
    ...base, id: tapId, kind: "run_fitting", fittingType: "tap", label, domain: "duct", systemId: asElementId("ducts"), levelId: asElementId("lvl-1"),
    position: pos, family: "duct.tap.conical", host: { segmentId: hostId, s: 1000, side: 1 },
    ports: [{ id: "branch", size: { shape: "round", diameter: 203.2 }, position: { ...pos, y: pos.y + 250 }, direction: { x: 0, y: 1, z: 0 } }],
    ...(tapWrap ? { insulation: { kind: "wrap", thicknessMm: tapWrap, material: "Synthetic insulation" } } : {}),
  };
  const host: RunSegment = {
    ...base, kind: "run_segment", id: hostId, domain: "duct", systemId: fitting.systemId, levelId: fitting.levelId,
    start: { ...pos, x: 1000 }, end: { ...pos, x: 3000 }, size: { shape: "rect", width: 500, height: 500 }, branches: [tapId], links: {}, flow: 0,
    ...(trunkWrap ? { insulation: { kind: "wrap", thicknessMm: trunkWrap } } : {}),
  };
  return [host, fitting];
}

const model: ModelState = syntheticModel([system, ...tapPair("shell", null, 25.4), ...tapPair("wrapped", 50.8, 25.4), ...tapPair("bare-tap", null, null)]);

async function read(m: ModelState, reads: Record<string, unknown>, fittingId?: string): Promise<readonly IfcFittingInsulationRead[]> {
  let out: readonly IfcFittingInsulationRead[] | undefined;
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { out = ifc.fittingInsulation(ctx, fittingId); ctx.report("Insulated fittings", out.length); },
  });
  await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "sha256:fitting-insulation" });
  if (!out) throw new Error("the script didn't run");
  return out;
}

const KINDS = { kinds: ["run_segment", "run_fitting"] };

describe("ifc.fittingInsulation", () => {
  it("lists every insulated fitting by id, with the shell or the reason the export writes for it", async () => {
    const all = await read(model, KINDS);
    expect(all).toEqual([
      { elementId: "shell", fittingType: "tap", family: "duct.tap.conical", insulation: { kind: "wrap", thicknessMm: 25.4 }, shell: "conical_tap", reason: null },
      { elementId: "wrapped", fittingType: "tap", family: "duct.tap.conical", insulation: { kind: "wrap", thicknessMm: 25.4 }, shell: null, reason: "the trunk wrap is exported without a cutout for this tap" },
    ]);
    const out = exportIfc({ model, project: { id: PROJECT_ID, name: "Tap insulation" }, timeStamp: TIME_STAMP });
    const lines = out.report.warnings.filter((w) => w.includes(": its fitting insulation is in the file"));
    expect(lines).toEqual(all.filter((f) => f.reason).map((f) => `${f.elementId}: its fitting insulation is in the file with its thickness but no shape: ${f.reason}.`));
  });

  it("reads one fitting by id; a bare fitting reads empty", async () => {
    expect((await read(model, KINDS, "wrapped")).map((f) => f.elementId)).toEqual(["wrapped"]);
    expect(await read(model, KINDS, "bare-tap")).toEqual([]);
  });

  it("refuses a run, a missing id, and a read without the runs a shell depends on", async () => {
    await expect(read(model, KINDS, "shell-host")).rejects.toThrow(/reads a pipe or duct fitting; shell-host is a run_segment/);
    await expect(read(model, KINDS, "nope")).rejects.toThrow(/there is no element nope/);
    await expect(read(model, { kinds: ["run_fitting"] })).rejects.toThrow(/"run_fitting" and "run_segment" in reads.kinds/);
    await expect(read(model, { ids: ["shell"] }, "shell")).rejects.toThrow(/"run_fitting" and "run_segment" in reads.kinds/);
  });

  it("follows the trunk: taking the wrap off the trunk gives the tap its shell", async () => {
    const unwrapped: ModelState = { ...model, elements: { ...model.elements, "wrapped-host": { ...(model.elements["wrapped-host"] as RunSegment), insulation: undefined } } };
    expect((await read(unwrapped, KINDS, "wrapped"))[0]).toMatchObject({ shell: "conical_tap", reason: null });
  });
});
