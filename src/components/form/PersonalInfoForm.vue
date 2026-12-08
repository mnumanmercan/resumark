<script setup lang="ts">
  import { reactive, computed } from 'vue'
  import { storeToRefs } from 'pinia'
  import { useCVStore } from '@/stores/cvStore'
  import FormField from './FormField.vue'
  import HeaderAlignToggle from './HeaderAlignToggle.vue'
  import { validateEmail, validatePhone, validateUrl } from '@/services/atsFormatter'
  import { useI18n } from '@/composables/useI18n'
  import { CV_LIMITS } from '@resumark/shared'

  const { t } = useI18n()
  const cvStore = useCVStore()
  const { cvData } = storeToRefs(cvStore)

  const errors = reactive<Record<string, string>>({})

  function validateField(field: string): void {
    const p = cvData.value.personal
    switch (field) {
      case 'fullName':
        errors.fullName = p.fullName.trim() ? '' : t('forms.errorFullNameRequired')
        break
      case 'jobTitle':
        errors.jobTitle = p.jobTitle.trim() ? '' : t('forms.errorJobTitleRequired')
        break
      case 'email':
        errors.email = validateEmail(p.email) ? '' : t('forms.errorInvalidEmail')
        break
      case 'phone':
        errors.phone = validatePhone(p.phone) ? '' : t('forms.errorInvalidPhone')
        break
      case 'location':
        errors.location = p.location.trim() ? '' : t('forms.errorLocationRequired')
        break
      case 'linkedin':
        errors.linkedin = !p.linkedin || validateUrl(p.linkedin) ? '' : t('forms.errorUrlHttps')
        break
      case 'github':
        errors.github = !p.github || validateUrl(p.github) ? '' : t('forms.errorUrlHttps')
        break
      case 'website':
        errors.website = !p.website || validateUrl(p.website) ? '' : t('forms.errorUrlHttps')
        break
    }
  }

  /**
   * The three optional links, each a (display text, URL) pair. Driven from data
   * so the two fields per row never drift apart.
   */
  const optionalLinks = [
    {
      key: 'linkedin',
      labelKey: 'linkedinLabel',
      labelI18nKey: 'forms.linkedinText',
      urlI18nKey: 'forms.linkedin',
      labelPlaceholder: 'LinkedIn',
      urlPlaceholder: 'https://linkedin.com/in/janedoe',
    },
    {
      key: 'github',
      labelKey: 'githubLabel',
      labelI18nKey: 'forms.githubText',
      urlI18nKey: 'forms.github',
      labelPlaceholder: 'GitHub',
      urlPlaceholder: 'https://github.com/janedoe',
    },
    {
      key: 'website',
      labelKey: 'websiteLabel',
      labelI18nKey: 'forms.websiteText',
      urlI18nKey: 'forms.website',
      labelPlaceholder: 'Portfolio',
      urlPlaceholder: 'https://janedoe.dev',
    },
  ] as const

  const isComplete = computed(
    () =>
      cvData.value.personal.fullName &&
      cvData.value.personal.email &&
      cvData.value.personal.phone &&
      cvData.value.personal.location &&
      cvData.value.personal.jobTitle,
  )
</script>

<template>
  <div class="flex flex-col gap-4">
    <!--
      Profile photo upload — removed from form (ATS compliance: photos can
      cause parsing failures in ATS scanners). The profilePhoto field is
      preserved in cv.types.ts to avoid breaking stored-data migrations.
    -->

    <!-- Required fields -->
    <div class="grid grid-cols-1 gap-3">
      <FormField
        id="fullName"
        v-model="cvData.personal.fullName"
        :label="t('forms.fullName')"
        placeholder="Jane Doe"
        autocomplete="name"
        required
        :maxlength="CV_LIMITS.personal.fullName"
        :error="errors.fullName"
        @blur="validateField('fullName')"
      />
      <FormField
        id="jobTitle"
        v-model="cvData.personal.jobTitle"
        :label="t('forms.jobTitle')"
        placeholder="Senior Software Engineer"
        autocomplete="organization-title"
        required
        :maxlength="CV_LIMITS.personal.jobTitle"
        :error="errors.jobTitle"
        @blur="validateField('jobTitle')"
      />

      <!-- Header appearance: job title color + header alignment -->
      <div class="flex flex-wrap items-start gap-x-10 gap-y-4">
        <div>
          <p class="mono-eyebrow text-[10.5px] text-muted mb-2">{{ t('forms.titleColor') }}</p>
          <div class="flex gap-5" role="radiogroup" :aria-label="t('forms.titleColor')">
            <button
              type="button"
              class="flex items-center gap-2"
              role="radio"
              :aria-checked="(cvData.personal.jobTitleColor ?? 'accent') === 'accent'"
              @click="cvData.personal.jobTitleColor = 'accent'"
            >
              <span
                class="w-3.5 h-3.5 rounded-full shrink-0 transition-all"
                :style="
                  (cvData.personal.jobTitleColor ?? 'accent') === 'accent'
                    ? { background: '#B8532A', outline: '2px solid #B8532A', outlineOffset: '2px' }
                    : {
                        background: '#B8532A',
                        outline: '1.5px solid rgba(0,0,0,0.12)',
                        outlineOffset: '2px',
                      }
                "
              />
              <span
                class="mono-eyebrow text-[10px] transition-colors"
                :class="
                  (cvData.personal.jobTitleColor ?? 'accent') === 'accent'
                    ? 'text-ink'
                    : 'text-muted'
                "
                >{{ t('forms.titleColorSienna') }}</span
              >
            </button>

            <button
              type="button"
              class="flex items-center gap-2"
              role="radio"
              :aria-checked="cvData.personal.jobTitleColor === 'dark'"
              @click="cvData.personal.jobTitleColor = 'dark'"
            >
              <span
                class="w-3.5 h-3.5 rounded-full shrink-0 transition-all"
                :style="
                  cvData.personal.jobTitleColor === 'dark'
                    ? { background: '#111827', outline: '2px solid #111827', outlineOffset: '2px' }
                    : {
                        background: '#111827',
                        outline: '1.5px solid rgba(0,0,0,0.12)',
                        outlineOffset: '2px',
                      }
                "
              />
              <span
                class="mono-eyebrow text-[10px] transition-colors"
                :class="cvData.personal.jobTitleColor === 'dark' ? 'text-ink' : 'text-muted'"
                >{{ t('forms.titleColorDark') }}</span
              >
            </button>
          </div>
        </div>

        <HeaderAlignToggle v-model="cvData.personal.headerAlign" />
      </div>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <FormField
        id="email"
        v-model="cvData.personal.email"
        :label="t('forms.email')"
        type="email"
        placeholder="jane@example.com"
        autocomplete="email"
        required
        :maxlength="CV_LIMITS.personal.email"
        :error="errors.email"
        @blur="validateField('email')"
      />
      <FormField
        id="phone"
        v-model="cvData.personal.phone"
        :label="t('forms.phone')"
        type="tel"
        placeholder="+1 555 000 0000"
        autocomplete="tel"
        required
        :maxlength="CV_LIMITS.personal.phone"
        :error="errors.phone"
        @blur="validateField('phone')"
      />
    </div>

    <FormField
      id="location"
      v-model="cvData.personal.location"
      :label="t('forms.location')"
      placeholder="New York, NY"
      autocomplete="address-level2"
      required
      :maxlength="CV_LIMITS.personal.location"
      :error="errors.location"
      @blur="validateField('location')"
    />

    <!-- Optional URLs — each paired with the anchor text shown in the CV -->
    <div class="pt-1 border-t border-overlay/5">
      <p class="text-xs text-secondary mb-1">{{ t('forms.optionalLinksHint') }}</p>
      <p class="text-xs text-secondary mb-3">{{ t('forms.linkTextHint') }}</p>
      <div class="flex flex-col gap-3">
        <div
          v-for="link in optionalLinks"
          :key="link.key"
          class="grid grid-cols-1 sm:grid-cols-3 gap-3"
        >
          <FormField
            :id="`${link.key}Label`"
            v-model="cvData.personal[link.labelKey]"
            :label="t(link.labelI18nKey)"
            :placeholder="link.labelPlaceholder"
            :maxlength="CV_LIMITS.personal.urlLabel"
          />
          <div class="sm:col-span-2">
            <FormField
              :id="link.key"
              v-model="cvData.personal[link.key]"
              :label="t(link.urlI18nKey)"
              type="url"
              :placeholder="link.urlPlaceholder"
              autocomplete="url"
              :maxlength="CV_LIMITS.personal.url"
              :error="errors[link.key]"
              @blur="validateField(link.key)"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Completion indicator -->
    <div
      v-if="isComplete"
      class="flex items-center gap-2 text-xs text-emerald-400 bg-emerald-500/10 px-3 py-2 rounded-lg"
      role="status"
    >
      <span aria-hidden="true">✓</span> {{ t('forms.personalComplete') }}
    </div>
  </div>
</template>
