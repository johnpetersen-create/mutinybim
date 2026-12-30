# S400-20 walls: which force each part has to hold

Written 2026-12-29. Strap and sheathed walls are worked out under S400-20, by
themselves and in a model. This page says which clause sets the force on each part,
how the force gets there, and how the rule is applied to walls the text doesn't
settle. It is a reading of AISI's published text, which is copyrighted and not
quoted. Nobody else has checked it.

## Strap walls

The rule has two steps:

1. **B3 and E3.4.2 name the parts.** Everything but the strap itself: collectors,
   the strap's connections, chords, hold-downs, anchorage and the rest. Each
   takes the force that goes with the *system's* expected strength, and never
   more than the load with overstrength.
2. **E3.3.3 gives that strength.** The strap's expected yield plus the finish, over
   the strap's nominal strength, at most 1.8. The finish counts for at least 0.2
   of nominal, even on a bare wall.

S400-15 has the same first step. Its second is the strap's expected yield alone,
so one force served every part. With the finish added there are two:

- **S**, the strap's own: its expected yield. A strap can't pull harder than that.
- **W**, the wall's: S plus the finish's share, as shear on the wall.

A finish is fastened to the studs and tracks along their whole length. It pushes
on them directly and never passes through the strap. So the two part company at
the strap's ends, and come together in the chords and anchors.

| Part | Force along its path | Does the finish add to it? | Clause | Built as |
| --- | --- | --- | --- | --- |
| Strap end: weld or screws, strap side | S | No. The strap's force ends here | E3.4.2 lists it with the rest, which read plainly gives W. [Why it is S](#the-straps-own-ends) | S. W is shown, with a caution where the stated strength is under it |
| Strap's net section | The strap's expected yield | No | E3.4.1(a) | As in 2015: expected rupture over expected yield |
| Gusset or corner, where the strap lands | S from the strap. The finish's own force goes into the track and chord beside it | Only if finish is fastened to the plate | as the strap's end | Not an input. Named as outside |
| Chord, compression | W, as overturning over the wall's length, with gravity | Yes. The finish's shear overturns the wall as the strap's does | B3, E3.4.2 | W |
| Chord, bending from straps on one face | The vertical pull, half the stud's depth off center | It has its own offset, on its own face | E3.4.2 asks for eccentricity and gives no force for it | [W's vertical force, all on the straps' face](#straps-on-one-face) |
| Chord, bending from frame action, past 1.9 times as tall as long | The frame at the wall's expected strength | The clause says the wall's | E3.4.1(b) and its note | W. How a finish shares with the frame isn't stated |
| Hold-down and its anchor | W, less the least gravity | Yes | B3, E3.4.2 | W |
| Track to foundation, shear | W | Yes. Both paths end in the track | B3, E3.4.2 | W |
| A device tying the strap straight to the foundation, where the track can't take the shear | The strap's horizontal pull | Not through the device. The finish's share stays in the track and has to be held there | E3.4.1(d), E3.4.2 | Not an input. Named as outside |
| Collector and top track | W: what the wall can draw from the floor | Yes | B3, E3.4.2 | The force is given. No strength is asked for |
| Drift | The stated shear | No | E3.4.1 commentary | As in 2015 |
| Diaphragm and its chords | The building code's load | No | B3's note, F2.3 | Outside this calculation |
| Foundation | The seismic load, without overstrength | No | E3.4.3 | Outside this calculation |

Every force from S or W stops at the load with overstrength.

### The strap's own ends

They are checked for S, the owner's decision of 2026-12-29 (CFS-P2-05).

- **Load path.** A strap can't pull on its weld harder than it yields. The finish
  never passes through that weld.
- **S400-20.** The text lists strap connections among the parts that hold the
  wall's expected strength. Its commentary, on the same clauses, speaks of the
  strap's expected yield.
- **S400-26, as clarification only.** Its foreword lists the strap connection's
  force among what it clarifies, and E3.3.3 now gives those connections the
  strap's factor with no finish. No code this program covers refers to that
  edition, and no result cites it as the governing standard.

The plain reading of the text still gives more. On a bare wall it counts 0.2 of
nominal for a finish that isn't there, 18% more on a Grade 50 strap's weld than
the strap can deliver. So a result shows both forces, and says so where the
stated strength lies between them. That is a caution, not a failed check.

### Straps on one face

The straps pull at one face of the chord, half its depth from the middle. The
finish pushes at a face too, and which one isn't an input. The chord is bent by
**all of W's vertical force at half the depth, on the straps' side**.

This can't be exceeded by any split of the finish between the two faces: finish
on the other face pulls the other way. It is up to 64% over the strap's own
moment for a Ry of 1.1, and further over the real one where the finish is all on
the far face, since the two then partly cancel. The force from a story above comes down the chord and isn't counted as off
center. Straps on both faces are taken as balanced. Finish on one face alone
would still push off center there, and the result says that it isn't counted.

### The wall's lean

S100 C1.2.1.1 grows a moment two ways: for the member's own bow (B1) and for the
story leaning (B2). The program has B1 only, in both editions. B2 needs the
story's whole gravity load and stiffness, which aren't inputs.

So every seismic strap wall says how the lean gets into its shear, **under 2015 as
well**: it is in there, or a B2 with its source multiplies it. Until then the wall is
incomplete. Under 2020 every wall says it. [The rules](SWAY.md).

**One face or two.** The finish's strength is stated for the whole wall, both faces
added. What one strap's end carries is S shared among the straps in tension.

## Sheathed walls

E1.3.3 and E2.3.3 give the wall's expected strength as a factor times its nominal
strength: 1.1, plus the finish over the nominal strength per foot, from 1.2 to 1.8. The
parts are those of the strap wall (B3, E1.4.1.2, E2.4.1.2), and each holds that
strength or the load with overstrength, whichever is less.

On a blocked Type I wall, sheathed on one face and no more than twice as tall as
long, that is the whole rule. On other walls the text leaves one thing open: which
strength per foot the finish is divided by. The program divides by **one face of this
wall after every reduction**, the least of the candidates:

| Wall | Wall's strength per foot | Divisor | Against the equation as printed |
| --- | --- | --- | --- |
| Type I, blocked, up to 2 to 1, one face | the table's | the table's | The same |
| Past 2 to 1 | table x 2w/h | the same | Up to twice the finish's share, at 4 to 1 |
| Unblocked steel sheet | table x 0.70 | the same | 1.43 times the finish's share |
| Type II | table x opening factor, over its full-height lengths | the same, for the most slender length | More by the opening factor |
| Both faces sheathed | twice the table's | one face's | The same factor, so the finish counts twice |
| Gypsum or fiberboard, any | - | - | 1.5, no finish in it (E6.3.3) |

**Why that is a sound capacity design and not only a smaller number.** The clause
itself applies its factor to the reduced strength, `Vn`. Its commentary says the
reduction for narrow walls agrees with tests. In pounds, dividing the finish by the
reduced strength counts all of the finish that is there and none of it as reduced. So
the result is never under the equation as printed, and never over 1.8, where the
clause stops it. A result says when the two differ and prints both.

What it doesn't settle: whether an unblocked or perforated wall can be much stronger
than its reduced nominal strength. The clause puts no more on it, and neither does
the program. CFS-P2-17.

- **Type II.** The shear per foot is the expected strength over the opening factor
  times the full-height lengths (E1.4.2.2, E2.4.2.2). That gives a chord or hold-down a
  whole segment's strength, not the reduced one. A note there still says that the
  expected strength *is* the load with overstrength, as earlier editions had it. The
  lesser of the two is used, which B3 allows, and the result says so.
- **Steel sheet.** E2.3.3 names the wood panels' table for its nominal strength. Its
  commentary names the steel sheet's, with a bias and a least finish of their own that
  give the same 1.1 and 0.1. It is read as a wrong table number. CFS-P2-18.
- **A second face of another material** is stated as finish, at its mean strength. The
  commentary takes the sum of both faces as a reasonable upper limit. It adds nothing
  to the wall's own strength.

| Not covered, in either edition | What happens |
| --- | --- |
| Unblocked wood panels and fiberboard | Refused: the standards give no strength |
| Type II of gypsum or fiberboard | Refused, as the standards do |
| Steel sheet by the effective strip method | Its strength can be typed in with its calculation as the source |
| Openings inside a Type I wall | Named as outside: force transfer around them isn't worked out |
| Drift of Type II, unblocked, gypsum and fiberboard walls | Not checked, unless a test or analysis of the wall is stated. The standards have no equation |
| Two sheathing materials counted together as strength | One material is taken |

## What has to be told

A seismic S400-20 wall of straps, wood or steel sheet needs `finish`, alone or as a panel: its mean
shear strength per foot with a source, or `kind: "none"` with a source. Leaving
it out is refused. The least value in the clause is not used silently, because
a wall somebody finishes later is not a bare one. Every wall under 2020 also needs
`sway`, [how the building's lean gets into its shear](SWAY.md).
