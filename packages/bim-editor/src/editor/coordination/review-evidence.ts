import type { CoordinationState } from './use-coordination'

type Ready = Extract<CoordinationState, { readonly status: 'ready' }>

/** Counts are about this saved model read and these rules, not a pass/fail for the building. */
export function coordinationCoverage(state: Ready) {
  const linked = !state.settings.include_linked
    ? { status: 'not_checked' as const, readCount: 0 }
    : state.linkedNote
      ? { status: 'not_read' as const, readCount: state.linkedCount, reason: state.linkedNote }
      : state.linkedCount === 0
        ? { status: 'not_found' as const, readCount: 0 }
        : { status: 'read' as const, readCount: state.linkedCount }
  return {
    rulesAvailable: state.availableRuleCount,
    rulesNotAssessable: state.notAvailable.map(({ rule, reason }) => ({ status: 'unsupported' as const, rule, reason })),
    rulesPartlyChecked: state.partlyChecked,
    links: linked,
  }
}

export function coordinationEvidence(state: Ready, current: { readonly modelId: string; readonly revision: number }) {
  if (state.revision !== current.revision || state.modelId !== current.modelId) return null
  return {
    schema: 'mutinybim.coordination-evidence/1',
    modelId: state.modelId,
    revision: state.revision,
    configuration: state.settings,
    coverage: coordinationCoverage(state),
    findings: { open: state.open, accepted: state.accepted.map(({ finding }) => finding) },
  }
}
