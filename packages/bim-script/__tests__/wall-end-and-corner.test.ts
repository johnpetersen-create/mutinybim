// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartInstance, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, equipment, runScript, sliceModel, units, type ScriptDefinition } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/wall-end-and-corner";
import { searchReference } from "../src/reference";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "wall-end-kit-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function runAndApply(script: ScriptDefinition) {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-end-kit-test" }));
  const commands = out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : [];
  const model = withUpgradePolicy(() => true, () =>
    commands.reduce((m, cmd) => {
      const r = executeCommand(m, cmd as Command);
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, empty),
  );
  return { out, model };
}

describe("wall-end and joined-corner script kit (#4527)", () => {
  it("runs the wall-end-and-corner example: switch follows lengthened wall end and corner mount stays seated", async () => {
    const { out, model } = await runAndApply(example);
    const report = out.report?.find((r) => r.label === "Wall end and corner mounts")?.value as {
      counts: { sound: number; detached: number };
      items: unknown[];
    };
    expect(report).toMatchObject({ counts: { sound: 2, detached: 0 }, items: [] });

    const parts = Object.values(model.elements).filter((e): e is PartInstance => e.kind === "part");
    const endSwitch = parts.find((p) => p.mark === "S-END");
    const cornerDevice = parts.find((p) => p.mark === "R-CORNER");
    expect(endSwitch?.host).toMatchObject({ kind: "wall_face", side: "end", stationMm: 0 });
    expect(endSwitch?.position).toEqual({ x: 5000, y: 0 });
    expect(endSwitch?.rotationDeg).toBe(270);
    expect(cornerDevice?.host).toMatchObject({ kind: "wall_face", side: -1, stationMm: -40 });
    expect(cornerDevice?.position).toEqual({ x: -40, y: -75 });
  });

  it("re-hosts an existing part onto a wall start end via equipment.hostOnWall and is discoverable in reference search", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "L1", elevation: units.m(0) });
        const wall = building.wall(ctx, { level, from: { x: units.m(1), y: units.m(2) }, to: { x: units.m(5), y: units.m(2) }, thickness: units.mm(150), height: units.m(3) });
        const p = equipment.place(ctx, { level, type: "builtin:switch-single-pole@1", at: { x: units.m(2), y: units.m(3) }, height: units.mm(1200), mark: "S-START" });
        const hosted = equipment.hostOnWall(ctx, p.id, { wall, side: "start" });
        ctx.report("hosted", hosted);
      },
    });
    const { out, model } = await runAndApply(script);
    expect(out.report?.[0]?.value).toEqual([{ partId: expect.any(String), wallId: expect.any(String), side: "start", stationMm: 0 }]);
    const part = Object.values(model.elements).find((e): e is PartInstance => e.kind === "part");
    expect(part?.position).toEqual({ x: 1000, y: 2000 });
    expect(part?.rotationDeg).toBe(90);

    expect(searchReference("mount on wall end", 5).map((h) => h.name)).toContain("equipment.place");
    expect(searchReference("joined outer corner wall face", 5).map((h) => h.name)).toContain("equipment.place");
  });
});
