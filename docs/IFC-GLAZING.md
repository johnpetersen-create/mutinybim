# Authored glazing in IFC4X3_ADD2

Glazing properties on a window or glazed door are stored and exchanged as
authored. A rating may live on a type or override that type on an individual
occurrence. MutinyBIM does not compute ratings, infer optical fractions from
one another, infer materials from labels, or add properties to empty openings.

| Property home | Meaning |
|---|---|
| [Pset_DoorWindowGlazingType](https://standards.buildingsmart.org/IFC/DEV/IFC4_3/HTML/lexical/Pset_DoorWindowGlazingType.html) | The glazing alone. Glass layer count, individual thicknesses, gas, colour, four construction flags, visible and solar properties, shading coefficient, SHGC, and seasonal U-values. |
| [Pset_WindowCommon](https://standards.buildingsmart.org/IFC/DEV/IFC4_3/HTML/lexical/Pset_WindowCommon.html) or [Pset_DoorCommon](https://standards.buildingsmart.org/IFC/DEV/IFC4_3/HTML/lexical/Pset_DoorCommon.html) | The whole opening. Overall thermal transmittance and the authored ratio of glass area to total opening area. |

Normalized fractions accept zero as an authored value, and authored boolean
false is distinct from absence. Thicknesses, layer counts, thermal ratings and
glazing area fractions must be positive to publish as standard fields. A
missing rating is not zero. A foreign value whose unit cannot be settled is
not copied, and a U-value unit must work out to W/(m²·K) from its parts, not
just carry the thermal transmittance label. For an explicitly asserted but
unusable occurrence field, the other independently authored values remain
available.

## Door geometry

The **Glazed leaf** setting (`architecture.glazed_leaf`) controls the 3D
leaf of a left or right single swing door. Its IFC property is
`MutinyBIM_Architecture.GlazedLeaf`. It is independent of the ratings above.

During conversion, an explicit value takes precedence, including false.
Without one, the importer recognises one directly styled, transparent
rectangular extrusion surrounded by opaque members on all four sides.
The pane must span at least half the body's width and height, with opposing
margins within a factor of two. Unreadable or ambiguous styles, a solid
backing, and offset sidelights give no evidence for glazing.

The native door uses standard frame and pane dimensions. Export writes one
`IfcDoor` with opaque frame members and a separately styled pane. Source RGB,
exact transparency and individual rail dimensions are not preserved. No
thermal or daylight rating is calculated from this geometry.
The two sizes a door can set, **Bottom rail height**
(`architecture.door_bottom_rail_mm`) and **Stile width**
(`architecture.door_stile_mm`, which the rail over the glass matches), go out in
the geometry and as `MutinyBIM_Architecture.BottomRailHeight` and `StileWidth`.
Import reads the properties back. It does not measure rails or stiles in another
program's geometry.

The same goes for any door the model draws with glass: a sliding, revolving or
sectional door, a door with a fixed glazed side, or a door in a glazed storefront.
A door drawn without glass goes out as one solid box, except a pocket door, which
goes out as its frame and closed leaf.

## Window geometry

A window goes out as the model draws it: its frame, sill, mullions and rails, with
each pane styled as glass. Its hole in the wall stays a plain box.

Read back here, it draws the same. Three things its body alone can't settle are said in
properties: the depth of its frame (`MutinyBIM_Architecture.FrameDepth`), how far it stands
from the middle of its wall (`MutinyBIM_Placement.FillOffset`), and, where its hole reaches
further past one end than the other, that its origin is its own middle
(`MutinyBIM_Placement.Origin`). Doors say the same three. A file without them, from another
program or exported before this, comes in as it always has.

## Which way a door opens

IFC has a swinging door open toward its own +y axis, with its left and right hinges
as seen looking that way. A door that opens to the left of its wall, looking from the
wall's start to its end, is written along the wall. One that opens to the right is
written turned round, with left and right changed places in `OperationType`. It is the
same door in the same place, and other programs draw its swing where the model does.
A door type's `OperationType` comes before the door's, so doors of one type that need
different ones each go under a copy of the type that says theirs.

On conversion, a door the file turns round in its wall comes back opening to that side,
hinged on the same jamb. Our own files also say on each door that it faces the way it
opens (`MutinyBIM_Placement.OpensToward`, `+Y`). That matters in a wall we convert running
the other way than the file has it, such as one with a sloped top: a door written along
that wall is then on its other side. A door that stands along its wall in a file that
doesn't say this comes in as it always has, including from files exported before.
