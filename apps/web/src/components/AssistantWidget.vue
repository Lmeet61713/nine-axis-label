<!--
  模块：全局 AI 问答浮窗（2027-01-02）
  职责：在 /app 内部壳显示右下角 AI 浮点；点击打开/关闭浮窗，输入问题后调用 POST /api/assistant/ask，展示单轮回答、加载与错误；关闭清空本次问题/回答。
  边界：不接入知识库/RAG，不展示引用，不保存历史、不写标注/系统数据；不向用户展示模型密钥或上游原始错误；公开首页与登录页不挂载。
  关联：components/AppShell.vue、routes/assistant.ts、api/http.ts；ADR-0024。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { http } from '../api/http'

const open = ref(false)
const question = ref('')
const answer = ref('')
const loading = ref(false)
const error = ref('')
const inputEl = ref<HTMLTextAreaElement | null>(null)

const canSend = computed(() => !loading.value && question.value.trim().length > 0)

function errorMessage(cause: unknown, fallback: string): string {
  if (axios.isAxiosError(cause)) {
    const payload = cause.response?.data as { message?: unknown } | undefined
    if (typeof payload?.message === 'string' && payload.message.length > 0) return payload.message
    if (cause.code === 'ECONNABORTED') return '等待模型响应超时，请稍后重试。'
    if (!cause.response) return '无法连接后端，请确认 API 服务已启动。'
  }
  return fallback
}

async function toggleOpen(): Promise<void> {
  open.value = !open.value
  if (open.value) {
    await nextTick()
    inputEl.value?.focus()
  }
}

function closePanel(): void {
  open.value = false
}

async function ask(): Promise<void> {
  const text = question.value.trim()
  if (!text || loading.value) return
  loading.value = true
  error.value = ''
  answer.value = ''
  try {
    // 生成可能超过全局 5 秒默认超时；后端有 20 秒上限，这里给 25 秒。
    const response = await http.post<{ answer: string }>(
      '/assistant/ask',
      { question: text },
      { timeout: 25_000 },
    )
    answer.value = response.data.answer
  } catch (cause) {
    error.value = errorMessage(cause, 'AI 问答暂时不可用，请稍后重试。')
  } finally {
    loading.value = false
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && open.value) closePanel()
}

watch(open, (isOpen) => {
  if (!isOpen) {
    question.value = ''
    answer.value = ''
    error.value = ''
  }
})

onMounted(() => window.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))
</script>

<template>
  <div class="assistant-root">
    <section
      v-if="open"
      id="assistant-panel"
      class="assistant-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="assistant-title"
    >
      <header class="assistant-head">
        <div>
          <p class="assistant-eyebrow">AI ASSISTANT</p>
          <h2 id="assistant-title">AI 问答</h2>
        </div>
        <button type="button" class="assistant-close" aria-label="关闭 AI 问答" @click="closePanel">×</button>
      </header>

      <p class="assistant-disclaimer">
        当前为通用 AI 问答，尚未接入公司知识库或标注规范；回答仅供参考，正式标注以规范和人工判断为准。
      </p>

      <form class="assistant-form" @submit.prevent="ask">
        <label class="assistant-label" for="assistant-question">想了解什么？</label>
        <textarea
          id="assistant-question"
          ref="inputEl"
          v-model="question"
          class="assistant-input"
          rows="3"
          maxlength="1000"
          placeholder="输入问题，例如：五位标注员结果不一致时应该怎么处理？"
          :disabled="loading"
        />
        <div class="assistant-actions">
          <span class="assistant-count">{{ question.length }}/1000</span>
          <button type="submit" class="assistant-send" :disabled="!canSend">
            {{ loading ? '生成中…' : '提问' }}
          </button>
        </div>
      </form>

      <div v-if="loading" class="assistant-loading" role="status">正在生成回答…</div>
      <p v-else-if="error" class="assistant-error" role="alert">{{ error }}</p>
      <div v-else-if="answer" class="assistant-answer-wrap" aria-live="polite">
        <p class="assistant-answer-label">回答</p>
        <p class="assistant-answer">{{ answer }}</p>
      </div>
      <p v-else class="assistant-hint">一次问答会替换上一次回答；关闭浮窗即清空，不保存历史。</p>
    </section>

    <button
      type="button"
      class="assistant-fab"
      :class="{ 'is-open': open }"
      :aria-expanded="open"
      aria-controls="assistant-panel"
      aria-label="AI 问答"
      title="AI 问答"
      @click="toggleOpen"
    >
      <span class="assistant-fab-mark" aria-hidden="true">AI</span>
    </button>
  </div>
</template>

<style scoped>
.assistant-root {
  position: fixed;
  right: 22px;
  bottom: 22px;
  z-index: 80;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  font-family: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
}

.assistant-fab {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.4);
  border-radius: 50%;
  background: linear-gradient(145deg, #1f4e3d, #3d7860);
  color: #f8e9c5;
  box-shadow: 0 10px 24px rgba(25, 63, 47, 0.34), 0 0 0 5px rgba(126, 189, 164, 0.12);
  cursor: pointer;
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}

.assistant-fab:hover {
  transform: translateY(-2px);
  box-shadow: 0 14px 30px rgba(25, 63, 47, 0.4), 0 0 0 5px rgba(126, 189, 164, 0.16);
}

.assistant-fab.is-open {
  background: linear-gradient(145deg, #2c5b48, #567f6c);
}

.assistant-fab:focus-visible,
.assistant-close:focus-visible,
.assistant-send:focus-visible,
.assistant-input:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 3px;
}

.assistant-fab-mark {
  font-family: 'Songti SC', 'STSong', 'Noto Serif SC', serif;
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.assistant-panel {
  width: min(380px, calc(100vw - 32px));
  max-height: min(74svh, 580px);
  margin-bottom: 14px;
  padding: 18px 18px 16px;
  overflow: auto;
  border: 1px solid rgba(70, 104, 91, 0.18);
  border-radius: 20px;
  background: #fffef9;
  box-shadow: 0 24px 60px rgba(29, 58, 44, 0.24);
  color: #20322b;
}

.assistant-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.assistant-eyebrow {
  margin: 0 0 4px;
  color: #8a9a90;
  font-family: 'JetBrains Mono', Consolas, monospace;
  font-size: 9px;
  letter-spacing: 0.14em;
}

.assistant-head h2 {
  margin: 0;
  font-family: 'Songti SC', 'STSong', 'Noto Serif SC', serif;
  font-size: 22px;
  line-height: 1.3;
}

.assistant-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0 0 2px;
  border: 1px solid rgba(70, 104, 91, 0.16);
  border-radius: 50%;
  background: #f7faf4;
  color: #566d61;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.assistant-disclaimer {
  margin: 11px 0 0;
  padding: 9px 11px;
  border: 1px dashed rgba(197, 154, 91, 0.4);
  border-radius: 10px;
  background: rgba(252, 242, 220, 0.55);
  color: #7a6649;
  font-size: 11.5px;
  line-height: 1.7;
}

.assistant-form {
  margin-top: 13px;
}

.assistant-label {
  display: block;
  margin-bottom: 6px;
  color: #4f6658;
  font-size: 12px;
  font-weight: 600;
}

.assistant-input {
  display: block;
  width: 100%;
  min-height: 80px;
  padding: 10px 11px;
  resize: vertical;
  border: 1px solid rgba(70, 104, 91, 0.22);
  border-radius: 11px;
  background: #fcfdf9;
  color: #20322b;
  font: inherit;
  font-size: 13px;
  line-height: 1.65;
}

.assistant-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
}

.assistant-count {
  color: #8c9b91;
  font-size: 10.5px;
}

.assistant-send {
  padding: 8px 18px;
  border: 1px solid rgba(45, 94, 74, 0.36);
  border-radius: 999px;
  background: #2e604b;
  color: #fffdf6;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.assistant-send:disabled {
  cursor: wait;
  opacity: 0.52;
}

.assistant-loading,
.assistant-hint {
  margin: 12px 0 0;
  color: #6e8277;
  font-size: 12px;
  line-height: 1.7;
}

.assistant-answer-wrap {
  margin-top: 13px;
  padding-top: 11px;
  border-top: 1px dashed rgba(70, 104, 91, 0.2);
}

.assistant-answer-label {
  margin: 0 0 5px;
  color: #8b9a91;
  font-size: 10.5px;
}

.assistant-answer {
  margin: 0;
  color: #263c31;
  font-size: 13px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.assistant-error {
  margin: 12px 0 0;
  padding: 9px 11px;
  border: 1px solid rgba(190, 92, 74, 0.26);
  border-radius: 10px;
  background: #fff7f4;
  color: #a04b3c;
  font-size: 12px;
  line-height: 1.7;
}

@media (max-width: 620px) {
  .assistant-root {
    right: 16px;
    bottom: 16px;
  }

  .assistant-panel {
    width: calc(100vw - 32px);
    max-height: 68svh;
    margin-bottom: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .assistant-fab {
    transition: none;
  }
}
</style>
