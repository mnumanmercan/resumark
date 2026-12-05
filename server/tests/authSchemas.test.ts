/**
 * Contract tests for DeleteAccountSchema in @resumark/shared. `DELETE /user/me`
 * is irreversible, so the guarantee that matters is that the validate()
 * middleware refuses the request before it ever reaches the controller when the
 * body is missing, empty, or the wrong shape — and that it strips anything else
 * the caller sent along.
 */
import { describe, expect, it } from 'vitest'
import { DeleteAccountSchema } from '@resumark/shared'

describe('DeleteAccountSchema', () => {
  it('accepts a body carrying the current password', () => {
    const result = DeleteAccountSchema.safeParse({ password: 'correct-horse-battery' })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.password).toBe('correct-horse-battery')
  })

  it('rejects a missing password', () => {
    expect(DeleteAccountSchema.safeParse({}).success).toBe(false)
  })

  it('rejects an empty password', () => {
    expect(DeleteAccountSchema.safeParse({ password: '' }).success).toBe(false)
  })

  it('rejects a non-string password', () => {
    expect(DeleteAccountSchema.safeParse({ password: 12345678 }).success).toBe(false)
    expect(DeleteAccountSchema.safeParse({ password: null }).success).toBe(false)
    expect(DeleteAccountSchema.safeParse({ password: true }).success).toBe(false)
  })

  it('accepts a short legacy password — this verifies, it does not enforce strength', () => {
    // RegisterSchema's min(8) must NOT apply here, or a user whose password
    // predates that rule could never delete their own account.
    expect(DeleteAccountSchema.safeParse({ password: 'short' }).success).toBe(true)
  })

  it('caps the password length', () => {
    expect(DeleteAccountSchema.safeParse({ password: 'x'.repeat(129) }).success).toBe(false)
  })

  it('strips unknown keys, so extra fields cannot ride along into the handler', () => {
    const result = DeleteAccountSchema.safeParse({ password: 'pw', userId: 'someone-else' })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data).toEqual({ password: 'pw' })
  })
})
