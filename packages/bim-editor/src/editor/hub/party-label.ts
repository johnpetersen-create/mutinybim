import { PROJECT_TEAM_PARTY } from '@permitzip/bim-kernel'

/** Who a private note is for, as the editor names them. */
export const partyLabel = (partyId: string | null): string => (partyId === PROJECT_TEAM_PARTY ? 'Project team' : (partyId ?? 'Nobody'))
