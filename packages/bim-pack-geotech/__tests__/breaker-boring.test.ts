/** @jest-environment node */
/** Attacks by a separate reader of this add-on. Each `it` outside "held" gave a confident wrong answer once, and is named by what went wrong. */
import { buildViewScene, planCommit } from "@permitzip/bim-kernel";
import { withPackSet } from "@permitzip/bim-pack";
import { GEOTECH_COMMAND, type BoringLog } from "../src";
import { LOG, M, placeBoring, SET, Site } from "./fixtures/site";

const CROP = { min: { x: 0, y: 85 * M }, max: { x: 30 * M, y: 106 * M } };
const ALONG = { start: { x: -10 * M, y: -2.5 * M }, end: { x: 20 * M, y: -2.5 * M }, depthMm: 8 * M, direction: 1 };

/** Looks north from 2.5 m south of the origin. No crop: the one the kernel fits, as "New section" gives. */
const view = (crop?: typeof CROP, section: object = ALONG) =>
  ({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", ...(crop ? { crop } : {}), props: { scale: 100, section } });

function draw(site: Site) {
  const { scene, frame } = withPackSet(SET, () => buildViewScene(site.model, "sec"));
  const labels = scene.primitives.flatMap((p) => (p.kind === "text" ? [{ text: p.text, x: p.at.x, y: p.at.y }] : []));
  const lines = scene.primitives.flatMap((p) => (p.kind === "line" ? [p] : []));
  return { labels, lines, frame, texts: labels.map((l) => l.text), all: labels.map((l) => l.text).join(" ") };
}

const inDatum = (datum: string): Partial<BoringLog> => ({ collar: { elevation: 100, unit: "m", datum } });

describe("on the crop a new section gets by itself", () => {
  it("drops a reading that found no water", () => {
    const site = new Site();
    site.boring({ water: [{ depth: null, date: "2026-03-02", method: "Open hole" }] });
    site.ok(view());
    expect(draw(site).texts).toContain("NO WATER SEEN 2026-03-02, Open hole");
  });

  it("drops the note that cover is not known", () => {
    const site = new Site();
    site.boring();
    site.ok(view());
    expect(draw(site).all).toMatch(/COVER NOT KNOWN/);
  });

  it("says a boring isn't drawn but cuts off why", () => {
    const site = new Site().datum("NAVD88", 95);
    site.boring(inDatum("NGVD29"));
    site.ok(view());
    const { texts, all } = draw(site);
    expect(texts).toContain("B-1 NOT DRAWN");
    expect(all).toMatch(/NGVD29.*no conversion/);
  });

  it("leaves out a blocked boring without a word when another hole sets the height", () => {
    const site = new Site();
    site.boring();
    site.boring({ name: "B-2", ...inDatum("NGVD29") }, { x: 8 * M, y: 0 }, "b2");
    site.ok(view());
    expect(draw(site).texts).toEqual(expect.arrayContaining(["B-1", "B-2 NOT DRAWN"]));
  });

  it("prints contacts with no boring name when the collar is near the top of the band", () => {
    const site = new Site();
    site.boring({ collar: { elevation: 9, unit: "m", datum: "project" } });
    site.ok(view());
    const { texts } = draw(site);
    expect(texts).toContain("B-1 CONTACT 6.00 m");
    expect(texts).toContain("B-1");
  });
});

describe("labels on the wrong thing", () => {
  it("prints a thin layer's description beside a different layer, with no leader", () => {
    const site = new Site();
    const thin = ["Topsoil", "Fill", "Silt", "Soft peat"].map((description, i) => ({ top: i * 0.3, bottom: (i + 1) * 0.3, description }));
    site.boring({ layers: [...thin, { top: 1.2, bottom: 10, description: "Dense sand" }], samples: [] });
    site.ok(view(CROP));
    const { labels, lines, frame } = draw(site);
    const peat = labels.find((l) => l.text === "Soft peat")!;
    const paperY = (z: number) => frame.center.y - (z * M - 95.5 * M) / 100;
    const inOwnLayer = peat.y > paperY(99.1) && peat.y - 1.8 < paperY(98.8);
    // A leader ends 0.9 mm above its own label's base. The next label's ends 1.8 mm off or more.
    const led = lines.some((l) => [l.a, l.b].some((q) => Math.abs(q.x - peat.x) < 1 && Math.abs(q.y - peat.y) < 1.35));
    expect(inOwnLayer || led).toBe(true);
  });

  it("prints two holes that stand one behind the other on top of each other", () => {
    const site = new Site();
    site.boring();
    site.boring({ name: "B-2", collar: { elevation: 100.1, unit: "m", datum: "project" } }, { x: 0, y: 3 * M }, "b2");
    site.ok(view(CROP));
    const { labels } = draw(site);
    // The nearer hole is drawn, and it says the other one is there.
    expect(labels.filter((l) => /CONTACT/.test(l.text)).map((l) => l.text)).toEqual(["B-1 CONTACT 97.00 m"]);
    expect(labels.map((l) => l.text)).toContain("B-2 STANDS BEHIND IT, NOT DRAWN. OFFSET 5.50 m FROM SECTION LINE");
  });

  it("prints the contacts of a hole just off the end of the cut, with no log and no name", () => {
    const site = new Site();
    site.boring({}, { x: -10.5 * M, y: 0 });
    site.ok(view(CROP));
    const { texts } = draw(site);
    expect(texts.some((t) => /CONTACT/.test(t))).toBe(texts.includes("B-1"));
  });
});

it("prints a square offset as the distance to the line for a hole past the end of the cut", () => {
  const site = new Site();
  site.boring({}, { x: 23 * M, y: 0 });
  site.ok(view({ min: { x: 0, y: 85 * M }, max: { x: 40 * M, y: 106 * M } }));
  expect(draw(site).texts).not.toContain("2.50 m FROM SECTION LINE");
});

it("takes two datums whose names differ only in where the dash falls for one, and places the boring", () => {
  const site = new Site().datum("Benchmark 1-12", 95);
  site.boring(inDatum("Benchmark 11-2"));
  expect(site.read().overlay.status).toBe("blocked");
});

it("accepts a second boring whose name looks exactly like the first", () => {
  const site = new Site();
  site.boring();
  expect(site.try(placeBoring({ name: "B-1\u200b" }, { x: 5 * M, y: 0 }, "b2")).ok).toBe(false);
});

describe("held", () => {
  it("no generic command moves, turns or copies a boring", () => {
    const site = new Site();
    site.boring();
    for (const command of [
      { type: "copy_elements", ids: ["b1"], newIds: ["b9"], delta: { x: 5000, y: 0 } },
      { type: "move_elements", ids: ["b1"], delta: { x: 1000, y: 0 } },
      { type: "move_elements", ids: ["b1"], delta: { x: 0, y: 0 }, dzMm: 1000 },
      { type: "rotate_elements", ids: ["b1"], angleDeg: 90, about: { x: 5000, y: 0 } },
    ]) site.refusal(command);
  });

  it("a revision written against an older model is refused, not merged", () => {
    const site = new Site();
    const baseRevision = site.boring() as typeof site.model.revision;
    site.ok({ type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, totalDepth: 20 } });
    const history = (site as unknown as { log: Parameters<typeof planCommit>[1] }).log;
    const late = withPackSet(SET, () => planCommit(site.model, history.slice(-1), {
      idempotencyKey: "late", baseRevision, command: { type: GEOTECH_COMMAND.reviseBoring, id: "b1", log: { ...LOG, totalDepth: 15 } },
      actor: { id: "agent:other", name: "Other", kind: "agent" },
    }, () => "2026-12-28T00:00:00.000Z", history));
    expect(late.ok).toBe(false);
  });

  it("moving the base point or turning true north leaves the contact where it was, and doesn't tie an untied site", () => {
    const site = new Site().datum("NAVD88", 0);
    site.boring();
    site.boring({ name: "B-2", ...inDatum("NAVD88") }, { x: 5 * M, y: 0 }, "b2");
    const first = site.read();
    site.ok({ type: "set_project_origin", mode: "move_point", position: { x: 1000, y: 2000, z: 1234.1 } });
    site.ok({ type: "set_project_origin", mode: "move_point", position: { x: 0, y: 0, z: 3000.7 } });
    site.ok({ type: "set_true_north", angleDeg: 30 });
    expect(site.read()).toEqual(first);
    expect(site.read("b2").overlay.status).toBe("blocked");
  });

  it("an oblique cut and a cut looking the other way put the hole and its distance where they are", () => {
    const at = { x: 3 * M, y: 7 * M };
    const site = new Site();
    site.boring({}, at);
    site.ok(view(CROP, { start: { x: 0, y: 0 }, end: { x: 21 * M, y: 28 * M }, depthMm: 9 * M, direction: 1 }));
    const oblique = draw(site);
    expect(oblique.texts).toContain("OFFSET 1.80 m FROM SECTION LINE");
    expect(oblique.labels.find((l) => l.text === "B-1")!.x - (oblique.frame.center.x - 150)).toBeCloseTo(74, 6);
    const back = new Site();
    back.boring();
    back.ok(view(CROP, { ...ALONG, start: { x: -10 * M, y: 2.5 * M }, end: { x: 20 * M, y: 2.5 * M }, direction: -1 }));
    const looking = draw(back);
    expect(looking.texts).toContain("OFFSET 2.50 m FROM SECTION LINE");
    expect(looking.labels.find((l) => l.text === "B-1")!.x - (looking.frame.center.x - 150)).toBeCloseTo(200, 6);
  });
});
