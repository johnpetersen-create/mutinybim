# Thermal OpenFOAM worker

Run `node --import tsx --test tools/room-cfd/thermal-foam.test.mjs` from the repository root with Foundation 14 sourced. Without that environment only the parser tests run. The caller owns human approval, total budget, cancellation and isolation. Run inside a disposable worker with no project-write privileges.

This internal adapter uses the Foundation 14 fluid module and Boussinesq equation of state for dry room air. The default flow is laminar. The [BIM turbulence option](room-rans.md) uses realizable k-ε RANS. The constants represent air near 300 K. The energy equation uses 1,005 J/(kg K) as the incompressible sensible capacity. Gravity acts along negative Z. The synthetic cavity uses slip side planes. Room walls have no slip. A null temperature insulates a patch. A fixed temperature already accounts for radiation absorbed at the wall. Pass only convective internal gains to the uniform volumetric heat source.

For an empty box, the worker runs blockMesh with the existing rectangular mesher. For a fitted room, it writes the connected fluid cells as a polyMesh. Both paths balance gravity at startup. Every candidate rewrites the thermal boundaries of the last accepted time and starts the solver from there. Only accepting the current trial advances the restart cursor. Always dispose in a finally block.

A wall may be divided between adjacent thermal zones. Rectangles with
multiple wall segments use the fitted path. If the thermal compiler
subdivides a wall again, the mesh writer splits its exposed vertical faces
and inserts the same vertices in the top and bottom of each prism. This
preserves cell counts, volumes, terminal areas and the normal depth used
for Courant screening. Each subdivision must run from floor to ceiling.
Gaps, overlaps and mismatched winding stop the study. For a detailed
air loop, the compiler can also divide a shared wall in an otherwise
six-surface box. Check the selected zone in the compiled export. Reuse
its approved box grading and aperture cuts when writing these wall
faces. Keep dense playback only if every air cell remains in order.

With both native engines configured, exercise the paired synthetic rooms
with `RUN_SPLIT_ROOM=1 node --import tsx --test tools/room-cfd/air-loop-plan.test.mjs`.
This checks the aligned and offset controls, a shared wall split only in
the neighboring room, six-layer mesh quality and a four-layer coupled
minute with dense playback. This one-grid diagnostic cannot authorize
a field release.

Foundation 14 wallHeatFlux computes the sum of area times flux density for each patch. Its Q is positive into the fluid. The integrator checks Q against the mean and patch area and uses the implicit Euler end-of-step rule. It drops the initial sample and fails on missing, duplicate or off-clock data. The storage diagnostic uses reference density times volume times sensible capacity times the change in mean temperature. It is a Boussinesq sensible-energy check, with no claim of moisture, mechanical work or compressible energy closure.

The reference is G. de Vahl Davis, [Natural convection of air in a square cavity](https://doi.org/10.1002/fld.1650030305), 1983. At Ra = 1,000, Pr = 0.71 the mean hot wall Nusselt number is 1.118. The check uses two meshes and two substeps, compares the final 2 s after 12 s of settling, and requires both walls to balance. Passing this small laminar problem cannot qualify turbulent room flow, a diffuser or HVAC performance.

For wall sensitivity set layers to 4 or 6. Each side has a graded band up to 0.12 m thick, with the fitted terminal exception below. Core spacing comes from the room grid. Each axis gains twice the layer count. The worker applies the 50,000-cell cap to the refined mesh and uses the local cell volumes for the mean and the cell elevations for hydrostatic initialization. The pressure reference is a fluid cell. A uniform grid can give similar room temperatures but very different wall fluxes. Compare the transfers as well as mean temperatures before release.


## Fitted room grid

The host fits the Cartesian grid to each room vertex, solid
boxes and automatic terminal edges. Each interval between consecutive
planes uses enough cells to meet the requested maximum width. Four or six
graded layers split each outermost end cell along each axis. The cell and
playback budgets include the entire indexing grid before clipping. Internal
cuts have the core spacing. Repeat at a smaller requested width to check
sensitivity near partitions, furniture edges and reentrant corners.

A diagonal room uses up to 64 plan vertices and vertical walls between
a level floor and lid. The kernel intersects each horizontal cell with
the footprint. Extrude its counterclockwise polygon through the layer.
For a prism of area A and height h the volume is Ah. A wall edge of
length L contributes Lh, measured along the edge. Only opposite, matching
edges join columns. Refuse split cells or disconnected rooms. A partially
covered terminal fails the free-area check. Keep terminals on supported
axis-aligned faces and verify furniture boxes. Scheduled door and window
bands can follow a diagonal wall. See [fitted openings](dynamic-openings.md#fitted-openings)
for the surface area and orientation checks.

For fitted model terminals, use at most half the outermost core cell
and at most 0.24 m per wall band. Keep all jamb, terminal and solid planes.
For a band of depth b, n layers and total expansion E, set the geometric
ratio to r = E^(1/(n−1)) and the first width to b(r−1)/(r^n−1).
E is 2.25 with four layers and 1.5 with six. With 0.5 m end cells this gives
first widths of about 38 and 32 mm. Applying a large growth ratio at every
layer can instead collapse the wall cell and exhaust the air step budget.
These bands resolve the gradient only to the extent demonstrated by the
refinement comparison. Check the physical wall treatment independently.

Clipped prisms use corrected surface-normal gradients and Laplacians.
Rectangular rooms using the turbulent air-loop model also bound wall
expansion to 2.25 on the four-layer grid and 1.5 on the six-layer grid.
Each wall band fits within half a nominal core cell, 0.24 m and the
nearest required port edge. The review and worker compute the same
widths. An incompatible cut or an excessive Courant peak still stops
the run. The orthogonal mesh uses one outer loop and two pressure
correctors. Both solves use absolute pressure tolerance.

For angled rooms with fitted terminals the transient PISO configuration
uses one outer loop, two pressure correctors and one extra non-orthogonal
correction per corrector. Other angled rooms retain two outer loops and
two extra corrections. Intermediate pressure solves require a tenfold
residual reduction or absolute convergence. The last solve of each loop
requires absolute residual at most 1e-10. Reject missing passes or an
iteration limit. See the Foundation 14
[finite volume schemes](https://doc.cfd.direct/openfoam/user-guide-v14/fvschemes).
Grading remains on the outer Cartesian planes. Thin prisms near a corner
can force shorter timesteps or fail mesh quality checks. Review core and
wall sensitivity before relying on any result. Never enlarge the approved
step budget automatically.

Following the [OpenFOAM Foundation 14 mesh description](https://doc.cfd.direct/openfoam/user-guide-v14/mesh-description),
write each shared face once, oriented from its lower-numbered owner to its
neighbour. Exterior face vertices wind out of the air. Retain the active
cells in increasing X-fastest index order. A cell removed by overlapping
obstructions is subtracted exactly once. Reject disconnected air regions,
blocked ports, entirely covered thermal faces and a failed checkMesh.

Check every gross thermal area against its matching floor, roof or wall.
Integrate the measured flux over the exposed solid area, excluding
terminals and any area covered by an obstruction. The integrated watts
replace convection on the whole EnergyPlus surface. Obstruction faces
have no slip and zero temperature gradient. Reject nonzero obstacle heat.
Both engines use the same net air volume for sensible storage.

Run `RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/domain-grid.test.mjs`
with the Foundation 14 environment and EnergyPlus 26.1 Python API. The
worked L-shaped room has 7 m² of floor at 2.5 m height and a 0.25 m³
cabinet. Its core grid has 138 active cells of 0.125 m³ each, for 17.25 m³.
The native test checks a short two-way window, separate from the complete
reference, refinement and publication protocol.

The bevel regression cuts a 1 m by 1 m triangle off a 3 m square and
retains the same cabinet. Its 8.5 m² floor leaves 21 m³ of air. Two
triangular prisms per layer each hold half a regular cell. The diagonal
wall contributes 2.5√2 m² to the thermal envelope.
