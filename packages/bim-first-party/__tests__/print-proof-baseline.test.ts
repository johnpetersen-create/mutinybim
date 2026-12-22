/**
 * @jest-environment node
 *
 * Print Proof baseline: every Showcase sheet checked against the model that
 * printed it (`sheetProof`), on the Showcase as shipped and on a copy switched
 * to metric. Title-block fields set but not printed come from the existing
 * `title-field-not-printing` lint rule and count as value mismatches.
 *
 * The headline numbers are collisions (labels that can't be read, not the
 * tight pairs that only touch) and generated unit leaks (lengths the kernel
 * formatted, not words a person typed or trade sizes like 4" PVC). Dense views,
 * where the view's scale can't hold its labels, are counted apart too.
 *
 * A ratchet of ceilings, not exact counts: a change may lower any number
 * without touching this file, and should lower the ceiling when it does. A
 * number over its ceiling is a sheet that prints a new lie; fix the sheet,
 * not the number. Writes nothing to disk.
 */
import { ALL_RULES, type RuleContext } from "@permitzip/bim-lint";
import { commandSchema, executeCommand, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";

const PROJECT = "MutinyBIM Showcase";

interface Headline {
  readonly collisions: number;
  readonly collisionsOutsideDenseViews: number;
  readonly crowdedLabels: number;
  readonly crowdedLabelsOutsideDenseViews: number;
  readonly labelsOffHost: number;
  readonly valueMismatches: number;
  readonly generatedUnitLeaks: number;
}

// Both unit systems share these limits. The full schedule frames stay clear
// of one another and inside the drawing area, and all title values fit.
const LAYOUT_LIMITS = {
  titleBlockOverflows: 0,
  viewportOverhangs: 0,
  viewportOverlaps: 0,
};

type PrintCounts = Headline & typeof LAYOUT_LIMITS;

function headline(model: ModelState): PrintCounts {
  const h = { collisions: 0, collisionsOutsideDenseViews: 0, crowdedLabels: 0, crowdedLabelsOutsideDenseViews: 0, labelsOffHost: 0, valueMismatches: 0, generatedUnitLeaks: 0, titleBlockOverflows: 0, viewportOverhangs: 0, viewportOverlaps: 0 };
  const titleRule = ALL_RULES.find((r) => r.id === "title-field-not-printing");
  if (!titleRule) throw new Error("title-field-not-printing rule is gone");
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "sheet" || el.deleted) continue;
    const r = sheetProof(model, el.id, { projectName: PROJECT });
    for (const f of r.findings) {
      if (f.kind === "collision") {
        h.collisions += 1;
        if (!f.dense) h.collisionsOutsideDenseViews += 1;
      }
      if (f.kind === "unit_leak" && f.source === "generated") h.generatedUnitLeaks += 1;
    }
    h.crowdedLabels += r.crowdedLabels;
    h.crowdedLabelsOutsideDenseViews += r.views.filter((v) => !v.dense).reduce((n, v) => n + v.crowded, 0);
    h.labelsOffHost += r.counts.label_off_host;
    h.valueMismatches += r.counts.value_mismatch;
    h.titleBlockOverflows += r.counts.title_block_overflow;
    h.viewportOverhangs += r.counts.viewport_overhang;
    h.viewportOverlaps += r.counts.viewport_overlap;
    // The lint rule already proves title-block fields print; reuse it rather than check twice.
    const ctx = { model, projectName: PROJECT, emit: () => (h.valueMismatches += 1) } as unknown as RuleContext;
    titleRule.run(ctx, el);
  }
  return h;
}

/**
 * Ceilings, recorded 2026-12-09 on upstream/main ebf5f29f; collisions and crowded labels
 * lowered 2026-12-10 on upstream/main 61698cf5. Only ever lower these.
 * valueMismatches is 1 on purpose: sheet G-024 shows a title block with a
 * field it has no room to print (#716).
 * generatedUnitLeaks was 946 in drawn text plus 71 sizes and lengths the live
 * diagrams lay out in text boxes (air schematic, one-line, plumbing risers
 * and isometric). Feet and inches a person typed into a note are not in it.
 * Lowered 2026-12-11 from 1017 to 566: sheet and view dimensions, ceiling
 * height tags and duct/pipe schedule cells now print a metric model in mm.
 * Lowered 2026-12-12 from 566 to 555: drafted dimensions and tag styles that
 * name no units, and the sheet scale bar, follow the model too.
 * Lowered 2026-12-17 from 555 to the measured 477, as viewport titles and the
 * title block print a metric model's scale as a ratio (1:48), not 1/4" = 1'-0".
 * Lowered 2026-12-17 to the measured numbers (#1301-#1306): P-112 adds a cleanout plan that prints clean, and the
 * P-101 fixture schedule lists the building's fixtures (each in a room), not the sheet details' (P-001, P-112).
 * Metric pipe sizes use the shared DN formatter (#1362); live diagrams print the model's units (#1368).
 * Lowered from 356 to the measured 141: a unit a schedule column or dimension style pins from the other
 * system reads as its pair (civil, mechanical and structural templates pin feet), text fields read the
 * model's units, contours, site forms and profiles follow the model, and DMS bearings aren't feet.
 * Lowered from 141 to the measured 85: block tables read the model's settings, so the mechanical loads,
 * ventilation, envelope and load-assumption tables on M-301 and M-303 print m², kW, L/s and °C.
 * Lowered 2026-12-22 from 85 to the measured 78: footing and pad footing calc sheets word their checks
 * in SI on a metric model (S-101's spread footing, S-528's pad footing, base plate and anchors).
 */
const IMPERIAL: Headline = { collisions: 1324, collisionsOutsideDenseViews: 120, crowdedLabels: 950, crowdedLabelsOutsideDenseViews: 220, labelsOffHost: 0, valueMismatches: 1, generatedUnitLeaks: 0 };
const METRIC: Headline = { collisions: 1399, collisionsOutsideDenseViews: 125, crowdedLabels: 973, crowdedLabelsOutsideDenseViews: 225, labelsOffHost: 0, valueMismatches: 1, generatedUnitLeaks: 78 };

/** Every number over its ceiling, as "name: got > ceiling". Empty when the sheets print no new lie. */
function over(got: PrintCounts, baseline: Headline): string[] {
  const ceiling = { ...baseline, ...LAYOUT_LIMITS };
  return (Object.keys(ceiling) as (keyof PrintCounts)[]).filter((k) => got[k] > ceiling[k]).map((k) => `${k}: ${got[k]} > ${ceiling[k]}`);
}

describe("Print Proof on the Showcase", () => {
  const model = createShowcaseDemoModel("print-proof");

  it("imperial Showcase: printed sheets agree with the model at the recorded baseline", () => {
    expect(over(headline(model), IMPERIAL)).toEqual([]);
  });

  it("metric Showcase: the same sheets, with the lengths a metric model still prints in feet and inches", () => {
    const r = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!r.ok) throw new Error(r.error.message);
    expect(over(headline(r.model), METRIC)).toEqual([]);
  });
});
