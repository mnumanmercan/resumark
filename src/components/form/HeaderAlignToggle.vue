<script setup lang="ts">
  import { useI18n } from '@/composables/useI18n'
  import type { PersonalInfo } from '@/types/cv.types'

  type HeaderAlign = NonNullable<PersonalInfo['headerAlign']>

  // An absent value (older documents) falls back to 'left' through the default.
  const model = defineModel<HeaderAlign>({ default: 'left' })

  const { t } = useI18n()

  const options: readonly { value: HeaderAlign; labelKey: string }[] = [
    { value: 'left', labelKey: 'forms.headerAlignLeft' },
    { value: 'center', labelKey: 'forms.headerAlignCenter' },
  ]

  // Radio-group keyboard pattern: arrows move the selection and the focus.
  function onKeydown(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    const index = options.findIndex((o) => o.value === model.value)
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
    const next = options[(index + step + options.length) % options.length]!
    model.value = next.value
    const group = event.currentTarget as HTMLElement
    group.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)?.focus()
  }
</script>

<template>
  <div>
    <p class="mono-eyebrow text-[10.5px] text-muted mb-2">{{ t('forms.headerAlign') }}</p>
    <div
      class="inline-flex gap-0.5 p-0.5 rounded-lg border border-overlay/10"
      role="radiogroup"
      :aria-label="t('forms.headerAlign')"
      @keydown="onKeydown"
    >
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        role="radio"
        :data-value="option.value"
        :aria-checked="model === option.value"
        :tabindex="model === option.value ? 0 : -1"
        class="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors"
        :class="
          model === option.value ? 'bg-accent/10 text-accent' : 'text-secondary hover:text-primary'
        "
        @click="model = option.value"
      >
        <!-- Alignment glyph: three lines, short ones pinned left or centered -->
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <line x1="3" y1="6" x2="21" y2="6" />
          <template v-if="option.value === 'left'">
            <line x1="3" y1="12" x2="15" y2="12" />
            <line x1="3" y1="18" x2="18" y2="18" />
          </template>
          <template v-else>
            <line x1="6" y1="12" x2="18" y2="12" />
            <line x1="4.5" y1="18" x2="19.5" y2="18" />
          </template>
        </svg>
        {{ t(option.labelKey) }}
      </button>
    </div>
  </div>
</template>
