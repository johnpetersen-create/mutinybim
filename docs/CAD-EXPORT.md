# Updating DWG and DXF sheet exports

Export a test sheet before replacing a consultant background. Check the layout, layer filters and dimension positions against the last issued sheet. Existing DWG and DXF files stay as they were.

## Layer filters

Old exports grouped marks by pen weight and tone. New exports group them by what they draw. A wall outline and its shading can now be hidden separately. There is no single replacement for every old filter.

| Previous filter | What to check in a new export |
| --- | --- |
| `G-CUT`, `G-LINE` | Choose the element layers you need, such as `A-WALL`, `S-BEAM` or `M-DUCT`. Drafted details use `G-DETL`. Other view linework can still use `G-LINE`. |
| `G-HALFTONE` | Screened lines stay with their elements. For shading, look for the `-PATT` suffix, such as `A-WALL-PATT` or `G-LINE-PATT`. |
| `G-ANNO` | Filter dimensions on `G-ANNO-DIMS`, notes on `G-ANNO-NOTE`, tags on `G-ANNO-IDEN` and schedules on `G-ANNO-SCHD`. Element labels use discipline text layers such as `M-ANNO-TEXT`. |
| `G-BORDER` | Check the sheet border and title block on `G-ANNO-TTLB`. Viewport frames are on the nonprinting `G-ANNO-NPLT` layer. |

Callouts use `G-ANNO-SYMB`, revision clouds use `G-ANNO-REVC` and wipeouts use `G-ANNO-MASK`. Look for packaged images and PDF pages on `G-IMAG`.

To hide dimensions without losing the title block, turn off `G-ANNO-DIMS` alone. A filter matching every `G-ANNO-*` layer will also catch the title block and viewport frames.

## Turned plans

Horizontal and vertical dimensions follow the view axes in the editor, on the printed sheet and in the export. A 2,500 mm horizontal measurement on a 30° plan used to have a line about 2,165 mm long. The line now follows the measured direction for the full 2,500 mm.

Check existing offsets even when the measured value has stayed the same. With a 180° turn, an offset dimension moves to the opposite side of its measured points compared with the previous display. A grid chain placed at the top of the view prints at the bottom of the page. To put a new chain at the top of that page, use `side: "bottom"` in `documents.autoDimension`.

## Sending and linking sheets

Try [export-sheet-dwg](../packages/bim-script/examples/export-sheet-dwg.ts) on Showcase P-501. Use `format: "dxf"` for DXF. For G-075, enable `zip` and extract the drawing, pictures and PDF together. Each PDF page included with a drawing counts toward the same 32-page limit as printed sheets. Check the full contents of the attachments before sharing. A crop can be undone.

Dimension text with a blank background keeps it in the file. The default 2004 DWG can lose that background when someone edits the dimension in CAD. To keep it, export with `version: "AC1024"` (2010) or newer.

When you link the drawing back into MutinyBIM, dimensions appear as lines and labels. They remain editable measurements in the CAD file. A sheet with empty model space links at its printed size. Solid polygon fills link as outlines. Check warnings for unsupported outlines. A label with stacked fractions or tolerances is skipped with a warning. Read its value in the original drawing.
