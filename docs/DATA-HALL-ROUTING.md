# Review data hall service routes

The `data-hall-route-review` example and Showcase sheet M-152 show four separate native systems. Cooling supply and return use the existing pipe route. The data tray uses an open rectangular section with an explicit wall thickness. The busway uses a separate enclosed **coordination envelope**, not a conduit, cable tray or power circuit.

- Use `routes.along` with `domain: "profile"` and system kind `electrical.data_tray`. Give the opening's outside width, height and thickness using `routes.openRect` and typed lengths.
- Use `domain: "profile"` and system kind `electrical.busway_path` for the separately classified busway envelope. Give its outside width and height using `routes.rect`.
- Both profile paths can draw level straights, registered 90° plan bends and same-section continuations. A background-model connection, device, branch, cap, transition, rise, slope or other turn has no supported profile route in this slice. Leave unsupported ends open. The older server does not accept these new records.

Use `routes.reviewSelection` on explicit route members and their exact system. The check uses native port positions, reciprocal links and routing validation, not visual proximity. Declare intentionally open ports separately. Missing, omitted or differently classified pieces make the selection incomplete. With a sliced model, an absent member means it was not available to the review, not that it never existed. Length is axis length in coherent metres, not cut stock. Clearance, capacity, manufacturer stock lengths, joint placement, energized connections, fill, fabrication and IFC readback are separate checks. Nothing here sizes the routed products.

Native IFC4.3 exports a tray as `IfcCableCarrierSegment/CABLETRAYSEGMENT` and its bend as `IfcCableCarrierFitting/BEND`. The busway envelope is `IfcCableSegment/BUSBARSEGMENT` with a user-defined bend envelope. These are separate IFC system memberships and port kinds. Pipes retain their existing nominal diameter and material outputs. The bounded IFC4 profile writes the same tray and busway classes for level paths with registered bends; see [IFC interchange](IFC-INTERCHANGE.md#cable-tray-and-busway-with-their-bends). [buildingSMART cable-carrier segment types](https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcCableCarrierSegmentTypeEnum.htm), [cable segment types](https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcCableSegmentTypeEnum.htm), [carrier fitting types](https://ifc43-docs.standards.buildingsmart.org/IFC/RELEASE/IFC4x3/HTML/lexical/IfcCableCarrierFittingTypeEnum.htm)

Try `npm run example -- data-hall-route-review --out <new-directory>` or ask `bim_script_reference({ example: "data-hall-route-review" })`. The named script uses the existing preview and approval flow. It adds no tool or approval mode.

## Bring the routes back from IFC4.3

Export the synthetic data-hall example or Showcase sheet M-152's model, link the IFC4.3 file in a separate model, then choose the existing import review. Check the planned objects before landing them. After import, run `routes.reviewSelection` on the imported profile members, using their new model IDs and the intended open ends. Their original IFC GlobalIds stay in import provenance.

This path recognizes the open tray section and enclosed busway envelope written by MutinyBIM. They need a declared service, a matching IFC occurrence, a level section and two matching faces. A supported mitered bend recovers the original axis corner from the registered family and the two trimmed port positions. Its editable body is rebuilt from that family, not copied from the file's mesh. The connected profile path stays linked when those facts are missing or disagree. Other independent paths can still come in. An unspecified third-party `DATA` group is not enough to assign a service.

This does not qualify arbitrary foreign profiles or establish manufacture, clearance, material ratings or installation readiness. An imported file still goes through the normal approval path, and the script review checks modeled continuity, not suitability for construction.
