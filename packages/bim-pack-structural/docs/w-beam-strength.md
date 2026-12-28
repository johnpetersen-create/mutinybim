# Standalone W-shape beam flexure and shear

`struct.w_beam_strength` is a standalone Structural add-on calculation based
on ANSI/AISC 360-22. It reads an explicit `struct.steel_sections`
`lookup_table` payload and returns a complete, incomplete, or unsupported
result. The `w-beam-strength-example` script shows the same explicit payload
through `ctx.calc`.

The supplied AISC 360-22 specification was checked for the cited equations
and applicability below. This source check is not a licensed design review.
No AISC table is reproduced here.

## Supported calculation

The calculation supports an intact, noncomposite, rolled W shape in major-axis
bending, with a simply supported single span. The caller must state the member
length, unbraced length, end rotation restraint, compression-flange lateral or
twist restraint at both ends of the unbraced segment, load height, material
`Fy` and `E`, and either LRFD `Mu`/`Vu` or ASD `Ma`/`Va`.
The required strengths are accepted as supplied; no load factors, combinations
or model-derived demands are inferred.
The caller supplies steel `E` and `Fy`; AISC 360-22 Table B4.1a specifies
`E = 29,000 ksi`, so a different value is refused. `Fy` remains an explicit
material input and is not inferred from the section designation.

Every catalogue property used is requested with property-specific verification
required. The section itself does not assign a steel grade. The check reports
the governing flexural limit state, available flexural and shear strengths,
utilizations, calculation steps, and source citations. Decisions use
unrounded values.

### Flexure

The flange ratio is `bf/(2tf)` (AISC 360-22 Table B4.1b, Case 10) and the web
ratio is the verified catalogue `h/tw` (Case 15). The compact/noncompact and
noncompact/slender limits are computed from the specified `E/Fy`:

- Flange: `λp = 0.38√(E/Fy)`, `λr = 1.0√(E/Fy)`.
- Web: `λp = 3.76√(E/Fy)`, `λr = 5.70√(E/Fy)`.

For a compact web and compact flange, F2 checks yielding and lateral-torsional
buckling (LTB). Yielding uses `Mn = Fy Zx`. The limiting lengths are
`Lp = 1.76 ry√(E/Fy)` and the F2-6 expression; between `Lp` and `Lr`, F2-2
uses the caller's explicit `Cb`, and above `Lr`, F2-3/F2-4 uses `Fcr Sx`.
LTB is inapplicable when `Lb ≤ Lp`, so `Cb`, `rts`, `J` and `ho` are not
required for that case.

For a compact web with a noncompact or slender flange, F3 uses the same F2 LTB
rules. Compression-flange local buckling uses F3-1 for a noncompact flange
and F3-2 for a slender flange, with `kc = 4/√(h/tw)` bounded from 0.35 to
0.76.

For a noncompact web, F4 checks compression-flange yielding (F4-1/F4-9/F4-10),
LTB (F4-2 through F4-8), and compression-flange local buckling (F4-13/F4-14)
when applicable. For the doubly symmetric W shape, `Sxc = Sxt = Sx` and
`FL = 0.7Fy`. The calculation obtains `hc = d − 2kdes`, `rt` from F4-11/F4-12,
and the compression-flange `Iyc` from the rectangular flange dimensions
`bf³ tf/12`; all source dimensions and `Iy` must have current property
verification. If the derived `hc/tw` falls outside the noncompact range
while the table reports a noncompact web, the check stops for review.
Per F4-5, `J` is taken as zero where `Iyc/Iy ≤ 0.23`.

Where both flange dimensions have verified evidence, the tabulated
`bf/(2tf)` must agree with them. A verified `kdes` also requires `h/tw`
to agree with `(d − 2kdes)/tw`, even within a single web class. Verified
`Ix` must agree with `Sx × d/2` so strength and service checks refer to the
same doubly symmetric profile. When the row also verifies area `A`, the
plastic modulus must satisfy `Zx ≤ A × d/2`. This follows from
`Zx = ∫ |y| dA` because every fibre lies within half the depth of the
plastic neutral axis. These cross-checks do not add required
columns to sparse strength tables. In F4 the total weak-axis inertia must
also cover the contributions of both equal flanges. These checks allow
for rounding to three significant digits. A conflict withholds the result.

If `Lb > Lp`, explicit `Cb` is mandatory. It is not estimated from a moment
diagram. The caller must identify restraint at both ends of the unbraced
segment and state that load is applied at the shear center; destabilizing
load-height effects are outside this check. For the supported doubly symmetric
W case, the F1-1 moment-gradient expression yields `1 ≤ Cb ≤ 5`.
Its numerator is `12.5 Mmax`. The denominator uses absolute moments and
ranges from `2.5 Mmax` to `12.5 Mmax` for a positive maximum moment.
This range checks the stated method only. The engineer must verify the
factor against the moment diagram for the governing unbraced segment.
The upper bound is not a recommended input.

### Web shear

Shear follows G2.1, with `Aw = d tw` and `Vn = 0.6FyAwCv1`. With no transverse
stiffeners, the rolled-I branch G2.1(a) applies for
`h/tw ≤ 2.24√(E/Fy)`, with `Cv1 = 1`, `φv = 1.00` or `Ωv = 1.50`.
Otherwise G2.1(b) uses `kv = 5.34`, its `Cv1` limits, and `φv = 0.90` or
`Ωv = 1.67` (G1). Tension-field action (G2.2) is not used.

Flexure uses `φb = 0.90` for LRFD and `Ωb = 1.67` for ASD (F1). Ratios above
1.0 are reported as errors; the calculation still returns the numerical
check.

## Independent synthetic witnesses

The regression tests use fabricated, explicitly verified properties and
hand-calculated results. They are equation checks, not AISC section data or
engineering approval.

1. Compact W, `Fy=50 ksi`, `E=29,000 ksi`, `Zx=100 in³`, `Sx=90 in³`,
   `ry=2.5 in`, `bf/(2tf)=7`, `h/tw=44`, `Lb=8 ft`, `Mu=300 kip·ft`,
   `Vu=160 kip`: `Lp=105.966 in`, so F2-1 gives `φbMn=375 kip·ft` and
   utilization `0.800`. `Aw=12 in²`; G2.1(a) gives `φvVn=360 kip` and
   utilization `0.444444`.
2. Same synthetic section with `Lb=12 ft`, `Cb=1`: F2-2 gives
   `Mn=388.746258 kip·ft`, `φbMn=349.871632 kip·ft`.
3. Compact-web section with `bf/(2tf)=12`, `Lb=12 ft`, `Cb=1`: F3-1 gives
   `Mn=387.257416 kip·ft`, `φbMn=348.531674 kip·ft`.
4. Noncompact-web section with `h/tw=100`, `hc/tw=100`, `Iyc/Iy=72/145`,
   `Lb=10 ft`, `Cb=1`: F4-13 governs at `Mn=380.439487 kip·ft` and
   `φbMn=342.395539 kip·ft`. G2.1(b) gives `Cv1=0.6121774`,
   `φvVn=91.238923 kip`, and at `Vu=70 kip`, utilization `0.767216`.

## Explicit refusals and current boundary

Missing or unverified properties, a missing applicable `Cb`, an invalid
catalogue payload, and nonrepresentable results return incomplete results.
The following cases return unsupported results:

- Non-W sections, minor-axis bending, slender webs (F5), and modified
  sections such as openings or cuts.
- Composite action; axial force, torsion, or other simultaneous actions;
  support conditions other than the stated simple span; unrestrained supports;
  unbraced segment ends; unknown or destabilizing load height.
- Transverse web stiffeners and tension-field shear strength.
- System stability, second-order effects, local member buckling outside F2/F3/F4,
  connections, bearing, deflection, load generation and load combinations.

No real AISC workbook property is verified by this feature. The real catalogue
remains unverified until an engineer records matching property-level evidence.
The synthetic script's evidence is illustrative only.

## Checking an assigned member

`struct.w_beam_strength_model` checks the beam's effective `struct.section`.
The beam, its level and any referenced type must still exist. The check
requires a straight horizontal axis at fixed elevation with no roll. A
catalogue designation alone cannot establish the properties of an imported
outline or a custom section defined on the member or its type. Both require
separate review even if the external catalogue contains the same name.
A recognized steel profile governs over stored drawing dimensions. Explicit
member or type dimensions without a resolved profile prevent automatic
assignment, as does a non-line placement with stale flat endpoints.

For names in the Structural drawing catalogue, both model-linked checks
compare verified depth, web thickness, flange width and thickness, and
weight per length with the profile the model would use. A disagreement
beyond printed precision makes that candidate incomplete. Resolve the
discrepancy before sizing or assigning it. The drawing catalogue supplies
no missing engineering evidence. Standalone calculations still use the
explicit catalogue alone.

The modeled length is the distance between the beam axis endpoints. Supply
that distance in feet as `member_length_ft`. A mismatch beyond floating-point
roundoff withholds the result. The check never infers a clear span between
bearing faces, an analytical support span or an effective buckling length.
Review `struct.steel_connectivity` separately for modeled end connections.
A passing member calculation does not establish a load path or verify bracing.
For a separately idealized member use `struct.w_beam_strength` and state its
analysis assumptions. In both checks the caller supplies the governing
laterally unbraced length `Lb` independently. Verify the actual restraint
locations and the applicable moment diagram before relying on a result.

## Model-linked candidate design and section application

`struct.w_beam_design` combines the standalone strength checks with explicit
live and total elastic deflection checks for the beam's placed model span.
The calculation uses plan length and major-axis stiffness. It requires a
horizontal beam at fixed elevation with no section roll. A slope, surface
binding, top-level tie, roll, stored section outline or custom section
definition prevents automatic selection and application. Only a deliberate manual override in this workflow
can replace a stored outline. Verify the profile and quantities before approving
that replacement. A manual assignment performs no strength check.
It requires an explicit lookup-table payload, verified section weight and
strong-axis inertia, `Fy`, `E`, unbraced length, restraint declarations,
LRFD/ASD required strengths, a self-weight factor, all service load cases, and
caller-selected live and total `L/Δ` limits. It does not infer load
combinations, service loads, missing occupancy loads, bracing, or criteria.
The dead service load supplied by the caller must exclude the candidate's own
weight; the candidate weight is added once to total service load and once to
the explicitly factored strength demand.
If service loads act within the span and both required strengths excluding
self-weight are zero, selection is withheld until the demands are reviewed.
A self-weight-only check remains available for an otherwise unloaded beam.

The calculation evaluates only the supplied candidate designations (or every
W row in the explicit table when none are listed). It distinguishes verified
passing, verified failing, and unevaluable candidates; an unevaluable
candidate is never treated as a failure. A passing candidate is reported as
the **proven lightest** when every unevaluable candidate has a verified weight
greater than the passing candidate. If an unevaluable candidate has unknown
weight or a weight no greater than the best verified pass, that pass is
reported only as a **provisional recommendation**. A provisional result has no
selected designation and cannot be applied by the assignment command. The
result includes the status and diagnostic for every rejected or unevaluable
candidate. “Lightest” is limited to the supplied candidate set and supported
check scope. No solution is reported only when every supplied candidate is
evaluable and none passes.

`struct.set_w_beam_section` stages initial assignment, explicit
re-optimization, or an engineer-selected override through an ordinary
approval-controlled edit. The command only accepts a modeled steel beam
and a wide-flange designation available in the Structural drawing catalogue.
Other catalogue rows can be evaluated without assigning them to a member.
The command sets the section and sizing record together through
`set_element_values`, subject to the same write restrictions and section
resolution as an edit in the inspector. Initial assignment refuses an existing section or
sizing state. A legacy beam name that resolves to a catalogue W section counts
as an existing section. Re-optimization and manual override require the section seen in
the preview. For proven automatic selection and re-optimization, the command
re-evaluates the complete explicit design input against the current beam and
requires that the requested designation is still selected. Provisional
recommendations are refused. A manual override is separately recorded as
engineer-selected. Recalculation is read-only and cannot replace that section;
only a separately proposed and approved re-optimization can change it. The
example integration test follows the core check → preview → `bim_apply_output`
path and asserts the section in the resulting model. That local test uses the
example runner's approval adapter; it does not attest to a live human approval
dialog.

The `w-beam-design-workflow` example creates one fabricated beam and catalogue
row, runs the model-linked calculation, then stages its result for normal
approval. It is a runnable script demonstration, not engineering data or a
design.

## Workflow limits

- Required strengths remain explicit inputs. Model-derived LRFD/ASD load
  combinations and load-path demands are not implemented.
- The only design input derived from the model is the beam's identity and
  geometric span. The caller supplies the catalogue payload and candidate list,
  `Fy`, `E`, unbraced length and applicable `Cb`, all restraint declarations,
  LRFD/ASD required strengths, the candidate self-weight coefficient,
  dead/live/equipment service cases, a completeness assertion, and live/total
  deflection limits. Service loads are never converted into strength demands.
  The calc checks that the self-weight coefficient is finite and positive, but
  does not validate its load-combination source or the provenance of supplied
  required strengths. Zero service load is meaningful only when the caller
  knows the applicable case is genuinely zero and marks the cases complete.
  The calc cannot determine that from the model: the completeness flag is a
  caller assertion, and unknown or incomplete modeled loads must be passed as
  incomplete.
- Candidate self-weight is added once to the total service case and once to
  the strength demands using the explicit caller coefficient. Caller-supplied
  dead service load must exclude candidate self-weight.
- Script previews are pinned to the model revision used by the host. The normal
  apply transaction can reject a stale preview if the model changes before
  approval. The catalogue, loads, factors, restraints, and criteria are explicit
  caller inputs, not revisioned model records; callers must resubmit and review
  them when they change. The current read contract cannot pin a library-table
  revision.
- Initial selection is available only through an explicit script or command.
  The kernel has no general beam-created or beam-property-changed hook through
  which an add-on can safely run sizing automatically.
- Inspector and schedule results cannot resolve a project-over-firm section
  table or pin its revision because their current read contracts expose no
  library resolver or revision. Calculation sheets receive numeric
  `CalcTable` data, which does not preserve typed steel-property provenance.
- Reoptimization is never automatic. A person must explicitly rerun the calc,
  review the proposal and approve its edit. Other direct kernel edits can
  change beam properties without invoking Structural sizing.
- Real imported catalogue properties remain unverified. The command and calc
  refuse to use them until each required property's provenance-bound evidence
  is explicitly reviewed and recorded.

## Kernel integration questions for Kenny

The standalone calculation and explicit script path need no kernel changes.
Library-backed Inspector access is blocked by the current field contract:
`FieldReadContext` exposes model elements and display units, with no resolved
firm/project library tables or table revision. The calculation-sheet builder
receives only `ModelState` and a template request. Its evaluation context can
read a `CalcTable`, but that table is a numeric matrix; it cannot preserve the
steel `lookup_table`'s designation-keyed rows, property evidence, or provenance
identity needed for verified structural calculations. Schedules use field
readers and have the same library-context limitation.

**Architecture decision requested:** should the kernel expose a shared,
read-only library resolver to field and calculation-sheet extension contexts,
providing the selected project-over-firm `LookupTable` plus a stable source
revision for cache keys and issued-sheet pins? If so, what revision identity
and invalidation contract should add-ons rely on? Until that boundary is
approved, this PR keeps catalogue input explicit and does not add a parallel
Structural settings store or library-backed Inspector, schedule, or sheet.

**Automatic-sizing decision requested:** should the kernel add a generic,
approval-staged post-edit proposal hook for add-ons? It must run after every
supported beam-create and relevant property-edit path, including generic
`set_element_values`, `set_element_type`, import, and scripted beam creation;
carry the changed model revision and affected element IDs; and submit a
proposal to the existing approval/apply transaction without directly mutating
the model. The hook also needs recursion prevention, dependency invalidation,
actor/approval semantics, and a stable record of the sizing inputs the
proposal read. The existing `COMMAND_POINT` dispatches only when a script or
user invokes a command, while `registerEditHook` is internal and is not a
published add-on extension contract. These lifecycle gaps prevent safe
automatic initial sizing. Until Kenny chooses that shared contract, sizing
remains explicit; no polling, hidden mutation, or parallel event system is
introduced.
