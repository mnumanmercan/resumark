/**
 * `willOverflow` is the single predicate behind both the soft nudge and the
 * export's decision to switch page-break avoidance on. It has to agree exactly
 * with where html2pdf splits the canvas — 297 mm at 96 dpi = 1122.52 CSS px —
 * because the two thresholds disagreeing is what produced the old
 * "preview says one page, PDF has a 1-pixel second page" bug.
 *
 * jsdom has no layout engine, so scrollHeight is stubbed per element.
 * (The export itself can't be meaningfully unit-tested here: html2canvas needs
 * a real renderer. See the manual verification checklist in the task notes.)
 */
import { afterEach, describe, expect, it } from 'vitest'
import { willOverflow } from './usePDFExport'
import { A4_HEIGHT_PX, PDF_PAGE_HEIGHT_PX } from '@/constants/layout'

function addPreviewEl(id: string, scrollHeight: number): void {
  const el = document.createElement('div')
  el.id = id
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true })
  document.body.appendChild(el)
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('willOverflow', () => {
  it('is false for a missing element rather than throwing', () => {
    expect(willOverflow('nope-not-here')).toBe(false)
  })

  it('is false for an empty CV sitting at the min-height', () => {
    addPreviewEl('cv-min', A4_HEIGHT_PX)
    expect(willOverflow('cv-min')).toBe(false)
  })

  it('is false just below the split point', () => {
    addPreviewEl('cv-just-under', Math.floor(PDF_PAGE_HEIGHT_PX))
    expect(willOverflow('cv-just-under')).toBe(false)
  })

  it('is true at the first pixel past the split point', () => {
    addPreviewEl('cv-just-over', Math.ceil(PDF_PAGE_HEIGHT_PX))
    expect(willOverflow('cv-just-over')).toBe(true)
  })

  it('is true for a clearly two-page CV', () => {
    addPreviewEl('cv-two-page', 1800)
    expect(willOverflow('cv-two-page')).toBe(true)
  })
})
