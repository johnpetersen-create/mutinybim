# Decisions: roof uplift and overturning

The choices behind how roof uplift and shear wall overturning are carried to the ground. The rules are in `packages/bim-pack-structural/src/roof-uplift`; the tests are the `roof-uplift-*` files there and in `packages/bim-first-party/__tests__`. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| UPL-1, 2026-12-26 | The engineer states net uplift; nothing derives it | The brief asks for engineer-supplied loads and to keep wind generation apart. Rejected: a pressure from wind speed | One more input per roof | Superseded by UPL-7 | - |
| UPL-2, 2026-12-26 | Use the gravity path as it is | One path to review, not two. Rejected: a separate uplift model that could disagree | A roof carried by nothing in gravity has no uplift path either | Proposed | A tension-only path is needed |
| UPL-3, 2026-12-26 | No spreading along a wall | Safe for the ties. Rejected: spreading through plates, which needs their strength checked | Some ties larger than strictly needed | Proposed | Plate design is added |
| UPL-4, 2026-12-26 | Resisting dead load is its own statement, none by default | Using a rounded-up dead load would hide uplift | Net forces are high until it is stated | Proposed | - |
| UPL-5, 2026-12-26 | Truss uplift works only on the supplier's basis | Rejected: converting between allowable and strength level | The set has to use the supplier's basis | Proposed | Suppliers' data states both |
| UPL-6, 2026-12-26 | Overturning and roof uplift are not added | The two come from different load cases and act over different lengths; adding them by rule could be wrong either way | A warning instead of a number | Superseded by UPL-8 | - |
| UPL-7, 2026-12-26 | Work out the pressure from a stated site and a stated coefficient | The method is arithmetic; the coefficients are in ASCE's figures. Rejected: copying the figures, or one simplified pressure | The engineer reads and cites each coefficient | Proposed | A license to include the figures |
| UPL-8, 2026-12-26 | Add overturning and roof uplift only in pairs the engineer states | Adding every maximum could combine winds that never blow together. Rejected: adding none, or all | An unpaired set still only warns | Proposed | Pairs can be derived from wind direction |
| UPL-9, 2026-12-26 | Share overturning to the chords by lever rule | Checked by hand. Rejected: a stiffness model | Not for walls whose chords are far from their ends | Proposed | - |
| UPL-10, 2026-12-26 | Check reversed members at allowable stress to NDS 2018 only | The other edition isn't in the repository. Rejected: converting stress levels | A strength-level lateral set is refused | Proposed | Another NDS edition is added |
| UPL-11, 2026-12-26 | A footing resists uplift with its own weight and the soil on it, alone | Rejected: counting a neighbor or slab nobody designed for it | Some footings read short | Proposed | Shared footings are wanted |
| UPL-12, 2026-12-26 | An unchecked link is "not resolved", never passed over | The owner's brief | Most reports start incomplete | Proposed | - |
| UPL-13, 2026-12-27 | Wind pairs come only from a stated method and direction | Rejected: guessing from the names of cases | A direction nobody states leaves the path unresolved | Proposed | Cases carry direction elsewhere |
| UPL-14, 2026-12-27 | Dead load is taken off each stud line's own pull first, and only the rest holds a chord | Rejected: using it at both, which counted it twice | Chord demands are higher than before | Proposed | - |
| UPL-15, 2026-12-27 | A pull uses at most 12 in. of wall on each side for weight | Half the widest stud spacing: a judgment, not a code value. Rejected: the whole wall on one post, as before | More net uplift at posts | Proposed | A stated load spread is wanted |
| UPL-16, 2026-12-27 | The depth of the floor is added to overturning here | A story's shear acts at its deck. Rejected: the lateral report's figure as it is | This report and the lateral report differ by a few percent; the lateral report is the lower | Proposed | The lateral report adds it |
| UPL-17, 2026-12-27 | Tornado loads leave the path unresolved, and are never worked out | ASCE 7-22 chapter 32 was not read | Some sites can't be resolved | Proposed | The text is available |
| UPL-18, 2026-12-27 | Panels take uplift to the bolts by SDPWS 4.4.1, never to the hold-downs | The standard gives no such route | Uplift gathered without stated ties or panels stays unresolved | Proposed | A cited method exists |
| UPL-19, 2026-12-27 | A bottom plate passes only by its detail, with none of the exceptions | NDS 2018 3.8.2. Rejected: a stress check | Small washers fail | Proposed | - |
| UPL-20, 2026-12-27 | An I-joist bent upside down needs its maker's own values | Rejected: its ordinary values | Refused without them | Proposed | - |
| UPL-21, 2026-12-27 | Footings act as one body only where a joint is stated and holds | Rejected: assuming they are cast as one | Otherwise each is checked alone | Proposed | The joint itself is designed here |
| UPL-22, 2026-12-27 | A footing's own bending is checked only for a single rectangle | No checked method for other shapes | Shaped and joined footings stay unresolved | Proposed | A method is added |
| UPL-23, 2026-12-27 | A hold-down's strength without its anchor's doesn't settle the link | The anchor is a separate link | Some sets now read unresolved | Proposed | Anchor data is joined |
| UPL-24, 2026-12-27 | A strap seat nobody states is a note, not a stop | Not every strap has one | A seat can be missed | Proposed | Seats are made required |
| UPL-25, 2026-12-27 | A member over three or more supports is lifted as a continuous beam of one section on supports that don't settle, like its gravity load | Rejected: a simple span between its ends, which puts nothing on the middle support | Purlin and valley seats are joints that need a tie (`end: "between"`), and it is checked bent both ways | Proposed | Supports that give are wanted |
| UPL-26, 2026-12-27 | Over a support between its ends a member keeps the limit of its unbraced edge | There the squeezed edge is the top one, which the sheathing holds. Rejected: the higher limit, which needs that stated | Some members read closer to their limit than they are | Proposed | Top edge bracing is stated |
| UPL-27, 2026-12-27 | Wind-up loads added by hand to the gravity path are carried in every uplift case | The path doesn't say which way that wind blows. Rejected: leaving them out | A case can carry more than its own direction brings | Proposed | An added load names its direction |
| UPL-28, 2026-12-27 | Each bay of a continuous member is held to its own deflection limit; a tail, to twice its length | Rejected: the largest rise against the longest bay, which could pass a short bay beside a long one | The worst bay is named in the check | Proposed | - |

## Sources

SDPWS 2021 chapter 4 and the worked examples in the SDPWS 2015 Commentary; NDS 2018 3.8.2, 3.10.2, 3.10.4, 5.3.6 and 8.3.6.1. **Read in part, through a search extract:** APA SR-101C and SDPWS 2015 4.4. **Secondary sources only:** which buildings ASCE 7-22 chapter 32 covers, from a FEMA and NIST guide, ICC slides and NIST TN 2214. **Not read:** ASCE 7 itself, any I-joist maker's values for reversed load, and ACI on the strength of footings, which is typed. No table is included.

## What was compared

Published examples: the Commentary's C4.4.1-1 (524 lb/ft nominal, 262 lb/ft allowable) and SR-101C (583 lb/ft before the shear limit). Second methods written in the tests by the same agent: the whole house as one free body, a footing cut into 26,000 slices (within 1 percent), and a bed of springs under an L-shaped footing (within 2 percent). The rest is hand arithmetic.

## Known gap in the lateral report

The lateral system's own hold-down tension turns each wall about its base by the wall's height, and leaves out the depth of the floor over it. In the sample house that is 3 to 5 percent low. The roof uplift check adds it (UPL-16). The lateral report is unchanged and still leaves it out.

Engineering review status: none recorded.
