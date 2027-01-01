# Decisions: a deck note on something drawn as a slab

What `building.annotateDeck` and the Inspector do with an ordinary slab. Issue
[#475](https://github.com/vibhanshu-mishra/mutinybim/issues/475).

Status of every row: **proposed**, 2026-12-31. No owner approval is recorded.

| ID | Decision | Why, and what was rejected | Consequence and limits | Reopen when |
| --- | --- | --- | --- | --- |
| DECK-T-01 | A deck note on an ordinary slab is still refused. The refusal says what the slab is and the words that will let it through | Nothing in the model says it is a deck. Rejected: changing the class because somebody typed a gauge | A script that relied on the old message text must read the new one. It still says "not a structural deck" | - |
| DECK-T-02 | Concrete on metal deck, drawn as one slab, is a statement on that slab: `struct.slab_on_deck`. Its class, material, bars and thickness stay | It is a concrete slab. Rejected: making it a `struct.floor_deck`, which takes it off architectural plans and, with no material, prints as bare steel | One element stands for both, so its thickness prints as the total | The slab and its deck are wanted as two elements in one step. See #471 for two that overlap |
| DECK-T-03 | Bare steel deck is a change of class, asked for by name, and refused where the slab has concrete, bars, a layered assembly or another material, or is 3 in. or thicker with no material | A thick floor with no material prints a concrete note today. Turning it into deck would drop that note | A deep deck drawn as a slab with no material needs its steel material first | Someone needs deep deck without a material |
| DECK-T-04 | The slab-on-deck note uses the wording of the composite deck symbol that is already in the library, and prints a blank for bars or a profile nobody entered | One wording for both. Rejected: leaving a blank out, which reads as none | The topping over the ribs isn't printed, because one thickness can't give it | Topping depth becomes a value |
| DECK-T-05 | An existing deck, or a slab with deck values and no statement, prints as before | Those drawings are in use | A `struct.floor_deck` of concrete still keeps its deck values without printing them until it is stated to be a slab on deck | - |
| DECK-T-06 | No capacity, weight or composite action is worked out from any of this | A note is not a design | - | - |
