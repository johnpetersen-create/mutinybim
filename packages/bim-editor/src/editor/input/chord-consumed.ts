// A capture listener can consume the second key before another listener
// sees it. Cancel pending single-key actions in the same window first.
export const CHORD_CONSUMED = 'mutinybim:chord-consumed'
