import { describe, expect, it } from 'vitest'
import { CURRENT_VERSION, createEmptyCVData, migrateCVData, type CVData } from './cv.types'

/** A v1.5.0 document, saved before personal.headerAlign existed. */
function legacyDoc(): CVData {
  const doc = createEmptyCVData()
  delete doc.personal.headerAlign
  doc.meta.version = '1.5.0'
  return doc
}

describe('migrateCVData — v1.5.0 → v1.6.0 header alignment', () => {
  it('defaults a missing headerAlign to left and stamps the current version', () => {
    const migrated = migrateCVData(legacyDoc())
    expect(migrated.personal.headerAlign).toBe('left')
    expect(migrated.meta.version).toBe(CURRENT_VERSION)
  })

  it('keeps an alignment the user already chose', () => {
    const doc = legacyDoc()
    doc.personal.headerAlign = 'center'
    expect(migrateCVData(doc).personal.headerAlign).toBe('center')
  })

  it('creates new documents left-aligned', () => {
    expect(createEmptyCVData().personal.headerAlign).toBe('left')
  })
})
