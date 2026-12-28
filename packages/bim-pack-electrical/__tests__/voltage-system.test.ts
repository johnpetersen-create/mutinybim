/** @jest-environment node */
import { parseVoltageSystem } from "../src/connections/systems";

describe("voltage system labels", () => {
  it.each([
    "4800 V 3PH 3W", "12470V 3PH 3W", "12,470 V 3PH 3W", "12 470 V 3PH 3W",
    "13.200 kV 3PH 3W", "2400/480 V 3PH 3W", "480/4160 V 3PH 3W",
    "4160 V 3PH 3W", "13800 V 3PH 3W",
  ])("keeps unsupported %s out of the low-voltage bands", label => {
    expect(parseVoltageSystem(label)).toBeNull();
  });

  it("preserves both winding orders, nameplate bands and phase and wire counts", () => {
    const wye = { lineToLine: 208, lineToNeutral: 120, phases: 3, wires: 4 };
    expect(parseVoltageSystem("120/208Y 3PH 4W")).toEqual(wye);
    expect(parseVoltageSystem("208Y/120V")).toEqual(wye);
    expect(parseVoltageSystem("277/480 V 1Ø 3W")).toEqual({ lineToLine: 480, lineToNeutral: 277, phases: 1, wires: 3 });
    expect(parseVoltageSystem("460V 3PH 3W")).toEqual({ lineToLine: 480, lineToNeutral: null, phases: 3, wires: 3 });
  });
});
