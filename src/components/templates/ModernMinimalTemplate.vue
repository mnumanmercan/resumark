<script setup lang="ts">
  import { computed, type Component } from 'vue'
  import type { CVData, SectionKey } from '@/types/cv.types'
  import { buildDisplaySections } from './displaySections'
  import { buildSocialLinks } from './socialLinks'

  import ExperienceSection from './modern/sections/ExperienceSection.vue'
  import EducationSection from './modern/sections/EducationSection.vue'
  import SkillsSection from './modern/sections/SkillsSection.vue'
  import ProjectsSection from './modern/sections/ProjectsSection.vue'
  import CertificationsSection from './modern/sections/CertificationsSection.vue'
  import LanguagesSection from './modern/sections/LanguagesSection.vue'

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
  <div style="padding: 44px 50px; box-sizing: border-box">
    <!-- ── Personal Info ─────────────────────────────────────────── -->
    <header
      :class="['cv-header', isPulsed('personal') ? 'section-pulse' : '']"
      :style="{ textAlign: isHeaderCentered ? 'center' : 'left' }"
      style="margin-bottom: 12px; padding-bottom: 8px; border-bottom: 3px solid #b8532a"
    >
      <h1
        :style="{
          fontSize: '30px',
          fontWeight: '300',
          color: cvData.personal.fullName ? '#111827' : '#9ca3af',
          margin: '0 0 4px 0',
          lineHeight: '1.15',
          letterSpacing: '-0.3px',
        }"
      >
        {{ cvData.personal.fullName || 'Your Name' }}
      </h1>
      <p
        :style="{
          fontSize: '12.5px',
          fontWeight: '600',
          color: cvData.personal.jobTitle
            ? cvData.personal.jobTitleColor === 'dark'
              ? '#111827'
              : '#B8532A'
            : '#D5916F',
          margin: '0 0 8px 0',
          letterSpacing: '0.01em',
        }"
      >
        {{ cvData.personal.jobTitle || 'Job Title' }}
      </p>
      <div
        :style="{ justifyContent: isHeaderCentered ? 'center' : 'flex-start' }"
        style="display: flex; flex-wrap: wrap; gap: 0; font-size: 10px; color: #64748b"
      >
        <span v-if="cvData.personal.email">{{ cvData.personal.email }}</span>
        <span
          v-if="
            cvData.personal.email &&
            (cvData.personal.phone || cvData.personal.location || socialLinks.length)
          "
          style="margin: 0 8px"
          >·</span
        >
        <span v-if="cvData.personal.phone">{{ cvData.personal.phone }}</span>
        <span
          v-if="cvData.personal.phone && (cvData.personal.location || socialLinks.length)"
          style="margin: 0 8px"
          >·</span
        >
        <span v-if="cvData.personal.location">{{ cvData.personal.location }}</span>
        <template v-for="(link, i) in socialLinks" :key="link.key">
          <span v-if="cvData.personal.location || i > 0" style="margin: 0 8px">·</span>
          <a
            :href="link.href"
            target="_blank"
            rel="noopener noreferrer"
            style="color: #b8532a; text-decoration: none"
            >{{ link.value }}</a
          >
        </template>
      </div>
    </header>

    <!-- ── Professional Summary ──────────────────────────────────── -->
    <section
      v-if="cvData.summary"
      :class="isPulsed('summary') ? 'section-pulse' : ''"
      style="margin-bottom: 18px"
    >
      <h2 class="cv-section-heading">Professional Summary</h2>
      <p
        style="
          font-size: 10.5px;
          color: #374151;
          line-height: 1.7;
          white-space: pre-wrap;
          margin: 0;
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
