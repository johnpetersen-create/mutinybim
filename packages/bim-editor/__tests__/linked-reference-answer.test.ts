// SPDX-License-Identifier: Apache-2.0
import { linkedModelsOf } from '../src/editor/linked-reference/use-linked-reference'

it('keeps what the host read each linked element as, and reads an answer from before it said', () => {
  const deck = { globalId: 'deck', name: 'Deck', ifcClass: 'IFCSLAB', box: [0, 0, 0, 1, 1, 1] }
  const elements = [{ ...deck, kind: 'roof' }, deck, { ...deck, kind: 7 }]
  expect(linkedModelsOf({ linked: [{ modelId: 'v1', linkId: 'arch', label: 'Architect', elements }] })).toEqual([
    { modelId: 'arch', version: 'v1', label: 'Architect', elements: [{ ...deck, kind: 'roof' }, deck] },
  ])
})
