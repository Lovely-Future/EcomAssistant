<template>
  <aside class="chat-sidebar">
    <div class="chat-sidebar__head">
      <span class="chat-sidebar__title">会话</span>
      <el-button type="primary" size="small" @click="$emit('new')">新对话</el-button>
    </div>
    <ul class="chat-sidebar__list">
      <li
        v-for="item in items"
        :key="item.id"
        class="chat-sidebar__item"
        :class="{ 'chat-sidebar__item--active': item.id === activeId }"
      >
        <button type="button" class="chat-sidebar__btn" @click="$emit('select', item.id)">
          <span class="chat-sidebar__item-title">{{ item.title || '新对话' }}</span>
          <span v-if="item.has_pending_confirm" class="chat-sidebar__badge">待确认</span>
          <span v-if="sendingMap[item.id]" class="chat-sidebar__badge chat-sidebar__badge--run">生成中</span>
          <span v-else-if="syncFailedMap[item.id]" class="chat-sidebar__badge chat-sidebar__badge--sync">未同步</span>
        </button>
        <el-button
          v-if="item.id === activeId"
          text
          size="small"
          type="danger"
          class="chat-sidebar__del"
          @click.stop="$emit('remove', item.id)"
        >
          删除
        </el-button>
      </li>
    </ul>
  </aside>
</template>

<script setup>
defineProps({
  items: { type: Array, default: () => [] },
  activeId: { type: String, default: '' },
  sendingMap: { type: Object, default: () => ({}) },
  syncFailedMap: { type: Object, default: () => ({}) }
})
defineEmits(['select', 'new', 'remove'])
</script>

<style scoped>
.chat-sidebar {
  width: 220px;
  flex-shrink: 0;
  border-right: 1px solid var(--app-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: #f8fafc;
}
.chat-sidebar__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--app-border);
}
.chat-sidebar__title { font-size: 13px; font-weight: 600; color: var(--app-text); }
.chat-sidebar__list {
  list-style: none;
  margin: 0;
  padding: 8px;
  overflow-y: auto;
  flex: 1;
}
.chat-sidebar__item {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 4px;
}
.chat-sidebar__btn {
  flex: 1;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  border-radius: var(--app-radius-sm);
  padding: 8px 10px;
  cursor: pointer;
  min-width: 0;
}
.chat-sidebar__item--active .chat-sidebar__btn {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-7);
}
.chat-sidebar__item-title {
  display: block;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-sidebar__badge {
  display: inline-block;
  margin-top: 4px;
  font-size: 10px;
  color: var(--el-color-warning);
}
.chat-sidebar__badge--run { color: var(--el-color-primary); }
.chat-sidebar__badge--sync { color: var(--el-color-danger); }
.chat-sidebar__del { flex-shrink: 0; padding: 4px; }
@media (max-width: 800px) {
  .chat-sidebar { width: 100%; max-height: 140px; border-right: 0; border-bottom: 1px solid var(--app-border); }
  .chat-sidebar__list { display: flex; flex-wrap: nowrap; overflow-x: auto; }
  .chat-sidebar__item { min-width: 140px; }
}
</style>