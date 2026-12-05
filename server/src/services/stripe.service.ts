import Stripe from 'stripe'
import type { Prisma } from '@prisma/client'
import { prisma } from '../db/prisma.js'
import { env } from '../config/env.js'
import { logger } from '../utils/logger.js'
import { STRIPE_GRACE_PERIOD_DAYS } from '@resumark/shared'

function getStripe(): Stripe {
  if (!env.STRIPE_SECRET_KEY) {
    throw new Error('Stripe not configured: set STRIPE_SECRET_KEY in .env to use billing')
  }
  return new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-02-24.acacia' })
}

export function isStripeConfigured(): boolean {
  return Boolean(env.STRIPE_SECRET_KEY)
}

/**
 * Outcome of an attempted subscription cancellation.
 *
 *  - `canceled`             — Stripe confirmed the subscription is now canceled.
 *  - `already_gone`         — Stripe has no such subscription (already canceled
 *                             or never existed). Not a failure: the desired end
 *                             state — "this card is no longer billed" — holds.
 *  - `skipped_unconfigured` — STRIPE_SECRET_KEY is unset, so there is no live
 *                             billing to stop. Callers may safely continue.
 */
export type CancelSubscriptionResult = 'canceled' | 'already_gone' | 'skipped_unconfigured'

// Reject anything that doesn't match our database's UUID format before it
// reaches Prisma. A malformed Stripe event (or a crafted test event) with a
// bogus `metadata.userId` would otherwise either fault loudly mid-transaction
// or — worse, depending on the Postgres version — silently touch nothing.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function asValidUserId(raw: unknown): string | null {
  return typeof raw === 'string' && UUID_RE.test(raw) ? raw : null
}

export const stripeService = {
  // ── Create Checkout Session ─────────────────────────────────────────────────
  async createCheckoutSession(
    userId: string,
    priceId: string,
    successUrl: string,
    cancelUrl: string,
  ) {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } })

    // Get or create Stripe customer
    const subscription = await prisma.subscription.findUnique({ where: { userId } })
    let customerId: string

    if (subscription?.stripeCustomerId) {
      customerId = subscription.stripeCustomerId
    } else {
      const customer = await getStripe().customers.create({
        email: user.email,
        name: user.name,
        metadata: { userId },
      })
      customerId = customer.id
      await prisma.subscription.create({
        data: { userId, stripeCustomerId: customerId, status: 'INCOMPLETE' },
      })
    }

    const session = await getStripe().checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: { userId },
      subscription_data: {
        metadata: { userId },
      },
    })

    return { url: session.url! }
  },

  // ── Create Customer Portal Session ─────────────────────────────────────────
  async createPortalSession(userId: string, returnUrl: string) {
    const subscription = await prisma.subscription.findUnique({ where: { userId } })
    if (!subscription?.stripeCustomerId) {
      throw Object.assign(new Error('No billing account found.'), {
        statusCode: 404,
        code: 'NO_SUBSCRIPTION',
      })
    }

    const session = await getStripe().billingPortal.sessions.create({
      customer: subscription.stripeCustomerId,
      return_url: returnUrl,
    })

    return { url: session.url }
  },

  // ── Get subscription status ─────────────────────────────────────────────────
  async getStatus(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { subscription: true },
    })

    return {
      plan: user?.plan ?? 'FREE',
      status: user?.subscription?.status ?? null,
      currentPeriodEnd: user?.subscription?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: user?.subscription?.cancelAtPeriodEnd ?? false,
    }
  },

  // ── Cancel a subscription ───────────────────────────────────────────────────
  /**
   * Cancel a live Stripe subscription immediately.
   *
   * Wired for real Stripe; no-ops with a warning until STRIPE_SECRET_KEY is set.
   * Billing is not fully provisioned yet, so in the current (unconfigured)
   * state this logs a structured `skipped` line and returns without touching
   * the network. The moment the key lands in the environment the same call
   * performs the real cancellation — no code change needed.
   *
   * We cancel immediately rather than at period end: the only caller is
   * account deletion, and a user with no account cannot benefit from the
   * remainder of a paid period they can no longer log in to use.
   *
   * The Stripe *customer* is deliberately left in place. Deleting it would
   * destroy the invoice / tax history Stripe keeps for financial records, and
   * a customer with no subscription is never charged. Only the recurring
   * charge is stopped here.
   *
   * Throws only when Stripe is configured and the API call genuinely fails —
   * callers decide what an unstoppable subscription means for their flow.
   */
  async cancelSubscription(stripeSubscriptionId: string): Promise<CancelSubscriptionResult> {
    if (!isStripeConfigured()) {
      logger.warn(
        { stripeSubscriptionId, reason: 'STRIPE_SECRET_KEY_UNSET' },
        'Stripe subscription cancel skipped: Stripe is not configured',
      )
      return 'skipped_unconfigured'
    }

    try {
      await getStripe().subscriptions.cancel(stripeSubscriptionId)
      logger.info({ stripeSubscriptionId }, 'Stripe subscription canceled')
      return 'canceled'
    } catch (err: unknown) {
      // `resource_missing` means Stripe has no such subscription — already
      // canceled upstream, or the id is stale. The end state we wanted (no
      // further billing) already holds, so this is not an error.
      const code = (err as { code?: string }).code
      if (code === 'resource_missing') {
        logger.warn(
          { stripeSubscriptionId },
          'Stripe subscription already absent; treating cancel as complete',
        )
        return 'already_gone'
      }
      throw err
    }
  },

  // ── Process Stripe webhook ──────────────────────────────────────────────────
  async handleWebhook(rawBody: Buffer, signature: string) {
    const secret = env.STRIPE_WEBHOOK_SECRET
    if (!secret) {
      throw Object.assign(
        new Error('Stripe webhook not configured: set STRIPE_WEBHOOK_SECRET in .env'),
        { statusCode: 503, code: 'WEBHOOK_NOT_CONFIGURED' },
      )
    }

    let event: Stripe.Event
    try {
      event = getStripe().webhooks.constructEvent(rawBody, signature, secret)
    } catch {
      throw Object.assign(new Error('Webhook signature verification failed.'), {
        statusCode: 400,
        code: 'INVALID_SIGNATURE',
      })
    }

    // ── Idempotency + state change, committed together ───────────────────────
    // Stripe retries failed deliveries for up to 3 days and also delivers the
    // same event ID more than once under normal conditions (at-least-once).
    // A unique-constrained StripeEvent row makes re-delivery a no-op.
    //
    // The row MUST be written in the same transaction as the state change it
    // guards. Recording it first and separately (as this used to) meant a
    // handler that threw left the event marked processed: Stripe's retry then
    // hit the duplicate guard and no-op'd, so a paid checkout could leave the
    // user stuck on FREE forever. Inside one transaction, a throw rolls the
    // marker back with the writes and the retry gets a clean second attempt.
    try {
      await prisma.$transaction(async (tx) => {
        // Pre-check inside the transaction: the common duplicate short-circuits
        // without provoking a constraint violation (a failed statement would
        // otherwise poison the transaction for anything after it).
        const seen = await tx.stripeEvent.findUnique({ where: { id: event.id } })
        if (seen) throw new DuplicateEventError()

        // Still guard the insert: two deliveries racing can both pass the
        // pre-check under READ COMMITTED, and exactly one loses at commit.
        try {
          await tx.stripeEvent.create({ data: { id: event.id, type: event.type } })
        } catch (err: unknown) {
          if ((err as { code?: string }).code === 'P2002') throw new DuplicateEventError()
          throw err
        }

        await applyWebhookEvent(tx, event)
      })
    } catch (err: unknown) {
      // Already processed → nothing to do, and nothing was committed.
      if (err instanceof DuplicateEventError) return
      throw err
    }
  },
}

/**
 * Signals "this event was already processed" from inside the transaction.
 * Thrown rather than returned so the surrounding `$transaction` rolls back —
 * a duplicate must leave no trace — and caught by `handleWebhook`, which
 * turns it back into a silent success for Stripe.
 */
class DuplicateEventError extends Error {
  constructor() {
    super('Stripe event already processed')
    this.name = 'DuplicateEventError'
  }
}

/**
 * Apply one Stripe event's state change.
 *
 * Every write goes through the passed transaction client so it commits — or
 * rolls back — atomically with the `StripeEvent` idempotency row created by
 * `handleWebhook`. Never reach for the module-level `prisma` in here.
 */
async function applyWebhookEvent(tx: Prisma.TransactionClient, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session
      const userId = asValidUserId(session.metadata?.userId)
      if (!userId) break

      await tx.subscription.upsert({
        where: { stripeCustomerId: session.customer as string },
        create: {
          userId,
          stripeCustomerId: session.customer as string,
          stripeSubscriptionId: session.subscription as string,
          status: 'ACTIVE',
          gracePeriodEndsAt: null,
        },
        update: {
          stripeSubscriptionId: session.subscription as string,
          status: 'ACTIVE',
          gracePeriodEndsAt: null,
        },
      })
      await tx.user.update({
        where: { id: userId },
        data: { plan: 'PRO' },
      })
      break
    }

    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice
      const sub = await tx.subscription.findUnique({
        where: { stripeCustomerId: invoice.customer as string },
      })
      if (!sub) break

      await tx.subscription.update({
        where: { id: sub.id },
        data: {
          status: 'ACTIVE',
          gracePeriodEndsAt: null,
          currentPeriodEnd: invoice.lines.data[0]?.period?.end
            ? new Date(invoice.lines.data[0].period.end * 1000)
            : undefined,
        },
      })
      break
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice
      const gracePeriodEndsAt = new Date(
        Date.now() + STRIPE_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000,
      )

      await tx.subscription.updateMany({
        where: { stripeCustomerId: invoice.customer as string },
        data: { status: 'PAST_DUE', gracePeriodEndsAt },
      })
      break
    }

    case 'customer.subscription.updated': {
      const stripeSub = event.data.object as Stripe.Subscription
      const userId = asValidUserId(stripeSub.metadata?.userId)
      if (!userId) break

      await tx.subscription.updateMany({
        where: { stripeSubscriptionId: stripeSub.id },
        data: {
          stripePriceId: stripeSub.items.data[0]?.price?.id,
          currentPeriodEnd: new Date(stripeSub.current_period_end * 1000),
          cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
        },
      })
      break
    }

    case 'customer.subscription.deleted': {
      const stripeSub = event.data.object as Stripe.Subscription
      await tx.subscription.updateMany({
        where: { stripeSubscriptionId: stripeSub.id },
        data: { status: 'CANCELED', gracePeriodEndsAt: null },
      })
      // Find the subscription to get userId, then downgrade
      const sub = await tx.subscription.findFirst({
        where: { stripeSubscriptionId: stripeSub.id },
      })
      if (sub) {
        await tx.user.update({
          where: { id: sub.userId },
          data: { plan: 'FREE' },
        })
      }
      break
    }

    default:
      // Unhandled event types are silently ignored
      break
  }
}
