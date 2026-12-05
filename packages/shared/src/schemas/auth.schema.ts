import { z } from 'zod'

export const RegisterSchema = z.object({
  name: z.string().min(1).max(100).trim(),
  email: z.string().email().max(254).toLowerCase(),
  password: z.string().min(8).max(128),
})

export const LoginSchema = z.object({
  email: z.string().email().max(254).toLowerCase(),
  password: z.string().min(1).max(128),
  // When true, the refresh cookie + DB token are extended from the default
  // 7 days to 30 days. Opt-in per request (not a server-side default) so
  // a shared/public machine defaults to the short TTL.
  rememberMe: z.boolean().optional(),
})

export const ForgotPasswordSchema = z.object({
  email: z.string().email().max(254).toLowerCase(),
})

export const ResetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8).max(128),
})

export const VerifyEmailSchema = z.object({
  token: z.string().min(1),
})

// Account deletion is irreversible and cascades every CV, cover letter and
// token the user owns, so it re-confirms the current password rather than
// trusting the access token alone (which may be a forgotten open session on a
// shared machine). Only `min(1)` — this checks an EXISTING password, so the
// registration strength rules must not apply or a legacy short password would
// be un-deletable.
export const DeleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
})

export const MigrateLocalDataSchema = z.object({
  cvData: z.record(z.unknown()).optional(),
  coverLetterData: z.record(z.unknown()).optional(),
})
