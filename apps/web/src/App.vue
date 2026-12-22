<!--
  模块：Web 根组件（T02）
  职责：承载顶层 RouterView，为页面提供路由出口。
  边界：不包含业务布局/状态；页面在 views/ 下实现。
  关联：tasks T02。
-->
<script setup lang="ts">
import { RouterView } from 'vue-router'
</script>

<template>
  <RouterView />
</template>
