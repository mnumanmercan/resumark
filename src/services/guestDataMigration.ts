import { apiClient } from '@/services/apiClient'
import { CV_STORAGE_KEY } from '@/services/storageService'
import { COVER_LETTER_STORAGE_KEY } from '@/services/coverLetterStorageService'

/**
 * Hand a guest's locally stored CV and cover letter to the account that just
 * signed in, then clear the local copies. The server decides what wins
 * (last-write-wins against a single cloud CV; a separate variant when the
 * account already holds several; never overwrites when the plan is full).
 *
 * Call right after any successful sign-in (password, registration, Google).
 * Never throws: a failed hand-off must not block the sign-in — the local
 * copies stay in place and the next sign-in tries again.
 */
export async function migrateGuestDataToCloud(): Promise<void> {
  const localCVRaw = localStorage.getItem(CV_STORAGE_KEY)
  const localCLRaw = localStorage.getItem(COVER_LETTER_STORAGE_KEY)
  if (!localCVRaw && !localCLRaw) return

  try {
    await apiClient.post('/auth/migrate-local-data', {
      ...(localCVRaw ? { cvData: JSON.parse(localCVRaw) } : {}),
      ...(localCLRaw ? { coverLetterData: JSON.parse(localCLRaw) } : {}),
    })
    if (localCVRaw) localStorage.removeItem(CV_STORAGE_KEY)
    if (localCLRaw) localStorage.removeItem(COVER_LETTER_STORAGE_KEY)
  } catch {
    // Non-fatal — cloud data already exists or the local JSON didn't parse.
  }
}
