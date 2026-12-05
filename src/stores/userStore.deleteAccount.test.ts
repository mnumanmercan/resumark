/**
 * `userStore.deleteAccount` is the client half of the re-confirmation flow:
 * it must send the typed password in the DELETE body, tear the local session
 * down only on success, and let a wrong password surface as a distinguishable
 * INVALID_CREDENTIALS so the UI can show it inline on the password field
 * rather than as a generic failure.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

class ApiError extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(status: number, code: string | undefined, message: string) {
    super(message)
    this.status = status
    this.code = code
    this.name = 'ApiError'
  }
}

const apiClient = { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }
vi.mock('@/services/apiClient', () => ({
  apiClient,
  ApiError,
  setAccessToken: vi.fn(),
  getAccessToken: vi.fn(() => null),
  refreshAccessToken: vi.fn(),
  BASE_URL: 'http://localhost:3000/api/v1',
}))

const { useUserStore } = await import('./userStore')

describe('userStore.deleteAccount', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('sends the password in the DELETE body', async () => {
    apiClient.delete.mockResolvedValueOnce(undefined)
    const store = useUserStore()

    await store.deleteAccount('correct-horse-battery')

    expect(apiClient.delete).toHaveBeenCalledWith('/user/me', {
      password: 'correct-horse-battery',
    })
  })

  it('clears the local session once the account is gone', async () => {
    apiClient.delete.mockResolvedValueOnce(undefined)
    const store = useUserStore()
    store.isLoggedIn = true

    await store.deleteAccount('correct-horse-battery')

    expect(store.isLoggedIn).toBe(false)
    expect(store.user).toBeNull()
    // No /auth/logout call — there is no account left to authenticate against.
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  it('surfaces a wrong password as INVALID_CREDENTIALS and keeps the session', async () => {
    apiClient.delete.mockRejectedValueOnce(
      new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.'),
    )
    const store = useUserStore()
    store.isLoggedIn = true

    await expect(store.deleteAccount('wrong')).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
    })

    // Nothing was deleted server-side, so the session must survive intact.
    expect(store.isLoggedIn).toBe(true)
  })

  it('propagates a rate-limit refusal without clearing the session', async () => {
    apiClient.delete.mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'Too many attempts.'))
    const store = useUserStore()
    store.isLoggedIn = true

    await expect(store.deleteAccount('correct-horse-battery')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    })
    expect(store.isLoggedIn).toBe(true)
  })
})
