/**
 * Unit tests for the Stripe webhook handler and subscription cancellation.
 *
 * The webhook properties we want pinned:
 *
 *   1. Signature verification failure raises a 400 INVALID_SIGNATURE error
 *      (we never trust an unsigned payload from the public internet).
 *   2. Duplicate event delivery is idempotent — the second call is a no-op
 *      (Stripe retries failed deliveries and also delivers the same event
 *      more than once under at-least-once semantics).
 *   3. Idempotency is ATOMIC with the state change: a handler that throws
 *      must leave no committed StripeEvent row, so Stripe's retry gets a
 *      real second attempt instead of hitting the duplicate guard and
 *      no-op'ing a payment into oblivion.
 *
 * The `$transaction` mock below models commit/rollback for real — writes are
 * staged and only "commit" if the callback resolves — because property (3) is
 * precisely about what survives a throw.
 *
 * Both the Stripe SDK and Prisma are mocked so this runs without real
 * credentials, DB, or network.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Required env vars must be set BEFORE the service is imported, because
// env.ts calls process.exit(1) if it can't parse — that would abort vitest.
beforeAll(() => {
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
  process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'
  // Fake-but-valid-format RS256 PEM encoded as base64. Not a real key — the
  // signing path isn't exercised by webhook tests.
  const dummyKey = Buffer.from('-----BEGIN DUMMY-----\nnope\n-----END DUMMY-----').toString(
    'base64',
  )
  process.env.JWT_PRIVATE_KEY_B64 = dummyKey
  process.env.JWT_PUBLIC_KEY_B64 = dummyKey
})

// ─── Mocks ─────────────────────────────────────────────────────────────────────
// A tiny in-memory stand-in for the pieces of Prisma the webhook touches.
// `committedEventIds` is the assertion surface for atomicity: an id lands there
// only if the whole transaction callback resolved.
const committedEventIds: string[] = []

const stripeEventFindUnique = vi.fn()
const stripeEventCreate = vi.fn()
const subscriptionUpsert = vi.fn()
const subscriptionUpdate = vi.fn()
const subscriptionUpdateMany = vi.fn()
const subscriptionFindUnique = vi.fn()
const subscriptionFindFirst = vi.fn()
const userUpdate = vi.fn()

function resetPrismaMocks() {
  committedEventIds.length = 0
  stripeEventFindUnique.mockReset().mockResolvedValue(null)
  stripeEventCreate.mockReset().mockResolvedValue({ id: 'evt' })
  subscriptionUpsert.mockReset().mockResolvedValue({})
  subscriptionUpdate.mockReset().mockResolvedValue({})
  subscriptionUpdateMany.mockReset().mockResolvedValue({ count: 1 })
  subscriptionFindUnique.mockReset().mockResolvedValue(null)
  subscriptionFindFirst.mockReset().mockResolvedValue(null)
  userUpdate.mockReset().mockResolvedValue({})
}

vi.mock('../db/prisma.js', () => {
  const makeTx = (staged: string[]) => ({
    stripeEvent: {
      findUnique: (...a: unknown[]) => stripeEventFindUnique(...a),
      create: async (args: { data: { id: string } }) => {
        const row = await stripeEventCreate(args)
        staged.push(args.data.id)
        return row
      },
    },
    subscription: {
      upsert: (...a: unknown[]) => subscriptionUpsert(...a),
      update: (...a: unknown[]) => subscriptionUpdate(...a),
      updateMany: (...a: unknown[]) => subscriptionUpdateMany(...a),
      findUnique: (...a: unknown[]) => subscriptionFindUnique(...a),
      findFirst: (...a: unknown[]) => subscriptionFindFirst(...a),
    },
    user: { update: (...a: unknown[]) => userUpdate(...a) },
  })

  // Every webhook write must go through the transaction client. Calling the
  // root client directly is the exact regression A2 fixed, so the root models
  // are booby-trapped rather than stubbed — a bypass fails loudly instead of
  // quietly passing.
  const outsideTx = () => {
    throw new Error('webhook wrote outside the transaction — use the tx client')
  }

  return {
    prisma: {
      stripeEvent: { create: outsideTx, findUnique: outsideTx },
      subscription: {
        findUnique: outsideTx,
        update: outsideTx,
        updateMany: outsideTx,
        upsert: outsideTx,
        findFirst: outsideTx,
      },
      user: { update: outsideTx, findUnique: outsideTx, findUniqueOrThrow: outsideTx },
      // Real commit/rollback semantics: staged writes are published only when
      // the callback resolves. A throw discards them, exactly like a ROLLBACK.
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const staged: string[] = []
        const result = await fn(makeTx(staged))
        committedEventIds.push(...staged)
        return result
      },
    },
  }
})

// The Stripe SDK ctor is called lazily via `getStripe()`. We stub it so the
// webhooks object is under our control per-test.
const constructEvent = vi.fn()
const subscriptionsCancel = vi.fn()
vi.mock('stripe', () => ({
  default: class {
    webhooks = { constructEvent }
    customers = { create: vi.fn() }
    checkout = { sessions: { create: vi.fn() } }
    billingPortal = { sessions: { create: vi.fn() } }
    subscriptions = { cancel: subscriptionsCancel }
  },
}))

// Import AFTER mocks so the module picks them up.
const { stripeService } = await import('./stripe.service.js')
// `env` is a plain parsed object, so the configured/unconfigured branches can
// be exercised by flipping the key on it (restored in each test).
const { env } = await import('../config/env.js')

const USER_ID = '11111111-2222-3333-4444-555555555555'

function checkoutCompleted(id = 'evt_checkout') {
  return {
    id,
    type: 'checkout.session.completed',
    data: {
      object: {
        customer: 'cus_123',
        subscription: 'sub_123',
        metadata: { userId: USER_ID },
      },
    },
  }
}

describe('stripeService.handleWebhook', () => {
  beforeEach(() => {
    resetPrismaMocks()
    constructEvent.mockReset()
  })

  it('rejects a payload with an invalid signature', async () => {
    constructEvent.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature for payload.')
    })

    await expect(
      stripeService.handleWebhook(Buffer.from('{}'), 'bogus-signature'),
    ).rejects.toMatchObject({
      message: 'Webhook signature verification failed.',
      statusCode: 400,
      code: 'INVALID_SIGNATURE',
    })

    // We never reach the DB when the signature is invalid.
    expect(stripeEventCreate).not.toHaveBeenCalled()
    expect(committedEventIds).toEqual([])
  })

  it('applies the state change and records the event for a fresh delivery', async () => {
    constructEvent.mockReturnValue(checkoutCompleted())

    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).resolves.toBeUndefined()

    expect(subscriptionUpsert).toHaveBeenCalledOnce()
    expect(userUpdate).toHaveBeenCalledWith({ where: { id: USER_ID }, data: { plan: 'PRO' } })
    // Marker and state change committed together.
    expect(committedEventIds).toEqual(['evt_checkout'])
  })

  it('is idempotent — an already-recorded event short-circuits before dispatch', async () => {
    constructEvent.mockReturnValue(checkoutCompleted('evt_duplicate'))
    stripeEventFindUnique.mockResolvedValue({
      id: 'evt_duplicate',
      type: 'checkout.session.completed',
    })

    // Should resolve silently, not throw.
    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).resolves.toBeUndefined()

    // No insert, and — critically — no state mutation was replayed.
    expect(stripeEventCreate).not.toHaveBeenCalled()
    expect(subscriptionUpsert).not.toHaveBeenCalled()
    expect(userUpdate).not.toHaveBeenCalled()
    expect(committedEventIds).toEqual([])
  })

  it('is idempotent when two deliveries race and the insert loses (P2002)', async () => {
    constructEvent.mockReturnValue(checkoutCompleted('evt_race'))
    // Pre-check misses (the winning transaction has not committed yet), then
    // the insert hits the unique constraint.
    stripeEventFindUnique.mockResolvedValue(null)
    stripeEventCreate.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )

    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).resolves.toBeUndefined()

    expect(subscriptionUpsert).not.toHaveBeenCalled()
    expect(userUpdate).not.toHaveBeenCalled()
    expect(committedEventIds).toEqual([])
  })

  it('does NOT commit the StripeEvent row when the handler throws', async () => {
    constructEvent.mockReturnValue(checkoutCompleted('evt_boom'))
    userUpdate.mockRejectedValue(new Error('deadlock detected'))

    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).rejects.toThrow(
      'deadlock detected',
    )

    // The whole point of A2: the event is NOT marked processed, so Stripe's
    // retry is not swallowed by the duplicate guard.
    expect(committedEventIds).toEqual([])
  })

  it("lets Stripe's retry succeed after a failed first attempt", async () => {
    constructEvent.mockReturnValue(checkoutCompleted('evt_retry'))
    userUpdate.mockRejectedValueOnce(new Error('deadlock detected'))

    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).rejects.toThrow(
      'deadlock detected',
    )
    expect(committedEventIds).toEqual([])

    // Retry: nothing was recorded, so the pre-check still misses and the
    // upgrade actually lands this time.
    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).resolves.toBeUndefined()

    expect(userUpdate).toHaveBeenLastCalledWith({ where: { id: USER_ID }, data: { plan: 'PRO' } })
    expect(committedEventIds).toEqual(['evt_retry'])
  })

  it('ignores an event whose metadata.userId is not a valid UUID', async () => {
    constructEvent.mockReturnValue({
      ...checkoutCompleted('evt_bad_meta'),
      data: { object: { customer: 'cus_x', subscription: 'sub_x', metadata: { userId: 'u1' } } },
    })

    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).resolves.toBeUndefined()

    expect(subscriptionUpsert).not.toHaveBeenCalled()
    expect(userUpdate).not.toHaveBeenCalled()
    // The event is still recorded — it was handled, the decision was "ignore".
    expect(committedEventIds).toEqual(['evt_bad_meta'])
  })

  it('surfaces unexpected Prisma errors instead of swallowing them', async () => {
    constructEvent.mockReturnValue({
      id: 'evt_new',
      type: 'invoice.paid',
      data: { object: { customer: 'cus_x', lines: { data: [] } } },
    })
    stripeEventCreate.mockRejectedValue(
      Object.assign(new Error('db connection refused'), { code: 'P1001' }),
    )

    await expect(stripeService.handleWebhook(Buffer.from('{}'), 'sig')).rejects.toThrow(
      'db connection refused',
    )
    expect(committedEventIds).toEqual([])
  })

  it('routes invoice.payment_failed through the transaction client', async () => {
    constructEvent.mockReturnValue({
      id: 'evt_failed',
      type: 'invoice.payment_failed',
      data: { object: { customer: 'cus_x' } },
    })

    await stripeService.handleWebhook(Buffer.from('{}'), 'sig')

    expect(subscriptionUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeCustomerId: 'cus_x' },
        data: expect.objectContaining({ status: 'PAST_DUE' }),
      }),
    )
    expect(committedEventIds).toEqual(['evt_failed'])
  })

  it('downgrades the user to FREE on customer.subscription.deleted', async () => {
    constructEvent.mockReturnValue({
      id: 'evt_deleted',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_123' } },
    })
    subscriptionFindFirst.mockResolvedValue({ id: 'row', userId: USER_ID })

    await stripeService.handleWebhook(Buffer.from('{}'), 'sig')

    expect(subscriptionUpdateMany).toHaveBeenCalledWith({
      where: { stripeSubscriptionId: 'sub_123' },
      data: { status: 'CANCELED', gracePeriodEndsAt: null },
    })
    expect(userUpdate).toHaveBeenCalledWith({ where: { id: USER_ID }, data: { plan: 'FREE' } })
    expect(committedEventIds).toEqual(['evt_deleted'])
  })
})

describe('stripeService.cancelSubscription', () => {
  const KEY = env.STRIPE_SECRET_KEY

  beforeEach(() => {
    subscriptionsCancel.mockReset()
    env.STRIPE_SECRET_KEY = KEY
  })

  it('cancels the subscription at Stripe when a secret key is configured', async () => {
    subscriptionsCancel.mockResolvedValue({ id: 'sub_123', status: 'canceled' })

    await expect(stripeService.cancelSubscription('sub_123')).resolves.toBe('canceled')
    expect(subscriptionsCancel).toHaveBeenCalledWith('sub_123')
  })

  it('no-ops (without throwing or calling Stripe) when STRIPE_SECRET_KEY is unset', async () => {
    env.STRIPE_SECRET_KEY = undefined

    await expect(stripeService.cancelSubscription('sub_123')).resolves.toBe('skipped_unconfigured')
    expect(subscriptionsCancel).not.toHaveBeenCalled()
  })

  it('treats a resource_missing error as already canceled', async () => {
    subscriptionsCancel.mockRejectedValue(
      Object.assign(new Error('No such subscription: sub_gone'), { code: 'resource_missing' }),
    )

    await expect(stripeService.cancelSubscription('sub_gone')).resolves.toBe('already_gone')
  })

  it('propagates any other Stripe failure to the caller', async () => {
    subscriptionsCancel.mockRejectedValue(
      Object.assign(new Error('api_connection_error'), { code: 'api_connection_error' }),
    )

    await expect(stripeService.cancelSubscription('sub_123')).rejects.toThrow(
      'api_connection_error',
    )
  })
})
