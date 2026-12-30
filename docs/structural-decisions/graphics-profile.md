# Decisions: structural graphics profile

Why the [structural graphics standard](../STRUCTURAL-GRAPHICS.md) is implemented this way, what was checked and what was not. Paths are under `packages/`.

## Decisions

| ID | Decision | Why | Where | Status | Reopen if |
| --- | --- | --- | --- | --- | --- |
| G1 | A profile is a row an add-on contributes; a detail view names it; the native painters write widths | Screen, SVG and PDF share one scene. The choice is stored, so it can be read, changed and undone | `bim-kernel/src/drawing/graphics-profile.ts`, `drawing/views.ts` | Approved | A rule cannot be applied while painting |
| G2 | No pass that rewrites the finished scene | A second pipeline can drift between screen and print, and cannot tell a bar from a leader once the items are gone | not built | Rejected | No |
| G3 | The values live in the structural pack; the kernel holds none | Another trade can bring its own, and nothing structural leaks into shared code | `bim-pack-structural/src/graphics-profile.ts` | Approved | Two packs need something this shape lacks |
| G4 | A graphic style names a `lineRole`; nothing is inferred from names or geometry | Guessing what a line means is engineering judgment | `bim-kernel/src/organization/model.ts`, `commands.ts` | Approved | Assigning roles proves too much work |
| G5 | Precedence: a width the painter set (hatch), then the item's `weight`, then the style's role, then annotation width, then the painter's pen | An author's explicit choice keeps working | `drawing/graphics-profile.ts` | Approved | Owner wants roles to win |
| G6 | The pen table covers authored geometry; annotation and pattern widths follow the object's type | A thin pen at 0.13 would leave authors no 0.25 pen | same | Approved | Print test, or authoring experience |
| G7 | A new structural detail view stores the profile when created; existing views never gain it; `graphicsProfile: null` declines | Agents do not adopt an optional standard, and stored drawings must not move | `commands/views.ts` (`create_view`), `defaultForDisciplines` | Directed by the owner; replaces an earlier plan to enable this last. Awaiting review | Ordinary drawings look worse without role styles |
| G8 | Values may change until the print test passes; then a change is a new id | Avoids migration code during tuning. Views on `usgs-1` move when values change | pack | Approved | Print test passes |
| G9 | A peer that cannot read the field refuses an explicit choice; the default is left off instead. Printing is refused if no loaded add-on provides the named profile | No silent loss, and no silently wrong print | `commands/views.ts`, `bim-sync/src/protocol-version.ts`, `bim-sheets/src/pdf-core.ts` | Built; not separately approved | |
| G11 | Built-in styles are add-on rows merged into the organization's styles, like built-in tag styles. Each sets only a line role | Nothing is written into a project. A style with a pen would refuse to print on either a line or a region, and would change unprofiled drawings | `bim-pack-structural/src/graphics-profile.ts`, `bim-kernel/src/organization/model.ts` | Built; not separately approved | A role needs a look as well as a width |
| G12 | A region styled only by role, with no fill of its own, draws its outline only | Unhatched concrete stays valid, and no material is drawn that the author did not give | `drawing/graphic-style-items.ts` | Built; not separately approved | Authors expect the old grey fill |
| G13 | The profile also carries dimension and leader end sizes and the placed view's title form. A project text style for view titles, or a dimension's named units, wins | These are paper shapes, like widths, so the existing painters read them; no second renderer | `drawing/graphics-profile.ts`, `annotation/annotations.ts`, `annotation/callouts.ts` | Built; not separately approved | A project needs these sizes apart from the widths |
| G14 | On a profiled view the `earth`, `concrete` and `sand` fills draw the profile's marks. A typed hatch spacing keeps the plain hatch | The author already named the material. No new pattern ids, so older readers and stored drawings are unaffected | `drawing/material-graphics.ts` | Built; not separately approved | Marks must be chosen per item |
| G15 | Grout beds are trapezoids, offered as a script helper that writes an ordinary region | Owner direction. The kernel never reshapes a region somebody drew | `bim-script/src/kit-drafting.ts` (`groutBed`) | Directed by the owner | Editor users need the same one-step tool |
| G16 | A break names what it stops through its detail group. `cuts` merges the listed items' groups and never splits one. The older masking `break_line` is unchanged | Uses what the model already stores, so no format change. The cost: grouped items also select and move together | `drawing/break-cuts.ts` | Built; not separately approved | Authors need one item in two breaks' separate groups |
| G17 | A profiled view's notes are laid out together: each on its target's side, stacked in target order. Earth is background; structure and drawn lines are never hidden | Owner direction. Moving one note at a time to the nearest clear spot cannot produce side or order. Unprofiled views keep the older composer | `drawing/annotation-composition.ts` | Directed by the owner | A detail whose two-sided arrangement reads badly |
| G18 | Every profiled leader is a landing and one angled leg. It applies to automatic leaders and to leaders with no elbow placed | Owner direction. A placed elbow is the author's and is kept | `annotation/leader-routing.ts`, `drawing/views.ts` | Directed by the owner | An elbow-placed straight leader is found in use |
| G10 | Note arrangement stays an explicit, previewed step | Styling must not move a person's notes | `composeNotes` | Approved | |

Elevation datum (added after G18):

| # | Decision | Why | Where | Status | Revisit when |
| --- | --- | --- | --- | --- | --- |
| G19 | A profiled elevation is one datum: a line from just off the point to a quartered circle at its far end, description over, value under, no added "EL.". The helper and the native spot elevation both draw it, sized by the profile | Owner direction, after rejecting the symbol-at-the-target arrangement | `annotation/annotations.ts`, `kit-drafting-paths.ts`, profile `elevationMark` | Built; awaiting the owner's visual approval | Original reference sheets are available to measure |
| G21 | Note columns are laid out at a few fixed distances from the cut work, and from everything drawn, and the best is kept. A note goes to the far column only for a target near the middle, or when nothing else holds it | A column set by whichever note landed first came out ragged. The search is a heuristic with a fixed budget, not a proof that no better layout exists | `drawing/annotation-composition.ts` | Built from validation findings | A dense detail stays unresolved where a hand arrangement is clear |
| G22 | There is no one-call note layout. One was built, then removed: in the independent test no agent's final drawing used it | It ran past the 30 s script limit on two drawings and left long leaders. Composing stays as `composeNotes` then `applyComposition` | `drawing/annotation-composition.ts` | Removed by the owner, 29 Dec 2026. See [Note layout](#note-layout-decision) | Composing becomes fast and dependable on ten or more notes |
| G23 | Non-level dimension text runs along its line, read from the right; a whole number and its fraction don't split | Owner direction. Both apply only to profiled views | `annotation/annotations.ts`, `annotation/text-layout.ts` | Directed by the owner | Another discipline adopts a profile and wants level text |
| G20 | Words may stand in place of a value (`valueText`), for levels another discipline sets | A structural drawing often points to civil or architectural drawings; a made-up number would be worse than a reference | `kit-drafting-paths.ts` | Directed by the owner | Civil grades can be read from a shared civil model |

## Why each width

| mm | For | Reason |
| --- | --- | --- |
| 0.50 | bars, primary plan members, `wide` and `heavy` pens | Bars must read before the concrete around them. The earlier 0.70 was at the top of published practice |
| 0.35 | cut outline, finished grade, `medium` | The usual published object line |
| 0.25 | secondary, `thin` | The usual published hidden line |
| 0.13 | notes, dimensions, leaders | Thin annotation under heavy cuts, as measured on professional sheets. Below the published ladder; unproven on paper |
| 0.09 | hatch | Keeps pattern behind annotation. The most likely to fail on paper |

Because `wide` and `heavy` both measure 0.50, a view drawn with `heavy` concrete and `wide` bars shows them equal. Use `medium` for concrete, or a `cut_outline` role style.

## Known limits

- The model records no origin for a `weight`, so a helper's stamp looks like an author's choice. `drafting.detailTitle` stamps `wide` on its underline (0.50).
- `drafting.elevationMarker` and `drafting.chain` draw ordinary lines: 0.35 unweighted, 0.25 with `thin`, 0.13 only with an annotation-role style.
- Components' internal lines follow pens, not roles.
- A detail holding a styled item still can't be saved to the detail library, built-in styles included.
- Breaks do not cut components, notes or dimensions. A member drawn as a component keeps its lines past a break.
- Components are sized in model units, so a weld symbol must be sized for the view's scale.
- **Automatic layout did not carry the independent test.** Six fresh sessions drew six details on one revision; none of the final drawings used the one-call form. Two reported runs past the 30 s script limit, two rejected long or bent leaders, and two never reached for it. All six placed notes by hand.
- `composeNotes` keeps notes inside the view's crop. A note with no clear place stays where it was written and is reported.
- The side is chosen from the middle of the cut work, or of all linework when nothing is filled. A drawing that reaches far past its cut work, as a wall with its grades does, gets long leaders.
- Layout of ten or more notes can still leave one unresolved or a leader passing within 1 mm of a line, and can take several seconds.
- Targets on opposite sides of a detail with one note are served from above, below or one side; a shared landing is drawn when both legs leave the same end.
- Weld and other symbols are obstacles, not laid out: they stay where placed.
- An elbow placed by hand in the editor or by `elbow` in a script is kept, straight or not.
- A typed note that has not been composed stays where it is: it bends, but may cross another leader or hide structure.
- The multiline text pitch is 1.67h, not the proposed 1.5h.
- A spot elevation reads words at "EL.", a feet value, "REF." or "SEE" as the value line; a typed new line sets the split exactly.
- A stacked pair of datums closer than about 10 mm on paper is not spread apart for the author.
- A marker's words are separate notes and line work in one group; moving the group moves all of it, but the line does not re-stretch when the words are edited.
- View-title drag handles are not verified. Grid and section markers belong to the plans slice.
- A detail that draws its own title with `drafting.detailTitle` and is then placed on a sheet shows two titles.
- The `earth` band follows only the region drawn: an author who wants no band on a face leaves the earth off it.
- Steel, masonry and timber patterns were not redesigned. No pattern for other materials was added.
- **Plans are deferred.** Profiles apply to detail views only, so primary plan members at 0.50 are unbuilt.
- **Activation covers new detail views with discipline `structure` only.** Changing an existing view's discipline does not add it, and views with no discipline get none.
- **Print verification is required** before the values are frozen: print at actual size and at half size, and check that 0.13 leaders and 0.09 hatch stay continuous. If not, use 0.18 and 0.13. No print has been made.

## Evidence

Recorded on the pull request that introduced the profile, with the commit each run used. In short:

- A stored baseline of one unprofiled detail per discipline: screen, SVG and PDF unchanged.
- Showcase compared view by view and sheet by sheet against `main`: apart from printed counts, only structural detail views and their sheets change, plus the new sheet S-543.
- No mechanical, electrical, plumbing or architectural drawing changed.

## Note layout decision

Decided by the owner, 29 December 2026 (commit `c8336d23`).

- **Decision:** `drafting.arrangeNotes` is removed. Notes are placed by the author. `composeNotes` and `applyComposition` stay, with the landing, routing and conflict work under them.
- **Evidence:** in six independent drawings none kept it. Two ran past the 30 s script limit, two rejected its leaders, two never tried it. It was on an unmerged pull request, so no script depended on it.
- **Rejected:** keeping it and making it faster (another layout project); keeping it as it was (a recommended call that fails on dense details); changing what `calloutStack` writes so composing moves its notes (changes existing behaviour).
- **Consequence:** note quality depends on the author. `drafting.check` reports crossings; nothing forces it to run.
- **Reopen if:** people or agents repeatedly ship crossed or covered notes after running the check, or a layout finishes dense details inside the script limit.

## Final acceptance, 29 December 2026

Code: `c8336d23`. Three fresh sessions drew a retaining wall, an equipment pad with a bollard, and a braced column base not used in development. Each drawing was redrawn from its final script, unchanged.

| ID | Decision or finding | Status | Consequence | Reopen if |
| --- | --- | --- | --- | --- |
| G24 | The graphic conventions are frozen: widths, built-in styles, default activation, lettering, datums, dimensions, titles, concrete, earth, grout, breaks, landings, one angled leg, mixed fractions | Approved, with final acceptance by the owner, 29 December 2026 | Changes need a concrete defect | A drawing or a print shows one |
| G25 | 0.13 and 0.09 stay provisional | Approved by the owner | Values may still change | A print is made |
| G26 | Composition quality (leader length, note distribution) is deferred and left to the author. Agent drawings are not claimed to match a draftsman's | Deferred by the owner | Hand-placed notes can sit in far columns with long leaders, as in the retaining wall and pad | Real drawings show crossed or covered notes that the check does not get fixed |
| G27 | The fillet weld symbol's arrow can't be aimed; mirroring it flips the triangle | Deferred, proposed. A new option needs a peer feature gate | Weld symbols can only point up and left (`bim-pack-structural/src/detail-components.ts`) | A steel detail needs another direction |
| G28 | Title block lettering is not embedded | Open | Breaks a mandatory lettering rule in every PDF, profiled or not | Before an issued set relies on it |

Verified: 4,663 tests in the structural, annotation, dimension, drafting and Showcase groups (29 skipped), and 119 style and override tests; PDF, SVG and image for the three drawings; in the editor, the profile shown, cleared, kept cleared after reload and chosen again, with no page errors.

Not verified: the full test suite and CI (the pull request is a draft and the head commit has no check runs); printing on paper; manual editing of the new geometry in the editor. Two sessions reported the standalone tool server refusing halftone and graphic styles; it could not be reproduced on the three built-in models.

The professional drawings measured in the first phase were not recorded, so the comparison used the owner's anchor rod sheet, a public Washington State DOT bollard plan and the ERDC standard's figures.

## Outstanding verification

Acceptance of the standard does not close these.

| Item | State |
| --- | --- |
| Printing on paper | Not done. 0.13 and 0.09 stay provisional (G25) |
| CI and the full test suite | Not run: no check runs on the draft pull request |
| Dark theme | Not verified |
| Editing the new geometry by hand in the editor | Not verified |
| Sign-off check | Five earlier commits have a sign-off that does not match their author |

## Approval status

- The owner accepted pen resolution (G5, G6) and the implementation direction of the pull request, subject to the remaining merge gates.
- Default activation for new structural detail views (G7) was directed by the owner and awaits review of its effect on the Showcase.
- The owner gave final acceptance to the graphical standard (G24) on 29 December 2026. That covers the conventions, not the composition quality of drawings (G26) and not merging the pull request.
- G27 and G28 are recorded findings without an owner decision.
- The line widths have not been checked on paper and may still change.
- The pull request is not merged.
