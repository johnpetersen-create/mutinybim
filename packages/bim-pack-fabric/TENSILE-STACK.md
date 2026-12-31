# Building tensile structures in MutinyBIM

Shade sails, tents, canopies and cable nets, from the shape of the cloth to the
footing that holds it down.

This is the plan behind `bim-pack-fabric`: what works today, what comes next and
where you could join in. It's a direction, not a schedule, and any part of it can
change when someone finds a better way. Progress and decisions live in the GitHub
issues and pull requests, not here.

## The idea

In most buildings the shape comes first and the forces come second. In a tensile
structure they are the same thing. The pull in the cloth sets the shape, the shape
sets how it carries wind and rain, and all of it ends as a few strong pulls on the
ground.

So one record sits in the middle, the **tension state**:

- which shape, and which load case
- where every point sits, and the pull in every cable or strip of cloth
- the force on each mast foot, stay anchor and held corner, with its position and units
- whether it balances, what went slack and what wasn't solved

Everything before it helps make that record. Everything after it reads it: masts,
footings, cutting patterns, the order you pull it up in. Move one corner 100 mm and
all of them change together.

**One rule matters most: every force on the ground comes from the same load case.**
The biggest pull in one storm and the biggest in another don't happen together.

```mermaid
flowchart LR
  A[Corners and site] --> S
  B[Cloth and cable] --> S
  C[Loads you give it] --> S
  S((Tension state)) --> D[Masts, stays, footings]
  S --> E[Corner fittings]
  S --> F[Cutting patterns]
  S --> G[Raising it]
  D & E & F & G --> H[Sheets, schedules, IFC]
```

## What works today

`fabric.force_density` finds the shape of a cable net and the pull on each corner.
`fabric.sail_to_ground` carries those pulls down pinned masts and stays, and gives
the force on every place that touches the ground. Showcase sheet `FAB-002` draws it
in plan and elevation and prints the forces, all from one case.

![FAB-002: one sail in plan and elevation, with a table of the forces it puts into the ground](../../docs/review/tensile/fab-002-metric.png)

Each drawing and table prints its load case and a mark made from the inputs. A
drawing that reads two cases is refused.

It is a cable net, not cloth. It knows nothing yet about stretch, wind, rain,
buckling or load factors, and says so on the sheet.

## The layers

| Layer | Here or already in MutinyBIM | Still open |
| --- | --- | --- |
| Site and brief | Terrain and site tools | Corner points with room to move, clearances |
| Shape | Cable nets by force density | Cloth surfaces, ridge and valley cables |
| Materials | Steel and concrete | Cloth stiffness both ways across the weave, strength, creep, cable data |
| Loads | A force you give at any node | Pressures you give over the surface, for wind and snow |
| Response | Nothing yet | Large movement, slack cables, wrinkles, pooling water |
| Supports | Masts and stays by statics; base plate, anchor rod and pad footing calcs | Mast buckling, ground anchors, a strength load case into the footing |
| Fittings | Nothing yet | Corner plates, clamps, turnbuckles and their travel |
| Cutting patterns | Flat pattern and DXF export, used for duct | Seam lines, flattening, shrink allowance, weave direction |
| Raising it | Moves: motion, clearance and cable limits | Pulling it up in stages, and the forces while it's half built |
| Paper and exchange | `FAB-001`, `FAB-002` and the calcs behind them | Sails as model elements, an anchor schedule, IFC |
| Life after | As-built and field evidence tools | Measured tension against design, when to re-tension |

## Built as whole slices

Each slice runs from cloth to ground to paper and is useful by itself. We'd rather
have one sail that goes all the way through than a perfect solver with nothing
attached to it.

1. **One sail, standing still.** Four corners, pre-tension only, two masts, one
   sheet. *This is the first pull request.*
2. **The same sail in real cloth.** A surface with edge cables.
3. **The same sail in wind.** You give the pressures. It reports movement, slack
   and the ground forces for each case.
4. **The same sail in rain.** Pour water on, find where it pools, and refuse when
   the answer won't settle.
5. **Cut it.** Seams, flat panels, allowance, DXF, and a marked length to prove the
   scale.
6. **Raise it.** Pull it up in order with Moves and check each half-built stage.

They don't have to happen in that order.

## Places to join in

Take one, take part of one, or bring your own. If you'd like company, open an issue
and say which one caught your eye.

**An evening**

- Draw a sail you know, such as a playground, a café patio or a bus stop, as a new
  case for the example. Odd shapes are the most useful: they find the bugs.
- Add a sail with three corners, or five.
- Load the middle of the net and print the sag beside the shape it started from.

**A weekend**

- Put the masts and stays in the model as real elements, so they show in plan, in
  3D and in IFC.
- An anchor schedule: every place on the ground, its force, for each load case.
- Three stays on a mast. Statics alone can't share a pull between three, so it needs
  their stiffness.
- A corner plate that takes the cable's pull and direction and checks its pin.

**A real project**

- Cloth instead of cables, checked against the soap film below.
- Cutting patterns from a curved surface.
- A solver for large movement that knows when a cable has gone slack.
- Raising a sail with Moves.

**No code needed**

- You rig, sew, install or engineer these for a living? Tell us what the sheet gets
  wrong, or what you'd need on it before you'd use it.
- Photos and drawings of a job you're free to share, with its measurements, make a
  better test than anything made up.

## How we know it's right

A tensile solver can look convincing and be wrong, so each slice brings an answer
someone can check by hand:

- **A triangle.** 3 kN sideways on a 4 m mast, with a stay 3 m out, puts 5 kN in the
  stay and 4 kN down the mast. It's in the tests.
- **The whole thing, from outside.** The forces on the ground add up to the loads on
  the net, in force and in moment. Every run checks it.
- **A cable, for slice 2 onward.** 1 m long with 10 mm of sag under 1 kN/m pulls
  12.5 kN: `T = (wL²/8s) √(1 + (4s/L)²)`.
- **A soap film, for real cloth.** The surface between two equal rings is a catenary
  turned about its axis, `r = c·cosh(z/c)`. It's a known shape to land on.

And it refuses rather than guess. A corner nothing holds, a mast with no height, a
stay that would have to push: no numbers come out, and it says why.

## Standards

ASCE/SEI 55-16, *Tensile Membrane Structures*, covers these in the US.
CEN/TS 19102:2023 covers the design of tensioned membrane structures in Europe.
Nothing here applies either one yet, and no factor in this add-on comes from them.
Anyone adding a check should work from the standard itself and cite the clause.
