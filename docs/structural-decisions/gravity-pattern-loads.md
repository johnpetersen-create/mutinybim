# Decisions: live load on some spans and not others, in the gravity path

The choices behind `heaviest` in `structural.gravityTransfer`. Issues:
vibhanshu-mishra/mutinybim#208 and #240 (continuous and cantilevered framing).

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| GP-1, 2027-01-01 | The path is worked out twice: every span loaded, and each support at its heaviest | With every span loaded, an overhang takes weight off the support behind it. A 12 ft joist with a 4 ft overhang reads 284 lb there instead of 320 lb. Rejected: one path with the heavier loads, which wouldn't balance | The reported reactions and the equilibrium check are unchanged. A second list gives each support that carries more | Proposed | - |
| GP-2, 2027-01-01 | Live and roof live load may be off any span. Snow on the member itself stays at half. Dead and wind loads stay | ASCE 7-16 and 7-22, 4.3.3 and 7.5 | An already-patterned reaction carries its signed limits, so the snow reduction is not applied twice | Proposed | An edition changes the partial snow load |
| GP-3, 2027-01-01 | Both the lightest and the heaviest reaction travel down the path. A negative influence factor reverses which one gives the heaviest load at the next support | Rejected: trying every pattern of the whole house. It grows with each span, and this gives the same answer unless one load reaches a support by two routes that pull opposite ways | Independent bounds can overstate the simultaneous load on that support | Proposed | A real house shows it too heavy to use |
| GP-4, 2027-01-01 | Studs, packs, jacks, posts, beams, gravity connectors and footings are designed from the heavier load | They are what it overloads. Rejected: only printing it | A column gets both loads as separate load sets. A design recorded before this on such a path no longer matches it, and says so | Proposed | - |
| GP-5, 2027-01-01 | An end that lifts when only the next span is loaded is reported | Before, this was found only for cantilevers | New warnings on continuous rafters and joists with light dead load | Proposed | - |

## What was compared

- Two 10 ft spans at 100 plf: 437.5 lb at an end with one span loaded, 375 lb with both, 62.5 lb up at the far end.
- A 12 ft span with a 4 ft overhang at 53.3 plf: 320 lb and 284.4 lb at the back.
- The same joist on a girder: the girder's reaction is 0.7 of each.
- If the first joist above bears 2 ft past the end of a 10 ft girder, its -62.5 lb reaction puts 12.5 lb down at the girder’s far support. The same result holds through a post.
- A framed floor: 22.28 lb lifted off the back wall by 3 ft of live load past the front one.

An independent two-element beam stiffness calculation gave the same end
reactions as the hand example. When the path gives a receiving beam a
signed reaction range, each load effect is checked with the end of the
range that increases it. In a 10 ft simple girder with live reactions of
−62.5 to 437.5 lb at 2 ft and −30 to 0 lb at 8 ft, the near support varies
from 56 lb up to 350 lb down. With patterns off, the all-span reactions of
375 lb and −20 lb give 296 lb there. External loads remain signed, with
ordinary span patterning unless the input states a reaction range.

Not covered: wind and earthquake cases, patterns inside a supplier's truss
reactions, and deflection.

Engineering review status: none recorded.
