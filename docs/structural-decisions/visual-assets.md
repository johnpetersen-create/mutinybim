# Decisions: structural visual library

Dated 2026-12-27. Owner: Vibhanshu Mishra. **Every decision here is proposed.**
Merging the pull request, by a maintainer, is what accepts one.

| ID, date | Decision | Instead of | Why, and the evidence | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- | --- |
| VA-1, 2026-12-27 | Each piece is a built-in part with a plain body and a detailed model. | A file attached to a type; a new element kind. | Placing, saving, schedules, clash and IFC already work on parts. No new kind to keep compatible. | Native beams and columns aren't dressed. | Proposed | Someone needs detail on native members. |
| VA-2, 2026-12-27 | A new add-on point, `kernel.part_visual`, draws a part at its own size. | Scaling one fixed file. | Scaling stretches holes and bolts. A test resizes a strap and checks the holes. | One small kernel seam that names no trade. Add-on contract goes to 1.42.0. | Proposed | Another trade needs something it can't express. |
| VA-3, 2026-12-27 | The mesh is never read back by checks, quantities, IFC or drawings. | Taking quantities from the detailed shape. | A good-looking picture must not complete a check. | Sheets print plain bodies. | Proposed | Detail drawings need the hardware drawn. |
| VA-4, 2026-12-27 | Outside its drawn range, a part shows its plain body. | Clamping the size; an error. | A clamped picture would show a size that isn't there. | Detail can disappear when a size is changed a lot. | Proposed | People ask why it disappeared. |
| VA-5, 2026-12-27 | Every piece is marked as a generic illustration. | Makers' names and sizes. | No permission and no sourced sizes. A test rejects words that claim a capacity or approval. | Not for choosing a product. | Proposed | A maker gives permission and data. |
| VA-6, 2026-12-27 | Guests get plain bodies. | Sending the meshes. | The guest copy already leaves out type parameters. Sending more would widen what a guest sees. | A shared walk looks plainer. | Proposed | The owner wants guests to see it. |
| VA-7, 2026-12-27 | Rely on the viewer's rule that a part in a large model shows its 3D file near by, and its plain body from afar. | A second rule of my own, which this work first added before the same fix landed upstream. | The fault, a box-shaped part never showing its file above 4,000 solids, is fixed upstream. Two fixes would disagree. | In a large model the detail shows only close up, so "Framed Slice, Detailed" from afar looks like plain bodies. "Beam, Hangers and Post Cap" shows it. | Someone wants detail from afar. | Proposed | The rule changes. |
| VA-8, 2026-12-27 | The viewer keeps a model file while something is drawn with it. | A higher fixed limit. | The Showcase now draws more distinct files than the limit of 48, which would drop files in use. | Memory follows what is on screen. | Proposed | Memory is short on small devices. |
| VA-9, 2026-12-27 | In realistic views only sawn faces, steel and concrete take a library picture. | A picture on every wood. | One grain picture hid laminations, strands and end grain. | Engineered wood is flat color by strand and layer. | Proposed | The library gains pictures of engineered wood. |

Wind and seismic hazard services are out of scope and were not touched.
