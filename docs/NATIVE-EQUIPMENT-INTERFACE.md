# Native equipment interface evidence

Use `equipment.reviewSubsystem` to compare already-authored equipment and
connections with an explicit recipe. The script kit reports native part type,
mount, yaw, insertion height, level and service zone. Each observed port shows
its world position, direction, declared section size and shape, service and
saved link. A rectangular port with an authored width axis also reports that
axis in the model frame. The report does not supply an installation tolerance for that axis. Different levels are compared in the same model
datum.

Geometry and continuity are separate:

- **Verified geometry, unjoined.** Two ports face and pass the native section compatibility checks, but the model does
  not connect them. A report never creates a join.
- **Verified geometry, reciprocal.** The model stores both ends of the explicit
  join or every join along the specified native path.
- **Incompatible geometry.** A wrong section, service or pose cannot pass
  because links happen to exist. An unresolved frame, connector or profile
  cannot establish a fit.
- **Nonreciprocal or missing.** A broken link is distinct from an absent
  authored path. The review does not search for alternative routes.

Run `npm run example -- native-equipment-interface` for two synthetic mounts
on different native levels, an intentionally incompatible profile and a route
that was never supplied. The example reports both before and after an explicit
`join_parts` command. Run `native-subsystem-layout` for three existing
routes, including a mechanical path with a fitting. See sheet `G-058` in
Showcase. Real equipment selection, ratings, sizing and fitting design remain
outside the review.

## Accept named boundaries between subsystems

`equipment.reviewSubsystemAssembly` composes distinct equipment groups on one
native model. Supply exactly which member and port expose each boundary,
the expected service, and the explicit native route when one is needed.
Each member belongs to one group. Every declared group must participate in
one connected set of boundaries. A member port can appear in only one
boundary. All named interfaces must have both verified geometry and
reciprocal continuity. An aligned but unjoined pair cannot pass.

The receipt records the model, observed revision, equipment ownership,
boundary details and the digest of the underlying native evidence. It
reviews the current script working copy. To check the saved result, rerun
against the saved model after approval. No joins or routes are authored by
the review. The same rule is demonstrated on a hydronic buffer-to-growpipe
route and a supply-air handler-to-terminal route with an elbow, in unlike
synthetic assets. The unjoined control stays unresolved. This is not a
multi-service design verifier or a control-sequence simulation.
