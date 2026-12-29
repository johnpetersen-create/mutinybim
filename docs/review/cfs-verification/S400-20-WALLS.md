# S400-20 walls: which force each part has to hold

Written 2026-12-29, before any of it is built. S400-20 is still refused. This
page says which clause sets the force on each part, how the force gets there,
and which walls the rule fits. It is a reading of AISI's published text, which
is copyrighted and not quoted. Nobody else has checked it.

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

| Part | Force along its path | Does the finish add to it? | Clause | Status |
| --- | --- | --- | --- | --- |
| Strap end: weld or screws, strap side | S | Not by the load path. The strap's force ends here | E3.4.2 lists it with the rest, which read plainly gives W. Its commentary speaks of the strap's expected yield. E3.4.1(a) sizes the weld or the net section by the strap alone | **Open.** Neither is built |
| Gusset or corner, where the strap lands | S from the strap. The finish's own force goes into the track and chord beside it, not through the plate | Only if finish is fastened to the plate | as above | **Open**, with the strap end |
| Chord, compression | W, as overturning over the wall's length, with gravity | Yes. The finish's shear overturns the wall as the strap's does | B3, E3.4.2 | Settled: W |
| Chord, bending from a strap on one face | The strap's vertical pull, half the stud's depth off center | By the load path no: the finish has its own offset, on its own face | E3.4.2 asks for eccentricity and gives no force for it | **Open.** W's vertical force is the safe side for a strap on one face |
| Chord, bending from frame action, past 1.9 times as tall as long | The frame at the wall's expected strength | The clause says the wall's | E3.4.1(b) and its note | W by the text. How a finish shares with the frame isn't stated |
| Hold-down and its anchor | W, less the least gravity | Yes | B3, E3.4.2 | Settled: W |
| Track to foundation, shear | W | Yes. Both paths end in the track | B3, E3.4.2 | Settled: W |
| A device tying the strap straight to the foundation, where the track can't take the shear | The strap's horizontal pull | Not through the device. The finish's share stays in the track and has to be held there | E3.4.1(d), E3.4.2 | **Open**, with the strap end. Not an input today |
| Collector and top track | W: what the wall can draw from the floor | Yes | B3, E3.4.2 | Settled: W. The strap calculation has no collector input yet |
| Diaphragm and its chords | The building code's load | No | B3's note, F2.3 | Outside this calculation |
| Foundation | The seismic load, without overstrength | No | E3.4.3 | Outside this calculation |

Every force from S or W stops at the load with overstrength.

**What is planned for the strap end.** Show both forces, S and W, each named, and
report the strap end as not checked when the stated strength lies between them.
At or over W, both readings pass. Under S, both fail. That needs no choice
between the two, and it doesn't quietly add finish to a connection.

This matters most on a bare wall. W counts 0.2 of nominal for a finish that isn't
there, which asks 18% more of a Grade 50 strap's weld than the strap can deliver.

**One face or two.** The finish's strength is stated for the whole wall, both faces
added. What one strap's end carries is S shared among the straps in tension.

## Sheathed walls

E1.3.3 and E2.3.3 divide by the table's nominal strength per foot, before any
reduction. Where the wall's own strength is less than the table's, the text and
the wall don't agree on what the factor multiplies.

| Wall | S400-20 | Why |
| --- | --- | --- |
| Wood panels, Type I, blocked, no more than twice as tall as long, one face | **Can be built.** (1.1 x table + finish) / table, at most 1.8, finish at least 0.1 of the table's | The wall's strength per foot is the table's |
| Gypsum or fiberboard | **Can be built.** 1.5, as in S400-15 | E6.3.3 has no finish in it |
| More than twice as tall as long | Not covered | Strength falls with the shape. The factor's divisor doesn't |
| Unblocked | Not covered | The same, by the unblocked factor |
| Type II | Not covered | The same, by the opening factor. Which lengths the finish acts on isn't stated |
| Both faces sheathed | Not covered | Whether the divisor is one face or both isn't stated |
| Steel sheet | Not covered | E2.3.3 names the wood panels' table. Its commentary names the steel sheet's |
| Steel sheet by the effective strip method | Not covered | The strength is typed in from a table. The method isn't worked out here |
| Different materials on the two faces | Not covered in either edition | The input takes one material |

"Can be built" is not built. Both are refused today, by name.
`sheathedNotSettled` in `cfs-edition.ts` holds the refusals, and
`cfs-edition.test.ts` checks them, except the last two rows, which have no input.

Reading the divisor as the wall's own reduced strength would give a larger
factor times a smaller strength. The finish's share is the same in pounds either
way. The bias of 1.1 falls with the wall. That may be what is meant, and the text
doesn't say it.

## What has to be told

A seismic S400-20 wall of straps, wood or steel sheet needs `finish`: its mean
shear strength per foot with a source, or `kind: "none"` with a source. Leaving
it out is refused. The least value in the clause is not used silently, because
a wall somebody finishes later is not a bare one.
