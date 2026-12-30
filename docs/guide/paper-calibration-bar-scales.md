# Checking a paper calibration bar at two scales

A drawing scale is a mathematical ratio between model-space length and paper
length on a sheet:

$$\text{Paper length} = \frac{\text{Model length}}{\text{Scale denominator}}$$

This short worked example uses a synthetic **`100 mm`** model-space calibration
bar to show expected paper lengths at **`1:1`** and **`1:2`**, contrast a
scaled viewport against an unscaled diagram (`SCALE: NONE`), and explain how to
verify the bar in the **actual exported PDF** without trusting display zoom or
printer fit-to-page.

## Worked visual comparison

![Synthetic 100 mm calibration bar shown at 1:1 (100 mm / 283.46 pt) and 1:2 (50 mm / 141.73 pt) beside an unscaled diagram marked SCALE: NONE](images/paper-calibration-bar-scales.svg)

## Expected paper lengths

A single **`100.00 mm`** horizontal bar drawn in model space
(`(1000, 1000) → (1100, 1000)` mm) produces the following sheet and PDF
dimensions (`1 PDF point = 1/72 in = 25.4/72 mm ≈ 0.352778 mm`):

| Placed view | Viewport type | Reported scale (`sheetScaleText`) | Model length | Expected paper length | Expected PDF vector length |
| --- | --- | --- | --- | --- | --- |
| Calibration bar at `1:1` | Metric plan / section (`scale: 1`) | **`1:1`** | `100.00 mm` | **`100.00 mm`** | **`283.46 pt`** (`100 × 72 / 25.4`) |
| Calibration bar at `1:2` | Scaled plan / section / detail (`scale: 2`) | **`1:2`** | `100.00 mm` | **`50.00 mm`** | **`141.73 pt`** (`50 × 72 / 25.4`) |
| One-line schematic / riser | Unscaled diagram (`diagram.kind: "one_line"`) | **`NONE`** | Not to scale | Not a scaled measurement | Do not assign a fictitious scale |

The example uses metric floor plans. A detail viewport with a scale denominator
of 1 is omitted from the title block's scale calculation, so a sheet with only
that detail reports `NONE`.

When both scaled viewports (`1:1` and `1:2`) are placed on the same sheet, the
title block reports **`AS NOTED`** while each viewport's own title prints its
scale (`1:1` vs. `1:2`).

The regression test in
[`packages/bim-kernel/__tests__/viewport-sheet-fit.test.ts`](../../packages/bim-kernel/__tests__/viewport-sheet-fit.test.ts)
verifies these exact **rendered sheet-scene measurements** (`buildSheetSceneFor`)
directly on the emitted line primitives (`100.00 mm` at `1:1`, `50.00 mm` at
`1:2`) rather than merely assuming the scale label matches the geometry, and
verifies that a diagram-only sheet returns `sheetScaleText === "NONE"`.

## Scaled viewport vs. diagram (`SCALE: NONE`)

- **True scaled viewport** (floor plan, reflected ceiling plan, section,
  elevation, or scaled detail): model geometry is divided by the viewport's
  scale denominator before hitting the sheet, so a `100 mm` model bar lands at
  `100 mm` (`1:1`) or `50 mm` (`1:2`).
- **Diagram or schedule (`SCALE: NONE`)**: live one-line diagrams, risers, and
  schedules are laid out schematically to stay readable on paper. MutinyBIM
  leaves their sheet scale as **`NONE`** (`sheetScaleText` in
  `packages/bim-kernel/src/drawing/title-block.ts`). **Never assign a fictitious
  scale** (such as `1:1` or `1/4" = 1'-0"`) to a diagram, and never scale
  dimensions off a schematic view.

## Checking the bar in the actual exported PDF

Do **not** check paper scale by holding a ruler up to a monitor or printing
with a browser's default **Fit to page** / **Shrink oversized pages** setting:

1. **Check the PDF's own user-space coordinates (exact, device-independent):**
   - Inspect the exported PDF page `MediaBox` (in points, `72 pt = 1 in = 25.4 mm`)
     and measure the bar's vector segment length using a PDF viewer's native
     **Measure / Distance tool at 1:1 PDF scale** (or inspect the PDF path
     coordinates directly).
   - Confirm **`283.46 pt` (`100.00 mm`)** for the `1:1` bar and **`141.73 pt`
     (`50.00 mm`)** for the `1:2` bar.
   - This distinguishes a **verified measurement of the exported PDF bytes**
     from an **unverified assumption** that a viewer or print dialog preserved
     the scale.
2. **If plotting onto physical paper:**
   - Select **Actual size (`100%`)** and disable **Fit to page**, **Shrink to
     printable area**, and **Auto-scale** in the print driver.
   - Check the printed bar with a metric scale after plotting. Physical plot
     accuracy still depends on the specific plotter's media feed, paper stretch,
     and driver calibration — a verified PDF proves the exported file geometry,
     not the calibration of a physical printer.

> **Scope note:** Synthetic worked example and sheet-scene verification only.
> It does not change viewport layout behavior or make physical printer
> calibration claims.
