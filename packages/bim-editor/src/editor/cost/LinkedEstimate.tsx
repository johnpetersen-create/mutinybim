// SPDX-License-Identifier: Apache-2.0
'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { constructionEstimate } from '@permitzip/bim-kernel'
import { pricePrivateBook } from '@permitzip/bim-editor-contracts/bim/cost-source/private-book'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { selectModel, type ModelStore } from '../model-store'
import { useModelSelector } from '../use-model-selector'
import { usePrivateEstimate } from './use-private-estimate'

interface Props {
  store: ModelStore
  scope: string
  branch: string | null
  opening: boolean
}

function useCurrentEstimate({ store, scope, branch, opening }: Props) {
  const port = useEditorHost().data.privateEstimate
  const snapshot = usePrivateEstimate(port, branch, scope)
  const linked = opening ? null : snapshot
  const book = linked?.book
  const model = useModelSelector(book ? store : null, selectModel)
  const waiting = !!port && (opening || (!!branch && !linked))
  const unavailable = !!linked?.unavailable

  return useMemo(() => {
    const state = { waiting, unavailable, model, book }
    if (!book || !model) return { ...state, result: null }
    try {
      const priced = pricePrivateBook(model, book)
      return { ...state, result: typeof priced === 'string' ? priced : { priced, estimate: constructionEstimate(model, priced) } }
    } catch {
      return { ...state, result: 'Could not price this book. Check the phase, amounts and units.' }
    }
  }, [waiting, unavailable, model, book])
}

const Context = createContext<ReturnType<typeof useCurrentEstimate> | null>(null)

/** One authorized subscription and one priced takeoff for the ribbon, Project Hub and schedules. */
export function LinkedEstimateProvider({ children, ...props }: Props & { children: ReactNode }) {
  const value = useCurrentEstimate(props)
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useLinkedEstimate() {
  return useContext(Context)
}
