module opening_hosts

abstract sig Opening {}
sig Door, Window extends Opening {}
sig Wall {}

sig Snapshot {
  walls: set Wall,
  openings: set Opening,
  host: Opening -> lone Wall
}

pred wellFormed[s: Snapshot] {
  s.host.Wall = s.openings
  Opening.(s.host) in s.walls
}

fun hosted[s: Snapshot, w: Wall]: set Opening { s.host.w }

// Removing a wall with its hosted openings is one permitted outcome.
// This abstraction does not require the editor to pick cascade over refusal.
pred cascadeDelete[s, t: Snapshot, w: Wall] {
  w in s.walls
  t.walls = s.walls - w
  t.openings = s.openings - hosted[s, w]
  t.host = t.openings <: s.host
}

// The assignment to the two replacement walls is nondeterministic.
// Validity here says nothing about which half has the correct geometry.
pred replaceWithSplit[s, t: Snapshot, disj w, left, right: Wall] {
  w in s.walls
  no (left + right) & s.walls
  t.walls = s.walls - w + left + right
  t.openings = s.openings
  all o: s.openings - hosted[s, w] | o.(t.host) = o.(s.host)
  all o: hosted[s, w] | one o.(t.host) and o.(t.host) in left + right
  t.host.Wall = t.openings
}

pred rawLand[s, t: Snapshot, o: Opening, w: Wall] {
  o not in s.openings
  t.walls = s.walls
  t.openings = s.openings + o
  t.host = s.host + o->w
}

pred landEditableOpening[s, t: Snapshot, o: Opening, w: Wall] {
  w in s.walls
  rawLand[s, t, o, w]
}

assert DeleteKeepsHosts {
  all disj s, t: Snapshot, w: Wall |
    wellFormed[s] and cascadeDelete[s, t, w] implies wellFormed[t]
}

assert SplitKeepsHosts {
  all disj s, t: Snapshot, disj w, left, right: Wall |
    wellFormed[s] and replaceWithSplit[s, t, w, left, right] implies wellFormed[t]
}

assert EditableImportKeepsHosts {
  all disj s, t: Snapshot, o: Opening, w: Wall |
    wellFormed[s] and landEditableOpening[s, t, o, w] implies wellFormed[t]
}

pred WitnessDelete {
  some disj s, t: Snapshot, w: Wall |
    wellFormed[s] and some hosted[s, w] and cascadeDelete[s, t, w] and wellFormed[t]
}

pred WitnessSplit {
  some disj s, t: Snapshot, disj w, left, right: Wall |
    wellFormed[s] and some hosted[s, w] and replaceWithSplit[s, t, w, left, right] and wellFormed[t]
}

pred WitnessImport {
  some disj s, t: Snapshot, o: Opening, w: Wall |
    wellFormed[s] and landEditableOpening[s, t, o, w] and wellFormed[t]
}

// Controls: remove a wall without touching its dependants, leave one
// opening pointing at the replaced wall, or land against an absent host.
pred MutantDelete {
  some disj s, t: Snapshot, w: Wall {
    wellFormed[s]
    w in s.walls
    some hosted[s, w]
    t.walls = s.walls - w
    t.openings = s.openings
    t.host = s.host
    not wellFormed[t]
  }
}

pred MutantSplit {
  some disj s, t: Snapshot, disj w, left, right: Wall {
    wellFormed[s]
    w in s.walls
    no (left + right) & s.walls
    some hosted[s, w]
    t.walls = s.walls - w + left + right
    t.openings = s.openings
    t.host = s.host
    not wellFormed[t]
  }
}

pred MutantImport {
  some disj s, t: Snapshot, o: Opening, w: Wall {
    wellFormed[s]
    w not in s.walls
    rawLand[s, t, o, w]
    not wellFormed[t]
  }
}

check DeleteKeepsHosts for 5 but exactly 2 Snapshot expect 0
check SplitKeepsHosts for 5 but exactly 2 Snapshot expect 0
check EditableImportKeepsHosts for 5 but exactly 2 Snapshot expect 0
run WitnessDelete for 5 but exactly 2 Snapshot expect 1
run WitnessSplit for 5 but exactly 2 Snapshot expect 1
run WitnessImport for 5 but exactly 2 Snapshot expect 1
run MutantDelete for 5 but exactly 2 Snapshot expect 1
run MutantSplit for 5 but exactly 2 Snapshot expect 1
run MutantImport for 5 but exactly 2 Snapshot expect 1
