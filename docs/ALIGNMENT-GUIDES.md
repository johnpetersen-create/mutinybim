# Align objects on drawing sheets

In a sheet’s title block properties, turn on **Show Alignment Guides**. Built-in and older blocks start with four columns, two rows and centerlines. Each sheet remembers visibility separately. Existing sheets start with guides hidden.

In the graphic title block inspector, choose **Layout & ink** to configure 1–24 columns and rows and include or omit centerlines. Apply a sheet copy or save the definition in the title block library for reuse. The grid fits inside the usable drawing area, leaving the title strip and the placement margins clear.

The inspector previews the default grid even before you change a setting. Choose **Hide drawing area** to check the title block without the guides, then **Show drawing area** to bring them back. This preview control leaves the sheet’s visibility setting alone.

![Title block inspector with guides visible](guide/images/guides-inspector.png)

![The same title block with the drawing area hidden](guide/images/guides-hidden.png)

## Align details and schedules on ARCH D

On a 36 × 24 inch sheet with four columns, each pair of solid vertical guides marks **7 inches (177.8 mm) of clear width**. Snap the left or right edge of a detail or schedule to a solid line. For a wider item, use the left margin of the first column and the right margin of the last. Dragging keeps the item’s size.

Each column splits its spare width equally between the two margins. On the built-in ARCH D block each margin is 8.225 mm. The dashed grid boundaries stay in place. If a custom title strip leaves too little space for margins, or the paper size or column count changes, only the regular grid appears.

![Four pairs of solid margin guides on the ARCH D example](guide/images/arch-d-columns.png)

On A-103, the room schedule below was dragged to the first solid guide. Its left edge snaps to the margin even though the schedule is wider than a single column.

![Room schedule aligned to the first margin on A-103](guide/images/arch-d-schedule.png)

## Place items and set header guides

Set the header offset in paper millimeters to add short horizontal guides below the top of each row. Leave it blank to hide them. The offset must fit inside a row.

Drag a detail or schedule onto the paper, or move a placed view or drawing item. Near a visible guide, the closest edge or center snaps independently in each direction. Hold Alt to bypass snapping. Use a viewport edge grip to span more than one column. Hiding guides leaves existing positions unchanged. Review markups have their own controls. Guides overlay the live sheet and never enter print or PDF output.

Try **A-103** in Showcase for the ARCH D schedule sheet or **G-075** for the smaller ANSI B grid.

## Use guides in a script

Run `npm run example -- sheet-guides` for a two-column note. Pass `alignmentGuides: { columns: 4, rows: 3, centerlines: true, headerOffsetMm: 12 }` to `documents.titleBlockDefinition`. Use `showAlignmentGuides` on `documents.sheet` or `documents.setSheet`. Read the visible boundaries, centers and header positions in paper millimeters with `documents.alignmentGuides(ctx, sheet)`. Use `grid.clearColumns[i].left` and `.right` for the two inset edges in paper millimeters. The array is empty when there are no inset guides. The function returns `null` for hidden guides.

## Align a line and a text note

Drag the line close to a vertical guide, then drag the note by its body to the same guide. A thin line snaps at the line itself. A note snaps by its laid-out box, so its left edge stays aligned when the text is shorter than the box. Hold Alt to move freely.

![A line and a note starting in different columns](guide/images/sheet-drag-before.png)

![Both items aligned to the first solid guide after reopening the sheet](guide/images/sheet-drag-aligned.png)

## Example on G-075

The visibility setting is next to the title block controls.

![Show Alignment Guides selected on a sheet](guide/images/sheet-guides-light.png)

Long dashes show the edges of the four columns. Short dashes mark their centers.

![Four columns and two rows overlaid on G-075](guide/images/sheet-guides-dark.png)
