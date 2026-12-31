/**
 * The Equipment list reads a kitchen vendor's schedule with every trade's
 * columns in one pass (NEXT-BATCH §5 step 1). Before Oct 27 there was no
 * `readEquipmentSchedule`: the service-size reader folded MBH, CW, HW and
 * waste cells into the description and gave a gas-only fryer "No load".
 */
import { necEdition } from "@permitzip/bim-calc";
import { loadFromText, readEquipmentList, readEquipmentSchedule } from "@permitzip/bim-pack-electrical";

const nec = necEdition("2023");

const KITCHEN = [
  "Mark\tDescription\tQty\tVolts\tPhase\tkW\tAmps\tGas MBH\tCW\tHW\tW\tConnection",
  "K-1\tFryer, gas\t2\t120\t1\t\t2\t80\t\t\t\tCord and plug",
  "K-2\tDishwasher, door type\t1\t208\t3\t15\t\t\t1/2\t3/4\t2\tHardwired",
  "K-3\tHand sink\t2\t\t\t\t\t\t1/2\t1/2\t1 1/2\t",
  "K-4\tRange, 6 burner\t1\t\t\t\t\t210\t\t\t\t",
].join("\n");

describe("an equipment schedule with every trade's columns", () => {
  const { rows, headerLine } = readEquipmentSchedule(nec, KITCHEN, { voltageV: 240, phases: 1 });

  it("reads each row's electrical, gas, water and drain facets and how it connects", () => {
    expect(headerLine).toBe(1);
    expect(rows.map((r) => [r.tag, r.description, r.quantity])).toEqual([
      ["K-1", "Fryer, gas", 2],
      ["K-2", "Dishwasher, door type", 1],
      ["K-3", "Hand sink", 2],
      ["K-4", "Range, 6 burner", 1],
    ]);
    const by = (tag: string) => rows.find((r) => r.tag === tag);
    expect(by("K-1")).toMatchObject({ va: 240, loadText: "2 A", mbh: 80, connection: "Cord and plug", problem: null });
    expect(by("K-2")).toMatchObject({ va: 15000, voltageV: 208, phases: 3, coldWater: '1/2"', hotWater: '3/4"', waste: '2"', connection: "Hardwired" });
    expect(by("K-3")).toMatchObject({ va: null, mbh: null, coldWater: '1/2"', waste: '1 1/2"', problem: null });
    // Gas only: no electrical load is not a problem.
    expect(by("K-4")).toMatchObject({ va: null, mbh: 210, problem: null });
  });

  it("text copied out of a PDF keeps an empty cell empty: each value lands under the header it sits beneath", () => {
    // Found in the browser on 7352: by position, the charbroiler's 180 MBH landed in Volts and the dishwasher's CW in Gas.
    const pdf = [
      "MARK  DESCRIPTION              QTY  VOLTS  PH  KW   GAS MBH  CW    HW    W",
      "K-1   Fryer, gas, 50 lb        2    120    1   0.5  122",
      "K-2   Charbroiler, gas         1                    180",
      "K-3   Dishwasher, door type    1    208    3   15            1/2   3/4   2",
      "K-5   Hand sink                2                             1/2   1/2   1 1/2",
    ].join("\n");
    const r = readEquipmentSchedule(nec, pdf).rows;
    const by = (tag: string) => r.find((x) => x.tag === tag);
    expect(by("K-1")).toMatchObject({ voltageV: 120, va: 500, mbh: 122 });
    expect(by("K-2")).toMatchObject({ voltageV: null, va: null, mbh: 180, problem: null });
    expect(by("K-3")).toMatchObject({ voltageV: 208, phases: 3, va: 15000, mbh: null, coldWater: '1/2"', hotWater: '3/4"', waste: '2"' });
    expect(by("K-5")).toMatchObject({ voltageV: null, mbh: null, coldWater: '1/2"', hotWater: '1/2"', waste: '1 1/2"' });
  });

  it("a row with nothing to add up says so in plain words", () => {
    const r = readEquipmentSchedule(nec, "Mark\tDescription\tQty\nK-9\tWork table\t1").rows;
    expect(r[0]?.problem).toBe("Nothing to add up: give a load (kW, W, VA, A or hp), gas MBH, or water and drain sizes");
  });

  it("service size still reads the same list's electrical columns only, unchanged", () => {
    const e = readEquipmentList(nec, "Tag\tDescription\tQty\tVolts\tPhase\tkW\nK-8\tFryer, electric\t2\t208\t3\t17").rows;
    expect(e.map((r) => [r.tag, r.va, r.quantity, r.suggestedClass])).toEqual([["K-8", 17000, 2, "kitchen"]]);
  });
});

describe("a load typed in the preview grid", () => {
  it("reads kW, W, A and hp with the row's voltage and phase", () => {
    expect(loadFromText(nec, "17 kW", 208, 3)).toMatchObject({ va: 17000, problem: null });
    expect(loadFromText(nec, "4.2 A", 120, 1)).toMatchObject({ va: 504, problem: null });
    expect(loadFromText(nec, "1,320 W", 120, 1)).toMatchObject({ va: 1320 });
    expect(loadFromText(nec, "2 hp", 208, 3).va).toBe(Math.round(7.5 * 208 * Math.sqrt(3)));
  });

  it("reads a decimal comma, and refuses a load that is two loads to two readers", () => {
    expect(loadFromText(nec, "4,57 kW", 400, 3)).toMatchObject({ va: 4570, problem: null });
    expect(loadFromText(nec, "0,750 kW", 230, 1)).toMatchObject({ va: 750, problem: null });
    expect(loadFromText(nec, "1,5 hp", 208, 3).va).toBe(loadFromText(nec, "1.5 hp", 208, 3).va);
    expect(loadFromText(nec, "2,250 kW", 400, 3)).toEqual({ va: null, vaBasis: "", problem: '"2,250 kW" can mean 2.250 or 2250: write the one you mean, without a comma' });
    // Nobody lists 1.32 W, and a point or a second group settles it.
    expect(loadFromText(nec, "1,320 W", 120, 1)).toMatchObject({ va: 1320, problem: null });
    expect(loadFromText(nec, "1,250.5 kW", 480, 3)).toMatchObject({ va: 1250500, problem: null });
  });

  it("reads and refuses the same in a pasted list, with a header row or without", () => {
    const pasted = readEquipmentSchedule(nec, "Mark\tDescription\tVolts\tPhase\tkW\nP-1\tPump\t400\t3\t4,57\nP-2\tFan\t400\t3\t2,250").rows;
    expect(pasted.map((r) => [r.tag, r.va, r.loadText])).toEqual([["P-1", 4570, "4,57 kW"], ["P-2", null, "2,250 kW"]]);
    const bare = readEquipmentSchedule(nec, "P-1\tPump\t400V 3PH\t4,57 kW\nP-2\tFan\t400V 3PH\t2,250 kW").rows;
    expect(bare.map((r) => [r.tag, r.va, r.loadText])).toEqual([["P-1", 4570, "4,57 kW"], ["P-2", null, "2,250 kW"]]);
  });

  it("keeps a row whose load reads both ways, marked or not, so it can be corrected", () => {
    const problem = '"2,250 kW" can mean 2.250 or 2250: write the one you mean, without a comma';
    const { rows } = readEquipmentSchedule(nec, "Mark\tkW\nP-1\t2,250\n\t2,250\nP-3\t2.25");
    expect(rows.map((r) => [r.line, r.tag, r.va, r.loadText, r.problem])).toEqual([
      [2, "P-1", null, "2,250 kW", problem],
      [3, "", null, "2,250 kW", problem],
      [4, "P-3", 2250, "2.25 kW", null],
    ]);
    expect(readEquipmentList(nec, "Mark\tkW\nP-1\t2,250").rows).toMatchObject([{ tag: "P-1", va: null, problem }]);
  });

  it("checks, adds up and shows one and the same cell when a row fills several load columns", () => {
    const read = (header: string, cells: string) => {
      const row = readEquipmentSchedule(nec, `Mark\tDescription\tVolts\tPhase\t${header}\nP-1\tPump\t208\t3\t${cells}`).rows[0];
      return [row?.va, row?.loadText];
    };
    expect(read("kVA\tkW", "TBD\t2,250")).toEqual([null, "2,250 kW"]);
    expect(read("kVA\tkW", "TBD\t2.25")).toEqual([2250, "2.25 kW"]);
    // The load comes from the kVA, so a doubtful current beside it changes nothing.
    expect(read("kVA\tAmps", "5\t2,250")).toEqual([5000, "5 kVA"]);
    expect(read("Amps\tHP", "7.5\t2")).toEqual([loadFromText(nec, "2 hp", 208, 3).va, "2 hp"]);
    // A cell that says its own unit keeps it, and a load column comes before a load named in the description.
    expect(read("Load", "2.25 kW")).toEqual([2250, "2.25 kW"]);
    expect(readEquipmentSchedule(nec, "Mark\tDescription\tkW\nT-1\tFeeds a 45 kVA transformer\t2").rows[0]).toMatchObject({ va: 2000, loadText: "2 kW" });
    // Nothing readable: the text stays in the grid, with the problem.
    expect(read("kVA", "TBD")).toEqual([null, "TBD kVA"]);
    expect(readEquipmentSchedule(nec, "P-1  Pump  208V 3PH  5 kVA  2,250 A").rows[0]).toMatchObject({ va: 5000, loadText: "5 kVA", problem: null });
  });

  it.each(["FLA", "MCA"])("validates the signed current under %s in the list, schedule and preview", (heading) => {
    const paste = (cell: string) => `Mark\tDescription\tVolts\tPhase\t${heading}\tMOCP\nP-1\tPump\t120\t1\t${cell}\t20`;
    for (const cell of ["-2.25", "-2.25 A", "–2.25 A", "0.3 kW (-2.25 A)", "0.3 kW (- 2.25 A)", "0.3 kW (− 2.25 A)", "0.3 kW [- 2.25 A]", "2,250 A (0.3 kW)", "0.3 kW"]) {
      const row = readEquipmentSchedule(nec, paste(cell)).rows[0];
      expect(row).toMatchObject({ va: null, problem: expect.stringContaining(heading) });
      expect(readEquipmentList(nec, paste(cell)).rows[0]).toMatchObject({ va: null, problem: row?.problem });
      expect(loadFromText(nec, row?.loadText ?? "", 120, 1)).toMatchObject({ va: null, problem: row?.problem });
    }
    for (const cell of ["2.25", "2,25 A", "2.25 A (0.3 kW)", "0.3 kW (2.25 A)"]) {
      const row = readEquipmentSchedule(nec, paste(cell)).rows[0];
      expect(row).toMatchObject({ va: 270, problem: null });
      expect(readEquipmentList(nec, paste(cell)).rows[0]?.va).toBe(270);
      expect(loadFromText(nec, row?.loadText ?? "", 120, 1).va).toBe(270);
    }
  });

  it.each(["FLA", "MCA"])("does not substitute a mixed rating in kW for a doubtful %s", (heading) => {
    const paste = `Mark\tDescription\tVolts\tPhase\t${heading}\tMOCP\nP-1\tPump\t120\t1\t2,250 A (0.3 kW)\t20`;
    expect(readEquipmentSchedule(nec, paste).rows[0]?.va).toBeNull();
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBeNull();
  });

  it("keeps the usual Load precedence outside the named current columns", () => {
    const paste = "Mark\tDescription\tVolts\tPhase\tLoad\nP-1\tPump\t120\t1\t2.25 A (0.3 kW)";
    expect(readEquipmentSchedule(nec, paste).rows[0]).toMatchObject({ va: 300, loadText: "0.3 kW" });
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBe(300);
    const fallback = "Mark\tDescription\tVolts\tPhase\tFLA\tMCA\nP-1\tPump\t120\t1\tN/A\t2.25 A";
    expect(readEquipmentList(nec, fallback).rows[0]?.va).toBe(270);
  });

  it("keeps trailing punctuation out of the decimal comma in both calculation and preview", () => {
    const paste = "Mark\tDescription\tkW\nP-1\tPump\t4,57, rated";
    const row = readEquipmentSchedule(nec, paste).rows[0];
    expect(row).toMatchObject({ va: 4570, loadText: "4,57 kW", problem: null });
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBe(4570);
    expect(loadFromText(nec, row?.loadText ?? "", 120, 1).va).toBe(4570);
  });

  it.each(["1 / 2", "1 / 2 hp", "1\u20442"])("keeps the spaced fraction %s at half a horsepower", (cell) => {
    const paste = `Mark\tDescription\tVolts\tPhase\tHP\nP-1\tPump\t208\t3\t${cell}`;
    const expected = loadFromText(nec, "0.5 hp", 208, 3).va;
    expect(expected).toBeGreaterThan(0);
    const row = readEquipmentSchedule(nec, paste).rows[0];
    expect(row?.va).toBe(expected);
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBe(expected);
    expect(loadFromText(nec, row?.loadText ?? "", 208, 3).va).toBe(expected);
    expect(loadFromText(nec, "1 / 2 hp", 208, 3).va).toBe(expected);
  });

  // The cell, its heading, the load in VA and the text the preview grid gets.
  const FORMS: ReadonlyArray<readonly [string, string, number | null, string]> = [
    [".5", "kW", 500, ".5 kW"],
    [".5 kW", "kW", 500, ".5 kW"],
    [".5 kW (rated)", "Load", 500, ".5 kW"],
    [",5", "kW", 500, ",5 kW"],
    [".5", "kVA", 500, ".5 kVA"],
    [".5 A", "Load", 180, ".5 A"],
    [".5", "Amps", 180, ".5 A"],
    ["2,250 kW (rated)", "Load", null, "2,250 kW"],
    ["2,250 (rated)", "kW", null, "2,250 kW"],
    ["max 2,250 kW", "Load", null, "2,250 kW"],
    ["2,250 kVA max", "Load", null, "2,250 kVA"],
    ["2,250 A each", "Load", null, "2,250 A"],
    ["2,250 W (rated)", "Load", 2250, "2,250 W"],
    ["2,250 (rated)", "Load", 2250, "2,250 VA"],
    ["4,57 kW (rated)", "Load", 4570, "4,57 kW"],
    ["1 250,5 kW", "Load", 1250500, "1250,5 kW"],
    ["1.250,5", "kW", 1250500, "1.250,5 kW"],
    ["approx. 5", "kW", 5000, "5 kW"],
    ["5 kW per unit 2", "Load", 5000, "5 kW"],
    ["2 circuits, 5", "kW", 5000, "5 kW"],
    ["(2) 5", "kW", 5000, "5 kW"],
    ["208V 3PH 5 kW", "Load", 5000, "5 kW"],
    ["5-7", "kW", 7000, "7 kW"],
    ["5 to 7 kW", "Load", 7000, "7 kW"],
    ["10/12 kW", "Load", 12000, "10/12 kW"],
    ["1/2 kW", "Load", 500, "1/2 kW"],
    ["rated -5 kW", "Load", null, "-5 kW"],
    ["120 V (−5 kW)", "Load", null, "-5 kW"],
    ["rated -5", "kW", null, "-5 kW"],
    ["rated\u00a0−5 kW", "Load", null, "-5 kW"],
    ["120 V (- 5 kW)", "Load", null, "-5 kW"],
    ["load: - 5 kW", "Load", null, "-5 kW"],
    ["Pump (208 V - 5 kW)", "Load", 5000, "5 kW"],
    ["5 - 7 kW", "Load", 7000, "7 kW"],
    ["5 kW at -10 °C", "Load", 5000, "5 kW"],
    ["Heater - 5 kW", "Load", 5000, "5 kW"],
    ["120 V – 5 kW", "Load", 5000, "5 kW"],
    ["Heater-5 kW", "Load", 5000, "5 kW"],
    ["-5", "kW", null, "-5"],
    ["-5 kW", "Load", null, "-5 kW"],
    ["5 kW / 6 kVA", "kW", 6000, "6 kVA"],
    ["3 hp (2.2 kW)", "HP", 2200, "2.2 kW"],
    ["5 kilowatts", "Load", 5000, "5 kW"],
    ["kW 5", "Load", null, "kW 5"],
    ["208/240V", "Load", null, "208/240V VA"],
  ];

  it("refuses a signed load in a row without headings", () => {
    const paste = "P-1\tPump\t208V\t3PH\t-5 kW";
    expect(readEquipmentSchedule(nec, paste).rows[0]).toMatchObject({ va: null, loadText: "-5 kW" });
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBeNull();
  });

  it.each(["P-1\tPump - 5 kW\t208V 3PH", "P-1  Pump  208V 3PH - 5 kW", "EF-1\tExhaust fan – 5 kW\t208V\t3PH"])("reads a dash between words in %j as no sign", (paste) => {
    expect(readEquipmentSchedule(nec, paste).rows[0]).toMatchObject({ va: 5000, loadText: "5 kW", problem: null });
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBe(5000);
  });

  it.each(FORMS)("reads %j under %s the same in the list, the schedule and the preview", (cell, heading, va, text) => {
    const paste = `Mark\tDescription\tVolts\tPhase\t${heading}\nP-1\tPump\t208\t3\t${cell}`;
    const row = readEquipmentSchedule(nec, paste).rows[0];
    expect([row?.va, row?.loadText]).toEqual([va, text]);
    expect(readEquipmentList(nec, paste).rows[0]?.va).toBe(va);
    expect(loadFromText(nec, text, 208, 3).va).toBe(va);
  });

  it.each(["rated\u00a0−5 kW", "120 V\u00a0(−\u00a05 kW)"])("keeps the minus of %j typed straight into the preview, no-break space and all", (cell) => {
    expect(loadFromText(nec, cell, 208, 3).va).toBeNull();
  });

  it.each(["1/2", "1 1/2", "1-1/2", "½", "1½", ".5", "1,5"])("reads %s hp as the motor table's size", (size) => {
    const hp = /^(1\/2|½|\.5)$/.test(size) ? "0.5" : "1.5";
    const { va } = loadFromText(nec, `${hp} hp`, 208, 3);
    expect(va).toBeGreaterThan(0);
    expect(loadFromText(nec, `${size} hp`, 208, 3).va).toBe(va);
    expect(readEquipmentSchedule(nec, `Mark\tDescription\tVolts\tPhase\tHP\nP-1\tPump\t208\t3\t${size}`).rows[0]?.va).toBe(va);
    expect(readEquipmentSchedule(nec, `P-1\tPump\t208V\t3PH\t${size} HP`).rows[0]?.va).toBe(va);
  });

  it("refuses a bare number or words instead of guessing the unit", () => {
    expect(loadFromText(nec, "17", 208, 3)).toMatchObject({ va: null, problem: "Say what 17 is: kW, W, VA, A or hp" });
    expect(loadFromText(nec, "TBD", 208, 3).problem).toBe('"TBD" isn\'t a load: write it like 17 kW, 1,320 W, 4.2 A or 2 hp');
    expect(loadFromText(nec, "4 A", null, null).problem).toBe("4 A: give the voltage");
    expect(loadFromText(nec, "", 208, 3)).toEqual({ va: null, vaBasis: "", problem: null });
  });
});

it("uses the pasted phase symbol when the schedule default differs", () => {
  const { rows } = readEquipmentSchedule(nec, "Pump 208V 3Ø 10A", { phases: 1 });
  expect(rows[0]).toMatchObject({ phases: 3, va: 3603, problem: null });
});
