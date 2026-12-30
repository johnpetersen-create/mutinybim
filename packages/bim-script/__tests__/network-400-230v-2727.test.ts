/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine, branchSizingA, distributionOf, supplyStandardOf } from "@permitzip/bim-pack-electrical";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { runScript, searchReference, sliceModel } from "../src";
import network400Example from "../examples/network-400-230v";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function emptyModel(): ModelState {
  return { modelId: "network-400-230v-script", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("electrical.setSupplyStandard & 400/230 V network example (#2727)", () => {
  it("runs the network-400-230v example end-to-end and discovers electrical.setSupplyStandard", async () => {
    const model = emptyModel();
    const slice = sliceModel(model, network400Example.manifest.reads, [], FEATURES);
    const out = await runScript(network400Example, { slice, values: {}, scriptHash: "network-400-230v-2727" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const featureSet = new Set<string>(FEATURES);
    let state = model;
    for (const batch of out.batches) {
      const res = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(state, batch as Command));
      expect(res.ok).toBe(true);
      if (res.ok) state = res.model;
    }

    expect(supplyStandardOf(state.elements)).toBe("iec_400_230");
    const report = out.report?.find((r) => r.label === "400/230 V network")?.value as {
      supplyStandard: string;
      panelId: string;
      circuits: readonly { id: string; voltageV: number; poles: number }[];
    };
    expect(report.supplyStandard).toBe("iec_400_230");
    expect(report.circuits).toHaveLength(2);

    const panel = state.elements[report.panelId];
    expect(panel?.kind).toBe("part");
    if (panel?.kind === "part") {
      const dist = distributionOf(state.elements, panel);
      expect(dist?.system).toEqual({ lineToLine: 400, lineToNeutral: 230, phases: 3, wires: 4 });
    }

    // Read the actual saved circuits and phase loads, independent of the example's report.
    const loads = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).loads(state, report.panelId);
    if (!loads) throw new Error("No panel load inventory");
    const socket = loads.links.find((link) => link.linkId === report.circuits[0]?.id);
    const motor = loads.links.find((link) => link.linkId === report.circuits[1]?.id);
    if (!socket || !motor) throw new Error("Missing circuit");
    expect(socket.phases).toEqual([0]);
    expect(motor.phases).toEqual([0, 1, 2]);
    expect(loads.inventory.perPhase).toEqual([4300, 2500, 2500]);
    expect(branchSizingA(socket, loads.info.system)).toBeCloseTo(1800 / 230);
    expect(branchSizingA(motor, loads.info.system)).toBeCloseTo(7500 / (Math.sqrt(3) * 400));

    const narrow = sliceModel(state, { kinds: ["part", "part_type"] }, [], FEATURES);
    expect(supplyStandardOf(narrow.elements)).toBe("iec_400_230");
    if (panel?.kind === "part") expect(distributionOf(narrow.elements, panel)?.system.lineToNeutral).toBe(230);

    const hits = searchReference("400/230 V");
    expect(hits.some((h) => h.name === "electrical.setSupplyStandard" || h.name === "network-400-230v")).toBe(true);
  });
});
