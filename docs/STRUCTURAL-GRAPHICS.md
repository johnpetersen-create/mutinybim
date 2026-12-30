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
| Line pitch 1.5h, at least h between notes | Default | Published, measured | Notes set at 1.67h |
| Plan tags and marks at h where they fit | Preference | Open: larger tags collide today | Not yet |
| All lettering embedded in the PDF | Mandatory | Published | Note face yes; title block Helvetica not embedded |

## 3. Detail titles

![A detail title and an elevation mark](images/structural-graphics/titles-and-elevations.svg)

| Rule | Kind | In the product |
| --- | --- | --- |
| Every detail states a scale or "NTS" | Mandatory | Yes, on views placed on sheets |
| Regular weight, cap 3.2 (up to 3.6) | Default | Yes, on profiled views |
| Rule 0.35 (0.25 allowed), fitted to the title | Default | Yes, on profiled views |
| Number in a circle of diameter 4h | Default | Yes, on profiled views |
| Scale at cap 2.0, without the word SCALE | Default | Yes, on profiled views |
| Bold title | Alternative | The default without a profile |

A project's own text style for view titles wins over these.

A rule and a numbered bubble give the hierarchy, so the lettering does not need to be bold. Judgment, informed by the published and measured title forms.

## 4. Elevation marks

One datum serves every level. The author gives the description, the point and the value; the profile draws the rest.

| Rule | Kind | In the product |
| --- | --- | --- |
| Level, target and value are never altered to fit | Mandatory | Yes |
| A value nobody on this drawing sets is written as words (REF. CIVIL, REF. ARCH, REF. PLAN), never made up | Mandatory | `valueText`, or a spot elevation's stated words |
| Level line from 1.5 mm off the point to a circle at its far end | Default | `drafting.elevationMarker` and native spot elevations on a profiled view |
| Circle 4.5 mm, upper right and lower left quarters filled, no crosshairs | Default | Same, both facing directions |
| Description over the line and value under it, both ending 2.2 mm short of the circle; cap height 2.4 mm | Default | Same |
| No "EL." or equals sign added. Words the author typed stand as typed | Default | Same |
| Open triangle, other sizes | Author override | `glyph`, `size`, `textHeight` |

The convention follows the reference illustration the owner supplied. Original professional sheets showing elevation datums were not available when it was set, so its proportions are not measured from them.

## 5. Materials

![Earth and concrete graphics](images/structural-graphics/materials.svg)

| Rule | Kind | Basis | In the product |
| --- | --- | --- | --- |
| A material is drawn only if the author supplied it | Mandatory | Scope | Yes |
| Hatching is never required; an open cut is valid | Mandatory | Judgment | Yes |
| Earth: groups of three strokes turning 90 degrees, at 45 degrees, grey, along grade and contact faces, 1.35h deep, spacing slightly irregular | Default | Specimen | Yes, for an `earth` fill with no typed spacing |
| Concrete: stipple with occasional triangles (sparser, open or light tone allowed) | Default | Specimen | Yes, for a `concrete` fill with no typed spacing |
| Sand and grout: finer, closer stipple with no triangles | Default | Owner's reference sheet | Yes, for a `sand` fill with no typed spacing |
| A grout bed is a trapezoid: each side starts at the plate edge and slopes out to the concrete | Default | Owner direction and reference sheet | `drafting.groutBed`; a bed drawn by hand stays as drawn |
| Reinforcement in section: solid dot at true size | Default | Published, measured | As authored |
| Masonry, timber and steel patterns | Unchanged | Not redesigned | |

A localised earth band reads as ground without filling the sheet with pattern; a heavy all-over hatch competes with the cut outline.

The band follows the edges of the earth region where a drawn line or solid runs along them, and the sides of solids inside it. A region that touches nothing takes its upper edges. It draws no outline round the ground unless the region asks for one.

Placed grout spreads past what bears on it, so a rectangle misdescribes it. The thickness and how far it projects come from the project. With no projection given, `drafting.groutBed` draws 45 degrees, which is a shape and not a requirement.

## 6. Symbols and dimensions

![A dimension with ticks, a leader with a filled arrowhead, and a break line](images/structural-graphics/dimensions-and-symbols.svg)

| Rule | Kind | Basis | In the product |
| --- | --- | --- | --- |
| Filled arrowhead 1.33h long, width one third of length | Default | Published, measured | Yes, on note leaders and dimension arrows |
| 45-degree tick of length h | Default | Published | Yes |
| Extension line gap and overrun 0.5h | Default | Published | Yes |
| Inches only under one foot (keeping 0' allowed) | Default | Judgment | Yes, unless the dimension names its units |
| One zig-zag break running 1.25h past the object; object lines stop at it | Default | Published, measured | Lines stop. The overrun is where the author puts the break's ends |

**Lettering.** Level dimension text reads from the bottom of the sheet. Text on a vertical or sloped dimension line runs along it and reads from the right of the sheet; a value too long for its segment stays level beside the line. On a profiled view a whole number and its fraction (`11 5/8"`) stay on one line unless the two together are wider than the note.

A break stops only what is in its detail group and crosses it: lines, polylines, arcs, circles and filled regions. Notes, dimensions, symbols and ungrouped neighbours are never cut, and no geometry changes. In a script: `drafting.breakLine(ctx, { view, from, to, cuts: [wall, bars] })`. In the editor: place **Break line (stops the lines grouped with it)** and group it with what it breaks.

## 7. Note layout

![Crossing leaders compared with a clear arrangement](images/structural-graphics/composition.svg)

**Mandatory.** A drawing with any of these needs correction:

1. Leaders cross each other or pass through another note.
2. Text hides a structural element (its lines or cut material), a drawn line, a symbol or other text. Earth is not structure: a note or leader may cross the earth marks.
3. A leader is straight. Every leader is a level landing off the words, then one angled leg into the target.
4. A leader is too short to read.
5. A leader runs along a drawn line, or crosses a weld or section symbol it does not point to.
6. Wording or a target was changed to make room.

If no placement satisfies all six, say so. Do not pick one silently.

**Arrangement.**

- A note goes on the side of the detail that its target is on.
- Notes on one side stack in the order of their targets, so leaders cannot cross.
- Each note stays as level with its target as those rules allow. Among equals, shorter is better.

In the product, on a profiled view:

- **Leaders bend by themselves.** An automatic leader, or one with no elbow placed, draws with a landing and a bend. An elbow a person placed is kept.
- **Placing notes by hand is the dependable way today.** Put them in a column beside the detail and give each leader an `elbow`; a profiled landing starts at the words.
- **Composing can lay out a small detail.** `drafting.composeNotes` proposes the arrangement above and `drafting.applyComposition` applies it, inside the view's crop, so fit the crop with a generous margin first. Notes written with `drafting.note` and no `elbow` can be composed. `drafting.check` reports crossings and covered words left by hand placement. A callout stack's elbows count as placed by hand, so composing keeps them. Styling never moves a note.
- **What composing can't place, it reports.** A note with no clear place stays where it was written and the result says `unresolved`. This still happens on dense details: check the drawing.

The numbers are provisional until printed: total leader 8 mm or more, angled leg 5 mm or more, turn 15 degrees or more, stacked notes 1.5 mm or more apart.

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
- Say what an item is with a built-in style, so it takes that role's width. No style has to be created and no width given.

| Style id | For |
| --- | --- |
| `struct.cut-outline` | Outlines of what the detail cuts |
| `struct.reinforcement` | Bars |
| `struct.primary-member` | The member the drawing is about |
| `struct.secondary` | Internal, hidden, existing and earth outlines |
| `struct.finished-grade` | Grade lines |
| `struct.annotation` | Datum, break and other annotation linework drawn as lines |
| `struct.material` | Material strokes drawn as lines |

A region with one of these and no fill of its own draws its outline only. A `drafting.graphicStyle` with a `lineRole` does the same for a look of your own.

In the editor, open the detail’s **General & scale** settings. Choose a **Graphics profile** or select **No profile** to use standard pens. If a template controls the profile, edit its **Detail & scale** settings or detach the template. Plans, sections cut from the model, and elevations take no profile. Select a drawn item and use **Graphic style** to name its style.

The decisions behind the implementation are in [Decisions: structural graphics profile](structural-decisions/graphics-profile.md).

## Status of each rule

As of 29 December 2026. A rule's requirement is unchanged by its status. "Verified" means a test or an inspected render, never paper.

| Rule | Status |
| --- | --- |
| Line widths: reinforcement, cut outline, secondary, finished grade | Implemented and verified |
| Width 0.50 for primary members in a plan | Intentionally deferred |
| Width 0.13 for leaders, dimensions, datums, breaks and bubbles | Partially implemented (datum and break linework needs the annotation role). Pending physical print verification |
| Width 0.09 for material patterns | Implemented and verified on screen and in PDF. Pending physical print verification |
| Reinforcement and cut outlines heavier than annotation | Implemented and verified for default widths. An authored weight can override it |
| Halftone keeps its width | Implemented and verified |
| Cap height, capitals, one sans family | Partially implemented: size and face are defaults, capitals are as authored |
| Liberation Sans | Implemented and verified |
| Roboto Condensed where width is short | Unimplemented |
| Line pitch 1.5h | Partially implemented: notes set at 1.67h |
| Plan tags at h | Intentionally deferred |
| All lettering embedded in the PDF | Partially implemented: note face embedded; title block Helvetica is not |
| Detail titles (scale, weight, rule, bubble, bold alternative) | Implemented and verified |
| Elevation marks (all rows) | Implemented and verified. Proportions not measured from professional originals |
| Materials only as supplied; hatch optional | Implemented and verified |
| Earth, concrete, sand and grout marks | Implemented and verified on screen and in PDF |
| Grout bed trapezoid | Partially implemented: a script helper, no editor tool |
| Reinforcement dot at true size | Unimplemented: as authored, not enforced |
| Masonry, timber and steel patterns | Intentionally deferred |
| Arrowhead, tick, extension lines, inches under a foot | Implemented and verified |
| Break line: object lines stop | Implemented and verified for grouped lines and regions; components are not cut |
| Break line: 1.25h overrun | Partially implemented: set by where the author puts the ends |
| Level and aligned vertical dimension lettering; mixed fractions | Implemented and verified |
| Note rules 1 and 2 (no crossings, nothing hidden) | Partially implemented: composing avoids and reports them; hand placement is not prevented |
| Note rule 3 (bent leaders) | Implemented and verified; an elbow a person placed is kept |
| Note rules 4 and 5 (length; running along lines and symbols) | Partially implemented |
| Note rule 6 (no changed wording or targets) | Implemented and verified |
| Side, order and level arrangement | Partially implemented: composing only, and not on every dense detail |
| Scale never changed; details need not be equal size | Implemented and verified |
| Title below the lowest ink | Unimplemented: not checked |
| 1.5 inch sheet modules | Unimplemented |

## Open

Print survival of 0.13 and 0.09; title block font embedding; line pitch on real layouts; plan label size and placement; masonry, timber and steel patterns; centre-line dash lengths.

## Sources

Read for this work; nothing is reproduced from them. The figures above are original.

- A/E/C Graphics Standard, ERDC/ITL SR-23-1, release 2.2 (2023): symbols, linework, annotation and dimensions. [wbdg.org copy](https://www.wbdg.org/FFC/AECCAD/ERDC_ITL_SR_23_1_2023.pdf)
- A/E/C CAD Standard, ERDC/ITL TR-19-7, release 6.1 (2019): line widths and screening.
- [US National CAD Standard public FAQ](https://nationalcadstandard.org/ncs6/faqs.php): object and hidden line widths. The standard itself is licensed and was not read.
- Bridge detailing manuals of the Wyoming, Georgia and Virginia transportation departments: leaders, titles, break lines, arrowheads. They govern bridge drawings.

Not read: the licensed National CAD Standard, ACI detailing manuals (public previews held no drafting dimensions), AISC, CRSI and AWS publications. The measured sample was a set of publicly posted professional drawings.
