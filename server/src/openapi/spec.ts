import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'

// Patches Zod's prototype with the `.openapi()` method the registry expects.
// Safe to call multiple times — the library no-ops on re-application.
extendZodWithOpenApi(z)
import {
  RegisterSchema,
  LoginSchema,
  GoogleAuthSchema,
  AnalyzeSummarySchema,
  AnalyzeSummaryResponseSchema,
  SubmitFeedbackSchema,
} from '@resumark/shared'

// Minimal OpenAPI spec covering the auth + AI endpoints — the surface most
// likely to be consumed by future external integrations or mobile clients.
// Add additional `registerPath` calls as new routes need documentation;
// schemas registered here can be re-used across multiple paths.

const registry = new OpenAPIRegistry()

const ErrorSchema = registry.register(
  'Error',
  z.object({
    success: z.literal(false),
    error: z.object({
      code: z.string(),
      message: z.string(),
    }),
    requestId: z.string().optional(),
  }),
)

registry.register('Register', RegisterSchema)
registry.register('Login', LoginSchema)
registry.register('GoogleAuth', GoogleAuthSchema)
registry.register('AnalyzeSummaryRequest', AnalyzeSummarySchema)
registry.register('AnalyzeSummaryResponse', AnalyzeSummaryResponseSchema)
registry.register('SubmitFeedbackRequest', SubmitFeedbackSchema)

registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT (RS256)',
  description: 'Access token returned by /auth/login. Refresh handled via HttpOnly cookie.',
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/auth/register',
  description: 'Create a new account. Returns an access token + sets the refresh cookie.',
  tags: ['auth'],
  request: {
    body: { content: { 'application/json': { schema: RegisterSchema } } },
  },
  responses: {
    201: {
      description: 'Account created',
      content: {
        'application/json': {
          schema: z.object({ success: z.literal(true), accessToken: z.string() }),
        },
      },
    },
    409: {
      description: 'Email already in use',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    429: { description: 'Rate-limited', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/auth/login',
  description: 'Exchange credentials for an access token + refresh cookie.',
  tags: ['auth'],
  request: {
    body: { content: { 'application/json': { schema: LoginSchema } } },
  },
  responses: {
    200: {
      description: 'OK',
      content: {
        'application/json': {
          schema: z.object({ success: z.literal(true), accessToken: z.string() }),
        },
      },
    },
    401: {
      description: 'Invalid credentials',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    429: { description: 'Rate-limited', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/auth/google',
  description:
    'Exchange a Google ID token (the `credential` from Google Identity Services) for an access token + refresh cookie. Signs in the linked account, links an existing account with the same verified email, or creates a new one.',
  tags: ['auth'],
  request: {
    body: { content: { 'application/json': { schema: GoogleAuthSchema } } },
  },
  responses: {
    200: {
      description: 'Signed in to an existing account',
      content: {
        'application/json': {
          schema: z.object({ success: z.literal(true), accessToken: z.string() }),
        },
      },
    },
    201: {
      description: 'New account created',
      content: {
        'application/json': {
          schema: z.object({ success: z.literal(true), accessToken: z.string() }),
        },
      },
    },
    401: {
      description: 'Invalid or expired Google token, or unverified Google email',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    409: {
      description: 'The email is linked to a different Google account',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    429: { description: 'Rate-limited', content: { 'application/json': { schema: ErrorSchema } } },
    503: {
      description: 'GOOGLE_CLIENT_ID not configured',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/ai/analyze-summary',
  description:
    'Ask Claude to critique + rewrite a CV summary (Haiku 4.5 for FREE, Sonnet 4.6 for paid plans), grounded in the supplied CV context.',
  tags: ['ai'],
  security: [{ bearerAuth: [] }],
  request: {
    body: { content: { 'application/json': { schema: AnalyzeSummarySchema } } },
  },
  responses: {
    200: {
      description: 'Analysis result',
      content: { 'application/json': { schema: AnalyzeSummaryResponseSchema } },
    },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: ErrorSchema } } },
    429: {
      description: 'Per-user rate limit hit',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    502: {
      description: 'AI returned an invalid/incomplete/refused response',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    503: {
      description: 'AI service not configured',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    504: {
      description: 'AI service timed out (30 s ceiling)',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/ai/feedback',
  description:
    "Record the signed-in user's up/down vote (with optional reason codes on a downvote) on a prior summary analysis. One vote per analysis; re-voting updates it.",
  tags: ['ai'],
  security: [{ bearerAuth: [] }],
  request: {
    body: { content: { 'application/json': { schema: SubmitFeedbackSchema } } },
  },
  responses: {
    200: {
      description: 'Vote recorded',
      content: {
        'application/json': {
          schema: z.object({
            success: z.literal(true),
            data: z.object({
              analysisId: z.string().uuid(),
              vote: z.enum(['UP', 'DOWN']),
              reasons: z.array(z.string()),
            }),
          }),
        },
      },
    },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: ErrorSchema } } },
    404: {
      description: 'Analysis not found or not owned by the caller',
      content: { 'application/json': { schema: ErrorSchema } },
    },
    429: { description: 'Rate-limited', content: { 'application/json': { schema: ErrorSchema } } },
  },
})

export function buildOpenApiSpec() {
  const generator = new OpenApiGeneratorV31(registry.definitions)
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Resumark API',
      version: '1.0.0',
      description:
        'REST API powering the Resumark CV builder. Only the auth + AI surface is documented here; CV / cover-letter / billing endpoints follow the same JSON envelope `{ success, data | error, requestId }`.',
    },
    servers: [{ url: '/api/v1', description: 'API root' }],
  })
}
