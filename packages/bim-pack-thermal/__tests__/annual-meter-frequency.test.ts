// SPDX-License-Identifier: Apache-2.0

import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual facility meters with more than one reporting frequency", () => {
  it("keeps monthly gas when the electricity reading is blank", () => {
    const months = "January February March April May June July August September October November December".split(" ");
    const meterCsv = [
      "Date/Time,NaturalGas:Facility [kWh](Monthly),Electricity:Facility [kWh](Monthly)",
      ...months.map((month) => month === "February" ? "February,50," : month + ",50,100"),
    ].join("\n");
    const report = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(report.monthlyKwh[1]).toBe(50);
    expect(report.endUses).toMatchObject({ fuelTotalKwh: 600, electricityTotalKwh: 1100 });
    expect(report.totalSiteKwh).toBe(1700);
    expect(report.incompleteYear).toBe(true);
    expect(report.warnings.join(" ")).toContain("Electricity:Facility");
  });

  it("reads monthly electricity and gas independently of column order and units", () => {
    const headers = [
      "Electricity:Facility [J](Hourly)",
      "Electricity:Facility [kWh](Monthly)",
      "NaturalGas:Facility [kWh](Daily)",
      "NaturalGas:Facility [J](Monthly)",
    ];
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0]]) {
      const row = (label: string, values: string[]) => [label, ...order.map((i) => values[i])].join(",");
      const meterCsv = [
        row("Date/Time", headers),
        row("07/21 24:00:00", ["999", "888", "777", "666"]),
        row("January", ["", "10", "", "10800000"]),
      ].join("\n");
      const report = parseAnnualEnergyResults({ meterCsv }, 100);
      expect(report.monthlyKwh[0]).toBe(13);
      expect(report.monthlyKwh[6]).toBe(0);
      expect(report.endUses.electricityTotalKwh).toBe(10);
      expect(report.endUses.fuelTotalKwh).toBe(3);
    }
  });

  it("treats negative facility consumption as missing and preserves a measured zero", () => {
    const months = "January February March April May June July August September October November December".split(" ");
    const meterCsv = [
      "Date/Time,Electricity:Facility [kWh](Monthly)",
      ...months.map((month, i) => `${month},${i === 1 ? -100 : 100}`),
    ].join("\n");
    const partial = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(partial.incompleteYear).toBe(true);
    expect(partial.totalSiteKwh).toBe(1100);
    expect(partial.endUses.electricityTotalKwh).toBe(1100);

    const tabularCsv = "Monthly Electricity\n,Month,Electricity [kWh]\n,February,100";
    const filled = parseAnnualEnergyResults({ meterCsv, tabularCsv }, 100);
    expect(filled.monthlyKwh[1]).toBe(100);
    expect(filled.totalSiteKwh).toBe(1200);
    expect(filled.endUses.electricityTotalKwh).toBe(1200);
    expect(filled.incompleteYear).toBeUndefined();

    const blank = meterCsv.replace("-100", "");
    const replaced = parseAnnualEnergyResults({ meterCsv: blank, tabularCsv }, 100);
    expect(replaced.incompleteYear).toBeUndefined();
    expect(replaced.totalSiteKwh).toBe(1200);
    expect(replaced.endUses.electricityTotalKwh).toBe(1200);
    expect(parseAnnualEnergyResults({ meterCsv: blank }, 100).incompleteYear).toBe(true);

    const zero = parseAnnualEnergyResults({ meterCsv: meterCsv.replace("-100", "0"), tabularCsv }, 100);
    expect(zero.monthlyKwh[1]).toBe(0);
    expect(zero.totalSiteKwh).toBe(1100);
    expect(zero.endUses.electricityTotalKwh).toBe(1100);
    expect(zero.incompleteYear).toBeUndefined();
  });

  it("does not price a negative bill as replacement electricity", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nFebruary,-100";
    const tabularCsv = "Monthly Electricity\n,Month,Electricity:Facility [kWh]\n,February,-100";
    const report = parseAnnualEnergyResults({ meterCsv, tabularCsv }, 100);
    expect(report.incompleteYear).toBe(true);
    expect(report.totalSiteKwh).toBe(0);
    expect(report.endUses.electricityTotalKwh).toBe(0);
  });

  it("filters out power and non-facility columns before selecting monthly energy", () => {
    const meterCsv = [
      "Date/Time,NetElectricity:Facility [kWh](Monthly),Electricity:Facility [W](Monthly),Electricity:Facility [J](Daily),Electricity:Facility [kBtu](Monthly)",
      "01/31,900,40,3600000,34.12142",
      "02/28,900,40,3600000,",
    ].join("\n");
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh: [7, 9] }, meterCsv }, 100);
    expect(report.monthlyKwh.slice(0, 2)).toEqual([10, 9]);
    expect(report.endUses.electricityTotalKwh).toBe(10);
    expect(report.warnings.join(" ")).toContain("reports power");
  });

  it("keeps daily district readings out of the monthly totals", () => {
    const meterCsv = [
      "Date/Time,DistrictCooling:Facility [kWh](Daily),DistrictCooling:Facility [kWh](Monthly),DistrictHeatingWater:Facility [kWh](Monthly)",
      "01/31,5,30,12",
    ].join("\n");
    expect(parseAnnualEnergyResults({ meterCsv }, 100).monthlyKwh[0]).toBe(42);
  });

  it("still sums daily values when there is no monthly column", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Daily)\n01/01,5\n01/02,7";
    expect(parseAnnualEnergyResults({ meterCsv }, 100).monthlyKwh[0]).toBe(12);
  });

  it("still accepts a facility meter without a frequency label", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh]\nFebruary,25";
    expect(parseAnnualEnergyResults(meterCsv, 100).monthlyKwh[1]).toBe(25);
  });

  it.each(["Daily", "Hourly"])("fills only missing monthly values from a complete %s series for the same meter", (frequency) => {
    const hourly = frequency === "Hourly";
    const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const rows = [
      `Date/Time,Electricity:Facility [J](${frequency}),Electricity:Facility [kWh](Monthly)`,
      `12/21${hourly ? " 24:00:00" : ""},86400000,24`,
      `07/21${hourly ? " 24:00:00" : ""},86400000,24`,
    ];
    days.forEach((count, month) => {
      for (let day = 1; day <= count; day++) {
        for (let hour = hourly ? 1 : 24; hour <= 24; hour++) {
          const stamp = `${month + 1}/${day}${hourly ? ` ${hour}:00:00` : ""}`;
          const total = month === 0 ? 0 : month === 1 ? "" : month === 11 ? "NA" : count * 24;
          rows.push(`${stamp},${hourly ? 3600000 : 86400000},${day === count && hour === 24 ? total : ""}`);
        }
      }
    });
    const meterCsv = rows.join("\n");
    const report = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(report.monthlyKwh).toEqual(days.map((n, i) => i === 0 ? 0 : n * 24));
    expect(report.totalSiteKwh).toBe(8760 - 744);
    expect(report.incompleteYear).toBeUndefined();
    expect(report.warnings.join(" ")).toContain(`Used Electricity:Facility [J](${frequency})`);

    const negative = meterCsv.replace(/,720(?=\n)/, ",-1");
    expect(parseAnnualEnergyResults({ meterCsv: negative }, 100).totalSiteKwh).toBe(8760 - 744);

    // A gap in the interval series cannot supply a missing month or bring sizing days back.
    const incomplete = meterCsv.replace(/(\n2\/1[^,]*,)[^,]*,/, "$1,");
    const skipped = parseAnnualEnergyResults({ meterCsv: incomplete }, 100);
    expect(skipped.monthlyKwh[1]).toBe(0);
    expect(skipped.monthlyKwh[6]).toBe(744);
    expect(skipped.monthlyKwh[11]).toBe(0);
    expect(skipped.warnings.join(" ")).toContain("Missing readings in Electricity:Facility");

    // Missing readings must not overwrite real site evidence with zero.
    const overlay = parseAnnualEnergyResults({
      summaryJson: { monthlyKwh: [90, 55] }, meterCsv: incomplete,
    }, 100);
    expect(overlay.monthlyKwh.slice(0, 2)).toEqual([0, 55]);

    const gas = meterCsv.replace("Electricity:Facility [J]", "NaturalGas:Facility [J]");
    const separate = parseAnnualEnergyResults({ meterCsv: gas }, 100);
    expect(separate.endUses.electricityTotalKwh).toBe(8760 - 744 - 672 - 744);
    expect(separate.endUses.fuelTotalKwh).toBe(8760);
  });

  it.each(["Daily", "Hourly"])("recovers an incomplete %s meter from the same meter at the other frequency", (first) => {
    const dailyFirst = first === "Daily";
    const row = (stamp: string, daily: string, hourly: string) =>
      dailyFirst ? [stamp, daily, hourly].join(",") : [stamp, hourly, daily].join(",");
    const rows = [
      row("Date/Time", "Electricity:Facility [kWh](Daily)", "Electricity:Facility [J](Hourly)"),
      row("07/21 24:00:00", "999", "999"),
    ];
    [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].forEach((days, month) => {
      for (let day = 1; day <= days; day++) {
        for (let hour = 1; hour <= 24; hour++) {
          rows.push(row(`${month + 1}/${day} ${hour}:00:00`, hour === 24 ? "24" : "", "3600000"));
        }
      }
    });
    const firstMidnight = rows.findIndex((line) => line.startsWith("1/1 24:00:00,"));
    const read = (value: string) => {
      rows[firstMidnight] = row("1/1 24:00:00", dailyFirst ? value : "24", dailyFirst ? "3600000" : value);
      return parseAnnualEnergyResults({ meterCsv: rows.join("\n") }, 100);
    };
    const recovered = read("");
    expect(recovered.totalSiteKwh).toBe(8760);
    expect(recovered.endUses.electricityTotalKwh).toBe(8760);
    expect(recovered.incompleteYear).toBeUndefined();
    expect(recovered.warnings.join(" ")).toContain(`Used Electricity:Facility ${dailyFirst ? "[J](Hourly)" : "[kWh](Daily)"}`);
    expect(read(dailyFirst ? "-24" : "-3600000").totalSiteKwh).toBe(8760);
    expect(read("0").totalSiteKwh).toBe(8760 - (dailyFirst ? 24 : 1));
    rows[firstMidnight] = row("1/1 24:00:00", "24", "3600000");
    // Losing an entire daytime row still leaves all daily totals. Losing the
    // timestamp for a daily total must never pass the same check.
    const damaged = (hour: number, copies: number, date = "1/1") => {
      const copy = [...rows];
      const index = copy.findIndex((line) => line.startsWith(`${date} ${hour}:00:00,`));
      if (index < 0) throw new Error("Missing test timestamp");
      copy.splice(index, 1, ...Array<string>(copies).fill(copy[index]!));
      return parseAnnualEnergyResults({ meterCsv: copy.join("\n") }, 100);
    };
    for (const copies of [0, 2]) {
      const report = damaged(14, copies);
      expect(report.totalSiteKwh).toBe(8760);
      expect(report.incompleteYear).toBeUndefined();
      expect(damaged(24, copies).incompleteYear).toBe(true);
      // At 01:00 the next row checked backwards belongs to the previous day.
      const firstHour = damaged(1, copies, "2/1");
      expect(firstHour.totalSiteKwh).toBe(8760);
      expect(firstHour.incompleteYear).toBeUndefined();
    }
  });

  it.each([28, 29])("skips sizing days in complete daily and hourly weather years with %i February days", (february) => {
    const days = [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const daily = ["Date/Time,Electricity:Facility [J](Daily)", "12/21,86400000", "07/21,86400000"];
    const mixed = ["Date/Time,Electricity:Facility [J](Daily),Electricity:Facility [kWh](Monthly)",
      "12/21,86400000,24", "07/21,86400000,24"];
    const hourly = ["Date/Time,Electricity:Facility [J](Hourly)", "12/21 24:00:00,86400000", "07/21 24:00:00,86400000"];
    days.forEach((n, i) => {
      for (let day = 1; day <= n; day++) {
        const date = String(i + 1).padStart(2, "0") + "/" + String(day).padStart(2, "0");
        daily.push(date + ",86400000");
        mixed.push(date + ",86400000" + (day === n ? "," + n * 24 : ""));
        for (let hour = 1; hour <= 24; hour++) {
          hourly.push(date + "  " + String(hour).padStart(2, "0") + ":00:00,3600000");
        }
      }
    });
    for (const rows of [daily, mixed, hourly]) {
      const report = parseAnnualEnergyResults({ meterCsv: rows.join("\n") }, 100);
      expect(report.monthlyKwh).toEqual(days.map(n => n * 24));
      expect(report.totalSiteKwh).toBe(february === 29 ? 8784 : 8760);
    }
    const dailyKwh = daily.join("\n").replace("[J]", "").replaceAll("86400000", "24");
    expect(parseAnnualEnergyResults({ meterCsv: dailyKwh }, 100).totalSiteKwh).toBe(february === 29 ? 8784 : 8760);
    const power = hourly.join("\n").replace("[J]", "[W]");
    expect(parseAnnualEnergyResults({ meterCsv: power }, 100).totalSiteKwh).toBe(0);
    const mixedFuels = hourly.map((row, i) => i === 0
      ? row + ",NaturalGas:Facility [kWh](Hourly),DistrictCooling:Facility [kWh](Daily)"
      : row + (row.includes("24:00:00") ? ",2,24" : ",2"));
    const hours = february === 29 ? 8784 : 8760;
    const both = parseAnnualEnergyResults({ meterCsv: mixedFuels.join("\n") }, 100);
    expect(both.totalSiteKwh).toBe(hours * 4);
    expect(both.endUses.fuelTotalKwh).toBe(hours * 2);
    // A blank is not a measured zero. It must not disqualify the other meters.
    const missingGas = mixedFuels.join("\n").replace("01/01  01:00:00,3600000,2", "01/01  01:00:00,3600000,");
    const incomplete = parseAnnualEnergyResults({ meterCsv: missingGas }, 100);
    expect(incomplete.endUses.fuelTotalKwh).toBe(0);
    expect(incomplete.totalSiteKwh).toBe(hours * 2);
    expect(incomplete.warnings.join(" ")).toContain("NaturalGas:Facility");
    const zeroGas = missingGas.replace("01/01  01:00:00,3600000,", "01/01  01:00:00,3600000,0");
    expect(parseAnnualEnergyResults({ meterCsv: zeroGas }, 100).endUses.fuelTotalKwh).toBe(hours * 2 - 2);

    // Equal row counts are insufficient if one hour repeats or the weather run is incomplete.
    const duplicate = hourly.join("\n").replace("07/12  17:00:00", "07/12  16:00:00");
    expect(parseAnnualEnergyResults({ meterCsv: duplicate }, 100).totalSiteKwh).toBe(0);
    expect(parseAnnualEnergyResults({ meterCsv: hourly.slice(0, -1).join("\n") }, 100).totalSiteKwh).toBe(0);
  });

  it("uses the complete calendar year after sizing periods in both ReadVarsESO formats", () => {
    const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const names = "January February March April May June July August September October November December".split(" ");
    const monthly = [
      "Date/Time,Electricity:Facility [J](Monthly)",
      "December,86400000",
      "July,86400000",
      ...days.map((n, i) => `${names[i]},${n * 24 * 3600000}`),
    ];
    const mixed = [
      "Date/Time,Electricity:Facility [J](Hourly),Electricity:Facility [J](Monthly)",
      " 12/21  24:00:00,3600000,86400000",
      " 07/21  24:00:00,3600000,86400000",
    ];
    days.forEach((n, i) => {
      const date = `${String(i + 1).padStart(2, "0")}/${n}`;
      mixed.push(` ${date}  23:00:00,3600000`, ` ${date}  24:00:00,3600000,${n * 24 * 3600000}`);
    });
    for (const rows of [monthly, mixed]) {
      const report = parseAnnualEnergyResults({ meterCsv: rows.join("\n") }, 100);
      expect(report.monthlyKwh).toEqual(days.map((n) => n * 24));
      expect(report.endUses.electricityTotalKwh).toBe(8760);
      expect(report.totalSiteKwh).toBe(8760);
    }
    // Another fuel may have only hourly readings. Its final hour is not a monthly total.
    const gasHourly = mixed.map((row, i) => i === 0
      ? row + ",NaturalGas:Facility [J](Hourly)"
      : row + (row.split(",").length === 2 ? ",,3600000" : ",3600000"));
    const electricity = parseAnnualEnergyResults({ meterCsv: gasHourly.join("\n") }, 100);
    expect(electricity.endUses.electricityTotalKwh).toBe(8760);
    expect(electricity.endUses.fuelTotalKwh).toBe(0);
    expect(electricity.totalSiteKwh).toBe(8760);

    const partial = mixed.slice(0, -2).join("\n");
    expect(parseAnnualEnergyResults({ meterCsv: partial }, 100).totalSiteKwh).toBe(0);
    const sizing = mixed.join("\n").replace("07/31  24:", "07/21  24:");
    expect(parseAnnualEnergyResults({ meterCsv: sizing }, 100).totalSiteKwh).toBe(0);
    const ambiguous = monthly.slice(0, 1).concat(monthly.slice(3)).join("\n").replace("July,", "07/31  24:00:00,");
    expect(parseAnnualEnergyResults({ meterCsv: ambiguous }, 100).monthlyKwh[6]).toBe(0);
    const leap = mixed.join("\n").replaceAll("02/28", "02/29").replace("2419200000", "2505600000");
    expect(parseAnnualEnergyResults({ meterCsv: leap }, 100).totalSiteKwh).toBe(8784);
  });

  it("keeps daily subtotals with missing or repeated dates out of annual savings", () => {
    const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const rows = days.flatMap((count, month) => Array.from({ length: count }, (_, day) => `${month + 1}/${day + 1},24,12`));
    const all = ["Date/Time,Electricity:Facility [kWh](Daily),NaturalGas:Facility [kWh](Daily)", ...rows].join("\n");
    expect(parseAnnualEnergyResults({ meterCsv: all }, 100).incompleteYear).toBeUndefined();
    const missing = all.replace("2/1,24,12\n", "");
    const partial = parseAnnualEnergyResults({ meterCsv: missing }, 100);
    expect(partial.monthlyKwh[1]).toBe(27 * 36);
    expect(partial.incompleteYear).toBe(true);
    expect(partial.warnings.join(" ")).toContain("missing or repeated dates");
    expect(parseAnnualEnergyResults({ meterCsv: all.replace("2/1,", "2/2,") }, 100).incompleteYear).toBe(true);
    expect(parseAnnualEnergyResults({ meterCsv: missing, summaryJson: { totalSiteKwh: 13140 } }, 100).incompleteYear).toBeUndefined();
  });

  it("requires all fuels before using a meter subtotal as the annual site total", () => {
    const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const rows = days.flatMap((count, month) => Array.from({ length: count }, (_, day) =>
      `${month + 1}/${day + 1},24,${month !== 1 && day + 1 === count ? count * 12 : ""}`,
    ));
    const meterCsv = ["Date/Time,DistrictHeatingWater:Facility [kWh](Daily),DistrictHeatingSteam:Facility [kWh](Monthly)", ...rows].join("\n");
    const partial = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(partial.monthlyKwh[1]).toBe(672);
    expect(partial.totalSiteKwh).toBe(12804);
    expect(partial.incompleteYear).toBe(true);
    for (const summaryJson of [{ totalSiteKwh: 13140 }, { endUses: { heatingKwh: 13140 } }, { monthlyKwh: [1116, 1008] }]) {
      const full = parseAnnualEnergyResults({ meterCsv, summaryJson }, 100);
      expect(full.totalSiteKwh).toBe(13140);
      expect(full.incompleteYear).toBeUndefined();
    }
  });

  it("does not fill missing steam with a monthly electricity table", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Electricity:Facility [kWh]\n,February,100";
    const months = "January February March April May June July August September October November December".split(" ");
    function report(february: string | null, summaryJson?: { monthlyKwh: number[] }) {
      const meterCsv = [
        "Date/Time,Electricity:Facility [kWh](Monthly),DistrictHeatingSteam:Facility [kWh](Monthly)",
        ...months.flatMap((month) => month === "February" && february === null ? [] : [`${month},100,${month === "February" ? february : 50}`]),
      ].join("\n");
      return parseAnnualEnergyResults({ meterCsv, tabularCsv, summaryJson }, 100);
    }
    for (const absent of ["", null]) {
      expect(report(absent)).toMatchObject({ incompleteYear: true, totalSiteKwh: 1750 });
      const restored = report(absent, { monthlyKwh: [150, 150] });
      expect(restored.totalSiteKwh).toBe(1800);
      expect(restored.incompleteYear).toBeUndefined();
    }
    // A missing steam cell leaves all twelve electricity readings intact.
    expect(report("").endUses.electricityTotalKwh).toBe(1200);
    expect(report("").warnings.join(" ")).toContain("DistrictHeatingSteam");
    expect(report("0").totalSiteKwh).toBe(1750);
    expect(report("0").incompleteYear).toBeUndefined();
  });
});
