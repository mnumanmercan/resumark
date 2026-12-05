import { ref } from 'vue'
import { useCVStore } from '@/stores/cvStore'
import { PDF_SUCCESS_RESET_MS, PDF_ERROR_RESET_MS } from '@/constants/timing'
import { PDF_PAGE_HEIGHT_PX } from '@/constants/layout'

export type PDFExportStatus = 'idle' | 'generating' | 'success' | 'error'

// ─── Page geometry ───────────────────────────────────────────────────────────
// html2pdf slices the rendered canvas into pages of `floor(canvasWidth ×
// 297/210)` CANVAS px — so the split lands somewhere in 1122.0–1122.5 CSS px
// depending on how html2canvas rounds the container width. Two consequences:
//
//  • The "will this be more than one page?" predicate compares an integer
//    scrollHeight against PDF_PAGE_HEIGHT_PX (1122.52). For integers that is
//    exactly "≥ 1123", which is unambiguously two pages under either rounding,
//    while 1122 is unambiguously one. The old +1 tolerance in useCVOverflow
//    shifted this to ≥ 1124 and left 1123 reporting "one page" in the UI while
//    the PDF quietly grew a 1-pixel second page.
//
//  • Placing text on the right page needs the exact value, not a bracket, so
//    the injector re-derives it from the real canvas (see pageHeightFromCanvas)
//    instead of trusting the constant.
//
// The export NEVER clamps or clips. A CV that genuinely runs past one page is
// exported in full across as many pages as it needs; the only thing we do
// about it is nudge (see useCVOverflow), never truncate.

const PX_TO_MM = 25.4 / 96
const A4_RATIO = 297 / 210

/**
 * Whether the rendered CV currently spans more than one page — i.e. whether
 * exporting it will produce a multi-page PDF. Callers use this to surface a
 * soft nudge; it is never a reason to block or trim an export.
 */
export function willOverflow(elementId: string): boolean {
  const element = document.getElementById(elementId)
  if (!element) return false
  return element.scrollHeight > PDF_PAGE_HEIGHT_PX
}

// ─── Page-break avoidance ────────────────────────────────────────────────────
// Class hook carried by every repeated CV entry (an experience item, an
// education row, a project, a bullet) in all three templates. html2pdf's
// pagebreak plugin pads an element down to the next page when it would
// otherwise be sliced through the middle.
//
// Deliberately NOT applied to whole <section> elements. The plugin only skips
// an element when it is taller than a page (`nPages <= 1` in
// plugin/pagebreaks.js), so a 0.8-page Work Experience block straddling the
// boundary would be pushed down whole — stranding most of page 1 as white
// space and often adding a third page. Breaking *between* entries is the
// normal, expected typography for a CV; breaking *through* one is not.
const PAGE_BREAK_AVOID_SELECTORS = ['.cv-avoid-break']

// ─── Transform neutralization helpers ────────────────────────────────────────
// html2canvas includes parent CSS transforms in its render context.
// Any transform: scale() on an ancestor of #cv-preview will produce a
// blurry, incorrectly-sized PDF. We temporarily clear them before capture.

interface TransformSnapshot {
  el: HTMLElement
  inlineValue: string
}

// ─── Element normalization for capture ───────────────────────────────────────
// Strip the box-shadow only: its vertical bleed inflates the canvas html2canvas
// produces, which used to be enough on its own to spill onto a second page.
//
// This used to ALSO clamp the element to exactly one A4 page (height +
// overflow:hidden), which is why anything past page one was silently cut. That
// clamp is gone. The element keeps its natural height, html2canvas captures all
// of it, and html2pdf splits the result across as many pages as it takes.
// Restored in the finally block — the live preview is never affected.

interface ElementSnapshot {
  boxShadow: string
}

function normalizeForCapture(element: HTMLElement): ElementSnapshot {
  const snapshot: ElementSnapshot = { boxShadow: element.style.boxShadow }
  element.style.boxShadow = 'none'
  return snapshot
}

function restoreAfterCapture(element: HTMLElement, snapshot: ElementSnapshot): void {
  element.style.boxShadow = snapshot.boxShadow
}

function neutralizeAncestorTransforms(target: HTMLElement): TransformSnapshot[] {
  const snapshots: TransformSnapshot[] = []
  let el: HTMLElement | null = target.parentElement

  while (el && el !== document.body) {
    const computed = window.getComputedStyle(el).transform
    const isTransformed = computed !== 'none' && computed !== 'matrix(1, 0, 0, 1, 0, 0)'

    if (isTransformed) {
      snapshots.push({ el, inlineValue: el.style.transform })
      el.style.transform = 'none'
    }
    el = el.parentElement
  }
  return snapshots
}

function restoreAncestorTransforms(snapshots: TransformSnapshot[]): void {
  for (const { el, inlineValue } of snapshots) {
    el.style.transform = inlineValue
  }
}

// ─── ATS invisible text layer ────────────────────────────────────────────────
// The visual PDF is a JPEG rendered by html2canvas. Without intervention the
// PDF has zero extractable text (filter /DCTDecode only) and ATS parsers that
// don't run OCR silently score it as empty.
//
// We overlay every DOM text node onto the same jsPDF using text rendering
// mode 3 ("invisible" — PDF spec 1.7 §9.3.6). The glyphs are positioned
// correctly for reading order and are extracted by pdftotext / ATS, but not
// drawn to the page so the JPEG remains the only visible layer.
//
// Coordinates are measured on html2pdf's CLONE of the CV, inside its capture
// container, after the pagebreak plugin has run — NOT on the live preview.
// That distinction is load-bearing for multi-page: the plugin pushes entries
// onto the next page by inserting padding divs into the clone, so from the
// second page onward the clone's geometry no longer matches the live DOM.
// Measuring the live element would drift every text run on page 2+ downward
// by the total height of the padding inserted above it.
//
// Pages: text is assigned to the page its y offset falls in, and anything
// past the last page toPdf created is dropped. We never call pdf.addPage()
// from here (that's what corrupted an earlier attempt at this).

interface JsPdfLike {
  setPage(n: number): void
  getNumberOfPages?: () => number
  internal?: { getNumberOfPages?: () => number }
  text(
    text: string,
    x: number,
    y: number,
    opts?: { baseline?: string; renderingMode?: string; maxWidth?: number },
  ): void
  setFont(fontName: string): void
  setFontSize(size: number): void
  setTextColor(r: number, g: number, b: number): void
}

/** One text run, already resolved to capture-space CSS pixels. */
interface AtsTextRun {
  text: string
  xPx: number
  yPx: number
}

function collectVisibleTextNodes(root: Element): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.textContent
      if (!text || !text.trim()) return NodeFilter.FILTER_REJECT

      const parent = (node as Text).parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      if (parent.tagName === 'STYLE' || parent.tagName === 'SCRIPT') {
        return NodeFilter.FILTER_REJECT
      }
      // Respect display:none / visibility:hidden on any ancestor up to root.
      // offsetParent === null catches display:none (except position:fixed,
      // which we don't use inside #cv-preview).
      if (parent.offsetParent === null && parent !== root) {
        return NodeFilter.FILTER_REJECT
      }
      const style = window.getComputedStyle(parent)
      if (style.visibility === 'hidden' || style.display === 'none') {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })

  let current = walker.nextNode()
  while (current) {
    nodes.push(current as Text)
    current = walker.nextNode()
  }
  return nodes
}

/**
 * Read every text run out of html2pdf's capture container while it is still in
 * the document, recording positions relative to the container's top-left —
 * which is exactly the canvas origin html2canvas will use.
 *
 * Must be called after toContainer() (so the pagebreak padding is in place)
 * and before toCanvas() (which removes the container from the DOM).
 */
function measureAtsTextRuns(container: HTMLElement): {
  runs: AtsTextRun[]
  capturedWidthPx: number
} {
  const runs: AtsTextRun[] = []
  const rootRect = container.getBoundingClientRect()

  for (const node of collectVisibleTextNodes(container)) {
    const raw = node.textContent
    if (!raw) continue
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!text) continue

    let rect: DOMRect
    try {
      const range = document.createRange()
      range.selectNodeContents(node)
      rect = range.getBoundingClientRect()
    } catch {
      continue
    }

    // Zero-size boxes (collapsed whitespace, etc.) carry no reading signal.
    if (rect.width === 0 && rect.height === 0) continue

    const xPx = rect.left - rootRect.left
    const yPx = rect.top - rootRect.top
    if (xPx < 0 || yPx < 0) continue

    runs.push({ text, xPx, yPx })
  }
  return { runs, capturedWidthPx: rootRect.width }
}

/**
 * Reproduce html2pdf's own page-split arithmetic against the canvas it
 * actually produced, then convert back to CSS px. Exact by construction — no
 * assumption about how html2canvas rounded the container width.
 */
function pageHeightFromCanvas(canvasWidth: number, capturedWidthPx: number): number {
  if (!canvasWidth || !capturedWidthPx) return PDF_PAGE_HEIGHT_PX
  const scale = canvasWidth / capturedWidthPx
  if (!Number.isFinite(scale) || scale <= 0) return PDF_PAGE_HEIGHT_PX
  return Math.floor(canvasWidth * A4_RATIO) / scale
}

function getPageCount(pdf: JsPdfLike): number {
  if (typeof pdf.getNumberOfPages === 'function') return pdf.getNumberOfPages()
  const internalGet = pdf.internal?.getNumberOfPages
  if (typeof internalGet === 'function') return internalGet()
  return 1
}

function injectAtsTextLayer(pdf: JsPdfLike, runs: AtsTextRun[], pageHeightPx: number): void {
  const pageCount = getPageCount(pdf)
  const maxYPx = pageCount * pageHeightPx

  // Use Helvetica (jsPDF built-in) at a neutral 10pt size. The actual glyphs
  // never paint (renderingMode: 'invisible'), so exact visual font is
  // irrelevant — only the character sequence and position matter for ATS.
  pdf.setFont('helvetica')
  pdf.setFontSize(10)
  pdf.setTextColor(0, 0, 0)

  for (const { text, xPx, yPx } of runs) {
    // Never grow the PDF from here — that's the addPage() trap.
    if (yPx >= maxYPx) continue

    const pageNum = Math.min(pageCount, Math.floor(yPx / pageHeightPx) + 1)
    const yPxOnPage = yPx - (pageNum - 1) * pageHeightPx

    // Explicit setPage EVERY iteration — never rely on jsPDF's internal
    // current-page cursor, which may point to the last addImage'd page.
    pdf.setPage(pageNum)

    try {
      pdf.text(text, xPx * PX_TO_MM, yPxOnPage * PX_TO_MM, {
        baseline: 'top',
        renderingMode: 'invisible',
      })
    } catch {
      // jsPDF's built-in fonts are WinAnsi-limited — a single unsupported
      // glyph shouldn't kill the whole export.
    }
  }
}

// ─── Worker chain shape ───────────────────────────────────────────────────────
// html2pdf's Worker (node_modules/html2pdf.js/src/worker.js) is a
// prototype-inheriting Promise: root state (`prop.pdf`, `prop.container`) is
// shared across all descendants of one chain via __proto__, and `.then` /
// `.get` wrap back into a Worker at runtime even though the shipped .d.ts
// types them as bare Promises. Staying inside a single chain is what
// guarantees toPdf has finished committing addImage before we start mutating
// the jsPDF instance — breaking out with a bare `await worker.get('pdf')` and
// calling `pdf.save()` directly was the exact cause of an earlier
// blank-page-1 bug. We describe the runtime shape and cast once.
interface WorkerChain {
  get(key: string): WorkerChain
  then(onFulfilled: (value: unknown) => unknown): WorkerChain
  toPdf(): WorkerChain
  save(filename?: string): Promise<void>
}

// ─── Export function ──────────────────────────────────────────────────────────
export function usePDFExport() {
  const status = ref<PDFExportStatus>('idle')
  const errorMessage = ref<string>('')
  /**
   * True when the export just produced (or is producing) more than one page.
   * Purely informational — the multi-page PDF is complete either way; callers
   * use it to swap the success toast for the "this is two pages" nudge.
   */
  const overflowWarning = ref(false)
  let resetTimer: ReturnType<typeof setTimeout> | null = null

  function scheduleReset(ms: number): void {
    if (resetTimer !== null) clearTimeout(resetTimer)
    resetTimer = setTimeout(() => {
      status.value = 'idle'
      errorMessage.value = ''
      overflowWarning.value = false
      resetTimer = null
    }, ms)
  }

  async function exportPDF(elementId: string): Promise<void> {
    const cvStore = useCVStore()
    const rawName = cvStore.cvData.personal.fullName || 'CV'
    // Sanitize: strip characters illegal in filenames on all major platforms.
    const safeName =
      rawName
        .replace(/[^\w\s-]/g, '')
        .replace(/\s+/g, '_')
        .trim() || 'CV'
    const element = document.getElementById(elementId)

    if (!element) {
      status.value = 'error'
      errorMessage.value = 'CV preview element not found.'
      return
    }

    status.value = 'generating'
    errorMessage.value = ''
    overflowWarning.value = false
    // Cancel any pending reset timer from a previous export so it doesn't
    // overwrite the new status mid-export.
    if (resetTimer !== null) {
      clearTimeout(resetTimer)
      resetTimer = null
    }

    // Reset scroll position on the preview container so capture starts from
    // the top of the document, not the current scroll offset.
    const scrollContainer = element.closest<HTMLElement>('.overflow-auto')
    if (scrollContainer) {
      scrollContainer.scrollTop = 0
    }

    // Wait for the browser's font loading pipeline to complete. Google Fonts
    // loaded via CSS @import can resolve after `document.fonts.ready`, so we
    // explicitly request the primary typefaces via the Font Loading API —
    // each `document.fonts.load()` call returns a promise that settles once
    // that face is available. A 1 s race ensures a missing font on a slow
    // connection never blocks export forever.
    await document.fonts.ready
    await Promise.race([
      Promise.all([document.fonts.load('1em Inter'), document.fonts.load('1em "DM Sans"')]),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ])

    // Issue 1: neutralize parent transforms so html2canvas renders at 100%
    const transformSnapshots = neutralizeAncestorTransforms(element)

    // Strip the box-shadow (bleed inflates the canvas). No height clamp: the
    // element keeps its natural height and every page of it gets exported.
    const elementSnapshot = normalizeForCapture(element)

    // Measured after the shadow is stripped, so it reflects real content.
    // Same predicate the UI nudges on — one definition of "multi-page".
    const isMultiPage = willOverflow(elementId)
    overflowWarning.value = isMultiPage

    try {
      const html2pdf = (await import('html2pdf.js')).default

      // Issue 2: margin is 0 — the CV element has its own internal padding
      // (p-10 ≈ 10.5mm). Adding PDF margins on top creates double-spacing
      // and forces html2pdf.js to scale the content down to the reduced
      // content area, distorting proportions.
      const options = {
        margin: [0, 0, 0, 0] as [number, number, number, number],
        filename: `${safeName}_CV.pdf`,
        image: { type: 'jpeg' as const, quality: 0.98 },
        html2canvas: {
          scale: 2,
          useCORS: true,
          logging: false,
          // Prevent html2canvas from reading scroll offset
          scrollX: 0,
          scrollY: 0,
          windowWidth: element.offsetWidth,
          windowHeight: element.offsetHeight,
        },
        jsPDF: { unit: 'mm' as const, format: 'a4' as const, orientation: 'portrait' as const },
        // Break avoidance is enabled ONLY for a genuinely multi-page export.
        // On a one-page CV the plugin has nothing useful to do and a stray
        // padding div — inserted for an entry whose bottom rounds onto the
        // 1122 px boundary the plugin measures with — would manufacture the
        // very second page this whole guard exists to prevent. With an empty
        // `avoid` list and no CSS break-* properties anywhere in the
        // templates, a single-page capture is byte-for-byte what it was.
        pagebreak: {
          mode: ['css', 'legacy'] as const,
          avoid: isMultiPage ? PAGE_BREAK_AVOID_SELECTORS : [],
        },
      }

      // Chain: toContainer → (measure clone) → toPdf → get(pdf) → inject
      // invisible text layer → save. See the WorkerChain comment above for
      // why every step stays inside one chain.
      let atsRuns: AtsTextRun[] = []
      let capturedWidthPx = 0
      let pageHeightPx = PDF_PAGE_HEIGHT_PX

      const chain = html2pdf().set(options).from(element).toContainer() as unknown as WorkerChain

      await chain
        .get('container')
        .then((container: unknown) => {
          // Geometry has to be read here: the pagebreak plugin has finished
          // padding the clone, and toCanvas is about to remove it from the
          // document. A failure costs us the ATS layer, never the PDF.
          try {
            if (container instanceof HTMLElement) {
              const measured = measureAtsTextRuns(container)
              atsRuns = measured.runs
              capturedWidthPx = measured.capturedWidthPx
            }
          } catch (measureErr) {
            console.warn(
              '[usePDFExport] Could not measure the ATS text layer; PDF will be saved without it.',
              measureErr,
            )
            atsRuns = []
          }
        })
        .toPdf()
        .get('canvas')
        .then((canvas: unknown) => {
          // Recover the true page height from the canvas html2pdf just sliced,
          // rather than assuming how html2canvas rounded the capture width.
          if (canvas instanceof HTMLCanvasElement) {
            pageHeightPx = pageHeightFromCanvas(canvas.width, capturedWidthPx)
          }
        })
        .get('pdf')
        .then((pdf: unknown) => {
          try {
            injectAtsTextLayer(pdf as JsPdfLike, atsRuns, pageHeightPx)
          } catch (injectErr) {
            // Never let text-layer failure block the visible PDF.
            console.warn(
              '[usePDFExport] ATS text layer injection failed; PDF will be saved without it.',
              injectErr,
            )
          }
        })
        .save()

      status.value = 'success'
      scheduleReset(PDF_SUCCESS_RESET_MS)
    } catch (err) {
      console.error('PDF generation failed:', err)
      status.value = 'error'
      errorMessage.value =
        err instanceof Error ? err.message : 'PDF generation failed. Please try again.'
      scheduleReset(PDF_ERROR_RESET_MS)
    } finally {
      // Always restore — even if export fails
      restoreAfterCapture(element, elementSnapshot)
      restoreAncestorTransforms(transformSnapshots)
    }
  }

  return {
    status,
    errorMessage,
    overflowWarning,
    exportPDF,
  }
}
