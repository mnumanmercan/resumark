import { onBeforeUnmount, onMounted, ref } from 'vue'
import { A4_HEIGHT_PX, PDF_PAGE_HEIGHT_PX } from '@/constants/layout'

// How long the soft nudge stays on screen after the CV first spills onto a
// second page. Long enough to read a two-line sentence, short enough not to
// sit on top of the next thing the user does.
const NUDGE_VISIBLE_MS = 7000

/**
 * Watches the CV preview element and reports whether its content exceeds one
 * A4 page. The preview renders with `min-height` (never clipped), so
 * `scrollHeight` reflects the full content height; a ResizeObserver keeps the
 * measurement current as the user types. `transform: scale()` on an ancestor
 * does not affect scrollHeight, so the measurement is zoom-independent.
 *
 * The threshold is PDF_PAGE_HEIGHT_PX (1122.52), the exact height html2pdf
 * splits the canvas at — NOT the floored A4_HEIGHT_PX (1122) used for layout.
 * They differ for exactly one integer scrollHeight, 1123, and that is the
 * value that used to produce a "one page" preview alongside a two-page PDF.
 *
 * `showNudge` is the soft, non-blocking prompt: it flips true on each
 * transition into overflow and clears itself after NUDGE_VISIBLE_MS, or the
 * moment the user trims back under one page. It never blocks anything — a
 * two-page CV is a legitimate CV.
 */
export function useCVOverflow(elementId = 'cv-preview', nudgeMs: number = NUDGE_VISIBLE_MS) {
  const isOverflowing = ref(false)
  // Layout value (feeds the preview surface's height), so it uses the
  // floored layout constant rather than the fractional split threshold.
  const contentHeight = ref(A4_HEIGHT_PX)
  const showNudge = ref(false)

  let observer: ResizeObserver | null = null
  let nudgeTimer: ReturnType<typeof setTimeout> | null = null

  function clearNudgeTimer(): void {
    if (nudgeTimer !== null) {
      clearTimeout(nudgeTimer)
      nudgeTimer = null
    }
  }

  function dismissNudge(): void {
    clearNudgeTimer()
    showNudge.value = false
  }

  function measureNow(): void {
    const el = document.getElementById(elementId)
    if (!el) return
    contentHeight.value = el.scrollHeight

    const wasOverflowing = isOverflowing.value
    isOverflowing.value = el.scrollHeight > PDF_PAGE_HEIGHT_PX

    if (isOverflowing.value && !wasOverflowing) {
      // Fresh spill onto page 2 — nudge once, then get out of the way.
      clearNudgeTimer()
      showNudge.value = true
      nudgeTimer = setTimeout(() => {
        showNudge.value = false
        nudgeTimer = null
      }, nudgeMs)
    } else if (!isOverflowing.value && wasOverflowing) {
      // They trimmed it back to one page; the nudge has nothing left to say.
      dismissNudge()
    }
  }

  onMounted(() => {
    measureNow()
    const el = document.getElementById(elementId)
    if (!el || typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(measureNow)
    observer.observe(el)
  })

  onBeforeUnmount(() => {
    if (observer) {
      observer.disconnect()
      observer = null
    }
    clearNudgeTimer()
  })

  return { isOverflowing, contentHeight, measureNow, showNudge, dismissNudge }
}
