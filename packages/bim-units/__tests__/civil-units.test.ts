import {
  convert,
  findUnit,
  formatBearingDms,
  formatQuantity,
  formatSlopeRatio,
  parseQuantity,
  PROFILE_US_DECIMAL_FEET,
  qty,
  to,
  toSI,
  unitAllowed,
  UNITS,
} from "@permitzip/bim-units";

describe("US survey foot (ftUS)", () => {
  it("uses the exact 1200 / 3937 metre definition", () => {
    expect(UNITS.ftUS.factor).toBe(1200 / 3937);
    expect(unitAllowed("length", "ftUS")).toBe(true);
    expect(toSI(1, "ftUS")).toBe(1200 / 3937);
    // 1,000,000 US survey feet differs from international feet by ~2.000004 ft (2 ppm)
    const millionSurveyInIntlFt = convert(1_000_000, "ftUS", "ft");
    expect(millionSurveyInIntlFt - 1_000_000).toBeCloseTo(2.000004, 5);
  });

  it("parses and formats ftUS quantities and stations", () => {
    expect(findUnit("ftUS", "length")).toBe("ftUS");
    expect(findUnit("usft", "length")).toBe("ftUS");
    expect(findUnit("USSurveyFoot", "length")).toBe("ftUS");
    expect(findUnit("survey ft", "length")).toBe("ftUS");

    const q = parseQuantity("1000 ftUS", "length");
    expect(to(q, "m")).toBeCloseTo((1000 * 1200) / 3937, 12);
    expect(to(q, "ftUS")).toBeCloseTo(1000, 12);

    const stationText = formatQuantity(qty("length", 1250, "ftUS"), "length", PROFILE_US_DECIMAL_FEET, {
      unit: "ftUS",
      format: "station",
      precision: { kind: "decimals", digits: 2 },
    });
    expect(stationText).toBe("12+50.00");

    const surveyProfile = {
      ...PROFILE_US_DECIMAL_FEET,
      id: "test.us-survey",
      kinds: { ...PROFILE_US_DECIMAL_FEET.kinds, length: { unit: "ftUS" as const, precision: { kind: "decimals" as const, digits: 2 } } },
    };
    const parsedStation = parseQuantity("12+50.00", "length", surveyProfile);
    expect(to(parsedStation, "ftUS")).toBeCloseTo(1250, 9);
    expect(to(parsedStation, "m")).toBeCloseTo((1250 * 1200) / 3937, 9);
  });
});

describe("acre-foot (ac_ft)", () => {
  it("equals exactly 43,560 cubic feet (43560 * 0.3048^3 m^3)", () => {
    expect(UNITS.ac_ft.factor).toBeCloseTo(43560 * 0.3048 ** 3, 12);
    expect(unitAllowed("volume", "ac_ft")).toBe(true);
    expect(convert(1, "ac_ft", "ft3")).toBeCloseTo(43560, 9);
    expect(convert(1, "ac_ft", "gal")).toBeCloseTo(325851.428571, 3);
    expect(to(parseQuantity("2.5 ac-ft", "volume"), "ac_ft")).toBeCloseTo(2.5, 9);
    expect(findUnit("acre-feet", "volume")).toBe("ac_ft");
    expect(findUnit("af", "volume")).toBe("ac_ft");
  });
});

describe("slope ratio unit (ft/ft)", () => {
  it("has factor 1 and converts cleanly with %, 1 and in/ft", () => {
    // Metres per metre used to parse as an alias for ft/ft. Both still read the same slope.
    expect(findUnit("m/m", "slope")).toBe("m/m");
    expect(convert(0.0001, "ft/ft", "m/m")).toBe(0.0001);
    expect(to(parseQuantity("0.015 m/m", "slope"), "%")).toBeCloseTo(1.5, 9);
    expect(UNITS["ft/ft"].factor).toBe(1);
    expect(unitAllowed("slope", "ft/ft")).toBe(true);
    expect(convert(0.02, "ft/ft", "%")).toBeCloseTo(2, 9);
    expect(convert(0.02, "ft/ft", "1")).toBeCloseTo(0.02, 9);
    expect(convert(0.02, "ft/ft", "in/ft")).toBeCloseTo(0.24, 9);
    expect(to(parseQuantity("0.015 ft/ft", "slope"), "%")).toBeCloseTo(1.5, 9);
  });
});

describe("survey & grading formatters", () => {
  it("formats horizontal-to-vertical slope ratios", () => {
    expect(formatSlopeRatio(0.25)).toBe("4:1");
    expect(formatSlopeRatio(1 / 3)).toBe("3:1");
    expect(formatSlopeRatio(1 / 3, { trimZeros: false })).toBe("3.0:1");
    expect(formatSlopeRatio(1 / 3.5)).toBe("3.5:1");
    expect(formatSlopeRatio(1 / 2.25, { decimals: 2 })).toBe("2.25:1");
    expect(formatSlopeRatio(-0.25)).toBe("-4:1");
    expect(formatSlopeRatio(0)).toBe("flat");
    expect(formatSlopeRatio(Number.POSITIVE_INFINITY)).toBe("0:1");
    expect(formatSlopeRatio(Number.NaN)).toBe("");
  });

  it("formats quadrant bearings in degrees, minutes and seconds", () => {
    const exact = 88 + 14 / 60 + 22 / 3600;
    expect(formatBearingDms(exact)).toBe(`N 88°14'22" E`);
    expect(formatBearingDms(0)).toBe(`N 00°00'00" E`);
    expect(formatBearingDms(90)).toBe(`N 90°00'00" E`);
    expect(formatBearingDms(135.5)).toBe(`S 44°30'00" E`);
    expect(formatBearingDms(180)).toBe(`S 00°00'00" E`);
    expect(formatBearingDms(225)).toBe(`S 45°00'00" W`);
    expect(formatBearingDms(270)).toBe(`N 90°00'00" W`);
    expect(formatBearingDms(315.25)).toBe(`N 44°45'00" W`);
    // Wrapped / negative azimuths
    expect(formatBearingDms(-45)).toBe(`N 45°00'00" W`);
    expect(formatBearingDms(450)).toBe(`N 90°00'00" E`);
    // Carry on rounding seconds (never 60")
    expect(formatBearingDms(88 + 14 / 60 + 59.9 / 3600)).toBe(`N 88°15'00" E`);
    // Sub-second precision
    expect(formatBearingDms(12 + 3 / 60 + 4.25 / 3600, { decimals: 2 })).toBe(`N 12°03'04.25" E`);
    expect(formatBearingDms(Number.NaN)).toBe("");
  });
});
