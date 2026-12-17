# Reviewing native design options

Use the model's existing branch and saved-version workflow. Save a version of
Main. Start at least two native branches directly from that exact revision,
edit them normally, and save a named version on each. Reopening an option
means opening its branch and saved version. Later edits leave the saved
option unchanged. An option forked from another branch stays unreviewed
even if its revision number matches Main.

The script kit's `documents.measureDesignOption(ctx, brief)` reads one
authorized slice. The worked `design-option-brief` example uses Showcase
G-905 and names the exact slab and space IDs in its reads. The same brief can
be run on each option in a session. The helper does not save versions or edit
the model.

For version-pinned reviews, the host can use
`readSavedDesignOptions(base, readers, spec)` from `@permitzip/bim-sync`.
Pass an already-authorized reader for the base and each selected branch. The
reader checks registered version IDs, verifies that each branch starts at the
named base, and reads only the selected site, slab and program-space records
at those revisions. There is no new wire message, grant or merge behavior.
Example input, using the branch and version IDs that the host returned:

```ts
const report = await readSavedDesignOptions(baseReader, readersByModelId, {
  baseModelId,
  frozenBase: { versionId: baseVersion.versionId, revision: baseVersion.revision },
  brief: {
    title: "Office fit-out",
    sources: ["Reviewed program, revision A"],
    envelopeId: "floor-slab",
    levelIds: ["level-one"],
    program: [
      { id: "services-space", label: "Services", minimumArea: measure("area", 4, "m2"),
        priority: "required", retainOutline: true },
      { id: "studio-space", label: "Studio", minimumArea: measure("area", 350, "ft2"),
        priority: "preferred" },
    ],
  },
  options: [
    { branchId: east.branchId, title: "East", saved: eastVersion },
    { branchId: west.branchId, title: "West", saved: westVersion },
  ],
});
```

The review compares the selected slab perimeter and level ID, the site frame,
explicitly retained space outlines, and typed plan-area changes. Ring start
and winding are immaterial. A moved locked outline blocks even if its area is
the same. An unmet required minimum blocks, while a preferred minimum stays
visible without blocking. Missing reads or unsupported geometry do not prove
retention. Name exact level IDs in the brief and script reads to include the
selected level elevations in the lock. A missing named level leaves the lock
unreviewed. The receipt includes a canonical brief digest that changes when
its selected requirements or source references change.

The saved review returns bounded outline evidence. Pass its base and two
authorized option projections to `documents.drawDesignOptionPair` to stage a
comparison sheet through normal preview and approval. The panels use the same
plan bounds, scale, and orientation. If any selected outline is unreadable,
the native frames differ, or the selection includes different levels within
an option, the helper reports why it did not draw. Showcase G-905 demonstrates
a moved flexible room beside a blocked move of a retained room.

This pilot is evidence for **selected plan outlines**. It does not certify
whole-model vertical datum changes, openings and holes, dependent hosts, overlap,
circulation, egress, engineering, or the unchanged state of everything
outside the selection. It does not generate geometry, persist the review
brief as a model record, merge the chosen option, or offer a dedicated
side-by-side viewport. The native saved versions and project permissions
remain authoritative.

## Retain and reopen a review round

A host can retain two or more rounds in its own local storage without
modifying main or encouraging loose links to current branch heads. Prepare a
receipt only after creating and saving the native options through the normal
branch workflow:

```ts
const batch = await prepareSavedDesignOptionBatch(baseReader, readersByModelId, spec, {
  round: "First alternatives",
  recipe: { id: "room-layout", version: "1", constraintPolicy: "retained-plan-outline-v1" },
});
if (batch.state === "prepared") await saveToMyLocalStore(batch.serialized);
const opened = await reopenSavedDesignOptionBatch(baseReader, readersByModelId, await readFromMyLocalStore());
```

Preparation checks every branch and saved version. The JSON includes the
typed brief, recipe and policy declarations, exact named version pins, and
the actors returned by the saved-version registry. It does not contain
geometry or read private notes, but the explicit brief and branch IDs may
themselves be sensitive. Store receipts where all of those references are
authorized rather than attaching them to a more broadly shared model.

Reopening checks the receipt's format and digest, then re-reads the
authorized versions. Keep the saved versions available. A receipt does not
grant access, sign an approval, preserve deleted history, or replace a
server-side batch registry. Reopening does not use a newer branch head.

Use `compareSavedDesignOptionBatches(leftJson, rightJson)` to distinguish
same inputs with entirely new option pins, partially reused pins, the same
option pins, and changed base, brief, recipe or declared constraint policy.
A shared saved version with conflicting saver IDs stops the comparison.
The digest detects changes to the contents. Anyone who rewrites a local file
can also recalculate its digest. Reopen both receipts against authorized
history to verify the saving actors and selected geometry.

## Host-owned shared option catalog

A host can opt into `SavedDesignOptionCatalog` with its existing authenticated
model readers, edit grant and a trusted store. A publisher must have the
base-model grant and read rights to every named option. Publishing records
the authenticated actor and time in the catalog only. Identical receipts
reuse the original entry and do not change the actor or time.

Catalog listing and opening revalidate the caller's current base and branch
readers and the exact named versions, rather than trusting who published a
receipt. The listing checks only the 20 newest entries, even if some are inaccessible.
It does not reveal
inaccessible entries or their metadata. A missing, inaccessible or expired
entry returns the same unavailable result. The catalog does not preserve
history if someone deletes a named version.

The reference in-memory store supports a snapshot/restore round-trip for
single-machine hosts. Treat the store and its snapshot as host data, not a
public model export. The adapter does not add a hosted endpoint, a database
migration, permission defaults, a UI, or access to any previously private
branch. An adopting host must supply its real authorization resolver and
storage policy. A model's native revision and the options always remain in
their existing stores.

## Compare two exact catalog options

Call `catalog.comparePair(principal, baseModelId, selection)` with the
catalog batch digest and two distinct `{ branchId, versionId, revision }`
pins. Only the exact versions named in that receipt count. The current head
or a newer version is not substituted. The adapter reopens both options with
the same current catalog authorization as `open`.

If the saved outlines prove the same site frame, native level and level
elevation, the result provides the existing side-by-side plan frames and
one common-origin outline pair per selected native record. An overlay or
comparison UI can use those coordinates without aligning the drawings by
eye. It also gives changed native IDs and typed right-minus-left plan areas.
A shifted outline still counts as changed when its area is unchanged. The
existing comparison sheet's draft commands can consume the returned frames.

This comparison covers selected plan outlines only. It adds no interactive
viewer, room access or egress analysis, geometry approvals or merge action.

## Record a selected option without approving an edit

An adopting host can use `SavedDesignOptionSelections` with the catalog and
a trusted selection store. Supply the exact catalog pair pins, the chosen
pin from that pair, why it was chosen, and any unresolved questions. The
adapter uses the same host-authenticated editor and branch readers as the
catalog, never a caller-provided author. A candidate marked blocked or
unreviewed under the frozen brief cannot be recorded as the winner.

Each comparison has one immutable selection. The same choice, rationale
and questions are idempotent even when the presentation order is reversed.
A conflicting submission does not replace the first. The record pins the
brief, base version, both candidate versions, and the native comparison
evidence. Reopening verifies current access and the exact geometry again.
A deleted version or changed evidence cannot silently fall back to head.

The status is `recorded_selection_only`. It changes no model, accepts no
model edit and never grants merge or issuance approval. This is a host
adapter and snapshot-capable test/dev store, not a hosted endpoint, a
policy for public rationale, or a method for replacing an earlier decision.
