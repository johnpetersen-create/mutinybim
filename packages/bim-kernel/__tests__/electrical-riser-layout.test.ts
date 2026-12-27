import { evaluateDiagram, layoutNote, ONE_LINE_TEXT_MM, withUpgradePolicy, type DiagramEvaluation, type DiagramHints, type Vec2, type ViewElement } from "../src";
import { Building, distributionType, loadType } from "./fixtures/electrical-building";

/**
 * The electrical riser's page: names inside their boxes, breaker labels clear of
 * every line, and the drawing no wider than `maxWidthMm`. A meter feeds one panel,
 * and the panel feeds loads on the same level that carry no mark, so each prints
 * its type's name.
 */

const HARDWIRED = loadType("Equipment connection, hardwired", "electrical_device", 2);
const METER = distributionType("CT cabinet and meter", "400A 208Y/120V", 208, "3", 0, 400, "MLO");
const PANEL = distributionType("Panelboard", "400A 208Y/120V 84 circuit", 208, "3", 84, 400, "400A MCB");

/** One meter, one 400 A panel and `loads` hardwired 2-pole loads at 40 A, all on Level 1. */
function service(loads: number, feederType = "F400"): Building {
  const b = new Building();
  b.ok({ type: "place_part", partId: "ct", typeId: "t-ct", partType: METER, levelId: "lvl-1", position: { x: 0, y: 0 }, values: { panel_name: "CT-1" } });
  b.ok({ type: "place_part", partId: "p1", typeId: "t-p1", partType: PANEL, levelId: "lvl-1", position: { x: 2000, y: 0 }, values: { panel_name: "P1" } });
  b.ok({ type: "create_service_link", linkId: "f-p1", sourceId: "ct", members: [{ elementId: "p1" }], electrical: { ratingA: 400, feederType } });
  addLoads(b, "p1", loads);
  return b;
}

function addLoads(b: Building, panelId: string, count: number, levelId = "lvl-1"): void {
  for (let i = 0; i < count; i++) {
    const id = `${panelId}-eq${String(i + 1).padStart(2, "0")}`;
    const known = Object.values(b.head.elements).some((el) => el.id === "t-hw");
    b.ok({ type: "place_part", partId: id, typeId: "t-hw", ...(known ? {} : { partType: HARDWIRED }), levelId, position: { x: 4000 + i * 1000, y: 3000 }, values: { voltage: 208, load_va: 6000 } });
    const slot = Math.floor(i / 2) * 4 + (i % 2) + 1;
    b.ok({ type: "create_service_link", linkId: `c-${id}`, sourceId: panelId, positions: [slot, slot + 2], members: [{ elementId: id }], electrical: { ratingA: 40 } });
  }
}

function riser(b: Building, hints: DiagramHints = {}): DiagramEvaluation {
  const viewId = `v-riser-${Object.keys(b.head.elements).length}`;
  withUpgradePolicy(() => true, () => b.ok({ type: "create_view", viewId, name: `Riser ${viewId}`, viewType: "detail", props: { diagram: { kind: "electrical_riser", hints: { showLoads: true, ...hints } } } }));
  const ev = evaluateDiagram(b.head.elements, b.el(viewId) as ViewElement, "imperial");
  if (!ev) throw new Error("the riser did not draw");
  return ev;
}

interface Box {
  readonly text: string;
  readonly min: Vec2;
  readonly max: Vec2;
}

/** Every block of text as the sheet prints it: wrapped in the sheet's font, one box per printed line. */
function printed(ev: DiagramEvaluation): Box[] {
  return ev.items.flatMap((it) => {
    const at = it.points[0];
    if (it.shape !== "text" || !it.note || !at) return [];
    const size = it.textSize ?? ONE_LINE_TEXT_MM;
    return layoutNote(it.note.paragraphs, { width: it.note.box.width, height: null, size }).lines.map((line) => ({
      text: line.pieces.map((p) => p.text).join(""),
      min: { x: at.x + line.left, y: at.y - line.baseline },
      max: { x: at.x + line.right, y: at.y - line.baseline + size },
    }));
  });
}

const segments = (ev: DiagramEvaluation): Array<readonly [Vec2, Vec2]> =>
  ev.items.flatMap((it) => (it.shape === "line" || it.shape === "polyline" ? it.points.slice(1).map((p, i) => [it.points[i] as Vec2, p] as const) : []));

/** Printed text any drawn line runs through (all of a riser's lines are level or plumb). */
function struck(ev: DiagramEvaluation): string[] {
  const lines = segments(ev);
  return printed(ev)
    .filter((t) => lines.some(([a, b]) => Math.min(a.x, b.x) < t.max.x && Math.max(a.x, b.x) > t.min.x && Math.min(a.y, b.y) < t.max.y && Math.max(a.y, b.y) > t.min.y))
    .map((t) => t.text);
}

/** Pairs of printed lines of text on top of each other. */
function collisions(ev: DiagramEvaluation): string[] {
  const all = printed(ev);
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y).map((b) => `${a.text} / ${b.text}`));
}

const width = (ev: DiagramEvaluation) => ev.extent.max.x - ev.extent.min.x;

describe("the electrical riser's page", () => {
  it("prints the names and breakers of four loads on one level clear of every line", () => {
    const ev = riser(service(4), { maxWidthMm: 330, minLoadRatingA: 40 });
    expect(printed(ev).filter((t) => t.text === "40A/2P")).toHaveLength(4);
    expect(struck(ev)).toEqual([]);
    expect(collisions(ev)).toEqual([]);
    expect(width(ev)).toBeLessThanOrEqual(330);
  });

  it("keeps all requested ratings, calculated link loads and a long type mark at the narrowest fit", () => {
    const mark = "UPPER-LEVEL-NORMAL-DISTRIBUTION-F400";
    const b = service(2, mark);
    const ev = riser(b, { maxWidthMm: 80, labels: { bus: ["{name}", "FIRST", "SECOND", "THIRD", "FOURTH"] }, showLinkLoads: true });
    const words = printed(ev).map((line) => line.text);
    expect(words).toContain("FOURTH");
    expect(words.join("")).toContain(mark);
    expect(words.join(" ")).toMatch(/12 kVA/);
    expect(width(ev)).toBeLessThanOrEqual(80);
    expect(struck(ev)).toEqual([]);
    expect(collisions(ev)).toEqual([]);
  });

  it("is no wider than maxWidthMm however many loads it draws", () => {
    const ev = riser(service(27), { maxWidthMm: 330 });
    expect(ev.equipment).toHaveLength(29);
    expect(width(ev)).toBeLessThanOrEqual(330);
    expect(struck(ev)).toEqual([]);
    expect(collisions(ev)).toEqual([]);
  });

  it("keeps a wrapped riser of two levels clear, and says where each wrapped line comes from", () => {
    const b = service(9);
    b.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 4000 });
    b.ok({ type: "create_level", levelId: "lvl-0", name: "Basement", elevationMm: -4000 });
    for (const [id, levelId] of [["p2", "lvl-2"], ["p0", "lvl-0"]] as const) {
      b.ok({ type: "place_part", partId: id, typeId: "t-p1", levelId, position: { x: 2000, y: 0 }, values: { panel_name: id.toUpperCase() } });
      b.ok({ type: "create_service_link", linkId: `f-${id}`, sourceId: "p1", positions: id === "p2" ? [61, 63, 65] : [62, 64, 66], members: [{ elementId: id }], electrical: { ratingA: 100, feederType: "F100" } });
      addLoads(b, id, 6, levelId);
    }
    for (const maxWidthMm of [80, 200, 330, 500]) {
      const ev = riser(b, { maxWidthMm });
      expect(width(ev)).toBeLessThanOrEqual(maxWidthMm);
      expect(ev.equipment).toHaveLength(4 + 9 + 12);
      expect(struck(ev)).toEqual([]);
      expect(collisions(ev)).toEqual([]);
      expect(printed(ev).map((t) => t.text)).toEqual(expect.arrayContaining(["A", "FROM P1"]));
    }
    // With no width given it stays on one row.
    const wide = riser(b);
    expect(printed(wide).some((t) => t.text.startsWith("FROM "))).toBe(false);
    expect(struck(wide)).toEqual([]);
    expect(collisions(wide)).toEqual([]);
  });

  it("tightens its columns when asked, and only when needed to fit", () => {
    const b = service(4);
    const natural = width(riser(b));
    expect(width(riser(b, { compact: true }))).toBeLessThan(natural);
    expect(width(riser(b, { maxWidthMm: 2000 }))).toBe(natural);
  });

  it("prints a section's label clear of the lines and breakers under its boxes", () => {
    const ev = riser(service(2), { sections: [{ id: "s", label: "Tenant service", elementIds: ["p1", "p1-eq01"] }] });
    expect(printed(ev).map((t) => t.text)).toContain("TENANT SERVICE");
    expect(struck(ev)).toEqual([]);
    expect(collisions(ev)).toEqual([]);
  });

  it("prints a warning inside the box it warns about", () => {
    const b = service(2);
    b.ok({ type: "place_part", partId: "p3", typeId: "t-p1", levelId: "lvl-1", position: { x: 2000, y: 0 }, values: { panel_name: "P3" } });
    b.ok({ type: "create_service_link", linkId: "f-p3", sourceId: "p1", positions: [61, 63, 65], members: [{ elementId: "p3" }], electrical: { ratingA: 100 } });
    const ev = riser(b);
    expect(ev.warnings.map((w) => w.kind)).toContain("bus_above_feeding_breaker");
    expect(struck(ev)).toEqual([]);
    expect(collisions(ev)).toEqual([]);
  });
});
