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

// Sign in with Google. `credential` is the ID token (a signed JWT) that
// Google Identity Services hands the browser; the server verifies it.
// Real tokens are ~1-1.5 KB; the cap only rejects junk early.
export const GoogleAuthSchema = z.object({
  credential: z.string().min(1).max(4096),
  // Same meaning as on LoginSchema: 30-day refresh cookie instead of 7.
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

export const MigrateLocalDataSchema = z.object({
  cvData: z.record(z.unknown()).optional(),
  coverLetterData: z.record(z.unknown()).optional(),
})
