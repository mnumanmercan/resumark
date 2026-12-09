<script setup lang="ts">
  import { ref, computed, nextTick } from 'vue'
  import { RouterLink, useRouter } from 'vue-router'
  import { useUserStore } from '@/stores/userStore'
  import { migrateGuestDataToCloud } from '@/services/guestDataMigration'
  import { useI18n } from '@/composables/useI18n'
  import BrandLogo from '@/components/ui/BrandLogo.vue'
  import GoogleSignInButton from '@/components/ui/GoogleSignInButton.vue'

  const router = useRouter()
  const userStore = useUserStore()
  const { t, t_obj } = useI18n()

  const name = ref('')
  const email = ref('')
  const password = ref('')
  const confirmPassword = ref('')
  const showPassword = ref(false)
  const showConfirmPassword = ref(false)
  const agreeTerms = ref(false)
  const isLoading = ref(false)
  const errorMsg = ref('')
  const emailTouched = ref(false)
  const passwordAttempted = ref(false)
  const passwordFlash = ref(false)
  const confirmFlash = ref(false)

  const registerHeading = computed(() =>
    t_obj<{ prefix: string; accent: string; suffix: string }>('auth.register.heading'),
  )

  function flashField(r: { value: boolean }): void {
    r.value = false
    nextTick(() => {
      r.value = true
      setTimeout(() => {
        r.value = false
      }, 700)
    })
  }

  /* ── Email validation ───────────────────────────────────────────────── */
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

  const emailValid = computed(() => EMAIL_RE.test(email.value.trim()))

  const emailError = computed(() => {
    if (!emailTouched.value || !email.value) return ''
    return emailValid.value ? '' : t('auth.register.errorInvalidEmail')
  })

  /* ── Password requirements (4 rules — no special character required) ── */
  const passwordRules = computed(() => [
    { label: t('auth.register.ruleLength'), met: password.value.length >= 8 },
    { label: t('auth.register.ruleUppercase'), met: /[A-Z]/.test(password.value) },
    { label: t('auth.register.ruleLowercase'), met: /[a-z]/.test(password.value) },
    { label: t('auth.register.ruleNumber'), met: /[0-9]/.test(password.value) },
  ])

  const passwordValid = computed(() => passwordRules.value.every((r) => r.met))
  const passwordStrength = computed(() => passwordRules.value.filter((r) => r.met).length)

  const strengthMeta = computed(() => {
    const s = passwordStrength.value
    if (s === 0) return { label: '', color: '' }
    if (s === 1) return { label: t('auth.register.strengthWeak'), color: '#B42727' }
    if (s === 2) return { label: t('auth.register.strengthFair'), color: '#C26A1A' }
    if (s === 3) return { label: t('auth.register.strengthGood'), color: '#A38421' }
    return { label: t('auth.register.strengthStrong'), color: '#15803D' }
  })

  /* ── Submit ──────────────────────────────────────────────────────────── */
  async function handleSubmit(): Promise<void> {
    errorMsg.value = ''
    emailTouched.value = true

    if (!name.value.trim() || !email.value.trim() || !password.value || !confirmPassword.value) {
      errorMsg.value = t('auth.register.errorRequired')
      return
    }
    if (!emailValid.value) {
      errorMsg.value = t('auth.register.errorInvalidEmail')
      return
    }
    if (!passwordValid.value) {
      passwordAttempted.value = true
      flashField(passwordFlash)
      return
    }
    if (password.value !== confirmPassword.value) {
      errorMsg.value = t('auth.register.errorPasswordMismatch')
      flashField(confirmFlash)
      return
    }
    if (!agreeTerms.value) {
      errorMsg.value = t('auth.register.errorTerms')
      return
    }

    isLoading.value = true
    try {
      await userStore.register(name.value.trim(), email.value.trim(), password.value)

      await migrateGuestDataToCloud()

      router.push('/dashboard')
    } catch {
      errorMsg.value = userStore.authError ?? t('auth.register.errorRegistrationFailed')
    } finally {
      isLoading.value = false
    }
  }

  // Google: the button signs in and migrates guest data itself; the page only
  // navigates or shows the error in the card's banner.
  function onGoogleSuccess(): void {
    router.push('/dashboard')
  }

  function onGoogleError(message: string): void {
    errorMsg.value = message
  }
</script>

<template>
  <div class="min-h-screen flex flex-col" style="background: var(--paper)">
    <!-- ── Header ─────────────────────────────────────────────── -->
    <header class="flex items-center justify-between px-6 py-5 border-b border-overlay/8">
      <BrandLogo size="lg" />
      <p class="text-[13.5px] text-muted">
        {{ t('auth.register.alreadyHaveAccount') }}
        <RouterLink
          to="/login"
          class="ml-1 font-medium underline-offset-4 hover:underline transition-colors"
          :style="{ color: 'var(--accent)' }"
          >{{ t('auth.register.signIn') }}</RouterLink
        >
      </p>
    </header>

    <!-- ── Main ─────────────────────────────────────────────────── -->
    <main class="flex-1 flex items-center justify-center px-4 py-14">
      <div class="w-full max-w-[440px] animate-slide-up">
        <!-- Heading -->
        <p class="mono-eyebrow mb-3 text-center">{{ t('auth.register.eyebrow') }}</p>
        <h1
          class="font-display leading-[1.02] tracking-editorial text-ink mb-3 text-center"
          :style="{ fontSize: 'clamp(38px, 5vw, 54px)' }"
        >
          {{ registerHeading.prefix }}<span class="accent-italic">{{ registerHeading.accent }}</span
          >{{ registerHeading.suffix }}
        </h1>
        <p class="text-center text-[14px] text-muted mb-8 leading-[1.55]">
          {{ t('auth.register.lede') }}
        </p>

        <!-- Form card -->
        <div class="paper-card p-7">
          <!-- Error banner -->
          <div
            v-if="errorMsg"
            class="mb-5 flex items-start gap-2.5 px-4 py-3 rounded-lg text-[13px]"
            style="
              background: rgba(180, 39, 39, 0.06);
              border: 1px solid rgba(180, 39, 39, 0.18);
              color: #b42727;
            "
            role="alert"
          >
            <svg
              class="w-4 h-4 shrink-0 mt-0.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
              />
            </svg>
            {{ errorMsg }}
          </div>

          <form class="space-y-5" novalidate @submit.prevent="handleSubmit">
            <!-- Full name -->
            <div>
              <label class="mono-eyebrow block mb-1.5" for="reg-name">{{
                t('auth.register.nameLabel')
              }}</label>
              <input
                id="reg-name"
                v-model="name"
                type="text"
                autocomplete="name"
                placeholder="Jane Smith"
                class="w-full px-4 py-2.5 text-sm"
              />
            </div>

            <!-- Email -->
            <div>
              <label class="mono-eyebrow block mb-1.5" for="reg-email">{{
                t('auth.register.emailLabel')
              }}</label>
              <input
                id="reg-email"
                v-model="email"
                type="email"
                autocomplete="email"
                placeholder="you@example.com"
                class="w-full px-4 py-2.5 text-sm"
                @blur="emailTouched = true"
              />
              <p
                v-if="emailError"
                class="mt-1.5 mono-eyebrow text-[10.5px]"
                style="color: #b42727"
                role="alert"
              >
                {{ emailError }}
              </p>
            </div>

            <!-- Password -->
            <div>
              <label class="mono-eyebrow block mb-1.5" for="reg-password">{{
                t('auth.register.passwordLabel')
              }}</label>
              <div class="relative">
                <input
                  id="reg-password"
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  :placeholder="t('auth.register.passwordPlaceholder')"
                  :class="[
                    'w-full px-4 py-2.5 pr-11 text-sm',
                    { 'input-error-flash': passwordFlash },
                  ]"
                />
                <button
                  type="button"
                  class="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-ink transition-colors"
                  :aria-label="
                    showPassword ? t('auth.register.hidePassword') : t('auth.register.showPassword')
                  "
                  @click="showPassword = !showPassword"
                >
                  <svg
                    v-if="!showPassword"
                    class="w-4 h-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                    />
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                    />
                  </svg>
                  <svg
                    v-else
                    class="w-4 h-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"
                    />
                  </svg>
                </button>
              </div>

              <!-- Strength + requirements (visible once user starts typing) -->
              <Transition
                enter-active-class="transition-all duration-200 ease-out"
                enter-from-class="opacity-0 -translate-y-1"
                enter-to-class="opacity-100 translate-y-0"
              >
                <div v-if="password || passwordAttempted" class="mt-3">
                  <!-- Strength bar -->
                  <div class="flex items-center gap-1 mb-3">
                    <div
                      v-for="i in 4"
                      :key="i"
                      class="h-[3px] flex-1 rounded-full transition-all duration-300"
                      :style="{
                        background: i <= passwordStrength ? strengthMeta.color : 'rgba(0,0,0,0.08)',
                      }"
                    />
                    <span
                      class="mono-eyebrow text-[10px] ml-2 w-9 text-right shrink-0 transition-colors duration-300"
                      :style="{ color: strengthMeta.color }"
                      >{{ strengthMeta.label }}</span
                    >
                  </div>

                  <!-- Requirements: 2×2 grid, no panel/border -->
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2">
                    <div
                      v-for="rule in passwordRules"
                      :key="rule.label"
                      class="flex items-center gap-2"
                    >
                      <span
                        class="w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 transition-all duration-200"
                        :style="
                          rule.met
                            ? { background: 'rgba(21,128,61,0.12)' }
                            : { background: 'rgba(0,0,0,0.06)' }
                        "
                      >
                        <svg
                          v-if="rule.met"
                          class="w-2.5 h-2.5"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          stroke-width="3"
                          style="color: #15803d"
                          aria-hidden="true"
                        >
                          <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                        <span
                          v-else
                          class="w-1.5 h-1.5 rounded-full"
                          style="background: rgba(0, 0, 0, 0.22)"
                          aria-hidden="true"
                        />
                      </span>
                      <span
                        class="mono-eyebrow text-[10.5px] transition-colors duration-200 leading-tight"
                        :style="{ color: rule.met ? '#15803D' : 'var(--muted)' }"
                        >{{ rule.label }}</span
                      >
                    </div>
                  </div>

                  <!-- Inline password error — appears only after a failed submit attempt -->
                  <Transition
                    enter-active-class="transition-all duration-200 ease-out"
                    enter-from-class="opacity-0 -translate-y-1"
                    enter-to-class="opacity-100 translate-y-0"
                    leave-active-class="transition-all duration-150 ease-in"
                    leave-from-class="opacity-100 translate-y-0"
                    leave-to-class="opacity-0 -translate-y-1"
                  >
                    <p
                      v-if="passwordAttempted && !passwordValid"
                      class="mt-2.5 mono-eyebrow text-[10.5px]"
                      style="color: #b42727"
                      role="alert"
                    >
                      {{ t('auth.register.passwordError') }}
                    </p>
                  </Transition>
                </div>
              </Transition>
            </div>

            <!-- Confirm password -->
            <div>
              <label class="mono-eyebrow block mb-1.5" for="reg-confirm">{{
                t('auth.register.confirmPasswordLabel')
              }}</label>
              <div class="relative">
                <input
                  id="reg-confirm"
                  v-model="confirmPassword"
                  :type="showConfirmPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  :placeholder="t('auth.register.confirmPlaceholder')"
                  :class="[
                    'w-full px-4 py-2.5 pr-11 text-sm',
                    { 'input-error-flash': confirmFlash },
                  ]"
                />
                <button
                  type="button"
                  class="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-ink transition-colors"
                  :aria-label="
                    showConfirmPassword
                      ? t('auth.register.hidePassword')
                      : t('auth.register.showPassword')
                  "
                  @click="showConfirmPassword = !showConfirmPassword"
                >
                  <svg
                    v-if="!showConfirmPassword"
                    class="w-4 h-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                    />
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                    />
                  </svg>
                  <svg
                    v-else
                    class="w-4 h-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2"
                      d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21"
                    />
                  </svg>
                </button>
              </div>
              <p
                v-if="confirmPassword && confirmPassword !== password"
                class="mt-1.5 mono-eyebrow text-[10.5px]"
                style="color: #b42727"
              >
                {{ t('auth.register.confirmMismatch') }}
              </p>
              <p
                v-else-if="confirmPassword && confirmPassword === password"
                class="mt-1.5 mono-eyebrow text-[10.5px]"
                style="color: #15803d"
              >
                {{ t('auth.register.confirmMatch') }}
              </p>
            </div>

            <!-- Terms -->
            <div class="flex items-start gap-2.5">
              <input
                id="reg-terms"
                v-model="agreeTerms"
                type="checkbox"
                class="w-4 h-4 rounded mt-0.5 cursor-pointer shrink-0"
                :style="{ accentColor: 'var(--accent)' }"
              />
              <label for="reg-terms" class="text-[13px] text-muted cursor-pointer leading-relaxed">
                {{ t('auth.register.termsLabel') }}
              </label>
            </div>

            <!-- Submit -->
            <button type="submit" :disabled="isLoading" class="btn-primary w-full justify-center">
              <svg
                v-if="isLoading"
                class="w-4 h-4 animate-spin"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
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
              {{ isLoading ? t('auth.register.creating') : t('auth.register.create') }}
            </button>
          </form>

          <!-- Sign in with Google (hidden when the server has no client ID) -->
          <GoogleSignInButton
            text="signup_with"
            @success="onGoogleSuccess"
            @error="onGoogleError"
          />
        </div>

        <p class="text-center mt-7 mono-eyebrow text-[10.5px]">
          {{ t('auth.register.footnote') }}
        </p>
      </div>
    </main>
  </div>
</template>

<style scoped>
  @keyframes error-flash {
    0% {
      box-shadow:
        0 0 0 0 rgba(180, 39, 39, 0),
        inset 0 0 0 0 rgba(180, 39, 39, 0);
    }
    18% {
      box-shadow:
        0 0 0 4px rgba(180, 39, 39, 0.16),
        inset 0 0 0 1.5px rgba(180, 39, 39, 0.5);
    }
    72% {
      box-shadow:
        0 0 0 4px rgba(180, 39, 39, 0.16),
        inset 0 0 0 1.5px rgba(180, 39, 39, 0.5);
    }
    100% {
      box-shadow:
        0 0 0 0 rgba(180, 39, 39, 0),
        inset 0 0 0 0 rgba(180, 39, 39, 0);
    }
  }

  .input-error-flash {
    animation: error-flash 0.65s ease-in-out forwards;
  }
</style>
