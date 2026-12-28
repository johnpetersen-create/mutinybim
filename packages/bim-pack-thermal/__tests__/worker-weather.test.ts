// SPDX-License-Identifier: Apache-2.0

import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { WasmThermalSolver, type WasmEnergyPlusInput } from "../src/solver/wasm-worker";

function oneRoom(): ModelState {
  const levelId = asElementId("level");
  const empty: ModelState = { modelId: "weather", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = executeCommand(empty, { type: "create_level", levelId, name: "Level", elevationMm: 0 });
  if (!level.ok) throw new Error(level.error.message);
  const room = executeCommand(level.model, {
    type: "create_space",
    spaces: [{
      spaceId: asElementId("room"), levelId, number: "1", name: "Room", ceilingHeightMm: 3000,
      outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }],
    }],
  });
  if (!room.ok) throw new Error(room.error.message);
  return room.model;
}

describe("weather sent to the EnergyPlus WASM runtime", () => {
  const epwText = "LOCATION,Sample,CO,USA,Synthetic,000000,39,-105,-7,1600";
  const runtime = () => {
    const sent: WasmEnergyPlusInput[] = [];
    const solver = new WasmThermalSolver({
      runtime: { run: async (input) => {
        sent.push(input);
        return { exitCode: 0, summaryJson: {} };
      } },
    });
    return { solver, sent };
  };

  it("adds a run period for attached weather unless the caller requests sizing", async () => {
    const { solver, sent } = runtime();
    const model = oneRoom();
    await solver.solve({ model, epwText });
    await solver.solve({ model, epwText, compileOptions: { runWeatherFilePeriod: false } });
    await solver.solve({ model });
    expect(sent).toHaveLength(3);
    expect(sent[0]?.epJson.RunPeriod).toBeDefined();
    expect(sent[0]?.epwText).toBe(epwText);
    expect(sent[1]?.epJson.RunPeriod).toBeUndefined();
    expect(sent[1]?.epwText).toBe(epwText);
    expect(sent[2]?.epJson.RunPeriod).toBeUndefined();
    expect(sent[2]?.epwText).toBeUndefined();
  });

  it("uses the weather selected by the annual compiler and retains the requested dates", async () => {
    const { solver, sent } = runtime();
    const model = oneRoom();
    const compileOptions = { annual: { epwText, runPeriodName: "Spring", beginMonth: 3, endMonth: 5 } };
    await solver.solve({ model, compileOptions });
    await solver.solve({ model, compileOptions, epwText: epwText.replace("Sample", "Elsewhere") });
    expect(sent.map((input) => input.epwText)).toEqual([epwText, epwText]);
    expect(sent[0]?.epJson.RunPeriod).toMatchObject({ Spring: { begin_month: 3, end_month: 5 } });
    expect(sent[1]?.epJson).toEqual(sent[0]?.epJson);
  });
});
