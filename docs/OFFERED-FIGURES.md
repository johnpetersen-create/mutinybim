# Offer figures by name

A script can place a person by name:

```ts
reads: { partTypes: ["people.office-man"] },
// …
equipment.place(ctx, { level, type: "people.office-man", at, rotationDeg: 90 });
```

Try it with `npm run example -- people-by-name`.

MutinyBIM comes with six people. Their files, about 2 to 3 MB each, are in
`packages/bim-library/figures`, so every server has them and nobody uploads
anything. A file is read only when somebody is placed. It then belongs to the
project: it counts toward the owner's storage once, however many of that person
stand in it. It goes along with a copy, is given to guests who may see the
person, and is freed with the project. These are the rules for imported shapes.

| Name | Who |
| --- | --- |
| `people.casual-woman` | Woman in a T-shirt and jeans |
| `people.office-man` | Man in a blue shirt |
| `people.casual-man` | Man in a denim jacket |
| `people.construction-woman` | Woman in construction clothes |
| `people.construction-man` | Man in coveralls with a tool belt |
| `people.vest-man` | Man in an orange safety vest |

They come from the Microsoft Rocketbox Avatar Library (MIT, Copyright (c) 2020
Microsoft). The credit is in each file and stays with it.

For projects to keep the files, the app must be able to store imported shapes,
which on hosted uploads needs that feature's migration. Until then, placing one
of the six is refused with the reason, and nothing changes.

## Who people look like in a walk

Someone who walks without choosing an avatar is one of the people in work
clothes, always the same one, for themselves and for everyone else, guests
included. Under Walk, the avatar list shows who they are. There they can be
anyone else, or the plain person. A choice is kept. The hands in front of them
are that person's, with their own sleeves.

A figure is read when somebody in the walk is seen as them, never before a walk
starts, and nothing is saved in the project. Until it is there, and wherever it
can't be had or drawn (a computer without a real graphics card, a file that is
gone), people are drawn as the plain person.

- **For one walk**, a script names the crew. They can be people a host offers,
  your own avatar part types or the built-in ones:

  ```ts
  rendering.walkthroughPreset(ctx, {
    roomName: "Lobby",
    walkProfile: { wear: ["people.construction-woman", "people.construction-man"] },
  });
  ```

  `wear: []` keeps everyone who chose nobody plain.
- **For a whole server**, a list says it with `everyday` (below).

## Offer your own

A list is data. Anyone who runs a server can offer their own people, robots or
mascots without a change to the code:

```json
{
  "format": "mutinybim-figures",
  "version": 1,
  "everyday": ["acme.guide"],
  "figures": [
    {
      "id": "acme.guide",
      "name": "Museum guide",
      "digest": "sha384:…",
      "bytes": 3061965,
      "source": { "title": "Museum guide", "author": "Acme", "license": "CC-BY-4.0" },
      "motions": { "still": "Idle", "walk": "Walk" },
      "head": "Head",
      "hands": { "hand": "#c48d76", "sleeve": "#2b3f63", "finish": "skin" }
    }
  ]
}
```

- `id` is what a script places. Start it with your own word. The same id in two
  lists means the later one.
- `motions` names the file's own movements, and `head` the bone that follows
  where the figure looks.
- `hands` says what whoever walks as them sees of themselves, in colors like
  `#c48d76`. `finish` is `skin` or `glove`. Without a `sleeve` the arm is like the
  hand. Without `hands` they see plain gloves.
- `everyday` says who people are in a walk when they chose nobody. A list that
  has it also offers its figures to everyone who walks, guests included. Without
  it, only scripts and the walks that name them (`wear`) use them. The last list
  that has it decides, and `[]` means the plain person.
- `tools/characters` writes this list with the files.

### On a server

1. Get a folder with your files. [Make it](../tools/characters/README.md), or
   use one somebody made: the next step checks every file.
2. Name the lists in `MUTINYBIM_WEB_FIGURE_LISTS` (JSON files, by commas).
3. On the server, or on any computer that has the app's settings, run:

   ```bash
   npm run web:offer-files -- /path/to/figures
   ```

   It checks each file's size and digest against the lists, stores the ones that
   aren't there, and reads them back. Run again, it changes nothing.
   `npm run web:offer-files -- --check` only says what is there. Its first
   line says where the files go: "a folder on this computer" means the settings
   of an app that runs elsewhere are missing.

The files go where the app keeps its other private files: the hosted storage,
your bucket, or the data folder. The app reads the lists when it starts, and one
that can't be read stops the start with the reason.

### On your own computer

Point the dev server and the local tool server at the folder, with its list in
`figures.json`:

```bash
MUTINYBIM_FIGURES_DIR=/path/to/figures npm run demo
```

A list holds for everyone on that server. The hosted app has no verified
organizations yet, so it can't offer one list to one organization only. Someone
there can still bring a character into their own project as a file.
