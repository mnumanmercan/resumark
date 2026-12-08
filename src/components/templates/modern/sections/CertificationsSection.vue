<script setup lang="ts">
  import { computed } from 'vue'
  import type { CVData, SectionKey } from '@/types/cv.types'

  const props = defineProps<{
    cvData: CVData
    isPulsed: (section: SectionKey) => boolean
  }>()

  const hasCertifications = computed(() => props.cvData.certifications.length > 0)
</script>

<template>
  <section
    v-if="hasCertifications"
    :class="isPulsed('certifications') ? 'section-pulse' : ''"
    style="margin-bottom: 18px"
  >
    <h2 class="cv-section-heading">Certifications</h2>
    <div
      v-for="(cert, index) in cvData.certifications"
      :key="cert.id"
      :style="index > 0 ? 'margin-top: 6px;' : ''"
      style="
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        font-size: 10.5px;
      "
    >
      <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
        <span style="font-weight: 700; color: #111827">{{ cert.name }}</span>
        <a
          v-if="cert.credentialUrl"
          :href="cert.credentialUrl"
          target="_blank"
          rel="noopener noreferrer"
          :title="cert.credentialUrl"
          style="
            display: inline-flex;
            align-items: center;
            flex-shrink: 0;
            color: #b8532a;
            text-decoration: none;
            line-height: 1;
          "
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
        </a>
        <span style="color: #64748b"> · {{ cert.issuer }}</span>
        <span v-if="cert.credentialId" style="color: #94a3b8"> · ID: {{ cert.credentialId }}</span>
      </div>
      <span
        style="
          font-size: 10px;
          color: #94a3b8;
          white-space: nowrap;
          margin-left: 12px;
          flex-shrink: 0;
        "
      >
        {{ cert.date }}
      </span>
    </div>
  </section>
</template>

<style scoped>
  .cv-section-heading {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: #94a3b8;
    border-left: 3px solid #b8532a;
    padding-left: 8px;
    margin: 0 0 8px 0;
    line-height: 1.4;
  }
</style>
