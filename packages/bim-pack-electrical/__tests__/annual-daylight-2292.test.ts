/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  computeSolarPosition,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import {
  AnnualDaylightStudyError,
  evaluateAnnualDaylightStudy,
  parseEpwWeather,
  type HourlySkyPoint,
} from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();

function runCmds(initial: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () =>
      commands.reduce<ModelState>((m, cmd) => {
        const res = executeCommand(m, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
        return res.model;
      }, initial),
  );
}

/** Generate a deterministic 365-day × 10 occupied-hour (8:00–18:00) clear/partly-cloudy sky dataset. */
function makeAnnualHourly(opts: { readonly dniPeak?: number; readonly dhi?: number; readonly all24Hours?: boolean } = {}): HourlySkyPoint[] {
  const dniPeak = opts.dniPeak ?? 720;
  const dhiBase = opts.dhi ?? 115;
  const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
  const out: HourlySkyPoint[] = [];
  for (let m = 1; m <= 12; m++) {
    const days = monthLengths[m - 1] ?? 30;
    for (let d = 1; d <= days; d++) {
      const hStart = opts.all24Hours ? 0 : 8;
      const hEnd = opts.all24Hours ? 24 : 18;
      for (let h = hStart; h < hEnd; h++) {
        // Bell curve peaking near solar noon (hour 12)
        const noonFactor = h >= 6 && h <= 18 ? Math.max(0, Math.sin(((h - 6) / 12) * Math.PI)) : 0;
        // Alternate ~75% clear / ~25% overcast days deterministically
        const overcast = (d + m) % 4 === 0;
        const dniWm2 = overcast ? 0 : Math.round(dniPeak * noonFactor);
        const dhiWm2 = Math.round(dhiBase * Math.max(0.15, noonFactor));
        out.push({ month: m, day: d, hour: h, dniWm2, dhiWm2 });
      }
    }
  }
  return out;
}

/** Build a valid EnergyPlus Weather (.epw) text string from hourly records. */
function makeEpwText(records: readonly HourlySkyPoint[], lat = 37.54, lon = -77.44, tz = -5): string {
  const header = [
    `LOCATION,Richmond,VA,USA,TMY3,724010,${lat},${lon},${tz},50.0`,
    "DESIGN CONDITIONS,0",
    "TYPICAL/EXTREME PERIODS,0",
    "GROUND TEMPERATURES,0",
    "HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0",
    "COMMENTS 1,Synthetic test EPW for #2292",
    "COMMENTS 2,Caller-supplied irradiance",
    "DATA PERIODS,1,1,Data,Sunday,1/1,12/31",
  ];
  const rows = records.map((r) => {
    // EPW hours are 1..24 where hour = h + 1 for 0..23 interval [h, h+1)
    const epwHour = r.hour === 0 ? 1 : r.hour <= 23 ? r.hour + 1 : 24;
    const cols = new Array<string>(35).fill("0");
    cols[0] = "2027";
    cols[1] = String(r.month);
    cols[2] = String(r.day);
    cols[3] = String(epwHour);
    cols[4] = "60";
    cols[5] = "?9?9?9";
    cols[13] = String(Math.round(r.dhiWm2 + r.dniWm2 * 0.5)); // GHI
    cols[14] = String(r.dniWm2); // DNI (col 15, 0-based 14)
    cols[15] = String(r.dhiWm2); // DHI (col 16, 0-based 15)
    return cols.join(",");
  });
  return [...header, ...rows].join("\n");
}

/**
 * Four-room test building constructed with pure kernel commands:
 * - South office (x: 0..6m, y: 0..5m): large south window at y = 0
 * - North office (x: 6..12m, y: 0..5m): identical north window at y = 5m
 * - Windowless store (x: 12..16m, y: 0..5m): no glazing, covered by roof
 * - Open courtyard (x: 16..20m, y: 0..5m): no roof
 * Optional south roof overhang extending to y = -overhangMm.
 */
function buildTestModel(opts: { readonly withSite?: boolean; readonly southOverhangMm?: number } = {}): ModelState {
  const overhangMm = opts.southOverhangMm ?? 0;
  const base: ModelState = {
    modelId: `annual-daylight-2292-${overhangMm}-${opts.withSite !== false ? "site" : "nosite"}`,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L-ROOF", name: "Roof", elevationMm: 3000 },
    {
      type: "add_architecture",
      levelId: "L1",
      walls: [
        { wallId: "w-south", start: { x: 0, y: 0 }, end: { x: 20000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-east", start: { x: 20000, y: 0 }, end: { x: 20000, y: 5000 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-north", start: { x: 20000, y: 5000 }, end: { x: 0, y: 5000 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-west", start: { x: 0, y: 5000 }, end: { x: 0, y: 0 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-part-1", start: { x: 6000, y: 0 }, end: { x: 6000, y: 5000 }, thicknessMm: 150, heightMm: 3000 },
        { wallId: "w-part-2", start: { x: 12000, y: 0 }, end: { x: 12000, y: 5000 }, thicknessMm: 150, heightMm: 3000 },
        { wallId: "w-part-3", start: { x: 16000, y: 0 }, end: { x: 16000, y: 5000 }, thicknessMm: 150, heightMm: 3000 },
      ],
      rooms: [
        {
          roomId: "south-office",
          number: "101",
          name: "South Office",
          outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }, { x: 0, y: 5000 }],
        },
        {
          roomId: "north-office",
          number: "102",
          name: "North Office",
          outline: [{ x: 6000, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 5000 }, { x: 6000, y: 5000 }],
        },
        {
          roomId: "store",
          number: "103",
          name: "Windowless Store",
          outline: [{ x: 12000, y: 0 }, { x: 16000, y: 0 }, { x: 16000, y: 5000 }, { x: 12000, y: 5000 }],
        },
        {
          roomId: "court",
          number: "104",
          name: "Open Court",
          outline: [{ x: 16000, y: 0 }, { x: 20000, y: 0 }, { x: 20000, y: 5000 }, { x: 16000, y: 5000 }],
        },
      ],
      openings: [
        { openingId: "win-south", wallId: "w-south", kind: "window", offsetMm: 3000, widthMm: 3200, heightMm: 1800 },
        { openingId: "win-north", wallId: "w-north", kind: "window", offsetMm: 11000, widthMm: 3200, heightMm: 1800 },
      ],
      casework: [],
    },
    {
      type: "create_element",
      elementId: "roof-1",
      kind: "slab",
      levelId: "L-ROOF",
      placement: {
        kind: "area",
        outline: [
          { x: 0, y: -overhangMm },
          { x: 16000, y: -overhangMm },
          { x: 16000, y: 5000 },
          { x: 0, y: 5000 },
        ],
      },
      values: { thickness: 200, function: "roof" },
    } as Command,
  ];
  if (opts.withSite !== false) {
    cmds.push({
      type: "set_site_location",
      location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, timeZoneOffsetHours: -5, label: "Richmond, VA" },
    });
  }
  return runCmds(base, cmds);
}

const unshadedModel = buildTestModel({ withSite: true, southOverhangMm: 0 });
const overhangModel = buildTestModel({ withSite: true, southOverhangMm: 2800 });
const noSiteModel = buildTestModel({ withSite: false, southOverhangMm: 0 });
const annualHourly = makeAnnualHourly();
const annualEpw = makeEpwText(annualHourly);

describe("EPW parser (#2292)", () => {
  it("parses valid EPW header and hourly DNI/DHI rows", () => {
    const parsed = parseEpwWeather(annualEpw);
    expect(parsed.location).toMatchObject({
      city: "Richmond",
      region: "VA",
      country: "USA",
      dataSource: "TMY3",
      wmoStation: "724010",
      latitudeDeg: 37.54,
      longitudeDeg: -77.44,
      tzOffsetHours: -5,
      elevationM: 50,
    });
    expect(parsed.source).toBe("TMY3");
    expect(parsed.label).toContain("Richmond, VA, USA");
    expect(parsed.hourly).toHaveLength(3650);
    expect(parsed.hourly[0]).toMatchObject({ month: 1, day: 1, hour: 9 });
  });

  it.each([
    ["empty string", "", /empty/i],
    ["missing LOCATION header", "NOT_LOCATION,a,b,c,d,e,37,-77,-5,50\n2027,1,1,9,60,x,0,0,0,0,0,0,0,0,500,100", /LOCATION/i],
    ["header-only with zero rows", "LOCATION,Richmond,VA,USA,TMY3,724010,37.54,-77.44,-5,50\nDATA PERIODS,1,1,Data,Sunday,1/1,12/31", /no hourly data rows/i],
    ["truncated data row", "LOCATION,Richmond,VA,USA,TMY3,724010,37.54,-77.44,-5,50\n2027,1,1,9,60,x,0,0", /at least 16/i],
    ["missing DNI sentinel 9999", "LOCATION,Richmond,VA,USA,TMY3,724010,37.54,-77.44,-5,50\n2027,1,1,9,60,x,0,0,0,0,0,0,0,0,9999,100", /DNI/i],
    ["negative DHI", "LOCATION,Richmond,VA,USA,TMY3,724010,37.54,-77.44,-5,50\n2027,1,1,9,60,x,0,0,0,0,0,0,0,0,500,-10", /DHI/i],
    ["invalid calendar date Feb 30", "LOCATION,Richmond,VA,USA,TMY3,724010,37.54,-77.44,-5,50\n2027,2,30,9,60,x,0,0,0,0,0,0,0,0,500,100", /day 30 is not valid/i],
  ])("fails closed on malformed EPW: %s", (_label, text, pattern) => {
    expect(() => parseEpwWeather(text)).toThrow(AnnualDaylightStudyError);
    expect(() => parseEpwWeather(text)).toThrow(pattern);
  });
});

describe("Solar position sanity checks (#2292)", () => {
  it("matches equinox noon altitude = 90° - |lat| and solstice ordering", () => {
    const lat = 40;
    const lon = -75; // Exact UTC-5 standard meridian
    const eq = computeSolarPosition({ latitudeDeg: lat, longitudeDeg: lon, timeZoneOffsetHours: -5, dayOfYear: 80, localTimeHours: 12 });
    const summer = computeSolarPosition({ latitudeDeg: lat, longitudeDeg: lon, timeZoneOffsetHours: -5, dayOfYear: 172, localTimeHours: 12 });
    const winter = computeSolarPosition({ latitudeDeg: lat, longitudeDeg: lon, timeZoneOffsetHours: -5, dayOfYear: 355, localTimeHours: 12 });

    expect(eq.altitudeDeg).toBeGreaterThan(48.5);
    expect(eq.altitudeDeg).toBeLessThan(51.5);
    expect(eq.azimuthTrueDeg).toBeGreaterThan(175);
    expect(eq.azimuthTrueDeg).toBeLessThan(185);
    expect(summer.altitudeDeg).toBeGreaterThan(eq.altitudeDeg + 20);
    expect(winter.altitudeDeg).toBeLessThan(eq.altitudeDeg - 20);
  });
});

describe("Climate-based annual daylight study sDA & ASE (#2292)", () => {
  it("evaluates south vs north exposure, unstudied windowless/open rooms, and blinds-off assumptions", () => {
    const res = evaluateAnnualDaylightStudy(unshadedModel, {
      hourly: annualHourly,
      source: "Synthetic Richmond clear/partly-cloudy sky",
      location: "Richmond, VA",
    });

    expect(res.methodology).toContain("IES LM-83");
    expect(res.occupiedHours).toEqual({ start: 8, end: 18, count: 3650 });
    expect(res.thresholds).toMatchObject({
      targetLux: 300,
      targetFraction: 0.5,
      aseLux: 1000,
      aseHours: 250,
      sdaLabel: "sDA 300/50%",
      aseLabel: "ASE 1000,250h",
    });
    expect(res.weatherSummary).toMatchObject({
      format: "hourly",
      source: "Synthetic Richmond clear/partly-cloudy sky",
      location: "Richmond, VA",
      totalHoursRead: 3650,
      occupiedHoursCount: 3650,
    });
    expect(res.weatherSummary.sunlitOccupiedHoursCount).toBeGreaterThan(2000);
    expect(res.assumptions.some((a) => /blinds-off/i.test(a))).toBe(true);

    const byId = Object.fromEntries(res.rooms.map((r) => [r.roomId, r]));
    const south = byId["south-office"];
    const north = byId["north-office"];
    expect(south).toBeDefined();
    expect(north).toBeDefined();
    if (!south || !north) return;

    // South-facing glazed room receives both strong sDA and direct-sun ASE
    expect(south.sdaPct).toBeGreaterThan(0);
    expect(south.asePct).toBeGreaterThan(0);
    expect(south.meanOccupiedLux).toBeGreaterThan(300);
    expect(south.sensorCount).toBeGreaterThan(20);

    // Northern hemisphere (37.54° N): south exposure has strictly higher direct-sun ASE than north exposure
    expect(south.asePct).toBeGreaterThan(north.asePct);
    expect(north.asePct).toBe(0);

    // Windowless store and open courtyard are honestly reported in unstudied (never silent zeros)
    const unstudiedById = Object.fromEntries(res.unstudied.map((r) => [r.roomId, r]));
    expect(unstudiedById.store?.reasons[0]?.code).toBe("no_glazing");
    expect(unstudiedById.court?.reasons[0]?.code).toBe("open_to_sky");
    expect(res.summary.studiedRooms).toBe(2);
    expect(res.summary.unstudiedRooms).toBe(2);
  });

  it("drops south-facing ASE when a deep exterior roof overhang blocks direct sun", () => {
    const unshaded = evaluateAnnualDaylightStudy(unshadedModel, { rooms: ["south-office"], hourly: annualHourly });
    const shaded = evaluateAnnualDaylightStudy(overhangModel, { rooms: ["south-office"], hourly: annualHourly });

    const baseRoom = unshaded.rooms[0];
    const shadedRoom = shaded.rooms[0];
    expect(baseRoom).toBeDefined();
    expect(shadedRoom).toBeDefined();
    if (!baseRoom || !shadedRoom) return;

    expect(baseRoom.asePct).toBeGreaterThan(0);
    expect(shadedRoom.asePct).toBeLessThan(baseRoom.asePct);
    expect(shadedRoom.meanOccupiedLux).toBeLessThan(baseRoom.meanOccupiedLux);
  });

  it("produces matching metrics from equivalent EPW and hourly inputs", () => {
    const fromHourly = evaluateAnnualDaylightStudy(unshadedModel, { rooms: ["south-office", "north-office"], hourly: annualHourly });
    const fromEpw = evaluateAnnualDaylightStudy(unshadedModel, { rooms: ["south-office", "north-office"], epw: annualEpw });

    expect(fromEpw.weatherSummary.format).toBe("epw");
    expect(fromEpw.weatherSummary.source).toBe("TMY3");
    expect(fromEpw.weatherSummary.occupiedHoursCount).toBe(3650);
    expect(fromEpw.rooms[0]?.sdaPct).toBe(fromHourly.rooms[0]?.sdaPct);
    expect(fromEpw.rooms[0]?.asePct).toBe(fromHourly.rooms[0]?.asePct);
    expect(fromEpw.rooms[1]?.asePct).toBe(fromHourly.rooms[1]?.asePct);
  });

  it("fails closed on missing site coordinates or invalid/empty weather inputs", () => {
    expect(() => evaluateAnnualDaylightStudy(noSiteModel, { hourly: annualHourly })).toThrow(/Missing site latitude\/longitude/i);
    expect(() => evaluateAnnualDaylightStudy(noSiteModel, { epw: annualEpw })).toThrow(/Missing site latitude\/longitude/i);
    // Explicit site allows running on a model without authored site.location
    const withExplicitSite = evaluateAnnualDaylightStudy(noSiteModel, {
      rooms: ["south-office"],
      hourly: annualHourly,
      site: { latitudeDeg: 37.54, longitudeDeg: -77.44, tzOffsetHours: -5 },
    });
    expect(withExplicitSite.site.source).toBe("explicit");
    expect(withExplicitSite.rooms[0]?.sdaPct).toBeGreaterThan(0);

    expect(() => evaluateAnnualDaylightStudy(unshadedModel, {})).toThrow(/Provide exactly one weather source/i);
    expect(() => evaluateAnnualDaylightStudy(unshadedModel, { epw: annualEpw, hourly: annualHourly })).toThrow(/Provide exactly one weather source/i);
    expect(() => evaluateAnnualDaylightStudy(unshadedModel, { hourly: [] })).toThrow(/empty/i);
    expect(() =>
      evaluateAnnualDaylightStudy(unshadedModel, {
        hourly: [
          { month: 1, day: 1, hour: 0, dniWm2: 0, dhiWm2: 0 },
          { month: 1, day: 1, hour: 24, dniWm2: 0, dhiWm2: 0 },
        ],
      }),
    ).toThrow(/mixes 0\.\.23 and 1\.\.24/i);
    expect(() =>
      evaluateAnnualDaylightStudy(unshadedModel, {
        hourly: [{ month: 6, day: 21, hour: 2, dniWm2: 0, dhiWm2: 0 }],
      }),
    ).toThrow(/No weather records fall inside occupied hours/i);
  });

  it("completes 3,650 occupied hours across a multi-room model in under 1 second", () => {
    const start = Date.now();
    const res = evaluateAnnualDaylightStudy(unshadedModel, { hourly: annualHourly });
    const elapsed = Date.now() - start;
    expect(res.occupiedHours.count).toBe(3650);
    expect(elapsed).toBeLessThan(1000);
    expect(res.elapsedMs).toBeLessThan(1000);
  });
});
