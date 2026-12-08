<script setup lang="ts">
  import { computed, type Component } from 'vue'
  import type { CVData, SectionKey } from '@/types/cv.types'
  import { buildDisplaySections } from './displaySections'
  import { buildSocialLinks } from './socialLinks'

  import ExperienceSection from './classic/sections/ExperienceSection.vue'
  import EducationSection from './classic/sections/EducationSection.vue'
  import SkillsSection from './classic/sections/SkillsSection.vue'
  import ProjectsSection from './classic/sections/ProjectsSection.vue'
  import CertificationsSection from './classic/sections/CertificationsSection.vue'
  import LanguagesSection from './classic/sections/LanguagesSection.vue'

  const props = defineProps<{
    cvData: CVData
    isPulsed: (section: SectionKey) => boolean
    sectionOrder: SectionKey[]
  }>()

  const sectionMap: Partial<Record<SectionKey, Component>> = {
    experience: ExperienceSection,
    education: EducationSection,
    skills: SkillsSection,
    projects: ProjectsSection,
    certifications: CertificationsSection,
    languages: LanguagesSection,
  }

  const orderedSections = computed(() => props.sectionOrder.filter((key) => key in sectionMap))

  const displaySections = computed(() =>
    buildDisplaySections(orderedSections.value, props.cvData.meta.educationInColumns ?? false),
  )

  const socialLinks = computed(() => buildSocialLinks(props.cvData.personal, 'url'))

  // Header alignment (personal.headerAlign). Absent → left, the original layout.
  // The contact row is a flex container, so it needs justify-content rather
  // than text-align to follow the name and title.
  const isHeaderCentered = computed(() => props.cvData.personal.headerAlign === 'center')
</script>

<template>
  <!-- 48px 52px ≈ 12.7mm 13.7mm margins — ATS resume guides recommend ≥0.5in (~13mm). -->
  <div style="padding: 48px 52px; box-sizing: border-box">
    <!-- ── Personal Info ─────────────────────────────────────────── -->
    <header
      :class="['cv-header', isPulsed('personal') ? 'section-pulse' : '']"
      :style="{ textAlign: isHeaderCentered ? 'center' : 'left' }"
      style="margin-bottom: 7px; padding-bottom: 5px; border-bottom: 0 solid #e5e7eb"
    >
      <h1
        :style="{
          fontSize: '28px',
          fontWeight: '700',
          color: cvData.personal.fullName ? '#111827' : '#9ca3af',
          margin: '0 0 2px 0',
          lineHeight: '1.2',
        }"
      >
        {{ cvData.personal.fullName || 'Your Name' }}
      </h1>
      <p
        :style="{
          fontSize: '12px',
          fontWeight: '600',
          color: cvData.personal.jobTitle
            ? cvData.personal.jobTitleColor === 'dark'
              ? '#111827'
              : '#B8532A'
            : '#D5916F',
          margin: '0 0 6px 0',
        }"
      >
        {{ cvData.personal.jobTitle || 'Job Title' }}
      </p>
      <div
        :style="{ justifyContent: isHeaderCentered ? 'center' : 'flex-start' }"
        style="display: flex; flex-wrap: wrap; gap: 0; font-size: 10px; color: #4b5563"
      >
        <span v-if="cvData.personal.email">{{ cvData.personal.email }}</span>
        <span
          v-if="
            cvData.personal.email &&
            (cvData.personal.phone || cvData.personal.location || socialLinks.length)
          "
          style="margin: 0 8px"
          >|</span
        >
        <span v-if="cvData.personal.phone">{{ cvData.personal.phone }}</span>
        <span
          v-if="cvData.personal.phone && (cvData.personal.location || socialLinks.length)"
          style="margin: 0 8px"
          >|</span
        >
        <span v-if="cvData.personal.location">{{ cvData.personal.location }}</span>
        <template v-for="(link, i) in socialLinks" :key="link.key">
          <span v-if="cvData.personal.location || i > 0" style="margin: 0 8px">|</span>
          <a
            :href="link.href"
            target="_blank"
            rel="noopener noreferrer"
            style="color: #4b5563; text-decoration: none"
            >{{ link.value }}</a
          >
        </template>
      </div>
    </header>

    <!-- ── Professional Summary ──────────────────────────────────── -->
    <section
      v-if="cvData.summary"
      :class="isPulsed('summary') ? 'section-pulse' : ''"
      style="margin-bottom: 12px"
    >
      <h2 class="cv-section-heading">Professional Summary</h2>
      <p
        style="
          font-size: 10.5px;
          color: #374151;
          line-height: 1.6;
          white-space: pre-wrap;
          margin: 0;
          text-align: justify;
        "
      >
        {{ cvData.summary }}
      </p>
    </section>

    <!-- ── Ordered Sections ──────────────────────────────────────── -->
    <template v-for="item in displaySections" :key="item.grouped ? 'cert-lang-edu-row' : item.key">
      <component
        :is="sectionMap[item.key]"
        v-if="!item.grouped"
        :cv-data="cvData"
        :is-pulsed="isPulsed"
      />
      <div v-else style="display: flex; gap: 24px; align-items: flex-start">
        <div v-for="key in item.keys" :key="key" style="flex: 1; min-width: 0">
          <component :is="sectionMap[key]" :cv-data="cvData" :is-pulsed="isPulsed" />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
  .cv-section-heading {
    font-size: 11px;
    font-weight: 800;
    text-transform: uppercase;
    /* 0.04em — tight enough to preserve the all-caps "section heading" feel
       without tripping OCR tokenizers that read wide letter-spacing as
       "S K I L L S" (the old 0.10em frequently broke this on ATS scans). */
    letter-spacing: 0.04em;
    color: #111827;
    border-bottom: 1.5px solid #d1d5db;
    padding-bottom: 5px;
    margin: 0 0 6px 0;
  }
</style>
