// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// ReadVarsESO puts a 1 kW hourly meter on whole hours and a 0.5 kW
// timestep meter on every row, including midnight at the end of the day.
function year(minutes: number) {
  const rows = [
    "Date/Time,Electricity:Facility [kWh](Hourly),DistrictHeatingSteam:Facility [J](TimeStep)",
    "07/21  24:00:00,999,999",
  ];
  days.forEach((count, month) => {
    for (let day = 1; day <= count; day++) {
      for (let end = minutes; end <= 1440; end += minutes) {
        const clock = `${Math.floor(end / 60)}:${String(end % 60).padStart(2, "0")}:00`;
        rows.push(`${month + 1}/${day}  ${clock},${end % 60 ? "" : "1"},${minutes * 30000}`);
      }
    }
  });
  return rows.join("\n");
}

const read = (meterCsv: string) => parseAnnualEnergyResults({ meterCsv }, 100);

it.each([15, 20, 60])("counts each facility meter once at %i minutes per step", (minutes) => {
  const meterCsv = year(minutes);
  const report = read(meterCsv);
  expect(report.monthlyKwh).toEqual(days.map((count) => count * 36));
  expect(report.totalSiteKwh).toBe(13140);
  expect(report.endUses.electricityTotalKwh).toBe(8760);
  expect(report.incompleteYear).toBeUndefined();
  const duplicate = meterCsv.replace("DistrictHeatingSteam", "Electricity");
  expect(read(duplicate).totalSiteKwh).toBe(8760);
  const power = meterCsv.replace("[J](TimeStep)", "[W](TimeStep)");
  expect(read(power).totalSiteKwh).toBe(8760);
});

it("keeps complete hourly readings when a timestep is missing, repeated or invalid", () => {
  const rows = year(30);
  const step = "2/1  0:30:00,,900000\n";
  for (const replacement of ["", step + step, step.replace("900000", "-1")]) {
    const partial = read(rows.replace(step, replacement));
    expect(partial.totalSiteKwh).toBe(8760);
    expect(partial.incompleteYear).toBe(true);
  }
  const zero = read(rows.replace(step, step.replace("900000", "0")));
  expect(zero.totalSiteKwh).toBe(13139.75);
  expect(zero.incompleteYear).toBeUndefined();
});
