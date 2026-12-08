<script setup lang="ts">
  import { computed } from 'vue'
  import type { CVData, SectionKey } from '@/types/cv.types'

  const props = defineProps<{
    cvData: CVData
    isPulsed: (section: SectionKey) => boolean
  }>()

  const hasProjects = computed(() => props.cvData.projects.length > 0)
</script>

<template>
  <section
    v-if="hasProjects"
    :class="isPulsed('projects') ? 'section-pulse' : ''"
    style="margin-bottom: 12px"
  >
    <h2 class="cv-section-heading">Projects</h2>
    <div
      v-for="(project, index) in cvData.projects"
      :key="project.id"
      :style="index > 0 ? 'margin-top: 10px;' : ''"
    >
      <div style="display: flex; align-items: center; gap: 6px">
        <p style="font-size: 12px; font-weight: 700; color: #111827; margin: 0">
          {{ project.name }}
        </p>
        <a
          v-if="project.link"
          :href="project.link"
          target="_blank"
          rel="noopener noreferrer"
          :title="project.link"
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
            width="11"
            height="11"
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
      </div>
      <p style="font-size: 10.5px; color: #374151; margin: 3px 0 2px 0; line-height: 1.55">
        {{ project.description }}
      </p>
      <p
        v-if="project.techStack.length"
        style="
          font-size: 9.5px;
          font-style: italic;
          color: #6b7280;
          letter-spacing: 0.01em;
          margin: 3px 0 0 0;
          line-height: 1.5;
        "
      >
        {{ project.techStack.join(' · ') }}
      </p>
    </div>
  </section>
</template>

<style scoped>
  .cv-section-heading {
    font-size: 11px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #111827;
    border-bottom: 1.5px solid #d1d5db;
    padding-bottom: 5px;
    margin: 0 0 6px 0;
  }
</style>
