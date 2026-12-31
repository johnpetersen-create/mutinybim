'use client'

import { useEffect, useState } from 'react'

type FontSetLike = Pick<FontFaceSet, 'status' | 'ready'> & {
  readonly addEventListener?: FontFaceSet['addEventListener']
  readonly removeEventListener?: FontFaceSet['removeEventListener']
}

function readFonts(): FontSetLike | null {
  if (typeof document === 'undefined') return null
  return (document as { fonts?: FontSetLike }).fonts ?? null
}

/**
 * True when `document.fonts` reports `'loaded'`, or when the environment does
 * not implement `document.fonts` (SSR / jsdom fallback).
 */
export function useFontsReady(): boolean {
  const [ready, setReady] = useState<boolean>(() => {
    const fonts = readFonts()
    return fonts ? fonts.status === 'loaded' : true
  })

  useEffect(() => {
    const fonts = readFonts()
    if (!fonts) {
      setReady(true)
      return
    }
    let active = true
    const sync = () => {
      if (active) setReady(fonts.status === 'loaded')
    }
    sync()
    void Promise.resolve(fonts.ready).then(
      () => sync(),
      () => {
        if (active) setReady(true)
      },
    )
    if (typeof fonts.addEventListener === 'function' && typeof fonts.removeEventListener === 'function') {
      fonts.addEventListener('loading', sync)
      fonts.addEventListener('loadingdone', sync)
      fonts.addEventListener('loadingerror', sync)
      return () => {
        active = false
        fonts.removeEventListener?.('loading', sync)
        fonts.removeEventListener?.('loadingdone', sync)
        fonts.removeEventListener?.('loadingerror', sync)
      }
    }
    return () => {
      active = false
    }
  }, [])

  return ready
}
