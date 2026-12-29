/** @jest-environment node */
/**
 * A unit's case is part of its value: `30 mA` and `30 MA` are a billion times
 * apart. The same sheet with each rating has to read differently in the SVG,
 * the redline and the print hash, and lay out the letters it prints. The PDF is in `win-ansi-text.test.ts` and
 * CAD in `cad-capitals.test.ts`.
 */
import { buildSheetSceneFor, diffSheetScenes, drawingCaps, printSceneHash, sceneToSvg, sheetProof, textWidth } from "../src";
import { element, twoLevels } from "./a13a-fixtures";

const OPTS = { projectName: "Clinic" };
const words = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => (m[1] ?? "").replace(/\u00a0/g, " ").trim()).filter(Boolean);

/** One sheet with a note and a schedule that state the rating. */
function sheet(rating: string, prose = "Trip setting") {
  const m = twoLevels("rating");
  m.ok({ type: "create_sheet", sheetId: "s", number: "E-101", name: `Ground fault, ${rating}` });
  m.ok({ type: "create_text_note", itemId: "note", ownerId: "s", at: { x: 60, y: 500 }, width: 80, paragraphs: [{ runs: [{ text: `${prose} ${rating}` }] }] });
  m.ok({
    type: "create_view", viewId: "ratings", name: "Ratings", viewType: "schedule",
    props: { scheduleV2: {
      name: `Ratings at ${rating}`, source: { kind: "static", columns: [{ key: "item", label: "Item", widthMm: 50 }, { key: "trip", label: "Trip", widthMm: 40 }], rows: [{ item: "Main breaker", trip: rating }] },
      columns: [{ id: "item", kind: "field", path: "item", heading: "Item", widthMm: 50 }, { id: "trip", kind: "field", path: "trip", heading: `Trip (${rating.slice(3)})`, widthMm: 40 }],
      filters: [], sort: [], groups: [], grandTotals: false, showAutoCount: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.3, emptyText: "-" },
    } },
  });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "ratings", center: { x: 300, y: 250 } });
  return m.head;
}

describe("a rating's unit on a sheet", () => {
  it.each(["30 mA", "30 MA"])("prints %s as typed, in the note, the schedule and the titles, with the words around it in capitals", (rating) => {
    const model = sheet(rating);
    const scene = buildSheetSceneFor(model, "s", OPTS);
    const printed = words(sceneToSvg(scene));
    for (const w of [`TRIP SETTING ${rating}`, "MAIN BREAKER", rating, `TRIP (${rating.slice(3)})`]) expect(printed).toContain(w);
    expect(printed.join(" ")).toContain(`GROUND FAULT, ${rating}`);
    expect(printed.join(" ")).toContain(`RATINGS AT ${rating}`);
    expect(printed.join(" ")).not.toContain(rating === "30 mA" ? "30 MA" : "30 mA");
    expect(sheetProof(model, "s", OPTS).findings).toEqual([]);
    expect(JSON.stringify(element(model, "note"))).toContain(`Trip setting ${rating}`);
  });

  it("treats a changed unit as a revision, and a changed letter case in prose as none", () => {
    const hash = (rating: string, prose?: string) => printSceneHash(buildSheetSceneFor(sheet(rating, prose), "s", OPTS));
    expect(hash("30 mA")).not.toBe(hash("30 MA"));
    expect(hash("30 mA", "TRIP SETTING")).toBe(hash("30 mA"));
    expect(diffSheetScenes(sheet("30 mA"), sheet("30 MA"), "s").changed).toBe(true);
  });
});

describe("footcandle thresholds", () => {
  it.each(["10+ fc", "2.5+ fc"])("prints %s in the note and schedule with the same unit as below the threshold", (band) => {
    const label = `LIGHT LEVEL ${band}`;
    expect(drawingCaps(`light level ${band}`)).toBe(label);
    expect(drawingCaps("below 10 fc")).toBe("BELOW 10 fc");
    expect(drawingCaps("zone+ fc next")).toBe("ZONE+ FC NEXT");
    expect(drawingCaps("10+ fc units 10+ fcu")).toBe("10+ fc UNITS 10+ FCU");
    const ink = words(sceneToSvg(buildSheetSceneFor(sheet(band, "light level"), "s", OPTS)));
    expect(ink).toContain(label);
    expect(ink).toContain(band);
  });
});

describe("a gauge pressure", () => {
  // Joined or apart, the fluid is part of the unit: `MMHG` and `INHG` are no unit at all.
  it.each(["760 mmHg", "29.92 inHg", "76 cmHg", "760 mm Hg", "29.92 in. Hg", "0.5 inwg", "0.5 inWC", "25 mmH2O", "25 mm w.g.", "5 µmHg"])("keeps %s as typed where it is measured and written", (reading) => {
    const printed = `PRESSURE ${reading}`;
    expect(drawingCaps(`pressure ${reading}`)).toBe(printed);
    expect(textWidth("regular", `pressure ${reading}`, 3)).toBe(textWidth("regular", printed, 3));
    expect(words(sceneToSvg(buildSheetSceneFor(sheet(reading, "pressure"), "s", OPTS)))).toContain(printed);
  });
});
