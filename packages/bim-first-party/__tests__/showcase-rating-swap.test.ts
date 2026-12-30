/**
 * @jest-environment node
 *
 * A-1140 (#2324): a door type swap read live against every rating. The block
 * is built from the door, its type, the proposed type and the host wall each
 * time the sheet draws: an edit to the proposed type reprints it, and undo prints
 * it exactly as before.
 */
import { applyChangeset, buildSheetSceneFor, canonicalJson, commandSchema, planCommit, renderFieldBlock, withUpgradePolicy, sceneToSvg, sheetDependsOn, sheetProof, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { elementRatings } from "@permitzip/bim-kernel/rated-routes";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel, showcaseInUnits, SHOWCASE_CEILING_LEVEL } from "../src/seed";
import { LintEngine, readLintConfig } from "@permitzip/bim-lint";
import { doorHandoverReview, OPENING_RATING_RULE } from "@permitzip/bim-pack-architecture";
import {
  DOOR_HANDOVER_BLOCK, RATING_CHECK_DOOR, RATING_SWAP_BLOCK, RATING_SWAP_DOOR, RATING_SWAP_PROPOSED_TYPE, RATING_SWAP_SHEET, RATING_SWAP_WALL, ratingCheckLines,
} from "../src/seed/showcase-rating-swap";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-rating-swap");
}, 300_000);

function blockText(m: ModelState, id: string = RATING_SWAP_BLOCK): string {
  const item = m.elements[id];
  if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the A-1140 block.");
  return renderFieldBlock(m, item.block).text;
}
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, RATING_SWAP_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const lines = (text: string) => text.split("\n");

class Session {
  readonly log: Changeset[] = [];
  private seq = 0;
  constructor(public head: ModelState) {}
  ok(command: { readonly type: string } & Readonly<Record<string, unknown>>): Changeset {
    const parsed = commandSchema.parse(command);
    this.seq += 1;
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `a1140-${this.seq}`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command: parsed }, () => "2026-12-27T00:00:00.000Z", this.log));
    if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }
}

describe("A-1140 door type swap against every rating", () => {
  it("keeps the door elevation clear when the G-708 demo merges a second ceiling datum", () => {
    const s = new Session(model);
    s.ok({ type: "create_level", levelId: SHOWCASE_CEILING_LEVEL, name: "G-708 Ceiling grid (merged branch demo)", elevationMm: 2743 });
    const sheet = print(s.head);
    expect(sheet).toContain("L1 CEILING");
    expect(sheet).not.toContain("G-708 CEILING GRID");
  });

  it("is one sheet, and its block prints the STC the fire-only swap loses", () => {
    expect(model.elements[RATING_SWAP_SHEET]).toMatchObject({ kind: "sheet", number: "A-1140" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "A-1140")).toHaveLength(1);
    const text = lines(blockText(model));
    expect(text).toContain("Fire resistance | 45-minute | 45-minute | kept");
    expect(text).toContain("Sound transmission class | STC 45 | not rated | LOST");
    expect(text).toContain('1 | Sound transmission class: STC 45 now, none with "HM Door 3070, 45 min".');
    // Only this sample host uses the declared STC 45 assembly.
    expect(model.elements[RATING_SWAP_WALL]).toMatchObject({ typeId: "type-rating-swap-partition" });
    expect(model.elements["type-wall-interior"]).not.toMatchObject({ values: { "architecture.acoustic_rating": "STC 45" } });
    expect(text).toContain("Sound transmission class | STC 45");
    const svg = print(model);
    for (const words of ["DOOR RS1", "LOST", "STC 45"]) expect(svg).toContain(words);
    // The plan of door RS1 in its wall prints with the block.
    expect(buildSheetSceneFor(model, RATING_SWAP_SHEET, { projectName: "Showcase" }).primitives.length).toBeGreaterThan(200);
  });

  it("prints what elementRatings reads for the same door and type", () => {
    const door = model.elements[RATING_SWAP_DOOR]!;
    const type = model.elements[RATING_SWAP_PROPOSED_TYPE]!;
    const read = elementRatings(model.elements, door, { type, name: "HM Door 3070, 45 min" });
    const text = lines(blockText(model));
    for (const r of read.ratings) expect(text).toContain(`${r.label} | ${r.text ?? "not rated"} | ${r.afterText ?? "not rated"} | ${r.lost ? "LOST" : r.lowered ? "LOWER" : "kept"}`);
    expect(read.losses).toHaveLength(1);
  });

  it("reprints when the proposed type gains a sound class, prints exactly as before after undo", () => {
    const s = new Session(model);
    const before = print(model);
    const beforeText = blockText(model);
    const reaches = sheetDependsOn(model, RATING_SWAP_SHEET);
    expect(reaches(RATING_SWAP_PROPOSED_TYPE, model.elements[RATING_SWAP_PROPOSED_TYPE]!)).toBe(true);
    expect(reaches(RATING_SWAP_WALL, model.elements[RATING_SWAP_WALL]!)).toBe(true);
    const cs = s.ok({ type: "set_element_values", elementIds: [RATING_SWAP_PROPOSED_TYPE], values: { "architecture.acoustic_rating": "STC 45" } });
    const after = lines(blockText(s.head));
    expect(after).toContain("Sound transmission class | STC 45 | STC 45 | kept");
    expect(after).toContain("- | (none) the swap keeps every rating");
    expect(print(s.head)).not.toBe(before);
    s.ok({ type: "undo", revision: cs.revision });
    expect(blockText(s.head)).toBe(beforeText);
    expect(print(s.head)).toBe(before);
  });

  it("reprints when the door's own type loses its STC (the swap then loses nothing)", () => {
    const s = new Session(model);
    const door = model.elements[RATING_SWAP_DOOR]!;
    const typeId = Reflect.get(door, "typeId") as string;
    s.ok({ type: "set_element_values", elementIds: [typeId], values: { "architecture.acoustic_rating": "NR" } });
    const text = lines(blockText(s.head));
    expect(text).toContain("Sound transmission class | not rated | not rated | kept");
    expect(text).toContain("- | (none) the swap keeps every rating");
  });
});

describe("A-1140 model check: a door rated below its wall", () => {
  const lint = (m: ModelState) => {
    const engine = new LintEngine();
    engine.build(m);
    return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [OPENING_RATING_RULE] });
  };

  it("flags door RS2 (fire-only type, no sound class) in the STC 45 wall and leaves RS1 alone, as the note prints", () => {
    const findings = lint(model);
    expect(findings.map((f) => f.elementIds)).toEqual([[RATING_CHECK_DOOR, RATING_SWAP_WALL]]);
    expect(findings[0]!.message).toContain("Sound transmission class: not rated, wall STC 45");
    const svg = print(model);
    expect(svg).toContain("MODEL CHECK: DOOR OR WINDOW RATED BELOW ITS WALL");
    const printed = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const line of ratingCheckLines(model.elements)) expect(printed).toContain(line.toUpperCase());
    expect(ratingCheckLines(model.elements)).toEqual([
      "RS1: not flagged. It matches the wall in every kind the check compares.",
      "RS2: flagged. Sound transmission class: not rated, wall STC 45.",
    ]);
  });

  it("clears RS2 once its type gains the wall's sound class", () => {
    const s = new Session(model);
    s.ok({ type: "set_element_values", elementIds: [RATING_SWAP_PROPOSED_TYPE], values: { "architecture.acoustic_rating": "STC 45" } });
    expect(lint(s.head)).toEqual([]);
  });
});

describe("A-1140 door handover review (#2324 later step 2)", () => {
  it.each(["imperial", "metric"] as const)("keeps the elevation title and both live blocks inside the drawing area in %s units", (units) => {
    const paper = showcaseInUnits(model, units);
    const printed = print(paper);
    expect(printed).toContain("DOOR RS1, ELEVATION");
    expect(printed).toContain("DOOR RS1: PROPOSED TYPE SWAP (LIVE)");
    expect(printed).toContain("DOOR RS2: HANDOVER REVIEW (LIVE)");
    expect(sheetProof(paper, RATING_SWAP_SHEET, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
  });

  it("prints RS2's schedule cell, its wall's ratings and the recorded IBC 2021 side by side, as building.doorHandover reads them", () => {
    const text = lines(blockText(model, DOOR_HANDOVER_BLOCK));
    expect(text).toContain("Door schedule RATING | 45-minute");
    expect(text).toContain("Building code of record | IBC 2021");
    expect(text).toContain("Sound transmission class | not rated | STC 45 | STC 45");
    const read = doorHandoverReview(model, RATING_CHECK_DOOR);
    if ("refused" in read) throw new Error(read.refused);
    expect(read.notes).toEqual([
      'Door RS2 is 45-minute, but its wall "Interior Partition — STC 45 Acoustic Gypsum" has no fire resistance.',
      "Sound transmission class: door RS2 not rated, wall STC 45.",
    ]);
    read.notes.forEach((n, i) => expect(text).toContain(`${i + 1} | ${n}`));
    expect(print(model)).toContain("DOOR RS2: HANDOVER REVIEW (LIVE)");
  });

  it("reprints when the wall type gains a 1-hour rating, and when RS2's type gains the wall's STC", () => {
    const s = new Session(model);
    s.ok({ type: "set_element_values", elementIds: ["type-rating-swap-partition"], values: { "arch.fire_resistance": 1 } });
    expect(lines(blockText(s.head, DOOR_HANDOVER_BLOCK))).toContain('1 | Door RS2 is 45-minute in a 1-hour wall "Interior Partition — STC 45 Acoustic Gypsum": check the door rating IBC 2021 gives for that wall.');
    s.ok({ type: "set_element_values", elementIds: [RATING_SWAP_PROPOSED_TYPE], values: { "architecture.acoustic_rating": "STC 45" } });
    const text = lines(blockText(s.head, DOOR_HANDOVER_BLOCK));
    expect(text).not.toContain("2 | Sound transmission class: door RS2 not rated, wall STC 45.");
    expect(text.join("\n")).toMatch(/Things to look at \| 1 \|/);
  });
});

it("keeps the isolated A-1140 door and wall out of A-103 and campus quantities", () => {
  for (const id of ["view-sched-walls", "view-sched-doors", "view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[id];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("Missing schedule " + id);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
    const members = rows.rowElementIds?.flat() ?? rows.elementIds;
    expect(members.length).toBeGreaterThan(0);
    expect(members).not.toContain(RATING_SWAP_WALL);
    expect(members).not.toContain(RATING_SWAP_DOOR);
    expect(members).not.toContain(RATING_CHECK_DOOR);
  }
});
