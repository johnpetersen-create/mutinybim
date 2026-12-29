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
| G10 | Note arrangement stays an explicit, previewed step | Styling must not move a person's notes | `composeNotes` | Approved | |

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
- **Plans are deferred.** Profiles apply to detail views only, so primary plan members at 0.50 are unbuilt.
- **Activation covers new detail views with discipline `structure` only.** Changing an existing view's discipline does not add it, and views with no discipline get none.
- **Print verification is required** before the values are frozen: print at actual size and at half size, and check that 0.13 leaders and 0.09 hatch stay continuous. If not, use 0.18 and 0.13. No print has been made.

## Evidence

Recorded on the pull request that introduced the profile, with the commit each run used. In short:

- A stored baseline of one unprofiled detail per discipline: screen, SVG and PDF unchanged.
- Showcase compared view by view and sheet by sheet against `main`: apart from printed counts, only structural detail views and their sheets change, plus the new sheet S-543.
- No mechanical, electrical, plumbing or architectural drawing changed.

## Approval status

- The owner accepted pen resolution (G5, G6) and the implementation direction of the pull request, subject to the remaining merge gates.
- Default activation for new structural detail views (G7) was directed by the owner and awaits review of its effect on the Showcase.
- The line widths have not been checked on paper and may still change.
- The pull request is not merged.
