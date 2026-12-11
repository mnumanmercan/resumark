import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import { OAuth2Client, type TokenPayload } from 'google-auth-library'
import type { Prisma } from '@prisma/client'
import { prisma } from '../db/prisma.js'
import { env } from '../config/env.js'
import { signAccessToken } from '../utils/jwt.js'
import { sha256 } from '../utils/hash.js'

// Default refresh TTL: 7 days. When the user opts in to "remember me" at
// login time, we extend to 30 days (both the DB token expiry and the cookie
// maxAge). Keep these as named constants so the doubled-up 30d semantics
// stay aligned between the DB row and the browser cookie.
const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
const REFRESH_TOKEN_REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

// Cookie name + path are the single source of truth — `res.clearCookie` must
// match the originating `res.cookie` path exactly or the browser silently
// leaves the cookie in place. Path is kept narrow (auth routes only) so the
// HttpOnly refresh secret isn't transmitted with every API call.
export const REFRESH_COOKIE_NAME = 'refreshToken'
export const REFRESH_COOKIE_PATH = '/api/v1/auth'

type PrismaTransaction = Omit<
  Prisma.TransactionClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>

/**
 * Build cookie options for the refresh token. `remember = true` extends the
 * cookie lifetime to 30 days so a user on their own device isn't kicked out
 * weekly. Defaults to 7 days, which also matches the DB token expiry when
 * `issueRefreshToken` is called without `remember`.
 */
export function buildCookieOptions(remember = false) {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    maxAge: remember ? REFRESH_TOKEN_REMEMBER_TTL_MS : REFRESH_TOKEN_TTL_MS,
    path: REFRESH_COOKIE_PATH,
  }
}

// Pair this with every `res.clearCookie(REFRESH_COOKIE_NAME, ...)` — the path
// must match the originating `res.cookie` call or the browser keeps the
// HttpOnly cookie alive.
export const REFRESH_COOKIE_CLEAR_OPTIONS = { path: REFRESH_COOKIE_PATH }

// Preserved for backwards compatibility with any caller that doesn't pass
// the `remember` flag (e.g. the register handler, which never offers the
// checkbox). Equivalent to `buildCookieOptions(false)`.
export const COOKIE_OPTIONS = buildCookieOptions(false)

// ─── Issue a new opaque refresh token ─────────────────────────────────────────

async function issueRefreshToken(
  userId: string,
  tx: PrismaTransaction,
  remember = false,
): Promise<string> {
  const raw = crypto.randomBytes(32).toString('hex')
  const tokenHash = sha256(raw)
  const ttlMs = remember ? REFRESH_TOKEN_REMEMBER_TTL_MS : REFRESH_TOKEN_TTL_MS
  const expiresAt = new Date(Date.now() + ttlMs)

  await tx.token.create({
    data: { userId, tokenHash, type: 'REFRESH', expiresAt },
  })

  return raw
}

// ─── Build user response object ────────────────────────────────────────────────

export function buildUserResponse(user: { id: string; name: string; email: string; plan: string }) {
  const isPremium = user.plan === 'PRO' || user.plan === 'ENTERPRISE'
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    plan: user.plan,
    isPremium,
    avatarUrl: null as string | null,
  }
}

// ─── Register ─────────────────────────────────────────────────────────────────

export async function register(name: string, email: string, password: string) {
  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    throw Object.assign(new Error('An account with this email already exists.'), {
      statusCode: 409,
      code: 'EMAIL_TAKEN',
    })
  }

  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS)

  const { user, accessToken, refreshTokenRaw, verifyTokenRaw } = await prisma.$transaction(
    async (tx) => {
      const user = await tx.user.create({
        data: { name, email, passwordHash },
      })

      const refreshTokenRaw = await issueRefreshToken(user.id, tx)
      const accessToken = signAccessToken({ sub: user.id, email: user.email, plan: user.plan })

      // Create email-verification token — actual sending is the controller's
      // responsibility (fire-and-forget) so registration doesn't block on SMTP
      // latency or fail if Resend is temporarily down.
      const verifyRaw = crypto.randomBytes(32).toString('hex')
      const verifyHash = sha256(verifyRaw)
      const verifyExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000)
      await tx.token.create({
        data: {
          userId: user.id,
          tokenHash: verifyHash,
          type: 'EMAIL_VERIFY',
          expiresAt: verifyExpiry,
        },
      })

      return { user, accessToken, refreshTokenRaw, verifyTokenRaw: verifyRaw }
    },
  )

  return { user, accessToken, refreshTokenRaw, verifyTokenRaw }
}

// ─── Login ────────────────────────────────────────────────────────────────────

export async function login(email: string, password: string, rememberMe = false) {
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) {
    throw Object.assign(new Error('Invalid email or password.'), {
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    })
  }

  // Accounts created through "Sign in with Google" have no password. Answer
  // exactly like a wrong password so the response doesn't reveal how the
  // account signs in; forgot-password lets such a user add a password.
  const valid = user.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false
  if (!valid) {
    throw Object.assign(new Error('Invalid email or password.'), {
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    })
  }

  const { accessToken, refreshTokenRaw } = await prisma.$transaction(async (tx) => {
    const refreshTokenRaw = await issueRefreshToken(user.id, tx, rememberMe)
    const accessToken = signAccessToken({ sub: user.id, email: user.email, plan: user.plan })
    return { accessToken, refreshTokenRaw }
  })

  return { user, accessToken, refreshTokenRaw, rememberMe }
}

// ─── Sign in with Google ──────────────────────────────────────────────────────
//
// The browser gets a signed ID token (a JWT) from Google Identity Services and
// posts it here. We verify it, map the Google account to a user (find, link or
// create), and issue the same access + refresh tokens as a password login. From
// then on the session is indistinguishable from one started with a password.

// One client per process: it caches Google's public signing keys, so after the
// first call verification is a local signature check, not a network request.
let googleClient: OAuth2Client | null = null
function getGoogleClient(): OAuth2Client {
  googleClient ??= new OAuth2Client()
  return googleClient
}

interface GoogleIdentity {
  googleId: string
  email: string
  name: string
}

/** The OAuth client ID the frontend needs to render the Google button. */
export function getGoogleClientId(): string | null {
  return env.GOOGLE_CLIENT_ID ?? null
}

async function verifyGoogleCredential(credential: string): Promise<GoogleIdentity> {
  const clientId = env.GOOGLE_CLIENT_ID
  if (!clientId) {
    throw Object.assign(new Error('Sign in with Google is not available.'), {
      statusCode: 503,
      code: 'GOOGLE_AUTH_UNAVAILABLE',
    })
  }

  // verifyIdToken checks the signature against Google's published keys, that
  // the issuer is Google, that the token hasn't expired, and that `aud` is OUR
  // client ID — a token minted for some other app is rejected.
  let payload: TokenPayload | undefined
  try {
    const ticket = await getGoogleClient().verifyIdToken({
      idToken: credential,
      audience: clientId,
    })
    payload = ticket.getPayload()
  } catch {
    payload = undefined
  }

  if (!payload?.sub || !payload.email) {
    throw Object.assign(new Error('Google sign-in failed. Please try again.'), {
      statusCode: 401,
      code: 'INVALID_GOOGLE_TOKEN',
    })
  }

  // Linking by email is only safe when Google vouches that the person owns
  // the inbox.
  if (payload.email_verified !== true) {
    throw Object.assign(new Error('Your Google email address is not verified.'), {
      statusCode: 401,
      code: 'GOOGLE_EMAIL_UNVERIFIED',
    })
  }

  const email = payload.email.toLowerCase()
  const name = (payload.name?.trim() || payload.given_name?.trim() || email.split('@')[0]).slice(
    0,
    100, // same cap as RegisterSchema
  )
  return { googleId: payload.sub, email, name }
}

async function signInGoogleIdentity(identity: GoogleIdentity, rememberMe: boolean) {
  return prisma.$transaction(async (tx) => {
    let isNewUser = false

    // 1. Returning Google user.
    let user = await tx.user.findUnique({ where: { googleId: identity.googleId } })

    if (!user) {
      const existing = await tx.user.findUnique({ where: { email: identity.email } })

      if (existing) {
        // 2. An account with this email exists already (usually email +
        //    password). Link it, so the person keeps one account and its CVs.
        if (existing.googleId) {
          // Linked to a DIFFERENT Google account. Never re-point it silently.
          throw Object.assign(
            new Error('This email is already linked to a different Google account.'),
            { statusCode: 409, code: 'GOOGLE_ACCOUNT_MISMATCH' },
          )
        }

        // If the email was never verified, whoever registered it may not own
        // the inbox — e.g. someone registered the victim's address with a
        // password of their own. Google has now proven ownership, so drop that
        // password and end its sessions; the owner can set a new password
        // through forgot-password.
        const takeOverUnverified = !existing.emailVerified
        user = await tx.user.update({
          where: { id: existing.id },
          data: {
            googleId: identity.googleId,
            emailVerified: true,
            ...(takeOverUnverified ? { passwordHash: null } : {}),
          },
        })
        if (takeOverUnverified) {
          await tx.token.updateMany({
            where: { userId: existing.id, revokedAt: null },
            data: { revokedAt: new Date() },
          })
        }
      } else {
        // 3. First visit: create the account. Google verified the email; no
        //    password until the user chooses to add one.
        user = await tx.user.create({
          data: {
            name: identity.name,
            email: identity.email,
            googleId: identity.googleId,
            emailVerified: true,
          },
        })
        isNewUser = true
      }
    }

    const refreshTokenRaw = await issueRefreshToken(user.id, tx, rememberMe)
    const accessToken = signAccessToken({ sub: user.id, email: user.email, plan: user.plan })
    return { user, accessToken, refreshTokenRaw, isNewUser }
  })
}

export async function loginWithGoogle(credential: string, rememberMe = false) {
  const identity = await verifyGoogleCredential(credential)
  try {
    return await signInGoogleIdentity(identity, rememberMe)
  } catch (err) {
    // Two simultaneous first sign-ins can both miss the lookup and race to
    // create the same user; the loser hits a unique constraint (P2002) and
    // its transaction rolls back. One retry finds the row the winner created.
    if ((err as { code?: unknown }).code === 'P2002') {
      return signInGoogleIdentity(identity, rememberMe)
    }
    throw err
  }
}

// ─── Refresh ──────────────────────────────────────────────────────────────────

export async function refreshTokens(rawToken: string) {
  const tokenHash = sha256(rawToken)

  const tokenRecord = await prisma.token.findUnique({
    where: { tokenHash },
    include: { user: true },
  })

  if (
    !tokenRecord ||
    tokenRecord.type !== 'REFRESH' ||
    tokenRecord.revokedAt !== null ||
    tokenRecord.expiresAt < new Date()
  ) {
    throw Object.assign(new Error('Invalid or expired refresh token.'), {
      statusCode: 401,
      code: 'INVALID_REFRESH_TOKEN',
    })
  }

  const { user } = tokenRecord

  const { accessToken, newRefreshTokenRaw } = await prisma.$transaction(async (tx) => {
    // Rotate: revoke old token
    await tx.token.update({
      where: { id: tokenRecord.id },
      data: { revokedAt: new Date() },
    })

    const newRefreshTokenRaw = await issueRefreshToken(user.id, tx)
    const accessToken = signAccessToken({ sub: user.id, email: user.email, plan: user.plan })
    return { accessToken, newRefreshTokenRaw }
  })

  return { user, accessToken, newRefreshTokenRaw }
}

// ─── Logout ───────────────────────────────────────────────────────────────────

export async function revokeRefreshToken(rawToken: string): Promise<void> {
  const tokenHash = sha256(rawToken)
  await prisma.token.updateMany({
    where: { tokenHash, type: 'REFRESH', revokedAt: null },
    data: { revokedAt: new Date() },
  })
}

// ─── Forgot password ──────────────────────────────────────────────────────────

export async function createPasswordResetToken(
  email: string,
): Promise<{ token: string; user: { name: string; email: string } } | null> {
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) return null // silently return null — don't leak account existence

  // Revoke any existing password reset tokens
  await prisma.token.updateMany({
    where: { userId: user.id, type: 'PASSWORD_RESET', revokedAt: null },
    data: { revokedAt: new Date() },
  })

  const raw = crypto.randomBytes(32).toString('hex')
  const tokenHash = sha256(raw)
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000) // 1 hour

  await prisma.token.create({
    data: { userId: user.id, tokenHash, type: 'PASSWORD_RESET', expiresAt },
  })

  return { token: raw, user: { name: user.name, email: user.email } }
}

// ─── Reset password ───────────────────────────────────────────────────────────

export async function resetPassword(rawToken: string, newPassword: string): Promise<void> {
  const tokenHash = sha256(rawToken)

  const tokenRecord = await prisma.token.findUnique({
    where: { tokenHash },
    include: { user: true },
  })

  if (
    !tokenRecord ||
    tokenRecord.type !== 'PASSWORD_RESET' ||
    tokenRecord.revokedAt !== null ||
    tokenRecord.expiresAt < new Date()
  ) {
    throw Object.assign(new Error('Invalid or expired password reset link.'), {
      statusCode: 400,
      code: 'INVALID_RESET_TOKEN',
    })
  }

  const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS)

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: tokenRecord.userId },
      data: { passwordHash },
    })
    // Mark reset token used
    await tx.token.update({
      where: { id: tokenRecord.id },
      data: { revokedAt: new Date() },
    })
    // Revoke all refresh tokens — force re-login everywhere
    await tx.token.updateMany({
      where: { userId: tokenRecord.userId, type: 'REFRESH', revokedAt: null },
      data: { revokedAt: new Date() },
    })
  })
}

// ─── Verify email ─────────────────────────────────────────────────────────────

export async function verifyEmail(rawToken: string): Promise<void> {
  const tokenHash = sha256(rawToken)

  const tokenRecord = await prisma.token.findUnique({ where: { tokenHash } })

  if (
    !tokenRecord ||
    tokenRecord.type !== 'EMAIL_VERIFY' ||
    tokenRecord.revokedAt !== null ||
    tokenRecord.expiresAt < new Date()
  ) {
    throw Object.assign(new Error('Invalid or expired verification link.'), {
      statusCode: 400,
      code: 'INVALID_VERIFY_TOKEN',
    })
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: tokenRecord.userId },
      data: { emailVerified: true },
    })
    await tx.token.update({
      where: { id: tokenRecord.id },
      data: { revokedAt: new Date() },
    })
  })
}
