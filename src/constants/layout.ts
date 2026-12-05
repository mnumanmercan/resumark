// A4 portrait dimensions in CSS pixels at 96 dpi. Height matches jsPDF's own
// conversion: 297 mm × (96 px / 25.4 mm) = 1122.68 → floor to 1122 (see the
// derivation comment in usePDFExport.ts — 1123 forced a 1-pixel second page).
// Single source for the preview surfaces, zoom fitting, and PDF capture.
export const A4_WIDTH_PX = 794
export const A4_HEIGHT_PX = 1122

// The EXACT, unrounded page height html2pdf splits on: 297 mm at 96 dpi.
// A4_HEIGHT_PX above is its floor and is the right value for *layout* (the
// preview's min-height, the "page 1 ends" rule). This one is the right value
// for *decisions* — "will this export span more than one page?" — because
// html2pdf slices the canvas at `floor(canvasWidth × 297/210)`, i.e. at
// 1122.5 CSS px, not at 1122. Comparing against the floor would call a
// 1123 px CV single-page and then silently emit a 1-pixel second page.
export const PDF_PAGE_HEIGHT_PX = 297 * (96 / 25.4)
