<script setup lang="ts">
/**
 * 批量查询：搜索框一次只能查一个关键字，这里一行一个、一次查多个。
 * 每个关键字按搜索字段模糊匹配，命中任意一个就显示（关键字之间是「或」）。
 * 账号列表与 API Key 列表共用；查询结果和上方的搜索、状态、分组等筛选同时生效。
 */
import { computed, ref } from 'vue'
import { message } from 'ant-design-vue'
import { SnippetsOutlined } from '@ant-design/icons-vue'
import { BATCH_QUERY_LIMIT, parseBatchQuery } from '@/utils/batchQuery'

const props = defineProps<{
  /** 参与匹配的字段，写进说明里，如「邮箱、昵称、备注」 */
  fields: string
  /** 再次打开时带上当前正在查的值，方便在原基础上增删 */
  initial: string[]
  placeholder?: string
}>()

const emit = defineEmits<{ submit: [values: string[]]; close: [] }>()

const text = ref(props.initial.join('\n'))
const parsed = computed(() => parseBatchQuery(text.value))

async function paste(): Promise<void> {
  const res = await window.api.readClipboard()
  if (!res.success) return void message.error(res.error || 'Could not read clipboard')
  const content = (res.data ?? '').trim()
  if (!content) return void message.info('Clipboard is empty')
  // 已有内容时追加到末尾，不覆盖用户已经填好的
  text.value = text.value.trim() ? `${text.value.trimEnd()}\n${content}` : content
}

/** 没有关键字时也能提交：等于清空批量查询 */
function submit(): void {
  if (parsed.value.overflow) {
    message.warning(`Limit: ${BATCH_QUERY_LIMIT}; ${parsed.value.overflow} extra terms were ignored`)
  }
  emit('submit', parsed.value.values)
}
</script>

<template>
  <a-modal :open="true" title="Bulk search" centered width="560px" @cancel="emit('close')">
    <p class="muted tip">
      Enter one term per line. Matches in {{ props.fields }} are case-insensitive and work with the current filters. Up to {{ BATCH_QUERY_LIMIT }} terms.
    </p>
    <a-textarea
      v-model:value="text"
      class="query-input"
      :rows="10"
      :placeholder="props.placeholder ?? 'a@gmail.com\nkeyword in note'"
    />
    <p class="muted count">
      <b>{{ parsed.values.length }}</b> unique terms
      <span v-if="parsed.overflow" class="overflow">; {{ parsed.overflow }} over the limit</span>
    </p>

    <template #footer>
      <div class="query-footer">
        <a-button @click="paste">
          <template #icon><SnippetsOutlined /></template>
          Paste
        </a-button>
        <span class="spacer" />
        <a-button @click="emit('close')">Cancel</a-button>
        <a-button type="primary" @click="submit">
          Search{{ parsed.values.length ? ` ${parsed.values.length} terms` : '' }}
        </a-button>
      </div>
    </template>
  </a-modal>
</template>

<style scoped>
.tip {
  margin: 0 0 12px;
  line-height: 1.7;
}

.query-input :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.count {
  margin: 10px 0 0;
}

.overflow {
  color: var(--ant-color-warning, #faad14);
}

.query-footer {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spacer {
  flex: 1;
}
</style>
