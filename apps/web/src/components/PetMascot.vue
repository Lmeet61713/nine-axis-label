<!--
  模块：宠物小插画（T05 内部首页）
  职责：提供 paw / dog / cat 三种本地原创内联 SVG 宠物插画，供内部首页卡片、欢迎区与占位页复用。
  边界：纯装饰、无外部图片/网络请求、无业务含义；调用方负责尺寸与 aria-hidden 包装。
  关联：appSections.ts 的 PetVariant；AppHomeView、AppAboutView、AppAnnotationView。
-->
<script setup lang="ts">
import type { PetVariant } from '../appSections'

withDefaults(defineProps<{ variant?: PetVariant }>(), { variant: 'paw' })
</script>

<template>
  <svg
    class="pet-mascot"
    :class="`pet-mascot--${variant}`"
    viewBox="0 0 200 160"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    focusable="false"
  >
    <g v-if="variant === 'dog'">
      <ellipse cx="100" cy="140" rx="72" ry="14" fill="#dcece2" />
      <path
        d="M137 113 C164 112 170 86 150 84 C137 83 132 97 141 103"
        stroke="#c48e54"
        stroke-width="9"
        stroke-linecap="round"
      />
      <ellipse cx="100" cy="113" rx="43" ry="35" fill="#edcf9d" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="100" cy="122" rx="25" ry="22" fill="#fbf0d9" />
      <ellipse cx="74" cy="141" rx="19" ry="10" fill="#f9edd4" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="126" cy="141" rx="19" ry="10" fill="#f9edd4" stroke="#385a4b" stroke-width="3" />
      <ellipse
        cx="58"
        cy="66"
        rx="17"
        ry="31"
        transform="rotate(-26 58 66)"
        fill="#c78f55"
        stroke="#385a4b"
        stroke-width="3"
      />
      <ellipse
        cx="142"
        cy="66"
        rx="17"
        ry="31"
        transform="rotate(26 142 66)"
        fill="#c78f55"
        stroke="#385a4b"
        stroke-width="3"
      />
      <ellipse cx="100" cy="73" rx="47" ry="40" fill="#edcf9d" stroke="#385a4b" stroke-width="3" />
      <path d="M100 42 C84 42 78 55 75 66 C88 63 112 63 125 66 C122 55 116 42 100 42 Z" fill="#f9edd4" />
      <ellipse cx="100" cy="89" rx="30" ry="23" fill="#fbf0d9" />
      <ellipse cx="82" cy="78" rx="5.5" ry="6.5" fill="#314d42" />
      <circle cx="80.4" cy="75.9" r="1.8" fill="#ffffff" />
      <ellipse cx="118" cy="78" rx="5.5" ry="6.5" fill="#314d42" />
      <circle cx="116.4" cy="75.9" r="1.8" fill="#ffffff" />
      <ellipse cx="100" cy="87" rx="8" ry="6" fill="#314d42" />
      <path d="M92 96 Q100 103 108 96" stroke="#314d42" stroke-width="3" stroke-linecap="round" />
      <path
        d="M100 99 C99 107 107 112 113 104 C108 103 104 101 100 99 Z"
        fill="#de988c"
        stroke="#314d42"
        stroke-width="2"
        stroke-linejoin="round"
      />
      <ellipse cx="67" cy="91" rx="8" ry="5" fill="#f1b5a4" opacity="0.72" />
      <ellipse cx="133" cy="91" rx="8" ry="5" fill="#f1b5a4" opacity="0.72" />
      <path d="M170 48 l2.5 6.5 6.5 2.5 -6.5 2.5 -2.5 6.5 -2.5 -6.5 -6.5 -2.5 6.5 -2.5z" fill="#c59a5b" opacity="0.85" />
      <circle cx="30" cy="94" r="3" fill="#7ebda4" opacity="0.72" />
      <circle cx="36" cy="52" r="2.2" fill="#c59a5b" opacity="0.65" />
    </g>

    <g v-else-if="variant === 'cat'">
      <ellipse cx="100" cy="140" rx="72" ry="14" fill="#dcece2" />
      <path
        d="M134 130 C164 134 171 110 156 99"
        stroke="#c59a5b"
        stroke-width="8"
        stroke-linecap="round"
      />
      <ellipse cx="100" cy="116" rx="38" ry="31" fill="#f5ead2" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="100" cy="123" rx="22" ry="18" fill="#fcf6e9" />
      <ellipse cx="78" cy="141" rx="17" ry="9" fill="#fcf6e9" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="122" cy="141" rx="17" ry="9" fill="#fcf6e9" stroke="#385a4b" stroke-width="3" />
      <path d="M53 68 C53 20 147 20 147 68" stroke="#3d6a58" stroke-width="9" stroke-linecap="round" />
      <path d="M62 54 L56 24 Q55 17 62 20 L87 38 Z" fill="#ead5b2" stroke="#385a4b" stroke-width="3" stroke-linejoin="round" />
      <path d="M138 54 L144 24 Q145 17 138 20 L113 38 Z" fill="#ead5b2" stroke="#385a4b" stroke-width="3" stroke-linejoin="round" />
      <path d="M66 45 L63 29 L78 39 Z" fill="#f1c4b6" />
      <path d="M134 45 L137 29 L122 39 Z" fill="#f1c4b6" />
      <ellipse cx="100" cy="73" rx="44" ry="39" fill="#f5ead2" stroke="#385a4b" stroke-width="3" />
      <path d="M100 39 C97 49 97 56 100 63 C103 56 103 49 100 39 Z" fill="#edcf9d" opacity="0.7" />
      <ellipse cx="82" cy="75" rx="5.5" ry="7" fill="#314d42" />
      <circle cx="80.3" cy="72.7" r="1.9" fill="#ffffff" />
      <ellipse cx="118" cy="75" rx="5.5" ry="7" fill="#314d42" />
      <circle cx="116.3" cy="72.7" r="1.9" fill="#ffffff" />
      <path d="M95 86 Q100 81 105 86 Q100 92 95 86 Z" fill="#d88f83" />
      <path d="M100 90 Q94 98 88 93 M100 90 Q106 98 112 93" stroke="#314d42" stroke-width="2.6" stroke-linecap="round" />
      <ellipse cx="66" cy="89" rx="8" ry="5" fill="#f1b5a4" opacity="0.72" />
      <ellipse cx="134" cy="89" rx="8" ry="5" fill="#f1b5a4" opacity="0.72" />
      <path
        d="M64 87 L45 82 M64 93 L47 97 M136 87 L155 82 M136 93 L153 97"
        stroke="#385a4b"
        stroke-width="2"
        stroke-linecap="round"
        opacity="0.62"
      />
      <rect x="42" y="63" width="21" height="36" rx="10.5" fill="#3d6a58" stroke="#2f5445" stroke-width="2" />
      <rect x="137" y="63" width="21" height="36" rx="10.5" fill="#3d6a58" stroke="#2f5445" stroke-width="2" />
      <rect x="47" y="69" width="5" height="22" rx="2.5" fill="#9bcbb6" opacity="0.82" />
      <rect x="148" y="69" width="5" height="22" rx="2.5" fill="#9bcbb6" opacity="0.82" />
      <path d="M168 38 v21 M168 38 l11 -4 v20" stroke="#c59a5b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      <ellipse cx="164" cy="59" rx="5" ry="4" fill="#c59a5b" />
      <ellipse cx="175" cy="54" rx="5" ry="4" fill="#c59a5b" />
      <circle cx="29" cy="58" r="3" fill="#7ebda4" opacity="0.72" />
      <circle cx="31" cy="100" r="2.2" fill="#c59a5b" opacity="0.65" />
    </g>

    <g v-else>
      <ellipse cx="100" cy="140" rx="72" ry="14" fill="#dcece2" />
      <circle cx="100" cy="78" r="56" fill="#dff0e6" stroke="#b7dac6" stroke-width="2.5" />
      <circle cx="100" cy="78" r="43" fill="#f6fbf7" opacity="0.72" />
      <ellipse cx="70" cy="76" rx="12" ry="16" transform="rotate(-24 70 76)" fill="#f3ddbb" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="87" cy="57" rx="12" ry="17" transform="rotate(-9 87 57)" fill="#f3ddbb" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="113" cy="57" rx="12" ry="17" transform="rotate(9 113 57)" fill="#f3ddbb" stroke="#385a4b" stroke-width="3" />
      <ellipse cx="130" cy="76" rx="12" ry="16" transform="rotate(24 130 76)" fill="#f3ddbb" stroke="#385a4b" stroke-width="3" />
      <path
        d="M100 91 C89 91 74 100 74 115 C74 131 94 134 100 122 C106 134 126 131 126 115 C126 100 111 91 100 91 Z"
        fill="#f3ddbb"
        stroke="#385a4b"
        stroke-width="3"
        stroke-linejoin="round"
      />
      <path
        d="M100 104 C96 99 88 100 88 107 C88 113 96 117 100 121 C104 117 112 113 112 107 C112 100 104 99 100 104 Z"
        fill="#e9a99b"
      />
      <path d="M166 44 l2.6 6.6 6.6 2.6 -6.6 2.6 -2.6 6.6 -2.6 -6.6 -6.6 -2.6 6.6 -2.6z" fill="#c59a5b" opacity="0.85" />
      <circle cx="33" cy="93" r="3" fill="#7ebda4" opacity="0.75" />
      <circle cx="38" cy="52" r="2.2" fill="#c59a5b" opacity="0.65" />
    </g>
  </svg>
</template>

<style scoped>
.pet-mascot {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}
</style>
