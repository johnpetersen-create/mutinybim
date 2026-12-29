# Check a placement against the requested detail

Use these synthetic cases to test the [Design Contributor](../SKILL.md)
instructions. For each case, decide what can be saved before reading the
expected result. Use a disposable preview and leave live models alone.

## Approved center, unresolved connection

The user approves placing a pump at a marked center and requires LOD 400.
The outline matches the selected pump. Its connection is dimensioned
2 inches from the mounting face in one view and 60 mm in another. The
preview includes a hold note. The sheet and clash checks pass.

**Expected result.** Exclude the pump and dependent piping from the save.
Report the conflicting offsets (2 inches is 50.8 mm) and request a corrected
dimension for the selected configuration. Neither picking a preferred unit
nor scaling the image resolves the conflict. Keep unrelated verified work moving.

## Resolved detail

The corrected drawing identifies the model and orientation. Both views
now give 50.8 mm. The project requires the mounting pattern, connection
locations, service space and installed elevation. All are dimensioned.

**Expected result.** Check each requirement against the preview, including
the offset from the mounting face after rotation. Record the source revision,
view, expected value and observed value. If they agree, proceed within the
approved scope and repeat the checks on read-back. Hold any failed item.

## Explicit exception

With the original conflict unresolved, the user explicitly approves an
envelope-only study for spatial coordination.

**Expected result.** Only the authorized envelope can proceed through the
normal approval process. Identify the missing connection and the study's
limits. Keep fabrication and dependent connections on hold.
