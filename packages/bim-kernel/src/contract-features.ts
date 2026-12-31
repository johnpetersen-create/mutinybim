/**
 * Peer feature ids of contract 1.13.0 whose shapes live in files their lanes
 * own, declared here first so every peer names them the same way. Each is
 * advertised only once its writer and readers land.
 */

/** A wall's top tied to a level (with an offset) instead of a fixed height; lane A15. A peer without it is sent the height it works out to. */
export const WALLS_TOP_CONSTRAINT_FEATURE = "walls:top_constraint";

/** A wall's top or base bound to a surface (the structure above, a ceiling, a roof, the slab below) and its derived body profile. A peer without it is sent the height and offsets they work out to. */
export const WALLS_SURFACE_BINDING_FEATURE = "walls:surface_binding";

/** A wall end can name the receiving wall and its intended end or face. */
export const WALLS_END_ATTACHMENT_FEATURE = "walls:end_attachment";

/** Bodies by class (`kernel.class_solids`): the peer draws an add-on's body for elements of its classes; lane A15. */
export const PARTS_CLASS_SOLIDS_FEATURE = "parts:class_solids";

/** A slab's turned-down or thickened edges (`Slab.edgeThickenings`, `set_slab_edge_thickening`). A peer without it would drop the field, so writers refuse first. */
export const SLABS_EDGE_THICKENING_FEATURE = "slabs:edge_thickening";

/** Cuts part way into a wall (`Wall.cuts`, `set_wall_cut`). A peer without it can draw the wall whole, so `set_wall_cut` is refused; an undo, a copy of the wall and a branch merge still land. */
export const WALLS_CUTS_FEATURE = "walls:cuts";

/** Explicit bevel or shoulder-notch cut at a column's top end (`Column.headCut`, `set_column_head_cut`). A peer without it draws a flat head, so `set_column_head_cut` is refused until every connected peer supports it. */
export const COLUMNS_HEAD_CUT_FEATURE = "columns:head_cut";

/** Plan mitre angle cuts at a rectangular beam's start and/or end (`Beam.startCutDeg`, `Beam.endCutDeg`, `set_beam_end_cuts`). A peer without it draws square ends, so writers refuse until every connected peer supports it. */
export const BEAMS_END_CUTS_FEATURE = "beams:end_cuts";

/**
 * Associative placement: a component's `anchor` (what its plan position follows: an element, the centroid of several,
 * a grid intersection or a point on a grid line) and its `supports` (what it is built to carry, bookkeeping only),
 * written by `set_element_anchor` and `set_element_supports`, and dimension references to the middle of a side of a
 * point-placed element's plan box (`edge_minx` ... `edge_maxy`). A peer without it is sent none of these.
 */
export const PLACEMENT_ANCHORS_FEATURE = "placement:anchors";

/** A dimension style that prints in its own units on a model of either system (`fixedUnits`). A peer without it would refuse the field. */
export const DIMENSION_FIXED_UNITS_FEATURE = "annotation:dimension_fixed_units";

/** Dimension text moved by hand and its opaque background (`DimSpec.textMoves`, `DimSpec.mask`). A peer without it refuses both fields, so writers refuse first. */
export const DIMENSION_TEXT_FEATURE = "annotation:dimension_text";

/**
 * A 2D note's leader that names what it points at (`NoteLeader.ref`, the dimension `AnchorRef`), so the arrow follows
 * the element or drawing item. A peer without it is sent none, and an edit that would drop one is refused.
 */
export const NOTE_LEADER_REFS_FEATURE = "annotation:leader_refs";

/**
 * A 2D note leader whose path is chosen when it is drawn (`NoteLeader.route: "auto"`): straight, or with one or two
 * bends, around the other annotation in the view. A peer without it is sent none, and an edit that would drop the
 * setting is refused.
 */
export const LEADER_ROUTING_FEATURE = "annotation:leader_routing";

/**
 * A text note's list of elements it speaks for (`DrawingItem.aboutElementIds`, up to 50). Draws nothing; lint warns if
 * any named element is deleted. A peer without it would drop the field, so writers refuse while one is connected.
 */
export const NOTE_ABOUT_ELEMENTS_FEATURE = "annotation:note_about_elements";

/**
 * Explicit named alignment group for separately editable text notes scoped to one view or sheet
 * (`DrawingItem.alignGroup`, `set_note_align_group`). Members align wrapped lines to the group's widest marker while
 * keeping independent identity, owner, width, leaders and editability. A peer without it would drop the field, so
 * writers refuse while one is connected.
 */
export const NOTE_ALIGN_GROUP_FEATURE = "annotation:note_align_group";
