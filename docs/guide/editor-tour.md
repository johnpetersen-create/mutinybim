# A tour of the editor

The Building Model editor is where you draw and change a model. This page
says what you see and where the main tools are. Names in **bold** are the
words on the screen.

Open a model from **My models** to get here (see
[Getting started](getting-started.md)). Everyone with the model open sees
each other's changes live.

## The screen

![Showcase sheet A-101 between the Browser and Properties panels](images/workspace-light.png)

- **The ribbon** across the top holds the tools, sorted into tabs.
- **Browser** on the left has **Drawings**, **Display** and **Project** tabs.
- The middle shows the active plan, 3D model, drawing or sheet.
- **Properties** on the right shows settings for the current view, sheet or
  selection.

Press `[` to hide or show the Browser and `]` for Properties. Drag a
panel's inner edge to resize it, or double-click that edge to reset its width.

When you open a model shared with you to view, the bar above the editor
shows **View only**, and tools that change the model are off. Hover a tool
that is off to read why.

## The ribbon

The main tabs are **Model**, **Annotate**, **Modify**, **Views**, **Sheets**
and **Manage**. Open **Disciplines** to choose a trade such as **Electrical**.
Its tab stays beside **Model** when you switch back to the main tools.

- **Select** sits at the left of every tab.
- **Undo** and **Redo** sit at the right on every tab.
- **Find a tool** (or press `/`) searches every command on every tab, opens
  its tab and runs it. Use it when you know what you want but not where it
  lives.
- The arrow at the far right folds the ribbon to one row of icons and back.
  Pause over an icon for half a second or focus it with the keyboard to see
  its hint. Move away to dismiss it.
- A group with more than five tools puts the rest under **More**.
- When you select something, a tab for it appears and opens by itself:
  **Part** for a part, **Duct run** or **Pipe run** for a run, **Branch**
  for a branch, and **Selection** when you select several things.

![Level 1 floor plan with the compact ribbon in dark mode](images/workspace-dark.png)

### Full or Focused

Open **Appearance** (the palette at the right of the ribbon) and choose a
**Layout**. **Full**, the default, shows every tab and panel. **Focused**
shows only what this model uses:

- **Model**, **Annotate**, **Modify**, **Views** and **Sheets** always in the
  default **Model-driven** preset.
- A trade's tab once the model has an element of that trade. Draw a wall and
  **Architecture** appears. A blank model shows only the five main tabs.
- Choose a **Role preset** in **Appearance** while **Focused** is active:
  **Model-driven** (default), **Reviewer** (puts **Sheets**, **Views**,
  **Annotate** and **RFIs & Submittals** first), **Architect**, **MEP**,
  **Structural** or **Civil & Site**.
- Everything else sits under **More tabs** at the end of the **Disciplines**
  (or **Trades**) menu. Pick one and it stays on the ribbon until you close
  the editor or change role preset.
- In the Project hub, sections with nothing in them fold under **More**
  (**Reviewer** keeps **RFIs & Submittals** and **Codes & Sign-off** first).
- **Show** and **Linked models** start folded. Open one and it stays open.

**Find a tool** (`/`) still searches every tool on every tab. The first time
it opens a tool from a tab under **More tabs**, a short note under the ribbon
says where that tab lives. **Show every tab** switches to Full; **Got it**
closes the note, and it doesn't come back. `F9` still
hides the panels and tools in either layout. Your choice is saved with the
rest of your layout. Showcase sheet **G-946** shows which disciplines the model
uses and how to reveal a hidden tab. A script can read the current counts with
`checks.disciplinesInUse(ctx)`.

Every trade tab has the same sections in the same order, after Select:
**Create**, **Connect**, **Analyze**, **Design** and **Documents**. A tab
leaves out a section it has nothing for. Learn one trade tab and you can find
your way around the next.

## Views: plan, 3D and sheets

The **Views and sheets** list in the left sidebar is how you move around.
At the top are two live views of the whole model:

- **3D model**: everything, live, in 3D.
- **Top-down plan**: all levels, looking down.

Use **Search views and sheets** to find a drawing by name or sheet number.
You can group saved views by discipline, type, level or sheet.
Views and sheets are listed A to Z, headings included. The sort button beside
**Views** also offers **Discipline** and **Order / Level**. The one beside
**Sheets** offers **Number**, **Name** and **Print order**. Sorting changes only
your list. **Previous sheet**, **Next sheet** and **Print set…** keep the print order.
Click a view or sheet to open it in a tab.
Each saved view and sheet has a menu with **Rename…**, **Duplicate** (views)
and **Delete…**.

In **By discipline**, you can put related plans, diagrams and schedules
in one subfolder. For example, set **Project Browser group** in a plumbing
view template to `Plumbing / Domestic Water`. Use the exact discipline
heading, a slash with a space on each side, and one folder name.
A script can set the same label with `documents.setView` and `browserGroup`.
Each subfolder opens independently. A plain group label stays at the top
level. Grouping views leaves sheet folders unchanged.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/view-subfolders-dark.png">
  <img alt="The Plumbing heading with Domestic Water expanded to show a riser, schedule and plans" src="images/view-subfolders-light.png" width="440">
</picture>

To make a new view, press **+** beside **Views and sheets**, or use
**Views › New view**. The choices are:

- **Floor plan for a level**
- **Ceiling plan**
- **Section (draw a cut line)**
- **Elevation (draw view plane)**
- **3D view**
- **Detail view (drawing-only)**, for lines, text and dimensions only
- **New schedule…**
- Diagrams drawn from the model, such as **One-line diagram** and
  **Riser diagram**

The **Views** tab also has **Graphics** (**Lines and colours**,
**What this view shows**, **Linked model look**) and **Crop**, which works in
3D: **Crop view**, **Crop to selection**, **Reset crop** and
**Align crop box**. On the **Model** tab, **Display** has **Fit** (`F`),
**Lift the roof off** for the 3D model, and **Orthographic** (`5`) for a
parallel 3D view.

Model tools work in plans, sections and the 3D model. On a sheet,
double-click a plan or section to edit it there.

In a shaded 3D view, the crop box fills the cut faces of opaque native
solids such as walls and beams. Openings stay clear. Turn off **Crop to the
box** to see the full members again. The crop only changes the view.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/crop-box-timber-dark.png">
  <img alt="Three solid timber members cut by a 3D crop box" src="images/crop-box-timber-light.png" width="420">
</picture>

### Check a soffit under a pitched roof

In **Views and sheets**, open Showcase sheet **A-203**. Zoom in on the
second bay in the top section. The bottom of the soffit stays level.
The two ends rise different distances to meet the underside of the roof.
Open **Shell Crossings, 3D** to check the joint from another angle.

[Section in light mode](images/soffit-section-light.png) · [Dark mode](images/soffit-section-dark.png) · [3D view](images/soffit-roof-3d.png)

## Finding your way in Walk

The round map in the lower right follows you. Project north stays at the
top. The arrow points the way you face, and the map highlights the room
you’re in when the floor has room outlines.

- Use **Zoom in** and **Zoom out** to see a doorway or more of the floor.
- Choose **Fit building** for an overview. On a large site, the map uses
  the floor slab beneath you. Keep zooming out to see the whole site.
  **Follow my position** returns to the nearby view.
- Look for the initials of people sharing the walk. A pointer at the rim
  shows the direction of someone outside the map. An up or down arrow
  beside their initials means they’re on another floor.

Press **H** to hide or restore the Walk controls. The map stays visible and keeps your zoom level.

<img alt="Walk with the control panel hidden and the zoomed map still visible at lower right" src="images/walk-map-hidden-controls.png" width="720">

[See the map below the meeting panel in a narrow window](images/walk-map-narrow.png)

## Looking inside a wall, floor or ceiling

In **Walk**, aim at the surface and hold **3**. A round opening 1.2 m
across follows your aim. Release **3** to close it. Other people on the
walk can see the opening. It leaves the saved model unchanged.

To try it, open **See inside** in Showcase and face the framed
partition shown on G-461. Only modeled objects appear. Check conditions
on site before cutting.

<img alt="Framing, pipe and conduit visible through the round opening in the Showcase partition" src="images/walk-cutaway.png" width="720">

## Opening doors in Walk

In first-person **Walk**, face a door within 2.4 m and press **E** when
you see **Open door**. Walk through, turn around and press **E** again
while looking at the doorway. Press **Esc** to leave Walk. People in the
same walk can see the door move. The saved model stays unchanged.

Try the double doors in **3D Walkthrough — D101** in the Showcase model.
Swing, sliding, pocket, folding and overhead doors can move. Revolving
doors, doors without a defined motion and linked IFC doors stay still.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/walk-doors-dark.png">
  <img alt="A pair of open doors in Walk with the E shortcut at the bottom of the view" src="images/walk-doors-light.png" width="720">
</picture>

## Measuring and taking photos in Walk

1. Aim the center dot at a model surface and press **5** or choose **Measure**.
2. Move or turn to aim at the other surface. Press **5** again or choose **Set end**.
3. Read **Length** for the straight line between the points, **Horizontal**
   for the distance in plan, or **Height** for the difference in elevation.
   For a floor and ceiling, use **Height** even when the points are offset.
4. Press **4** or choose **Photo** to download a PNG. Press **5** to clear
   the measurement.

You can photograph any visible surface. If a cutaway is open or a measurement
is complete, the photo includes it. Verify critical dimensions on site.

<img alt="A downloaded Walk photo with two marked points and three distances in project units" src="images/walk-photo.png" width="720">

### Sharing a photo and returning to its viewpoint

Press **6** or choose **Save to project** to share the photo with people
who can open the model. You need edit access to save. **Photo** (**4**)
only downloads a copy to your device.

- Open **Photos** and choose a picture to return to the photographer's
  position and viewing direction in Walk.
- Nearby camera icons mark where people took photos. Hover for a preview,
  or click or tap a camera to open the picture without moving. A number
  means there are several photos at that spot. Use the arrows to browse.
- Choose **Go to viewpoint** to compare the picture with the current model.
  The original measurement and cutaway stay in the picture. Press **H** to
  hide or show the cameras along with the Walk controls.

<img alt="A camera marker with three photos and a preview of the cutaway" src="images/walk-camera-marker.png" width="720">

<img alt="The project photo gallery with the same wall photographed with and without a cutaway" src="images/walk-project-photos.png" width="720">

## Levels

Parts and runs sit on a level. A blank model starts with one.

To add one, use **Model › Datum › Add level**. The **Add a level** dialog
asks for a **Name** and a **Floor (ft)** height, and lists the levels you
already have. It can also take the height from the model:

- **Pick a surface**: click a roof or floor to take its height.
- **Use the architect's levels**, when a linked model has them.

Typing the name of a level you already have moves that level, with
everything on it. You can undo adding a level.

**Show levels** draws each level in the 3D model as a faint outline with its
name and height. In the sidebar, **Show** has a **Level (3D model)** choice
to show one level or **All levels**.

When a wall follows a sloped roof, check the top of each door and window in
3D. The opening stops at its head. The remaining wall follows the roof,
even when the low end of the roof is below the top of the door.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/sloped-wall-opening-dark.png">
  <img alt="Wall above a door following a sloped roof" src="images/sloped-wall-opening-light.png" width="420">
</picture>

## Placing parts

Press **Place part** on the **Model** tab (key `P`). The left sidebar shows
**Place a part**:

1. Search parts, or pick a category.
2. Choose the **Level** and the **Height (ft)**.
3. Click a part, then click in the view to place it.

Press the **×** (**Stop placing**) or Esc when you are done. With a part
selected, the **Part** tab has **Rotate 90°**, **Rotate −90°**, **Move**
(`M`), **Edit type** (values every part of that type shares) and
**Delete…**.

## Routing duct and pipe

Press **Route duct** (key `D`) or **Route pipe** on the **Model** tab. The
left sidebar shows the route settings:

- **System**: an existing system in this model, or a new one with a name.
  Starting on an existing run continues its system.
- Size: for duct, **Rectangular** (**Width (in)**, **Height (in)**) or
  **Round** (**Diameter (in)**); for pipe, a **Pipe type**, or **Size (in)**
  and **Material**.
- **Level** and **Height (ft)**.
- For pipe, **Slope** and which way it **Falls**: **Toward the main**,
  **Down as drawn** or **Up as drawn**.
- **Inherit from a pipe or part** takes the height, size, system and slope
  of what you click.

Click a connector, a run or a point to start, then click each point. While
you route, the **Route** tab has:

- **Rise 1 ft** (`]`) and **Drop 1 ft** (`[`).
- **Elbow type**, **Takeoff type**, and **Offset around** (`O`), which takes
  the leg over a beam, pipe or wall in the way and back down.
- **Finish here** (Enter) and **Cancel** (Esc). Cancel saves nothing.

## Sizing

Select a run and use **Resize** on its **Duct run** or **Pipe run** tab to
change its size or shape; the fittings follow, with transitions where it
meets another size. **Split** (`S`) cuts a straight run where you click, so
you can resize one stretch. Select several runs and **Resize** on the **Selection** tab gives
them all a new size in one edit.

The trade tabs size whole systems:

- **Mechanical › Analyze › Size ducts** sizes every duct run of the air
  systems you pick from the airflow it carries. You see each change first,
  and it is one undo.
- **Plumbing › Analyze › Auto-size**. Off, every pipe is checked and sizes
  are suggested; nothing changes until you accept. On, suggested sizes apply
  as you model.

### Upsize branch wire for voltage drop

Open **Electrical › Panel view**, choose a panel and select a circuit.
Leave **Breaker (A)** at the required rating. Under **Wire**, choose the
larger size you need. Check the equipment ground shown below the selector
before you save. This step uses NEC 250.122(B) for a single set of
conductors on systems up to 1000 V. Editing the breaker also rechecks a
manual wire size. If the wire is too small, choose a larger one or return
to the breaker default.

The starting size is the panel schedule minimum for that breaker. It
assumes 30°C ambient, three current-carrying conductors, 90°C insulation
and 60°C terminals through 100 A or 75°C above 100 A. It takes no
next-size-up allowance or special motor protection exception. The ground
uses the phase material and increases by the same circular-mil ratio.
Verify the actual installation, any exceptions and voltage drop separately.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/branch-wire-dark.png">
  <img alt="Circuit HP-1-7 with a 20 A breaker, #8 copper wire and a proposed #8 equipment ground" src="images/branch-wire-light.png" width="720">
</picture>

Try circuit 7 on panel HP-1 in the Showcase model. Change the wire from
`#10` to `#8` and save. The **Wire** column on sheet E-101 reads `2#8, #8 G`.
A larger existing ground is kept. To clear the manual conductor sizes and
resume automatic sizing, choose **Default for the breaker** and save.

![Panel HP-1 with #8 wire and ground on circuit 7, #10 on circuit 9 and #12 on circuit 11, each at 20 A](images/branch-wire-schedule.png)

## Spaces and rooms

Spaces are the rooms and zones you design for. Open them from the **Plan**
group on the **Model** tab or a trade tab: **Spaces**,
**Room from walls** (hover inside a room's walls, then click) and
**Find rooms from walls** (you accept or reject each room before anything is
saved). **Split space** draws a line wall to wall across a room to give it
sub-rooms.

The **Spaces** panel in the sidebar has **Draw space**, **Add drawing** (an
architect's PDF or picture to trace over; set its scale first),
**Make from rooms** and a **Rooms from walls** menu. Spaces are drawn on the
level of the open floor plan.

## Ceiling finishes in plan

Open **A-104** in Showcase and compare the restroom at the upper left
with the studio on the right. The gypsum board is plain. The acoustic
tiles show a grid. If you set a grid on the ceiling itself, the plan uses
that spacing and direction even on a plain finish.

[Ceiling plan in light mode](images/ceiling-plan-light.png) · [Dark mode](images/ceiling-plan-dark.png)

## Glazed swing doors

Select a single swing door and turn on **Glazed leaf** beside the hinge
and swing controls. The moving leaf gets one clear pane and an opaque frame.
**Reset** restores the door type's setting. In the Showcase model, look for
D102 in the door schedule on sheet A-103.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/glazed-swing-door-dark.png">
  <img alt="Opaque and glazed single swing doors side by side" src="images/glazed-swing-door-light.png" width="420">
</picture>

## Schedules

A schedule lists items from the model as a spreadsheet. It reads the model
live, and changes you type in it go back into the model.

- **New schedule…** (on most tabs, and in the **+** menu) asks
  **What it lists**, a **Name** and the columns, and can place it on a
  sheet.
- **Open a schedule** opens one you have.
- **Manage › Library** holds the firm's shared calculations, fields and
  schedule templates.

## Notes, tags and dimensions

The **Annotate** tab works on an open sheet, plan, section or detail view.
It has **Dimension**, **Detail line**, **Revision cloud**, **Text** (a note;
drag its grips to re-wrap), **Tag**, **Keynote**, **Callout**, **Tag all**,
**Tag styles** and **Text styles**.

- **Tag** labels an element with its size, mark or CFM.
- **Tag all** tags every untagged duct, pipe, terminal, fixture and piece of
  equipment in the view. Undo removes them all.
- **Keynote** gives elements a key and a keynote tag. A sheet's keynote list
  (**Sheets › Live table › Keynote list**) shows the words.
- **Text styles**, in the **Text** menu, sets a font, height, weight, background
  and colour once, and which text uses it by default. Tick **View titles on
  sheets** to restyle the title under every view on every sheet. The scale line under it follows, and
  **Arrange views** leaves room for a larger title.

### Reading crowded grids in section

In a section or elevation, follow each slanted leader from its bubble
to the vertical grid line. That line marks the grid's true location.
The four close grids on [Showcase sheet S-530](images/section-grid-heads.png)
show how the bubbles spread apart while grids 41 and 42 stay straight.
If the bubbles cannot all fit in one row, widen the crop or choose a
larger drawing scale.

## Sheets

Make a sheet with **Sheets › New sheet** or **+ › New sheet**, then drag
views onto it. Under **Title block › Built in**, choose ARCH D, ANSI B, or an
ISO landscape size from A0 through A4. To resize an existing sheet, open
**Edit title block**. Print the exported PDF at actual size on matching paper
to keep the drawing scale.

[Title block picker in light mode](images/iso-paper-light.png) · [Dark mode](images/iso-paper-dark.png)

The **Sheets** tab has:

- **Title block**: the sheet number, name and title block fields.
- **Arrange views**: rows or a grid inside the border.
- **Revisions**: the sheet's revision table.
- **Project info**: name, number, address, people, issue date and status,
  filled in once and printed on every sheet.
- **Print set**: the whole set to one PDF, a page per sheet, at scale.
- **Issue set**: checks the set against its last print, adds the revision
  row and issues it. If the model check finds errors, or couldn't finish,
  tick its box to issue anyway.
- **Export IFC**: the saved model as an IFC 4.3 file for other BIM and
  coordination software.

**Print set…** and **Issue set…** are also under **Sheets** in the sidebar.

### Share title block values across sheets

Open **Sheets › Sheet › Project info** after adding a title block that asks
for project fields. Enter a value such as **Drawing package** once. Each
sheet using that field shows the same value unless it has its own override.
Clear the override to use the shared value again.

[Project information in light mode](images/project-fields-light.png) · [Dark mode](images/project-fields-dark.png)

A title block can show different content in the same panel on different
sheets. The assigned discipline controls the panel. If the discipline is
empty, the template can use a sheet number prefix such as **A** in **A-101**.
An assigned discipline with no matching panel keeps the base artwork.

A sheet keeps its saved copy of the layout. To adopt a newer copy of the
same library item, open the sheet properties, choose **Use library revision**
with the new number, check the revision table and save.

## Download a linked IFC

When your host offers the original IFC, open **Linked models**, choose
**…** beside the reference and select **Download source IFC**. Check the
version number in the menu before downloading. The file keeps its original
coordinates, so record any placement adjustments separately.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/linked-source-dark.png">
  <img alt="The Entry model options include Download source IFC for version 3" src="images/linked-source-light.png" width="420">
</picture>

## Branches and versions

Main is the model everyone shares. A branch is a copy you can try changes in
without touching Main. A version is a saved point you can come back to.

**Keep an open review current.** On Main, a model manager can open
**Branch approvals** and enter names or patterns under **Automatic review
submissions and updates**. For example, `work/*` matches `Work/Lighting`.
Leave the field blank to require confirmation.

When the review author or model owner saves a matching shared branch in the
hosted editor, its open review updates in the background. The discussion stays in place, checks run again,
and reviewers must approve the new revision. A save never opens a new review
or merges the branch. Drafts, closed reviews and private copies stay unchanged.
If checks fail to run or access changes, compare the submitted revision with
the branch head before refreshing manually.

**Find your branch.** Open the **Branch: Main** menu above the model.
**My branches** lists open branches you or your assistant started, followed
by **Other branches**. When the host shares a creator’s name, it appears
beside the branch. Merged and closed branches stay at the bottom.

To see just your open branches in the revision history graph, choose
**Mine**. You can still search within that list. Choose **Open** to see
everyone’s open branches again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/branch-picker-dark.png">
  <img alt="My branches lists the assistant’s study and my lighting branch above Other branches" src="images/branch-picker-light.png" width="336">
</picture>

**New branch…** asks for a **Name** and what to **Start from** (now, or a
saved version). On a branch, use **Back to Main** to return. **Close branch…**
stops further edits to the branch and leaves Main unchanged. **Show Main
beside** compares the branch with Main.

To bring a branch's changes into Main, use **Propose merge to Main**.
Main changes only when the approved parts land. If the model server does
not merge branches yet, the editor says so.

**Versions.** **Manage › Versions & sign-off › Versions** lists saved
versions and issued sets. Type a name (for example "Before VE") and press
**Save version**. **New branch from this version** starts a branch there.

You need **Can edit** access to start branches and save versions.

**Saved revision playback.** Select one or more native elements, then open **Versions**.
Choose a saved revision, or step with **Older** and **Newer**. The first 40
selected elements show their saved construction stage assignment, and the
stage name, order and planned dates when its saved definition is readable.
The panel distinguishes no stored assignment, absence and unread history.
Other elements were not assessed. With one wall selected, the same panel
also shows its saved centreline endpoints, length and thickness. This does
not change the live model, draw a historical scene or restore a version. A
script reads the same stage rows with `schedule.stageAt` (the stage-at
example); Showcase sheet G-995 shows them live for the model as it stands. The picker shows up to 20 named
revisions of this model and reads at most 120 revisions back from the confirmed
head. If the history is unavailable, the panel says why instead of showing the
live wall. View-only reviewers can use playback where the server supports
revision history.

**Your version catch-up.** Mark where you stopped reading. Open
Manage › Versions on the Showcase and press **Mark reviewed up to here** on
any saved version row (or **Mark revision N reviewed up to here** for the
newest saved version). Save more versions, or mark an earlier row, and
Versions shows "N newer versions since you last reviewed", with **Jump to
earliest newer version** to take you to the first one after your marker. The
marker is yours alone. It is not a model record, it is never shared, exported
or shown to anyone else, and it does not change the model. Two named saves at
one revision count separately, in save order. Main, each branch, and each
named copy keeps its own independent private marker. The local editor keeps
each line's marker in this browser. The signed-in web app keeps each line's
marker in your account, and checks that you can open that exact model, branch
or copy and that the version belongs to its saved versions before keeping it.
If the marked version is gone, Versions asks you to mark a new one instead of
guessing how much changed.

## Keys

These are the keys the tooltips name.

| Key | What it does |
| --- | --- |
| `/` | Find a tool |
| `P` | Place part |
| `D` | Route |
| `M` | Move |
| `B` | Box select |
| `S` | Split a run |
| `F` | Fit everything in view |
| `5` | Orthographic on or off in 3D outside Walk |
| `4` | Download a Walk photo |
| `6` | Save a photo and viewpoint to the project in Walk |
| `5` | Mark a measurement point or clear the result in Walk |
| `E` | Open or close a nearby door in first-person Walk |
| `]` / `[` | Rise / drop 1 ft while routing |
| `O` | Offset around, while routing |
| Enter | Finish the route here |
| Esc | Stop the tool, or deselect |
| Del | Delete the selection (asks first) |
| Ctrl+Z / Cmd+Z | Undo |
| Shift+Ctrl+Z / Shift+Cmd+Z | Redo |

Next: [Connect Claude or another assistant](connect-claude.md) to have an
assistant build and change the model by script.
