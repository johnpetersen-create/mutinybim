module sharing

sig Organization {}
sig Person { organizations: set Organization }
sig Model { steward: one Person, organization: one Organization, parent: lone Model, links: set Model }
abstract sig Lane {}
one sig Editor, History, Assistant extends Lane {}
abstract sig Visibility {}
one sig TeamNote, InternalNote extends Visibility {}
abstract sig InternalPolicy {}
one sig ExplicitAudience, OwningOrganization extends InternalPolicy {}
sig Note { model: one Model, visibility: one Visibility }

sig Grants {
  direct: Person -> Model,
  team: Organization -> Model,
  namedAudience: Note -> Person,
  internalPolicy: one InternalPolicy
}
sig ReadView {
  person: one Person,
  lane: one Lane,
  models: set Model,
  notes: set Note
}

fact WellFormedLineage {
  no m: Model | m in m.^parent or m in m.links
}

fun allowedModels[g: Grants, p: Person]: set Model {
  { m: Model | m.steward = p } + p.(g.direct) + p.organizations.(g.team)
}

fun allowedNotes[g: Grants, p: Person, modelsRead: set Model]: set Note {
  { n: Note | n.model in modelsRead and (
    n.visibility = TeamNote or
    (n.visibility = InternalNote and (
      (g.internalPolicy = ExplicitAudience and p in n.(g.namedAudience)) or
      (g.internalPolicy = OwningOrganization and n.model.organization in p.organizations)
    ))
  ) }
}

// Each surface receives a projection of the same model grants. Branch
// ancestry and linked references are data, not grants.
pred project[g: Grants, v: ReadView] {
  v.models = allowedModels[g, v.person]
  v.notes = allowedNotes[g, v.person, v.models]
}

assert SeparateBranchesAndLinks {
  all g: Grants, v: ReadView, disj m, other: Model |
    project[g, v] and m in v.models and other in m.links + m.parent + parent.m
    and v.person != other.steward and other not in v.person.(g.direct)
    and other not in v.person.organizations.(g.team)
    implies other not in v.models
}

assert InternalNotesRequireTheirAudience {
  all g: Grants, v: ReadView, n: Note |
    project[g, v] and n in v.notes and n.visibility = InternalNote implies
      n.model in v.models and (
        (g.internalPolicy = ExplicitAudience and v.person in n.(g.namedAudience)) or
        (g.internalPolicy = OwningOrganization and n.model.organization in v.person.organizations)
      )
}

assert SurfacesAgree {
  all g: Grants, disj v, w: ReadView |
    v.person = w.person and project[g, v] and project[g, w]
    implies (v.models = w.models and v.notes = w.notes)
}

pred dropDirect[s, t: Grants, p: Person, m: Model] {
  p->m in s.direct
  t.direct = s.direct - p->m
  t.team = s.team
  t.namedAudience = s.namedAudience
  t.internalPolicy = s.internalPolicy
}
assert RevocationDoesNotKeepHistory {
  all disj s, t: Grants, disj v, w: ReadView, m: Model |
    v.person = w.person and w.lane = History and dropDirect[s, t, v.person, m]
    and v.person != m.steward and m not in v.person.organizations.(t.team)
    and project[s, v] and project[t, w]
    implies m in v.models and m not in w.models
}

pred WitnessLinkAndBranchIsolation {
  some g: Grants, v: ReadView, disj branch, parentModel, child, linked: Model {
    branch.parent = parentModel
    child.parent = branch
    linked in branch.links
    v.person->branch in g.direct
    project[g, v]
    branch in v.models
    no v.models & (parentModel + child + linked)
  }
}

pred WitnessSharedReadSurfaces {
  some g: Grants, disj v, w: ReadView, n: Note {
    v.person = w.person
    v.lane = Editor
    w.lane = Assistant
    project[g, v]
    project[g, w]
    n.model in v.models & w.models
    n in v.notes & w.notes
  }
}
pred WitnessOutsideReaderWithoutInternalNote {
  some g: Grants, v: ReadView, n: Note {
    g.internalPolicy = OwningOrganization
    n.visibility = InternalNote
    n.model.organization not in v.person.organizations
    v.person->n.model in g.direct
    project[g, v]
    n.model in v.models
    n not in v.notes
  }
}

pred WitnessNamedAudience {
  some g: Grants, v: ReadView, n: Note {
    g.internalPolicy = ExplicitAudience
    n.visibility = InternalNote
    n.model.organization not in v.person.organizations
    v.person->n.model in g.direct
    n->v.person in g.namedAudience
    project[g, v]
    n in v.notes
  }
}

pred WitnessHistoryRevocation {
  some disj s, t: Grants, disj v, w: ReadView, m: Model {
    v.person = w.person
    w.lane = History
    dropDirect[s, t, v.person, m]
    v.person != m.steward
    m not in v.person.organizations.(t.team)
    project[s, v]
    project[t, w]
    m in v.models
    m not in w.models
  }
}

// Controls make the defective projection explicit; they are not claims
// about the hosted product's implementation.
pred MutantFollowsLink {
  some g: Grants, v: ReadView, disj m, other: Model {
    m in allowedModels[g, v.person]
    other in m.links
    other not in allowedModels[g, v.person]
    v.models = allowedModels[g, v.person] + allowedModels[g, v.person].links
    other in v.models
  }
}

pred MutantIncludesAllPrivateNotes {
  some g: Grants, v: ReadView, n: Note {
    g.internalPolicy = ExplicitAudience
    n.visibility = InternalNote
    v.person not in n.(g.namedAudience)
    v.models = allowedModels[g, v.person]
    n.model in v.models
    v.notes = { candidate: Note | candidate.model in v.models }
    n in v.notes
  }
}

pred MutantCachesHistoryAfterRevocation {
  some disj s, t: Grants, disj v, w: ReadView, m: Model {
    v.person = w.person
    w.lane = History
    dropDirect[s, t, v.person, m]
    v.person != m.steward
    m not in v.person.organizations.(t.team)
    project[s, v]
    w.models = v.models
    m in w.models
    m not in allowedModels[t, w.person]
  }
}

check SeparateBranchesAndLinks for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 0
check InternalNotesRequireTheirAudience for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 0
check SurfacesAgree for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 0
check RevocationDoesNotKeepHistory for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 0
run WitnessLinkAndBranchIsolation for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run WitnessSharedReadSurfaces for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run WitnessOutsideReaderWithoutInternalNote for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run WitnessNamedAudience for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run WitnessHistoryRevocation for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run MutantFollowsLink for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run MutantIncludesAllPrivateNotes for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
run MutantCachesHistoryAfterRevocation for 4 but exactly 2 Organization, exactly 2 Grants, exactly 2 ReadView expect 1
