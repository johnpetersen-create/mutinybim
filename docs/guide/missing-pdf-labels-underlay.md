# What missing PDF labels mean before linking an underlay

When you bring a trade drawing into MutinyBIM through **Link CAD (DWG / DXF) or
Scaled PDF** (`Link CAD / Vector PDF`), the PDF parser reads vector path
segments and text objects separately (`packages/bim-cad/src/read-pdf.ts`).
Drawn linework can import cleanly even when text labels do not.

This short guide explains the **two different PDF warnings** shown before you
place the link, using a made-up synthetic example (one `10'-0"` line and one
equipment tag `"VAV-1"`).

## Comparing the two PDF warnings

![Diagram comparing a normal vector PDF with text, a vector PDF whose linework imports without usable text, and a raster PDF with no vector linework](images/missing-pdf-labels-underlay.svg)

| Warning shown before linking | Exact message from `read-pdf.ts` | What was extracted | What it means — and does **not** mean |
| --- | --- | --- | --- |
| **Warning 1: Linework kept, text missing** | `"Vector linework was extracted from this PDF page, but no usable text was found on it; room labels and other text were not imported."` | Vector segments (`> 0`), `0` text labels | The page **does** have vector geometry you can view and trace, but labels were not stored as extractable PDF text (for example, CAD SHX fonts stroked as line strokes, outlined fonts, or unmapped glyphs). **Does not prove a raster scan**, and **does not mean zero tagged items** exist on the sheet. |
| **Warning 2: No vector linework** | `"No vector linework was found on this PDF page (it may be a raster scan)."` | `0` vector segments | There is no extracted linework to snap to. A scan or text-only page can trigger this warning. Check the label count separately. |

## Made-up example: one line and one label

MutinyBIM always creates two PDF layers, `PDF-VECTOR` and `PDF-TEXT`, even when they are empty. Colored strokes can add more layers. Use the segment and label counts to see what came through.

Imagine a single-page mechanical sketch in black ink containing **one `10'-0"` duct
line** and **one tag (`"VAV-1"`)**:

1. **Vector line + real PDF text:** Choosing the PDF shows
   `1 segment · 2 layers · 1 label` in the dialog summary and **no warning**.
   Both the `10'-0"` line and the `"VAV-1"` label import.
2. **Vector line + stroked/outlined `"VAV-1"` (Warning 1):** Choosing the PDF
   shows the vector segment count in the summary with **no `· N labels` count**,
   and raises **Warning 1** (`"Vector linework was extracted from this PDF page,
   but no usable text was found on it; room labels and other text were not
   imported."`). The `10'-0"` line is still there to trace, and **`VAV-1` still
   exists on the drawing** — its text simply wasn't stored as extractable PDF
   text. Treating `0 imported labels` as `0 VAV boxes` would be wrong.
3. **Rasterized bitmap of the same sketch (Warning 2):** Choosing the PDF shows
   `0 segments · 2 layers` and raises **Warning 2** (`"No vector linework was found on this
   PDF page (it may be a raster scan)."`). Neither the `10'-0"` line nor the
   `"VAV-1"` tag was available as vector linework.

## Where to check before clicking Link

Open **Spaces → Add drawing** to launch the **Link CAD (DWG / DXF) or Scaled
PDF** dialog (`AddUnderlayDialog`). Right after you select a PDF file and
**before** you click **Link into model** to place the underlay on a level,
reference plane, or section:

1. Check the **parsed summary line** beneath the file picker (it lists segment
   count, layer count, and — only when text was extracted — the label count).
2. Look for the **`Some drawing content may not be shown`** alert directly
   below the summary line.
3. If you see **Warning 1** (linework kept, usable text missing), you can still
   link the underlay for geometric reference, but **open and check the original
   PDF sheet for room names, equipment tags, and keynotes before relying on any
   count or text search**.

> **Scope note:** Documentation-only guide on a synthetic one-line, one-label
> example. It does not add OCR, change the PDF parser, or use a project PDF.
