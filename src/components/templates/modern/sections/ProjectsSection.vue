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
    style="margin-bottom: 18px"
  >
    <h2 class="cv-section-heading">Projects</h2>
    <div
      v-for="(project, index) in cvData.projects"
      :key="project.id"
      :style="index > 0 ? 'margin-top: 12px;' : ''"
    >
      <div style="display: flex; align-items: center; gap: 6px">
        <p style="font-size: 11.5px; font-weight: 700; color: #111827; margin: 0">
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
      <p style="font-size: 10.5px; color: #374151; margin: 3px 0 4px 0; line-height: 1.6">
        {{ project.description }}
      </p>
      <div v-if="project.techStack.length" style="display: flex; flex-wrap: wrap; gap: 3px">
        <span v-for="tech in project.techStack" :key="tech" class="skill-chip">
          {{ tech }}
        </span>
      </div>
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

  .skill-chip {
    display: inline-block;
    font-size: 9.5px;
    background: #fbe9dc;
    color: #8b3d1a;
    border-radius: 3px;
    padding: 1px 6px;
  }
</style>
