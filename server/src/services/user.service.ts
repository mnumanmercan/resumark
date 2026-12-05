import bcrypt from 'bcryptjs'
import type { SubscriptionStatus } from '@prisma/client'
import { prisma } from '../db/prisma.js'
import { AppError } from '../utils/apiError.js'
import { logger } from '../utils/logger.js'
import { isStripeConfigured, stripeService } from './stripe.service.js'
import { buildUserResponse } from './auth.service.js'

/**
 * Subscription states that still represent a live billing relationship at
 * Stripe. CANCELED needs no action; INCOMPLETE never began charging, but its
 * id is still cancel-safe, so it is included to avoid leaving a half-open
 * checkout attached to a deleted account.
 */
const BILLABLE_STATUSES: readonly SubscriptionStatus[] = [
  'ACTIVE',
  'PAST_DUE',
  'TRIALING',
  'INCOMPLETE',
]

export const userService = {
  async getMe(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { subscription: true },
    })
    if (!user) throw new AppError('User not found.', 404, 'NOT_FOUND')

    return {
      ...buildUserResponse(user),
      avatarUrl: user.avatarUrl ?? null,
      emailVerified: user.emailVerified,
      subscription: user.subscription
        ? {
            status: user.subscription.status,
            currentPeriodEnd: user.subscription.currentPeriodEnd,
            cancelAtPeriodEnd: user.subscription.cancelAtPeriodEnd,
          }
        : null,
    }
  },

  async updateMe(userId: string, data: { name?: string }) {
    const user = await prisma.user.update({
      where: { id: userId },
      data: { ...(data.name ? { name: data.name } : {}) },
    })
    return buildUserResponse(user)
  },

  /**
   * Delete a user and everything they own.
   *
   * Re-confirms `password` FIRST. An access token alone is not enough
   * authorisation for something irreversible that cascades every CV, cover
   * letter and session the user owns — a forgotten open tab on a shared
   * machine would otherwise be all it takes. Mirrors `login`: a mismatch is a
   * 401 INVALID_CREDENTIALS, and nothing at all has happened yet when it
   * throws — no Stripe call, no delete.
   *
   * The `Subscription` row cascades away with the user, but the subscription
   * living at Stripe does not — without an explicit cancel the card keeps
   * being charged for an account that no longer exists and whose owner has no
   * way left to stop it. So the Stripe cancel runs FIRST, and the local delete
   * only follows once billing is known to be stopped.
   *
   * Failure policy (deliberate, two branches):
   *
   *   • Stripe configured, cancel fails → ABORT the delete and surface a 502.
   *     Deleting anyway would strand a live, billing subscription with no
   *     account to reconcile it against; the user retries and the delete
   *     succeeds once Stripe is reachable. A recoverable "try again" beats an
   *     unrecoverable charge on someone's card.
   *
   *   • Stripe NOT configured (current pre-launch state) → PROCEED. There is
   *     no billing integration to strand, so blocking deletion would be pure
   *     obstruction. `stripeService.cancelSubscription` reports this as
   *     `skipped_unconfigured` and logs it.
   */
  async deleteAccount(userId: string, password: string): Promise<void> {
    const user = await prisma.user.findUnique({ where: { id: userId } })
    if (!user) throw new AppError('User not found.', 404, 'NOT_FOUND')

    const valid = await bcrypt.compare(password, user.passwordHash)
    if (!valid) {
      throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS')
    }

    const subscription = await prisma.subscription.findUnique({ where: { userId } })

    if (subscription?.stripeSubscriptionId && BILLABLE_STATUSES.includes(subscription.status)) {
      const { stripeSubscriptionId } = subscription
      try {
        await stripeService.cancelSubscription(stripeSubscriptionId)
      } catch (err: unknown) {
        if (isStripeConfigured()) {
          logger.error(
            { err, userId, stripeSubscriptionId },
            'Account deletion aborted: Stripe subscription could not be canceled',
          )
          throw new AppError(
            'We could not cancel your subscription with our payment provider, so your account was not deleted. Please try again in a few minutes.',
            502,
            'SUBSCRIPTION_CANCEL_FAILED',
          )
        }
        // Unconfigured Stripe cannot have a live subscription to strand, so a
        // failure here is inert — record it and let the deletion proceed.
        logger.warn(
          { err, userId, stripeSubscriptionId },
          'Stripe cancel failed while Stripe is unconfigured; proceeding with account deletion',
        )
      }
    }

    // All related data cascades via onDelete: Cascade in Prisma schema
    await prisma.user.delete({ where: { id: userId } })
  },
}
