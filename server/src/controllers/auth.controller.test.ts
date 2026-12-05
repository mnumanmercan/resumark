/**
 * `refreshHandler` is the other half of the remember-me bug: even with the DB
 * token correctly re-issued for 30 days, a hard-coded 7-day COOKIE_OPTIONS on
 * the response would still end the session at 7 days. These tests pin the
 * cookie maxAge to the rotated token's actual lifetime.
 *
 * The auth service is mocked — rotation itself is covered in
 * auth.service.test.ts; what matters here is purely what lands on the response.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const DAY_MS = 24 * 60 * 60 * 1000

const refreshTokens = vi.fn()

vi.mock('../services/auth.service.js', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>
  return { ...actual, refreshTokens: (...a: unknown[]) => refreshTokens(...a) }
})

// The controller module pulls these in at import time; none are exercised here.
vi.mock('../db/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    cV: { count: vi.fn() },
    coverLetter: { count: vi.fn() },
  },
}))
vi.mock('../config/redis.js', () => ({ redis: { set: vi.fn(), get: vi.fn() } }))
vi.mock('../services/email.service.js', () => ({ emailService: { sendVerifyEmail: vi.fn() } }))

const { refreshHandler } = await import('./auth.controller.js')

function fakeRes() {
  const cookies: { name: string; value: string; opts: { maxAge?: number } }[] = []
  const res = {
    cookie: (name: string, value: string, opts: { maxAge?: number }) => {
      cookies.push({ name, value, opts })
      return res
    },
    clearCookie: vi.fn(),
    json: vi.fn(),
    status: vi.fn(() => res),
    send: vi.fn(),
  }
  return { res: res as unknown as Response, cookies }
}

const reqWith = (token: string) => ({ cookies: { refreshToken: token } }) as unknown as Request

/**
 * `asyncHandler` wraps the handler and returns void, forwarding any rejection
 * to `next`. So instead of awaiting the call we await the settled work: either
 * `next` fires (error path) or the microtask queue drains (success path).
 */
function nextSpy() {
  let resolve!: (err: unknown) => void
  const called = new Promise<unknown>((r) => {
    resolve = r
  })
  const fn = vi.fn((err?: unknown) => resolve(err))
  return { fn, called }
}

const drain = () => new Promise((r) => setTimeout(r, 0))

describe('refreshHandler cookie lifetime', () => {
  beforeEach(() => {
    refreshTokens.mockReset()
  })

  it('sets a ~30-day cookie when the rotated token is a remembered one', async () => {
    refreshTokens.mockResolvedValue({
      user: { id: 'u1' },
      accessToken: 'access.u1',
      newRefreshTokenRaw: 'new-raw-token',
      rememberMe: true,
    })
    const { res, cookies } = fakeRes()

    refreshHandler(reqWith('old-raw-token'), res, vi.fn())
    await drain()

    const cookie = cookies.find((c) => c.name === 'refreshToken')!
    expect(cookie.value).toBe('new-raw-token')
    // The regression: this used to be a hard-coded 7 days.
    expect(cookie.opts.maxAge! / DAY_MS).toBe(30)
  })

  it('sets a ~7-day cookie on the non-remembered path', async () => {
    refreshTokens.mockResolvedValue({
      user: { id: 'u1' },
      accessToken: 'access.u1',
      newRefreshTokenRaw: 'new-raw-token',
      rememberMe: false,
    })
    const { res, cookies } = fakeRes()

    refreshHandler(reqWith('old-raw-token'), res, vi.fn())
    await drain()

    expect(cookies.find((c) => c.name === 'refreshToken')!.opts.maxAge! / DAY_MS).toBe(7)
  })

  it('clears the cookie and rethrows when the presented token is invalid', async () => {
    refreshTokens.mockRejectedValue(
      Object.assign(new Error('Invalid or expired refresh token.'), {
        statusCode: 401,
        code: 'INVALID_REFRESH_TOKEN',
      }),
    )
    const { res, cookies } = fakeRes()
    // asyncHandler forwards rejections to `next` rather than rethrowing.
    const next = nextSpy()

    refreshHandler(reqWith('bad-token'), res, next.fn)
    const forwarded = await next.called

    expect(forwarded).toMatchObject({ statusCode: 401, code: 'INVALID_REFRESH_TOKEN' })
    // No replacement cookie is ever set on the failure path.
    expect(cookies).toHaveLength(0)
    expect(res.clearCookie).toHaveBeenCalled()
  })
})
