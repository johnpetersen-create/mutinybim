/**
 * @jest-environment node
 *
 * A viewport that runs past its sheet's drawing area is reported on what an
 * edit leaves behind, not on each step along the way (#6): a script places
 * views at rough positions, then packs the sheet in the same batch, and the
 * saved sheet fits. The warning is decided once, on the batch's final state.
 */
import { executeCommand, sheetViewportOverhangs, type Command, type ExecuteOk } from "../src";
import { referenceBuilding, type Building } from "./fixtures/electrical-building";

const IN = 25.4;
const FT = 12 * IN;

function sheetWithViews(): Building {
  const b = referenceBuilding();
  b.ok({ type: "create_sheet", sheetId: "s-m101", number: "M-101", name: "Plans" });
  // 20 x 10 ft at 1/4" = 1'-0" (scale 48): a 5 x 2.5 in frame.
  for (const n of [1, 2, 3]) {
    b.ok({ type: "create_view", viewId: `v-${n}`, name: `Detail ${n}`, viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 20 * FT, y: 10 * FT } }, props: { scale: 48 } });
  }
  return b;
}

function ok(b: Building, command: Command): ExecuteOk {
  const r = executeCommand(b.head, command);
  if (!r.ok) throw new Error(r.error.message);
  return r;
}

const overhangs = (summary: readonly string[] | undefined) => (summary ?? []).filter((line) => line.includes("runs past the sheet's drawing area"));

/** Rough positions: every centre is off the right edge, under the title block and past the border. */
const roughPlaces: Command[] = [1, 2, 3].map((n) => ({ type: "place_viewport", viewportId: `vp-${n}`, sheetId: "s-m101", viewId: `v-${n}`, center: { x: 35 * IN, y: 2 * IN * n } }));
/** Then each moved inside the drawing area (top-left, one under another). */
const tidyMoves: Command[] = [1, 2, 3].map((n) => ({ type: "move_viewport", viewportId: `vp-${n}`, center: { x: 6 * IN, y: (2 + 4 * n) * IN } }));

describe("viewport overhang warnings follow the batch's final state", () => {
  it("say nothing when a later step of the same batch_edits moves the frames inside", () => {
    const b = sheetWithViews();
    const r = ok(b, { type: "batch_edits", commands: [...roughPlaces, ...tidyMoves] as never });
    expect(overhangs(r.summary)).toEqual([]);
    expect(sheetViewportOverhangs(r.model, "s-m101")).toEqual([]);
  });

  it("say nothing for the same place-then-move in a batch_documents (control: already decided on the final state)", () => {
    const b = sheetWithViews();
    const r = ok(b, { type: "batch_documents", commands: [...roughPlaces, ...tidyMoves] as never });
    expect(overhangs(r.summary)).toEqual([]);
  });

  it("still warn, once per viewport, when the saved frame really overhangs", () => {
    const b = sheetWithViews();
    // Placed inside, then moved past the title block: the final state overhangs.
    const insideThenOut: Command[] = [
      { type: "place_viewport", viewportId: "vp-1", sheetId: "s-m101", viewId: "v-1", center: { x: 6 * IN, y: 6 * IN } },
      { type: "move_viewport", viewportId: "vp-1", center: { x: 35 * IN, y: 6 * IN } },
      { type: "move_viewport", viewportId: "vp-1", center: { x: 34 * IN, y: 6 * IN } },
    ];
    const r = ok(b, { type: "batch_edits", commands: insideThenOut as never });
    const found = sheetViewportOverhangs(r.model, "s-m101").map((o) => o.message);
    expect(found).toHaveLength(1);
    expect(overhangs(r.summary)).toEqual(found);
  });

  it("report a viewport a nested batch_documents leaves overhanging once, not per level of nesting", () => {
    const b = sheetWithViews();
    const r = ok(b, { type: "batch_edits", commands: [{ type: "batch_documents", commands: [roughPlaces[0]!] }] as never });
    expect(overhangs(r.summary)).toHaveLength(1);
  });

  it("a single place_viewport still warns on its own (unchanged)", () => {
    const b = sheetWithViews();
    const r = ok(b, roughPlaces[0]!);
    expect(overhangs(r.summary)).toHaveLength(1);
  });
});
