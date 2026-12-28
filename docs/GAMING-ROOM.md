# The gaming room

Read this before you build anything for Walk, meetings, avatars, NPCs, games or
guests.

A project is a room people meet in. They walk through the real building
together, talk, and change it while they are inside it. Someone says "make that
wall a door, and add a guy who chases us". Their agent writes a BIM script, and
the door and the character appear around everyone, while the plans, schedules
and sheets update from the same model. They are designing and playing at once.
Talking to each other is the point of being there.

## One building, one walk, one room

- **One model.** What people play in is the building the drawings come from.
  There is no separate game level, export or simplified copy to keep in step.
- **One walk.** Hosts, teammates, guests and games use the same viewer, hands,
  doors, vehicles and voice. A guest link is another way into the same room. It
  may show less of the project, but it never opens a different app.
  Imported objects have their exact shape for guests too: their page fetches each
  one after the building is on screen, and only a shape the guests' own copy of
  the building uses.
- **One change path.** A change made in the room is a normal edit: checked,
  previewed, approved, saved, undoable and visible on the sheets.

## Everything in it can be made without changing our code

A person describes what they want, and their agent writes a script. So:

- Any part can do things: open, turn, carry, drive, light up, fall, make a
  sound, keep score. Avatars, characters and vehicles are parts too, as
  detailed as any other part and saved in the same library.
- A character drawn in another program can come in too: a person brings the
  rigged `.glb` in with its pictures and movements, and a script says when it
  does which (`parts.skinFiles`, the `rigged-character` example).
- Whoever chooses no avatar is one of the people the host offers, in work
  clothes. A view's `wear` names another crew, and a list a server reads says
  who they are for everyone ([Offer figures by name](OFFERED-FIGURES.md)).
- What a character does and how a game is played are data a script writes. A new
  game must never need a new release.
- When a script can't do something, add the missing piece to the kernel, with a
  kit function and an example. Never special-case one game, building or part.
- What the building's engineering says is true in the game: a breaker turns off
  its own circuit, and a door swings the way its schedule says.

## Ask this before you call it done

1. Can two people and a guest do it together, while talking?
2. Can an agent make another one like it with a script, in a model you have
   never seen?
3. If someone changes the building while people are in it, does it keep working?
4. Does it stay smooth in a large, detailed building? The cost must follow what
   changed or what is near, never the whole model.

If an answer is no, say so in the PR.
