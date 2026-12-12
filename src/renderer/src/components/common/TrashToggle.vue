<script setup lang="ts">
/**
 * 回收站开关：放在视图模式切换的右边。
 * 打开后列表只显示回收站里的条目，再点一次回到正常列表；图标右边的数字是回收站里的数量。
 */
const props = defineProps<{
  active: boolean
  count: number
  size?: 'small' | 'middle' | 'large'
}>()
const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <!-- 数量直接跟在图标右边，不用角标：角标会压住相邻按钮，数字大了也挤 -->
  <a-tooltip :title="props.active ? 'Back to list' : 'Trash'">
    <a-button
      :size="props.size"
      type="text"
      class="credential-text-control"
      :class="{ 'is-active': props.active }"
      :aria-pressed="props.active"
      :aria-label="props.active ? `Back to list, ${props.count} items in trash` : `Trash, ${props.count} items`"
      @click="emit('toggle')"
    >
      {{ props.active ? 'Back to list' : `Trash (${props.count})` }}
    </a-button>
  </a-tooltip>
</template>
