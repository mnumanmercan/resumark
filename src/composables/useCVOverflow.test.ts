/**
 * useCVOverflow measures the preview's scrollHeight against the A4 page
 * height. jsdom has no layout engine, so scrollHeight is stubbed per element
 * and ResizeObserver is replaced with a controllable fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { useCVOverflow } from './useCVOverflow'
import { A4_HEIGHT_PX, PDF_PAGE_HEIGHT_PX } from '@/constants/layout'

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  callback: ResizeObserverCallback
  observed: Element[] = []
  disconnected = false

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    FakeResizeObserver.instances.push(this)
  }
  observe(el: Element): void {
    this.observed.push(el)
  }
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true
  }
  trigger(): void {
    this.callback([], this as unknown as ResizeObserver)
  }
}

function mountWithComposable(
  elementId: string,
  nudgeMs?: number,
): {
  result: ReturnType<typeof useCVOverflow>
  unmount: () => void
} {
  let result!: ReturnType<typeof useCVOverflow>
  const app = createApp(
    defineComponent({
      setup() {
        result =
          nudgeMs === undefined ? useCVOverflow(elementId) : useCVOverflow(elementId, nudgeMs)
        return () => h('div')
      },
    }),
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  app.mount(host)
  return {
    result,
    unmount: () => {
      app.unmount()
      host.remove()
    },
  }
}

function addPreviewEl(id: string, scrollHeight: number): HTMLElement {
  const el = document.createElement('div')
  el.id = id
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true })
  document.body.appendChild(el)
  return el
}

beforeEach(() => {
  FakeResizeObserver.instances = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('useCVOverflow', () => {
  it('reports overflow when content exceeds one A4 page', () => {
    addPreviewEl('cv-overflow-test', 1500)
    const { result, unmount } = mountWithComposable('cv-overflow-test')

    expect(result.isOverflowing.value).toBe(true)
    expect(result.contentHeight.value).toBe(1500)
    unmount()
  })

  it('reports no overflow for a one-page CV', () => {
    addPreviewEl('cv-fit-test', A4_HEIGHT_PX)
    const { result, unmount } = mountWithComposable('cv-fit-test')

    expect(result.isOverflowing.value).toBe(false)
    unmount()
  })

  it('re-measures when the observed element resizes', () => {
    const el = addPreviewEl('cv-resize-test', 1000)
    const { result, unmount } = mountWithComposable('cv-resize-test')
    expect(result.isOverflowing.value).toBe(false)

    Object.defineProperty(el, 'scrollHeight', { value: 1600, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()

    expect(result.isOverflowing.value).toBe(true)
    expect(result.contentHeight.value).toBe(1600)
    unmount()
  })

  it('disconnects the observer on unmount', () => {
    addPreviewEl('cv-unmount-test', 1000)
    const { unmount } = mountWithComposable('cv-unmount-test')
    unmount()
    expect(FakeResizeObserver.instances[0]!.disconnected).toBe(true)
  })
})

describe('useCVOverflow — page-split threshold', () => {
  // The threshold is the exact height html2pdf splits the canvas at
  // (1122.52 px), not the floored layout constant. 1123 is the single integer
  // where the two disagree, and it is a real two-page export: it used to show
  // as "one page" in the UI while the PDF quietly gained a 1-pixel page 2.
  it('does not flag a CV that exactly fills the layout page height', () => {
    addPreviewEl('cv-exact-test', A4_HEIGHT_PX)
    const { result, unmount } = mountWithComposable('cv-exact-test')

    expect(result.isOverflowing.value).toBe(false)
    expect(result.showNudge.value).toBe(false)
    unmount()
  })

  it('flags 1123 px — one pixel past the real split point', () => {
    expect(PDF_PAGE_HEIGHT_PX).toBeGreaterThan(A4_HEIGHT_PX)
    expect(PDF_PAGE_HEIGHT_PX).toBeLessThan(1123)

    addPreviewEl('cv-sliver-test', 1123)
    const { result, unmount } = mountWithComposable('cv-sliver-test')

    expect(result.isOverflowing.value).toBe(true)
    unmount()
  })
})

describe('useCVOverflow — soft nudge', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('raises the nudge when the CV first spills onto a second page', () => {
    const el = addPreviewEl('cv-nudge-test', 1000)
    const { result, unmount } = mountWithComposable('cv-nudge-test')
    expect(result.showNudge.value).toBe(false)

    Object.defineProperty(el, 'scrollHeight', { value: 1400, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()

    expect(result.isOverflowing.value).toBe(true)
    expect(result.showNudge.value).toBe(true)
    unmount()
  })

  it('is a nudge, not a gate — it clears itself after the visible window', () => {
    const el = addPreviewEl('cv-nudge-timer-test', 1000)
    const { result, unmount } = mountWithComposable('cv-nudge-timer-test', 5000)

    Object.defineProperty(el, 'scrollHeight', { value: 1400, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()
    expect(result.showNudge.value).toBe(true)

    vi.advanceTimersByTime(5000)
    expect(result.showNudge.value).toBe(false)
    // Overflow itself is unchanged — the badge stays, only the toast goes.
    expect(result.isOverflowing.value).toBe(true)
    unmount()
  })

  it('does not re-nudge while the CV simply stays over one page', () => {
    const el = addPreviewEl('cv-nudge-once-test', 1400)
    const { result, unmount } = mountWithComposable('cv-nudge-once-test')
    expect(result.showNudge.value).toBe(true)

    result.dismissNudge()
    expect(result.showNudge.value).toBe(false)

    // Still overflowing, just a bit more so — no second interruption.
    Object.defineProperty(el, 'scrollHeight', { value: 1500, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()
    expect(result.showNudge.value).toBe(false)
    unmount()
  })

  it('drops the nudge as soon as the CV is trimmed back to one page', () => {
    const el = addPreviewEl('cv-nudge-trim-test', 1400)
    const { result, unmount } = mountWithComposable('cv-nudge-trim-test')
    expect(result.showNudge.value).toBe(true)

    Object.defineProperty(el, 'scrollHeight', { value: 1100, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()

    expect(result.isOverflowing.value).toBe(false)
    expect(result.showNudge.value).toBe(false)
    unmount()
  })

  it('re-nudges after the CV drops under one page and spills again', () => {
    const el = addPreviewEl('cv-nudge-again-test', 1400)
    const { result, unmount } = mountWithComposable('cv-nudge-again-test')
    result.dismissNudge()

    Object.defineProperty(el, 'scrollHeight', { value: 1000, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()
    expect(result.showNudge.value).toBe(false)

    Object.defineProperty(el, 'scrollHeight', { value: 1400, configurable: true })
    FakeResizeObserver.instances[0]!.trigger()
    expect(result.showNudge.value).toBe(true)
    unmount()
  })
})
