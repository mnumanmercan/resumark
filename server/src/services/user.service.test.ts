/**
 * Unit tests for `userService.deleteAccount` — specifically the Stripe
 * cancellation that must happen before the row is destroyed.
 *
 * The properties pinned here:
 *
 *   1. A live subscription is canceled at Stripe, with the right id, BEFORE
 *      `prisma.user.delete` runs.
 *   2. No subscription / no `stripeSubscriptionId` / an already-CANCELED one
 *      means no Stripe call at all — but the delete still happens.
 *   3. Failure policy: a cancel error ABORTS the delete when Stripe is
 *      configured (502 SUBSCRIPTION_CANCEL_FAILED), and is tolerated — delete
 *      proceeds — when it is not.
 *   4. The current password is re-confirmed BEFORE anything destructive: a
 *      wrong one 401s without touching Stripe or the user row.
 *
 * Prisma and the Stripe service are mocked; nothing touches a DB or network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubscriptionStatus } from '@prisma/client'

const subscriptionFindUnique = vi.fn()
const userDelete = vi.fn()
const userFindUnique = vi.fn()

vi.mock('../db/prisma.js', () => ({
  prisma: {
    subscription: { findUnique: (...a: unknown[]) => subscriptionFindUnique(...a) },
    user: {
      delete: (...a: unknown[]) => userDelete(...a),
      findUnique: (...a: unknown[]) => userFindUnique(...a),
      update: vi.fn(),
    },
  },
}))

// bcrypt is stubbed rather than run for real: 10+ tests × 12 rounds is slow,
// and what matters here is the branch, not the KDF.
const CORRECT_PASSWORD = 'correct-horse-battery'
vi.mock('bcryptjs', () => ({
  default: {
    compare: (plain: string, hash: string) =>
      Promise.resolve(hash === 'hash-of-correct' && plain === CORRECT_PASSWORD),
  },
}))

const cancelSubscription = vi.fn()
const isStripeConfigured = vi.fn(() => true)

vi.mock('./stripe.service.js', () => ({
  stripeService: { cancelSubscription: (...a: unknown[]) => cancelSubscription(...a) },
  isStripeConfigured: () => isStripeConfigured(),
}))

// Import AFTER the mocks so the module graph picks them up.
const { userService } = await import('./user.service.js')
const { AppError } = await import('../utils/apiError.js')

const USER_ID = '11111111-2222-3333-4444-555555555555'

function subRow(
  overrides: Partial<{ stripeSubscriptionId: string | null; status: SubscriptionStatus }> = {},
) {
  return {
    id: 'sub-row-id',
    userId: USER_ID,
    stripeCustomerId: 'cus_123',
    stripeSubscriptionId: 'sub_live_123',
    status: 'ACTIVE' as SubscriptionStatus,
    ...overrides,
  }
}

describe('userService.deleteAccount', () => {
  beforeEach(() => {
    subscriptionFindUnique.mockReset()
    userFindUnique.mockReset().mockResolvedValue({
      id: USER_ID,
      email: 'user@example.com',
      passwordHash: 'hash-of-correct',
    })
    userDelete.mockReset().mockResolvedValue(undefined)
    cancelSubscription.mockReset().mockResolvedValue('canceled')
    isStripeConfigured.mockReset().mockReturnValue(true)
  })

  it('cancels the live Stripe subscription with the stored id, then deletes the user', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow())

    await userService.deleteAccount(USER_ID, CORRECT_PASSWORD)

    expect(cancelSubscription).toHaveBeenCalledWith('sub_live_123')
    expect(userDelete).toHaveBeenCalledWith({ where: { id: USER_ID } })
    // Ordering matters: billing must be stopped before the account is gone.
    expect(cancelSubscription.mock.invocationCallOrder[0]).toBeLessThan(
      userDelete.mock.invocationCallOrder[0],
    )
  })

  it.each<SubscriptionStatus>(['PAST_DUE', 'TRIALING', 'INCOMPLETE'])(
    'also cancels a %s subscription',
    async (status) => {
      subscriptionFindUnique.mockResolvedValue(subRow({ status }))

      await userService.deleteAccount(USER_ID, CORRECT_PASSWORD)

      expect(cancelSubscription).toHaveBeenCalledWith('sub_live_123')
    },
  )

  it('skips Stripe entirely when the user has no subscription row', async () => {
    subscriptionFindUnique.mockResolvedValue(null)

    await userService.deleteAccount(USER_ID, CORRECT_PASSWORD)

    expect(cancelSubscription).not.toHaveBeenCalled()
    expect(userDelete).toHaveBeenCalledWith({ where: { id: USER_ID } })
  })

  it('skips Stripe when the subscription row has no stripeSubscriptionId', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow({ stripeSubscriptionId: null }))

    await userService.deleteAccount(USER_ID, CORRECT_PASSWORD)

    expect(cancelSubscription).not.toHaveBeenCalled()
    expect(userDelete).toHaveBeenCalled()
  })

  it('skips Stripe for an already-CANCELED subscription', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow({ status: 'CANCELED' }))

    await userService.deleteAccount(USER_ID, CORRECT_PASSWORD)

    expect(cancelSubscription).not.toHaveBeenCalled()
    expect(userDelete).toHaveBeenCalled()
  })

  it('aborts the delete with 502 when Stripe is configured and the cancel fails', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow())
    isStripeConfigured.mockReturnValue(true)
    cancelSubscription.mockRejectedValue(new Error('Stripe API is down'))

    await expect(userService.deleteAccount(USER_ID, CORRECT_PASSWORD)).rejects.toMatchObject({
      statusCode: 502,
      code: 'SUBSCRIPTION_CANCEL_FAILED',
    })
    await expect(userService.deleteAccount(USER_ID, CORRECT_PASSWORD)).rejects.toBeInstanceOf(
      AppError,
    )

    expect(userDelete).not.toHaveBeenCalled()
  })

  it('proceeds with the delete when the cancel fails but Stripe is unconfigured', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow())
    isStripeConfigured.mockReturnValue(false)
    cancelSubscription.mockRejectedValue(new Error('no client'))

    await expect(userService.deleteAccount(USER_ID, CORRECT_PASSWORD)).resolves.toBeUndefined()

    expect(userDelete).toHaveBeenCalledWith({ where: { id: USER_ID } })
  })

  it('rejects a wrong password with 401 and deletes nothing at all', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow())

    await expect(userService.deleteAccount(USER_ID, 'not-my-password')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    })

    // The check runs FIRST: no Stripe call, no delete, no subscription lookup.
    expect(cancelSubscription).not.toHaveBeenCalled()
    expect(userDelete).not.toHaveBeenCalled()
    expect(subscriptionFindUnique).not.toHaveBeenCalled()
  })

  it("reuses login's generic credentials message (no account-state signal)", async () => {
    await expect(userService.deleteAccount(USER_ID, 'wrong')).rejects.toMatchObject({
      message: 'Invalid email or password.',
    })
  })

  it('404s rather than throwing when the user row is already gone', async () => {
    userFindUnique.mockResolvedValue(null)

    await expect(userService.deleteAccount(USER_ID, CORRECT_PASSWORD)).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    })
    expect(userDelete).not.toHaveBeenCalled()
  })

  it('deletes normally when cancelSubscription reports it was skipped (unconfigured)', async () => {
    subscriptionFindUnique.mockResolvedValue(subRow())
    cancelSubscription.mockResolvedValue('skipped_unconfigured')

    await userService.deleteAccount(USER_ID, CORRECT_PASSWORD)

    expect(cancelSubscription).toHaveBeenCalledWith('sub_live_123')
    expect(userDelete).toHaveBeenCalledWith({ where: { id: USER_ID } })
  })
})
