/**
 * Google Identity Services (GIS) — the script that renders Google's "Sign in
 * with Google" button and hands back an ID token (`credential`) when the user
 * picks an account. The token is sent to POST /auth/google; the server
 * verifies it and starts a normal session.
 *
 * The OAuth client ID comes from the API (GET /auth/google/config), so it is
 * configured once, in server/.env. When the server has none, everything here
 * resolves to null and the button simply isn't shown.
 */
import { apiClient } from '@/services/apiClient'

// ── Minimal typings for the parts of GIS we use ──────────────────────────────

interface GoogleCredentialResponse {
  credential: string
}

export interface GoogleButtonOptions {
  type?: 'standard' | 'icon'
  theme?: 'outline' | 'filled_blue' | 'filled_black'
  size?: 'large' | 'medium' | 'small'
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
  shape?: 'rectangular' | 'pill' | 'circle' | 'square'
  logo_alignment?: 'left' | 'center'
  width?: number
  locale?: string
}

export interface GoogleAccountsId {
  initialize(config: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
    ux_mode?: 'popup' | 'redirect'
  }): void
  renderButton(parent: HTMLElement, options: GoogleButtonOptions): void
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } }
  }
}

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client'

// ── Client ID (from the API, fetched once per page load) ─────────────────────

let clientIdPromise: Promise<string | null> | null = null

export function getGoogleClientId(): Promise<string | null> {
  clientIdPromise ??= apiClient
    .get<{ data: { clientId: string | null } }>('/auth/google/config')
    .then((res) => res.data.clientId ?? null)
    .catch(() => {
      // API unreachable: hide the button now, ask again on the next mount.
      clientIdPromise = null
      return null
    })
  return clientIdPromise
}

// ── Script loader (once per page load) ───────────────────────────────────────

let scriptPromise: Promise<GoogleAccountsId> | null = null

function loadGisScript(): Promise<GoogleAccountsId> {
  const ready = window.google?.accounts?.id
  if (ready) return Promise.resolve(ready)

  scriptPromise ??= new Promise<GoogleAccountsId>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = GIS_SCRIPT_SRC
    script.async = true
    script.onload = () => {
      const gis = window.google?.accounts?.id
      if (gis) resolve(gis)
      else reject(new Error('Google Identity Services did not initialise.'))
    }
    script.onerror = () => {
      // Blocked or offline. Allow a retry on the next mount.
      script.remove()
      scriptPromise = null
      reject(new Error('Could not load Google Identity Services.'))
    }
    document.head.appendChild(script)
  })
  return scriptPromise
}

// ── Credential routing ───────────────────────────────────────────────────────
//
// GIS takes ONE global callback, and calling initialize() again on every page
// visit logs warnings. So we initialise once and forward each credential to
// whichever button is mounted right now (login or register page).

type CredentialHandler = (credential: string) => void

let activeHandler: CredentialHandler | null = null
let initializedClientId: string | null = null

/**
 * Load GIS, initialise it for `clientId` (once), and route credentials to
 * `onCredential` until `releaseGoogleSignIn(onCredential)` is called.
 * Rejects when the script can't be loaded (e.g. blocked by an extension).
 */
export async function setupGoogleSignIn(
  clientId: string,
  onCredential: CredentialHandler,
): Promise<GoogleAccountsId> {
  const gis = await loadGisScript()
  if (initializedClientId !== clientId) {
    gis.initialize({
      client_id: clientId,
      callback: (response) => activeHandler?.(response.credential),
      // Never sign anyone in without a click; the button is the only entry.
      auto_select: false,
      cancel_on_tap_outside: true,
      ux_mode: 'popup',
    })
    initializedClientId = clientId
  }
  activeHandler = onCredential
  return gis
}

/** Stop routing credentials to `handler` (call when its button unmounts). */
export function releaseGoogleSignIn(handler: CredentialHandler): void {
  if (activeHandler === handler) activeHandler = null
}
