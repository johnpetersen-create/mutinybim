/** @jest-environment node */
/** Every word a drawing prints is in capitals. The model, and the scene checks read, keep the words as they were typed. */
import { withDrawingCapitals, DOCUMENTS_PRINT_CAPITALS_FEATURE, DOCUMENTS_PRINT_CAPITALS_OPT_OUT_FEATURE, ORGANIZATION_SETTINGS_ID, organizationOf, buildSheetDiffScenes, buildSheetSceneFor, drawingCaps, estimateTextWidthMm, fitTextToWidth, layoutNote, markupToPrimitives, layoutMarkupLabels, noteContentFingerprint, pieceWords, printSceneHash, sceneToSvg, sheetProof, textWidth, wrapTextToWidth, type DrawingItem, type Primitive, type SheetScene } from "../src";
import { element, Log, twoLevels } from "./a13a-fixtures";

/** The words of each text in an SVG. */
const words = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => (m[1] ?? "").replace(/\u00a0/g, " ").trim()).filter(Boolean);
const sceneOf = (text: string, extra: Partial<Extract<Primitive, { kind: "text" }>> = {}): SheetScene => ({
  printCapitals: true, paper: { x: 400, y: 300 }, revision: 0, tags: [], dimensions: [], details: [], schedule: [],
  primitives: [{ kind: "text", at: { x: 100, y: 100 }, text, size: 2.5, anchor: "start", ...extra }],
});

function sheet() {
  const m = twoLevels("capitals");
  m.ok({ type: "create_element", kind: "grid", elementId: "g1", label: "a.1", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -3000 }, end: { x: 0, y: 9000 } } });
  m.ok({ type: "create_view", viewId: "v", name: "Mechanical plan", viewType: "floor_plan", crop: { min: { x: -3000, y: -4000 }, max: { x: 9000, y: 10_000 } }, props: { level: "Level 1", scale: 50 } });
  m.ok({ type: "create_text_note", itemId: "in-view", ownerId: "v", at: { x: 1000, y: 4000 }, width: 60, paragraphs: [{ runs: [{ text: "Coordinate with the " }, { text: "architect", bold: true }] }] });
  m.ok({ type: "create_sheet", sheetId: "s", number: "m-101", name: "First floor plan" });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 250 }, scale: 50 });
  m.ok({ type: "create_text_note", itemId: "on-sheet", ownerId: "s", at: { x: 60, y: 500 }, width: 80, paragraphs: [{ runs: [{ text: "Seal all supply joints" }], list: { kind: "numbered", level: 1 } }] });
  return m;
}

describe("capitals on drawings", () => {
  it("recognizes unit starts after padded cells and long numeric fields", () => {
    const digits = "7".repeat(4096);
    const padding = " ".repeat(4096);
    for (const [input, expected] of [
      [digits + "m", digits + "m"],
      [padding + "in.", padding + "in."],
      ["Width," + digits + ",sec,", "WIDTH," + digits + ",sec,"],
      ["Reading " + digits + " in the room", "READING " + digits + " IN THE ROOM"],
      ["Time (min), area 25 ha, 3+ fc", "TIME (min), AREA 25 ha, 3+ fc"],
    ] as const) {
      expect(drawingCaps(input)).toBe(expected);
      expect(drawingCaps(expected)).toBe(expected);
    }
  });

  it("keeps case-sensitive IFC GlobalIds intact alongside ordinary drawing labels and units", () => {
    const id = "2O2Fr$t4X7Zf8NOew3FLOH";
    const text = `wall-1 (${id}), 25 mm`;
    const printed = `WALL-1 (${id}), 25 mm`;
    expect(drawingCaps(text)).toBe(printed);
    expect(words(sceneToSvg(sceneOf(text)))).toEqual([printed]);
    expect(drawingCaps(`${id}x`)).toBe(`${id}x`.toUpperCase());
  });

  it("prints capitals unless the project turns them off", () => {
    const m = sheet();
    const read = () => words(sceneToSvg(buildSheetSceneFor(m.head, "s", { projectName: "Riverside clinic" }))).join(" ");
    expect(organizationOf(m.head).printCapitals).toBe(true);
    expect(read()).toContain("SEAL ALL SUPPLY JOINTS");
    m.ok({ type: "set_print_capitals", capitals: false });
    expect(read()).toContain("Seal all supply joints");
    // Another setting changes, and the choice stays off.
    m.ok({ type: "set_print_black_only", blackOnly: true });
    expect(organizationOf(m.head).printCapitals).toBe(false);
    m.ok({ type: "set_print_capitals", capitals: true });
    expect(read()).toContain("SEAL ALL SUPPLY JOINTS");
  });

  it("keeps an older model's explicit capitals on a black-only edit", () => {
    const m = twoLevels();
    const older = (feature: string) => feature !== DOCUMENTS_PRINT_CAPITALS_OPT_OUT_FEATURE;
    m.ok({ type: "set_print_black_only", blackOnly: true }, older);
    const settings = element(m.head, ORGANIZATION_SETTINGS_ID);
    if (settings.kind !== "organization" || settings.entry.type !== "settings") throw new Error("no settings");
    const legacy = { ...settings, entry: { ...settings.entry, printCapitals: true } };
    const opened = new Log({ ...m.head, elements: { ...m.head.elements, [legacy.id]: legacy } });
    opened.ok({ type: "set_print_black_only", blackOnly: false }, older);
    expect(element(opened.head, legacy.id)).toMatchObject({ entry: { printCapitals: true } });
  });

  it("isolates measured scenes and refuses unsupported peers", () => {
    const m = sheet();
    m.ok({ type: "set_print_capitals", capitals: false });
    const read = () => buildSheetSceneFor(m.head, "s", { projectName: "Riverside clinic" });
    const initial = read();
    const original = sceneToSvg(initial);
    expect(words(original).join(" ")).toContain("Seal all supply joints");
    const command = { type: "set_print_capitals", capitals: true };
    expect(m.refused(command, (feature) => feature !== DOCUMENTS_PRINT_CAPITALS_FEATURE)).toContain("server");
    m.ok(command);
    m.ok({ type: "set_print_black_only", blackOnly: true });
    expect(organizationOf(m.head).printCapitals).toBe(true);
    const caps = read();
    expect(words(sceneToSvg(caps)).join(" ")).toContain("SEAL ALL SUPPLY JOINTS");
    expect(printSceneHash(caps)).not.toBe(printSceneHash(initial));
    const widths = (s: SheetScene) => s.textBlocks?.flatMap((b) => b.layout.lines.map((l) => l.right));
    expect(widths(caps)).not.toEqual(widths(initial));
    m.ok({ ...command, capitals: false });
    expect(organizationOf(m.head).printBlackOnly).toBe(true);
    expect(sceneToSvg(read())).toBe(original);
    expect(sceneToSvg(initial)).toBe(original);
  });

  it("restores the caller's lettering after a failed nested layout", () => withDrawingCapitals(false, () => {
    const width = () => textWidth("regular", "iiii", 3);
    const before = width();
    withDrawingCapitals(true, () => {
      const upper = width();
      expect(upper).toBeGreaterThan(before);
      expect(() => withDrawingCapitals(false, () => { throw new Error("abort"); })).toThrow("abort");
      expect(width()).toBe(upper);
    });
    expect(width()).toBe(before);
  }));

  it("prints the title block, view titles, grids, notes and list letters in capitals", () => {
    const m = sheet();
    m.ok({ type: "set_print_capitals", capitals: true });
    const scene = buildSheetSceneFor(m.head, "s", { projectName: "Riverside clinic" });
    const printed = words(sceneToSvg(scene));
    expect(printed.filter((w) => /\p{Ll}/u.test(w))).toEqual([]);
    const all = printed.join(" ");
    for (const w of ["FIRST FLOOR PLAN", "RIVERSIDE CLINIC", "MECHANICAL PLAN", "A.1", "COORDINATE WITH THE", "ARCHITECT", "SEAL ALL SUPPLY JOINTS", "A."]) expect(all).toContain(w);
    // The stored words don't change, and neither do the ones the checks compare with the model.
    expect(JSON.stringify(element(m.head, "on-sheet"))).toContain("Seal all supply joints");
    expect(JSON.stringify(scene.textBlocks)).toContain("Seal all");
    expect(sheetProof(m.head, "s", { projectName: "Riverside clinic" }).findings.filter((f) => f.kind === "collision")).toEqual([]);
  });

  it("prints review labels in capitals", () => {
    const mark = { id: "r", kind: "drawing_item", shape: "markup", ownerId: "s", version: 1, authoredRev: {}, points: [{ x: 50, y: 50 }, { x: 70, y: 60 }], markup: { tool: "marker", status: "open", widthMm: 1.8, color: "#dc2626", note: "Verify demand" } } as unknown as DrawingItem;
    const [label] = layoutMarkupLabels([mark], { x: 400, y: 300 });
    const svg = sceneToSvg({ ...sceneOf(""), primitives: markupToPrimitives(mark, { label }) });
    expect(words(svg)).toEqual(["VERIFY DEMAND"]);
  });

  it("keeps Greek symbols and the micro sign, whose capitals say something else", () => {
    expect(drawingCaps("10 µm, 3 μm, η 0.9, Δp 5 kPa, 4 Ω, é")).toBe("10 µm, 3 μm, η 0.9, ΔP 5 kPa, 4 Ω, É");
  });

  it("keeps every unit as typed, and prints capitals everywhere else", () => {
    // Pairs that capitals would make one.
    for (const [small, large] of [["Trip 30 mA", "Trip 30 MA"], ["5 mW", "5 MW"], ["2 mV", "2 MV"], ["10 mΩ", "10 MΩ"], ["1 mPa", "1 MPa"], ["3 mHz", "3 MHz"], ["4 mL", "4 ML"]] as const) {
      expect(drawingCaps(small)).not.toBe(drawingCaps(large));
      expect(printSceneHash(sceneOf(small))).not.toBe(printSceneHash(sceneOf(large)));
      expect(words(sceneToSvg(sceneOf(small)))).not.toEqual(words(sceneToSvg(sceneOf(large))));
    }
    const printed: Readonly<Record<string, string>> = {
      "Trip 30 mA": "TRIP 30 mA", "Trip 30 MA": "TRIP 30 MA", "Load 2 kvar": "LOAD 2 kvar", "Load (kVA)": "LOAD (kVA)", "22kAIC rated": "22kAIC RATED", "75 dBA max": "75 dBA MAX", "480 V, 60 Hz": "480 V, 60 Hz",
      "U 0.3 W/(m²·K) max": "U 0.3 W/(m²·K) MAX", "12 kN·m moment": "12 kN·m MOMENT", "40 N·m torque": "40 N·m TORQUE", "35 µg/m³ limit": "35 µg/m³ LIMIT", "pH 7": "pH 7",
      // Units with no capital in them, imperial and metric.
      "25 mm, 3 ft, 5 lb": "25 mm, 3 ft, 5 lb", "Supply 400 cfm at 0.5 in. w.g.": "SUPPLY 400 cfm AT 0.5 in. w.g.", "Area 120 sq ft": "AREA 120 sq ft", "Moment 12 kip-ft": "MOMENT 12 kip-ft", "5 ft-6 in clear": "5 ft-6 in CLEAR",
      "R 20 h·ft²·°F/Btu": "R 20 h·ft²·°F/Btu", "Width (in)": "WIDTH (in)", "in": "in", "in2": "in2", "Area 592 in2, I 62,936 in4": "AREA 592 in2, I 62,936 in4", "Supply (cfm)": "SUPPLY (cfm)", "20 ga stud, 10d nails": "20 ga STUD, 10d NAILS", "24x12 in duct": "24X12 in DUCT", "5 kWh/yr, 3 W/sf": "5 kWh/yr, 3 W/sf",
      // The same letters as words and marks, and units spelled out.
      "D102 in the schedule": "D102 IN THE SCHEDULE", "2 in the room": "2 IN THE ROOM", "slope 1 in 12": "SLOPE 1 IN 12", "door(s), item S-6 m": "DOOR(S), ITEM S-6 M", "m-101": "M-101", "3 feet": "3 FEET",
      // Words, names and marks.
      "We verify all": "WE VERIFY ALL", "McAdams Hall": "MCADAMS HALL", "Paint per Hazen": "PAINT PER HAZEN", "Mark Wa-1": "MARK WA-1", "Main panel mAin": "MAIN PANEL MAIN", "var. sizes": "VAR. SIZES", "See A/c unit": "SEE A/C UNIT",
    };
    for (const [typed, shown] of Object.entries(printed)) {
      expect(drawingCaps(typed)).toBe(shown);
      expect(drawingCaps(shown)).toBe(shown);
    }
  });

  it.each([
    ["m/s", "m/s"],
    ["Velocity (m/s)", "VELOCITY (m/s)"],
    ["5 m/s", "5 m/s"],
    ["4 in scope", "4 IN SCOPE"],
    ["4 in pipe", "4 in PIPE"],
    ["elevation 80 ftUS", "ELEVATION 80 ftUS"],
    ["flow 300 acfm", "FLOW 300 acfm"],
    ["m-101", "M-101"],
    ["a-1,2.5,m,checked", "A-1,2.5,m,CHECKED"],
    ["a-2,96,in,ordered", "A-2,96,in,ORDERED"],
  ] as const)("measures and exports %s with the same lettering", (typed, printed) => {
    const width = (text: string) => textWidth("regular", text, 3);
    expect(width(typed)).toBe(withDrawingCapitals(false, () => width(printed)));
    const layout = layoutNote([{ runs: [{ text: typed }] }], { width: 80, height: null });
    expect(layout.lines.flatMap(line => line.pieces.map(pieceWords)).join("")).toBe(printed);
    expect(words(sceneToSvg(sceneOf(typed)))).toEqual([printed]);
  });

  it("retains gauge case and uses a plain digit on a font without the subscript", () => {
    const typed = "pressure 25 mmH₂O";
    expect(drawingCaps(typed)).toBe("PRESSURE 25 mmH₂O");
    expect(words(sceneToSvg(sceneOf(typed)))).toEqual(["PRESSURE 25 mmH₂O"]);
    const layout = layoutNote([{ runs: [{ text: typed }] }], { width: 80, height: null });
    expect(layout.lines.flatMap(line => line.pieces.map(pieceWords)).join("")).toBe("PRESSURE 25 mmH2O");
    expect(textWidth("regular", typed, 3)).toBe(textWidth("regular", "PRESSURE 25 mmH2O", 3));
  });

  it("measures and prints pressure units with or without a separator before the fluid", () => {
    const typed = "Pressure 760 mmHg or 29.92 inHg";
    const printed = "PRESSURE 760 mmHg OR 29.92 inHg";
    expect(drawingCaps(typed)).toBe(printed);
    expect(words(sceneToSvg(sceneOf(typed)))).toEqual([printed]);
    // Compare against measuring the literal printed string with transformation off.
    const width = (text: string) => textWidth("regular", text, 3);
    expect(withDrawingCapitals(true, () => width(typed))).toEqual(withDrawingCapitals(false, () => width(printed)));
    // The table estimator reserves extra space for lowercase m in capitals mode.
    expect(estimateTextWidthMm(typed, 3)).toBe(estimateTextWidthMm(printed, 3));
    expect(estimateTextWidthMm(typed, 3)).toBeLessThan(estimateTextWidthMm(typed.toUpperCase(), 3));
    const split = layoutNote([{ runs: [{ text: "Pressure 760 mm", bold: true }, { text: "Hg or 29.92 inHg" }] }], { width: 100, height: null });
    expect(split.lines.flatMap(l => l.pieces.map(pieceWords)).join("")).toBe(printed);
    expect(drawingCaps("Gauge 760 mm Hg, 29.92 in.Hg, 2 ft w.c., 12 inH2O, 1 ftH2O, 2 inwc")).toBe("GAUGE 760 mm Hg, 29.92 in.Hg, 2 ft w.c., 12 inH2O, 1 ftH2O, 2 inwc");
    expect(drawingCaps("Joint 3 kNm, 2 N·m/rad, 1 Ω/kft, 5 ftUS, 1 cmil, 2 lpm")).toBe("JOINT 3 kNm, 2 N·m/rad, 1 Ω/kft, 5 ftUS, 1 cmil, 2 lpm");
    expect(drawingCaps("in which, mmHgauge, beginHg")).toBe("IN WHICH, MMHGAUGE, BEGINHG");
  });

  it.each(["Trip", "Straße"])("keeps the case of a split unit after %s on revision overlays", (label) => {
    const paragraphs = (unit: string) => [{ runs: [{ text: `${label} 30 m`, bold: true }, { text: `${unit} max` }] }];
    const m = twoLevels();
    m.ok({ type: "create_sheet", sheetId: "s", number: "E-101", name: "Power" });
    m.ok({ type: "create_text_note", itemId: "n", ownerId: "s", at: { x: 100, y: 100 }, width: 80, paragraphs: paragraphs("A") });
    m.ok({ type: "set_print_capitals", capitals: true });
    const before = m.head;
    const typed = (element(before, "n") as DrawingItem).note?.paragraphs ?? [];
    expect(typed).toEqual(paragraphs("A"));
    m.ok({ type: "edit_text_note", itemId: "n", expectedContent: noteContentFingerprint(element(before, "n") as DrawingItem), paragraphs: paragraphs("W") });
    const overlay = buildSheetDiffScenes(before, m.head, "s").overlayScene;
    if (!overlay) throw new Error("no overlay");
    const drawn = words(sceneToSvg(overlay)).join("|");
    expect(drawn).toContain(`${label.toUpperCase()} 30 m|A|W|MAX`);
  });

  it("keeps a unit whole where a style change or a narrow box splits it, and measures the letters it prints", () => withDrawingCapitals(true, () => {
    const text = (l: ReturnType<typeof layoutNote>) => l.lines.map((line) => line.pieces.map(pieceWords).join(""));
    const split = layoutNote([{ runs: [{ text: "Trip 30 m", bold: true }, { text: "A" }] }], { width: 80, height: null });
    expect(text(split)).toEqual(["TRIP 30 mA"]);
    expect(split.lines[0]?.pieces.map((p) => p.text)).toEqual(["Trip 30 m", "A"]);
    expect(text(layoutNote([{ runs: [{ text: "30mA" }] }], { width: 6, height: null })).join("")).toBe("30mA");
    const svgOf = (scene: SheetScene) => words(sceneToSvg(scene)).join("");
    const block = { itemId: "n", origin: { x: 0, y: 0 }, rotation: 0, layout: split };
    expect(svgOf({ ...sceneOf(""), primitives: [], textBlocks: [block] })).toBe("TRIP 30 mA");
    // kPa is narrower than KPA, on its own and in a line.
    const width = (t: string) => textWidth("regular", t, 3);
    expect(width("30 KPA") - width("30 kPa")).toBeCloseTo(width("KPA") - width("kPa"), 9);
    expect(width("kPa")).toBeLessThan(width("KPA"));
    expect(split.lines[0]?.right).toBeCloseTo(split.lines[0]!.pieces.reduce((sum, p) => sum + p.width, 0), 9);
  }));

  it("measures the capitals it prints, so wrapped and fitted text stays inside its box", () => withDrawingCapitals(true, () => {
    const text = "Provide volume dampers at all branch takeoffs";
    const caps = text.toUpperCase();
    expect(textWidth("regular", text, 3)).toBeCloseTo(textWidth("regular", caps, 3), 9);
    expect(textWidth("regular", "ß", 3)).toBeCloseTo(textWidth("regular", "SS", 3), 9);
    expect(estimateTextWidthMm(text, 2.5)).toBeCloseTo(estimateTextWidthMm(caps, 2.5), 9);
    expect(wrapTextToWidth(text, 40, 2.5).map(drawingCaps)).toEqual(wrapTextToWidth(caps, 40, 2.5));
    expect(drawingCaps(fitTextToWidth(text, 2.5, 40))).toBe(fitTextToWidth(caps, 2.5, 40));
    const lines = (t: string) => layoutNote([{ runs: [{ text: t }] }], { width: 40, height: null }).lines.map((l) => ({ words: drawingCaps(l.pieces.map((p) => p.text).join("")), right: Math.round(l.right * 1e6) }));
    expect(lines(text)).toEqual(lines(caps));
  }));

  it("covers the whole label with its opaque background", () => {
    const svg = sceneToSvg(sceneOf("Warm water main", { mask: true }));
    const mask = Number(/<rect [^>]*width="([\d.]+)"[^>]*fill="#fff" stroke="none"/.exec(svg)?.[1]);
    expect(mask).toBeGreaterThan(textWidth("regular", "WARM WATER MAIN", 2.5 / 0.72));
  });

  // Standard Helvetica glyph advances in thousandths of an em. A 4.2 mm
  // capital height gives a 5.83 mm em and 0.924 mm mask padding on each side.
  it.each([
    { label: "D", units: 722 },
    { label: "wmw", units: 722 + 833 + 722 },
    { label: "DwmW", units: 722 + 722 + 833 + 944 },
  ])("measures the mask of $label as drawn when automatic capitals are off", ({ label, units }) => {
    for (const anchor of ["start", "middle", "end"] as const) {
      const scene = { ...sceneOf(label, { anchor, size: 4.2, mask: true }), printCapitals: false };
      const svg = withDrawingCapitals(true, () => sceneToSvg(scene));
      expect(words(svg)).toEqual([label]);
      const box = /<rect x="([\d.]+)" [^>]*width="([\d.]+)"[^>]*fill="#fff" stroke="none"/.exec(svg);
      const advance = 5.83 * units / 1000;
      const offset = anchor === "start" ? 0 : anchor === "middle" ? advance / 2 : advance;
      expect(Number(box?.[2])).toBeCloseTo(advance + 2 * 0.924, 1);
      expect(Number(box?.[1])).toBeCloseTo(100 - offset - 0.924, 1);
    }
  });

  it("gives the print hash of what prints, so case alone is no revision", () => {
    expect(printSceneHash(sceneOf("Supply air"))).toBe(printSceneHash(sceneOf("SUPPLY AIR")));
    expect(printSceneHash(sceneOf("Supply air"))).not.toBe(printSceneHash(sceneOf("RETURN AIR")));
  });
});
