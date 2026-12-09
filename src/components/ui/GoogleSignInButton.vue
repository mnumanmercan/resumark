<script setup lang="ts">
  /**
   * "Sign in with Google" block for the login and register cards: an "or"
   * divider, Google's own button (rendered by Google Identity Services — its
   * branding rules require their button) and a one-line consent note.
   *
   * Renders nothing when the server has no GOOGLE_CLIENT_ID or Google's script
   * can't load, so the card degrades to the plain email form.
   *
   * On a credential it signs the user in, hands guest data to the cloud
   * account, then emits `success`; failures emit `error` with a message ready
   * to show in the card's error banner.
   */
  import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
  import { storeToRefs } from 'pinia'
  import { useUserStore } from '@/stores/userStore'
  import { useThemeStore } from '@/stores/themeStore'
  import { useI18n } from '@/composables/useI18n'
  import { ApiError } from '@/services/apiClient'
  import { migrateGuestDataToCloud } from '@/services/guestDataMigration'
  import {
    getGoogleClientId,
    setupGoogleSignIn,
    releaseGoogleSignIn,
    type GoogleAccountsId,
    type GoogleButtonOptions,
  } from '@/services/googleIdentity'

  const props = withDefaults(
    defineProps<{
      /** Google's button label: "Sign in with Google", "Sign up with…", "Continue with…". */
      text?: GoogleButtonOptions['text']
      /** Forwarded to the server: 30-day session instead of 7. */
      rememberMe?: boolean
    }>(),
    { text: 'continue_with', rememberMe: false },
  )

  const emit = defineEmits<{
    success: []
    error: [message: string]
  }>()

  const userStore = useUserStore()
  const { isDark } = storeToRefs(useThemeStore())
  const { t, locale } = useI18n()

  const available = ref(false)
  const busy = ref(false)
  const buttonEl = ref<HTMLElement | null>(null)

  let gis: GoogleAccountsId | null = null
  let unmounted = false

  // Google's button is an iframe with a fixed pixel width (200–400 px), so
  // size it to the card once it's laid out.
  function renderButton(): void {
    const el = buttonEl.value
    if (!gis || !el) return
    const width = Math.round(Math.min(400, Math.max(200, el.parentElement?.clientWidth ?? 320)))
    el.replaceChildren()
    gis.renderButton(el, {
      type: 'standard',
      theme: isDark.value ? 'filled_black' : 'outline',
      size: 'large',
      text: props.text,
      shape: 'rectangular',
      logo_alignment: 'center',
      width,
      locale: locale.value,
    })
  }

  function errorMessage(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.status === 429) return t('auth.google.errorRateLimited')
      if (err.code === 'GOOGLE_EMAIL_UNVERIFIED') return t('auth.google.errorUnverified')
      if (err.code === 'GOOGLE_ACCOUNT_MISMATCH') return t('auth.google.errorMismatch')
    }
    return t('auth.google.errorGeneric')
  }

  async function handleCredential(credential: string): Promise<void> {
    if (busy.value) return
    busy.value = true
    try {
      await userStore.loginWithGoogle(credential, props.rememberMe)
      await migrateGuestDataToCloud()
      emit('success')
    } catch (err) {
      emit('error', errorMessage(err))
    } finally {
      busy.value = false
    }
  }

  onMounted(async () => {
    const clientId = await getGoogleClientId()
    if (!clientId || unmounted) return

    // Show the block (divider + reserved button height) while the script loads.
    available.value = true
    try {
      gis = await setupGoogleSignIn(clientId, handleCredential)
    } catch {
      available.value = false // script blocked or offline — keep the email form only
      return
    }
    if (unmounted) {
      releaseGoogleSignIn(handleCredential)
      return
    }
    await nextTick()
    renderButton()
  })

  // Re-render so the button follows the theme and language toggles.
  watch([isDark, locale], renderButton)

  onBeforeUnmount(() => {
    unmounted = true
    releaseGoogleSignIn(handleCredential)
  })
</script>

<template>
  <div v-if="available">
    <!-- Divider -->
    <div class="relative my-6">
      <div class="absolute inset-0 flex items-center">
        <div class="w-full border-t border-overlay/8" />
      </div>
      <div class="relative flex justify-center">
        <span class="px-3 mono-eyebrow" :style="{ background: 'var(--card)' }">{{
          t('auth.google.divider')
        }}</span>
      </div>
    </div>

    <!-- Google's button (iframe). Height reserved so the card doesn't jump. -->
    <div class="relative flex justify-center min-h-[44px]">
      <div ref="buttonEl" :class="{ invisible: busy }" />
      <div
        v-if="busy"
        class="absolute inset-0 flex items-center justify-center gap-2 text-[13.5px] text-muted"
        role="status"
      >
        <svg class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
          <circle
            class="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            stroke-width="4"
          />
          <path
            class="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
        {{ t('auth.google.signingIn') }}
      </div>
    </div>

    <p class="mt-3 text-center text-[11.5px] text-muted leading-relaxed">
      {{ t('auth.google.consent') }}
    </p>
  </div>
</template>
