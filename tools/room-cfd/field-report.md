# Inspect a room field report

A field report is a portable copy of one reviewed CFD study. Compare its model, room, case and revision with the current project before using it. The report has no model connection and cannot check for later changes. A downloaded copy can still be read after access changes. Keep it with the other protected study results.

## Read a section

- Start with the **XZ** section and move the Y slider to a cell layer. Switch to **YZ** for a side section or **XY** for a plan. Coordinates are in model metres, increasing right and up. The location label gives the absolute position of the layer center. The outline bounds the mesh. Blank cells are outside the solved air. Sections of fitted rooms use the actual cell values, without interpolation across a wall. It contains only the geometry represented by the solver.
- Choose **Air temperature** in °C or **Air speed** in m/s. Each scale stays fixed across all frames and sections of this study. Temperature runs from the coolest to warmest cell. Speed runs from zero to the maximum magnitude of the full XYZ velocity. For a uniform field the endpoints can coincide. Check both endpoints when comparing separate reports.
- Drag the time slider or use its arrow keys to visit saved frames. The time in seconds is the solver clock. Playback starts at the first saved solution. There is no invented starting frame. **Interpolated** labels a display time between solves. Press **Play** to advance and **Pause** to inspect. The speed selector changes playback only.
- Click the section or focus it and use the arrow keys. Read the selected model position, air temperature, three velocity components and speed. White dots mark occupied points in this layer. Select a point by ID to jump to the layer containing it. The reader uses that point's containing cell, so its requested coordinates can differ from the cell center.
- Select a terminal or opening band to inspect a cut through its center. Only faces intersecting the section are marked. A bright accent marks inflow, a pale mark shows outflow, and gray shows zero flow. The boundary list gives flow magnitude in L/s, inlet temperature in °C when provided and effective opening fraction as a percentage. Low and high opening bands may have opposite flow directions. Outdoor air in kg/s is the supplied system's outdoor component. It is already included in the conditioned supply.

## Read the limits

Temperatures are stored in kelvin. Velocities are stored in m/s and terminal volume flows in m³/s. The reader uses the actual spacing of each graded axis and the solver's X-fastest cell order. On an internal face the cell on the increasing side owns the point, as in occupied sampling. At a saved time the inspector returns the cell value. Between frames it linearly interpolates temperature and each velocity component, then calculates speed. Boundary settings are held over the interval ending at the next saved frame. Boundary changes can therefore coincide with a gradual change in the displayed interior field.

For fitted rooms, only the solved part of each prism contributes. The section clips temperature and velocity markers at the footprint. Choose an occupied point to inspect its physical cut. Marker locations remain fixed on these grids to prevent motion through walls.

For an empty box, the color map interpolates cell scalars bilinearly between centers, clamps to the outermost centers near walls and uses a bounded raster. For numerical comparisons read the cell values at solved times. The arrows use a midpoint step in the section's projected velocity field. They are reseeded as they age or leave the section. Direction indicates projected motion. Arrow length is capped for readability. These markers cannot establish a three-dimensional trajectory, outdoor-air source, contaminant clearance or occupant exposure. Fast events between saved frames can be missed. Increase sampling frequency and rerun within the study budget if needed.

## Data and safety

Only a successful, qualified host study can release fields through the operator command. The report projects the selected metadata, occupied locations, boundary settings and accepted cell fields. It excludes model elements, credentials, solver files and approval records. Use the operator's JSON results for heat balances, convergence checks and diagnostics. Before sharing, check the identifiers and exact coordinates in the report.

The operator report requires 2–256 frames with increasing times, at most 50,000 cells per frame and at most 500,000 samples across the window. The renderer accepts up to 128 occupied points and 64 terminal or opening records per frame. It embeds the data separately from executable code. No network requests, external fonts, browser storage or solver installation are needed to inspect the file. The content policy permits the embedded styles and playback module by hash. It cannot authenticate an edited copy.

Run the numerical, geometry, validation and offline output tests from the repository root.

```sh
node --import tsx --test tools/room-cfd/field-report.test.mjs
```

## Prepare and release a playback

1. The agent runs `room-exchange` for the current space and sets
   `playbackFrames` to a positive number of saved frames per interval.
   Zero in the example omits the option. In a direct call to
   `thermal.planRoomExchange`, omit it to leave capture disabled.
   For example, 20 frames over one 60 s interval with 1,000 base steps
   writes the final run every 100 refined steps, from 3 s through 60 s.
2. Review the timetable, model revision, release scope and number of
   samples. The protected case must independently specify the same
   `playbackFrames`. The request needs 1–32 frames per interval dividing
   twice the base step count, 2–256 frames overall and at most 500,000
   cell samples. Use a single room. Follow [operator review](room-review.md).
3. The operator can request a private offline copy in a local terminal.
   Use a fresh destination with restricted access. Redirect only stdout.

```sh
umask 077
node --import tsx tools/room-cfd/room-review.mjs plan.json current.json --html > study.html
```

Without `--html`, approved playback data is included in the normal JSON
under `result.playback`. The operator must approve the fingerprint even
for HTML. The worker retains only converged trial fields from the last
refinement. The report requires qualification and a current case at
release. The time axis starts at the beginning of the selected solver
window, with the first sample after one output interval. There is no
fabricated initial frame. A window with an invalid clock, failed trial,
failed sensitivity check or stale authorization cannot produce HTML.

An exported report contains identifying project data. It remains a
snapshot after release. Keep it private, check the revision and discard
it when conditions change. Local copies cannot be revoked.

## Replay in the Mutiny 3D model

Use [in-app study review](editor-study.md) to prepare a run from the saved model. For the terminal workflow, follow the steps below.

Ask the agent to prepare a `room-exchange` plan with `playbackFrames`. Review the room, branch, case, mesh and output scope. The trusted host still needs the current case, supply and opening data and operator approval. A design-day estimate cannot supply a temperature field.

### Share an approved study with the current model

Set `MUTINYBIM_ROOM_RELEASES` on the trusted solver host and editor server to an absolute path to the same private directory. Provision it outside uploads, web roots, workspaces and agent access. Give the operator write access and the server read access. Use a separate directory per deployment and trust domain. The operator creates files with mode 0600, so use a read-only mount with matching service identity where appropriate. Never point a single-user development server at production data.

After reviewing the recipients and study, the operator can release it from the protected terminal.

```sh
node --import tsx tools/room-cfd/room-review.mjs plan.json current.json --publish
```

Only the latest published study per exact model ID is available. Publication replaces the previous study atomically. The file name is the base64url encoding of that ID followed by `.json`. The release includes coordinates, identifiers and solved values. All readers of that model copy can see it. The hosted app checks model and copy access before reading it. A different copy ID, revision, shell, origin or extent cannot load it. No fallback to a parent copy. With no directory configured, no study is served. Remove the file to withdraw future reads. Copies already in memory or downloaded cannot be revoked.

Open **Thermal & Loads → Room CFD in 3D**. The editor checks for the release when connected to the saved model. Use **Refresh study** after a new release. Confirm the displayed room, case and revision, then **Show in 3D** and **Frame room**. This read never launches a solver, accepts model edits or grants approval.

### Read the temperature cloud

The live camera shows transparent building surfaces, linked geometry and a continuous temperature volume. The scale spans all recorded temperatures across the run. Air near the initial volume-weighted mean is faint. For a clearer view adjust cloud opacity, rotate or use the section box. Blue outlines show the recorded patch extents of grilles and openings carrying flow. The cloud moves actual leaves and sashes with [reviewed mechanical travel](dynamic-openings.md#mechanical-travel-in-the-3d-cloud). Their positions blend between recorded frames. The percentages beside the timeline give separate free area and travel at the last solved time. An opening without recorded travel stays still.

For fitted openings, `wallM` holds the two jambs in room-local XY metres.
The boundary outline and section use these endpoints. The patch label
only gives the dominant direction. Selecting a band in the offline report
opens a horizontal section at its mid-height. A point on a wall has no
solved air value. Select an adjacent fluid cell to inspect velocity.

The display linearly interpolates between adjacent solver cell centres in physical metres on each axis, clamping at the outermost centres. Two 48 × 48 × 48 normalized display grids blend in solver time. Thin boundary layers can be smaller than a display cell. For values use the occupied probes. Probes, opening states, mixed outdoor air and flows read the last reached solver frame at full precision before rounding. Velocity arrows use at most ten sampled locations per axis and have fixed length. The display never writes the model or alters a drawing. Hide the field or close the panel to restore the normal view.

### Offline review

```sh
umask 077
node --import tsx tools/room-cfd/room-review.mjs plan.json current.json --viewer > room.json
```

Transfer this snapshot only to authorized recipients. In **Open an offline copy**, select the trusted file. Confirm the source and branch independently. Geometry checks cannot authenticate an edited file. Discard outdated copies and request a new study after edits.
