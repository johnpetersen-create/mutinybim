# Unified Structural Graphics Standard

How structural drawings should look in MutinyBIM: line widths, lettering, titles, marks, materials, symbols, note layout and sheets. This is draft 0.2, called USGS in the code (`struct.usgs-1`; no relation to the U.S. Geological Survey).

**It governs presentation only.** It does not design, check or infer anything about a structure. A drawing that follows it can still be wrong. No line, note, dimension, level or material is ever added, changed or guessed to satisfy it.

**Not print-tested.** Nothing here has been printed on paper. The 0.13 and 0.09 mm widths are the ones most likely to change.

## How to read it

**h** is the note cap height, 2.38 mm. All sizes are millimetres on paper at full size.

| Kind | Meaning |
| --- | --- |
| Mandatory | A drawing that breaks it is wrong |
| Default | What you get; a drawing may override it |
| Preference | Gives way to clarity |
| Alternative | Also acceptable |

| Basis | Meaning |
| --- | --- |
| Published | A source below states it |
| Measured | Measured on a sample of public professional drawings |
| Specimen | Chosen by comparing specimen drawings |
| Judgment | An opinion, not evidence |

**In the product** says what MutinyBIM does today. "Not yet" means you get the older behaviour.

## 1. Linework

![Line widths by role, and a pad footing drawn with them](images/structural-graphics/linework.svg)

| Role | mm | Kind | Basis | In the product |
| --- | --- | --- | --- | --- |
| Reinforcement | 0.50 | Default | Specimen | Yes, by line role or the `wide` pen |
| Cut outline in a detail or section | 0.35 | Default | Specimen; published object line | Yes |
| Primary cut member in a plan | 0.50 | Default | Specimen | Not yet: plans take no profile |
| Finished grade | 0.35 | Default | Judgment | Yes, by line role |
| Secondary, internal, hidden, existing | 0.25 | Default | Specimen; published hidden line | Yes |
| Leader, dimension, datum, break, bubble | 0.13 | Default, print test pending | Measured, specimen | Notes and dimensions yes; datum and break lines only with the annotation role |
| Material pattern | 0.09 | Default, print test pending | Measured, specimen | Hatch yes |

- **Mandatory:** reinforcement and cut outlines are both heavier than every annotation line.
- **Mandatory:** a background (halftone) element keeps its width and changes tone only. Thinning it too made a truss nearly disappear on a specimen.
- **Default:** reinforcement is the heaviest line in a detail, except where bars are not the subject.
- **Alternative:** if 0.13 or 0.09 breaks up on paper, use 0.18 and 0.13. Object widths stay.

**Why these widths.** Professional sheets in the sample use a very thin annotation pen under heavier cut lines, at a contrast near 8 to 1. Mutiny's earlier thin pen (0.18) was about twice the measured annotation pen. The published ladders start at 0.18, so 0.13 is finer than they go: that is why it needs a print test.

## 2. Lettering

| Rule | Kind | Basis | In the product |
| --- | --- | --- | --- |
| Notes and dimensions: cap height h, capitals, one sans family | Mandatory | Published, measured | As authored |
| Liberation Sans | Default | Specimen | Yes (the note face) |
| Roboto Condensed where width is short | Alternative | Specimen | Not yet |
| Line pitch 1.5h, at least h between notes | Default | Published, measured | Not yet |
| Plan tags and marks at h where they fit | Preference | Open: larger tags collide today | Not yet |
| All lettering embedded in the PDF | Mandatory | Published | Not checked here |

## 3. Detail titles

![A detail title and an elevation mark](images/structural-graphics/titles-and-elevations.svg)

| Rule | Kind | In the product |
| --- | --- | --- |
| Every detail states a scale or "NTS" | Mandatory | Views on sheets state their scale |
| Regular weight, cap 3.2 (up to 3.6) | Default | Not yet |
| Rule 0.35 (0.25 allowed), fitted to the title | Default | Not yet |
| Number in a circle of diameter 4h | Default | Not yet |
| Scale at cap 2.0, without the word SCALE | Default | Not yet |
| Bold title | Alternative | Today's default |

A rule and a numbered bubble give the hierarchy, so the lettering does not need to be bold. Judgment, informed by the published and measured title forms.

## 4. Elevation marks

| Rule | Kind | In the product |
| --- | --- | --- |
| Level, target and value are never altered to fit | Mandatory | Yes: styling changes widths only |
| Quartered circle, diameter 2h, on the level line | Default (open triangle allowed) | Not yet as a default |
| Description over the line, value under it, cap h | Default | Not yet |
| Line 0.13; gap from the object 0.5h; extends until the words clear geometry | Default | Width only, with the annotation role |
| Symbol on the side away from the object, mirrored as needed | Preference | Authored |

The quartered datum rests on the weakest sample (three sheets).

## 5. Materials

![Earth and concrete graphics](images/structural-graphics/materials.svg)

| Rule | Kind | Basis | In the product |
| --- | --- | --- | --- |
| A material is drawn only if the author supplied it | Mandatory | Scope | Yes |
| Hatching is never required; an open cut is valid | Mandatory | Judgment | Yes |
| Earth: groups of three strokes turning 90 degrees, at 45 degrees, grey, along grade and contact faces, 1.35h deep, spacing slightly irregular | Default | Specimen | Not yet |
| Concrete: stipple with occasional triangles (sparser, open or light tone allowed) | Default | Specimen | Not yet |
| Reinforcement in section: solid dot at true size | Default | Published, measured | As authored |
| Masonry, timber and steel patterns | Unchanged | Not redesigned | |

A localised earth band reads as ground without filling the sheet with pattern; a heavy all-over hatch competes with the cut outline.

## 6. Symbols and dimensions

![A dimension with ticks, a leader with a filled arrowhead, and a break line](images/structural-graphics/dimensions-and-symbols.svg)

| Rule | Kind | Basis | In the product |
| --- | --- | --- | --- |
| Filled arrowhead 1.33h long, width one third of length | Default | Published, measured | Not yet |
| 45-degree tick of length h | Default | Published | Not yet |
| Extension line gap and overrun 0.5h | Default | Published | Not yet |
| Inches only under one foot (keeping 0' allowed) | Default | Judgment | Not yet |
| One zig-zag break running 1.25h past the object; object lines stop at it | Default | Published, measured | Not yet |

## 7. Note layout

![Crossing leaders compared with a clear arrangement](images/structural-graphics/composition.svg)

**Mandatory.** A drawing with any of these needs correction:

1. Leaders cross each other or pass through another note.
2. Text overlaps text, a symbol, linework or cut material.
3. A leader runs along a drawn line, or crosses a weld or section symbol it does not point to.
4. Wording or a target was changed to make room.

If no placement satisfies all four, say so. Do not pick one silently.

**Preferences,** traded against each other: short leaders; inclined leg 25 to 60 degrees; little travel across cut material; notes near their targets; aligned note edges; clear of earth pattern. About 2.5h from geometry is a starting point, not a minimum. A leader crossing a dimension line is worth avoiding but is not a fault: treating it as one produced long leaders across sections. Fixed note columns are not required.

In the product: a person or agent can ask for notes to be composed, preview it and apply it. Styling never moves a note.

## 8. Sheets

| Rule | Kind | In the product |
| --- | --- | --- |
| A view's scale is never changed to satisfy this standard | Mandatory | Yes |
| The title sits below the lowest ink of its detail | Default | Not checked |
| Details need not be equal size | Mandatory | Yes |
| 1.5 inch modules numbered from the lower right | Alternative | Not yet |

## Using it

A new detail view with discipline **structure** takes `struct.usgs-1` when it is created. Existing views are not changed. In a script:

- `drafting.view(ctx, { ..., discipline: "structure", graphicsProfile: null })` creates one without it.
- `drafting.graphicsProfile(ctx, { view, profile })` sets or clears it on an existing view.
- A `drafting.graphicStyle` with a `lineRole` says what its items are, so they take that role's width.

In the editor, open the detail’s **General & scale** settings. Choose a **Graphics profile** or select **No profile** to use standard pens. If a template controls the profile, edit its **Detail & scale** settings or detach the template. Plans, sections cut from the model, and elevations take no profile.

The decisions behind the implementation are in [Decisions: structural graphics profile](structural-decisions/graphics-profile.md).

## Open

Print survival of 0.13 and 0.09; line pitch on real layouts; plan label size and placement; masonry, timber and steel patterns; centre-line dash lengths.

## Sources

Read for this work; nothing is reproduced from them. The figures above are original.

- A/E/C Graphics Standard, ERDC/ITL SR-23-1, release 2.2 (2023): symbols, linework, annotation and dimensions. [wbdg.org copy](https://www.wbdg.org/FFC/AECCAD/ERDC_ITL_SR_23_1_2023.pdf)
- A/E/C CAD Standard, ERDC/ITL TR-19-7, release 6.1 (2019): line widths and screening.
- [US National CAD Standard public FAQ](https://nationalcadstandard.org/ncs6/faqs.php): object and hidden line widths. The standard itself is licensed and was not read.
- Bridge detailing manuals of the Wyoming, Georgia and Virginia transportation departments: leaders, titles, break lines, arrowheads. They govern bridge drawings.

Not read: the licensed National CAD Standard, ACI detailing manuals (public previews held no drafting dimensions), AISC, CRSI and AWS publications. The measured sample was a set of publicly posted professional drawings.
