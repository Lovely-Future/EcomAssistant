import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  buildSnapshotPayload,
  clearChatCaches,
  readLegacyV1Cache,
  readSessionIndex,
  readSessionSnapshot,
  removeLegacyV1,
  removeSessionSnapshot,
  writeSessionIndex,
  writeSessionSnapshot,
  normalizeRounds
} from '@/utils/chat-cache'
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  patchConversation
} from '@/api/conversations'
import { getToken, getUserInfo } from '@/utils/auth'

function emptySessionState() {
  return {
    messages: [],
    draft: '',
    seq: 0,
    sending: false,
    activeRun: null,
    activeRoundId: 0,
    patrolSession: false
  }
}

// 模块级单例：避免路由/HMR 重建组件后 SSE 仍写旧闭包、快照与界面脱节
const sessionStore = reactive({})
const ready = ref(false)
const activeConversationId = ref('')
const conversationList = ref([])
const patchTimers = new Map()
const patchRetryState = new Map()
const patchSyncFailed = reactive({})
let boundCacheOwner = null
let boundCacheToken = null

const PATCH_RETRY_DELAYS_MS = [2000, 5000, 10000]
const PATROL_CONVERSATION_TITLE = '系统一键巡检'

function ownerKey(id) {
  if (id == null || id === '') return null
  const n = Number(id)
  return Number.isFinite(n) ? n : id
}

function resetSingletonSession() {
  for (const key of Object.keys(sessionStore)) delete sessionStore[key]
  activeConversationId.value = ''
  conversationList.value = []
  ready.value = false
  for (const t of patchTimers.values()) clearTimeout(t)
  patchTimers.clear()
  for (const st of patchRetryState.values()) {
    if (st?.timer) clearTimeout(st.timer)
  }
  patchRetryState.clear()
  for (const key of Object.keys(patchSyncFailed)) delete patchSyncFailed[key]
}

export function useMultiSession() {
  const cacheOwner = ownerKey(getUserInfo()?.id)
  const cacheToken = getToken()
  if (cacheOwner !== boundCacheOwner || cacheToken !== boundCacheToken) {
    resetSingletonSession()
    boundCacheOwner = cacheOwner
    boundCacheToken = cacheToken
  }

  const sameAccount = () => ownerKey(getUserInfo()?.id) === boundCacheOwner && getToken() === boundCacheToken

  function ensureL0(conversationId) {
    if (!sessionStore[conversationId]) {
      sessionStore[conversationId] = emptySessionState()
    }
    return sessionStore[conversationId]
  }

  function findRound(conversationId, roundId) {
    const list = sessionStore[conversationId]?.messages
    if (!Array.isArray(list)) return null
    return list.find(m => m.id === roundId) || null
  }

  const messages = computed({
    get() {
      const id = activeConversationId.value
      if (!id) return []
      return ensureL0(id).messages
    },
    set(val) {
      const id = activeConversationId.value
      if (id) ensureL0(id).messages = val
    }
  })

  const question = computed({
    get() {
      const id = activeConversationId.value
      return id && sessionStore[id] ? sessionStore[id].draft : ''
    },
    set(val) {
      const id = activeConversationId.value
      if (id && sessionStore[id]) sessionStore[id].draft = val
    }
  })

  const sending = computed(() => {
    const id = activeConversationId.value
    return id && sessionStore[id] ? sessionStore[id].sending : false
  })

  function isConversationSending(conversationId) {
    return Boolean(sessionStore[conversationId]?.sending)
  }

  function isListedConversation(conversationId) {
    return Boolean(conversationId && conversationList.value.some(c => c.id === conversationId))
  }

  function nextRoundId(conversationId) {
    const s = ensureL0(conversationId)
    s.seq += 1
    return s.seq
  }

  function bindSnapshotToL0(conversationId, snap) {
    const s = ensureL0(conversationId)
    const rounds = normalizeRounds(snap?.messages || [])
    s.messages = rounds
    s.draft = snap?.draft || ''
    s.seq = Math.max(0, ...rounds.map(r => r.id))
    s.patrolSession = snap?.source === 'patrol' ||
      conversationList.value.some(c => c.id === conversationId && c.title === PATROL_CONVERSATION_TITLE)
  }

  function resolvePatchTitle(conversationId, messages) {
    const s = sessionStore[conversationId]
    if (s?.patrolSession) return PATROL_CONVERSATION_TITLE
    if (conversationList.value.some(c => c.id === conversationId && c.title === PATROL_CONVERSATION_TITLE)) {
      return PATROL_CONVERSATION_TITLE
    }
    return deriveTitle(messages)
  }

  function syncToL1(conversationId) {
    if (!sameAccount() || !conversationId) return
    const s = sessionStore[conversationId]
    if (!s) return
    writeSessionSnapshot(cacheOwner, conversationId, s.messages, s.draft)
    const idx = readSessionIndex(cacheOwner)
    const ids = new Set([...idx.conversationIds, conversationId])
    writeSessionIndex(cacheOwner, activeConversationId.value, [...ids])
  }

  function cancelDebouncePatch(conversationId) {
    const t = patchTimers.get(conversationId)
    if (t) {
      clearTimeout(t)
      patchTimers.delete(conversationId)
    }
  }

  function clearPatchSyncFailed(conversationId) {
    if (patchSyncFailed[conversationId]) delete patchSyncFailed[conversationId]
  }

  function markPatchSyncFailed(conversationId) {
    patchSyncFailed[conversationId] = true
  }

  function cancelPatchRetry(conversationId) {
    const st = patchRetryState.get(conversationId)
    if (st?.timer) {
      clearTimeout(st.timer)
      patchRetryState.delete(conversationId)
    }
  }

  function schedulePatchRetry(conversationId) {
    if (!conversationId) return
    const prev = patchRetryState.get(conversationId)
    const attempt = prev?.attempt ?? 0
    if (attempt >= PATCH_RETRY_DELAYS_MS.length) return
    if (prev?.timer) clearTimeout(prev.timer)
    const delay = PATCH_RETRY_DELAYS_MS[attempt]
    const timer = setTimeout(() => {
      const cur = patchRetryState.get(conversationId)
      if (!cur || cur.timer !== timer) return
      flushPatchL2(conversationId, { fromRetry: true, attempt: attempt + 1 }).catch(() => {})
    }, delay)
    patchRetryState.set(conversationId, { attempt: attempt + 1, timer })
  }

  async function flushPatchL2(conversationId, { sync = false, retries = 0, fromRetry = false, attempt = 0 } = {}) {
    if (!sameAccount() || !conversationId) return
    cancelDebouncePatch(conversationId)
    if (!fromRetry) cancelPatchRetry(conversationId)
    const s = sessionStore[conversationId]
    if (!s) return
    syncToL1(conversationId)
    const snapSource = s.patrolSession ? 'patrol' : undefined
    const snapshot = buildSnapshotPayload(cacheOwner, conversationId, s.messages, s.draft, Date.now(), snapSource)
    const title = resolvePatchTitle(conversationId, s.messages)
    const hasPending = s.messages.some(m => m.confirmation)
    const tries = Math.max(0, retries)
    let lastErr = null
    for (let i = 0; i <= tries; i++) {
      try {
        await patchConversation(conversationId, {
          title,
          snapshot,
          has_pending_confirm: hasPending
        })
        clearPatchSyncFailed(conversationId)
        cancelPatchRetry(conversationId)
        await refreshList()
        return
      } catch (e) {
        lastErr = e
        if (i < tries) await new Promise(r => setTimeout(r, 400 * (i + 1)))
      }
    }
    markPatchSyncFailed(conversationId)
    schedulePatchRetry(conversationId)
    throw lastErr || new Error('会话同步失败')
  }

  function schedulePatchL2(conversationId) {
    if (!conversationId) return
    cancelDebouncePatch(conversationId)
    patchTimers.set(conversationId, setTimeout(() => {
      patchTimers.delete(conversationId)
      flushPatchL2(conversationId).catch(() => {
        if (patchSyncFailed[conversationId]) {
          ElMessage.warning('会话同步失败，将自动重试')
        }
      })
    }, 300))
  }

  function deriveTitle(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const q = messages[i]?.question?.trim()
      if (q) return q.slice(0, 40)
    }
    return '新对话'
  }

  async function refreshList() {
    const data = await listConversations()
    conversationList.value = data.list || []
  }

  async function loadFromServer(conversationId) {
    const detail = await getConversation(conversationId)
    bindSnapshotToL0(conversationId, detail.snapshot)
    syncToL1(conversationId)
  }

  async function initialize() {
    if (!cacheOwner) {
      ready.value = true
      return
    }
    // 组件因路由/HMR 再次挂载时，不拿 L1/L2 覆盖仍在进行的 SSE 会话
    if (ready.value && activeConversationId.value) {
      await refreshList()
      return
    }
    const legacy = readLegacyV1Cache(cacheOwner)
    if (legacy) {
      const created = await createConversation(legacy.messages[0]?.question?.slice(0, 40) || '导入对话')
      bindSnapshotToL0(created.id, { messages: legacy.messages, draft: legacy.draft })
      await patchConversation(created.id, {
        title: deriveTitle(legacy.messages),
        snapshot: buildSnapshotPayload(cacheOwner, created.id, legacy.messages, legacy.draft)
      })
      removeLegacyV1(cacheOwner)
      activeConversationId.value = created.id
      syncToL1(created.id)
    } else {
      await refreshList()
      if (!conversationList.value.length) {
        const created = await createConversation()
        conversationList.value = [{
          id: created.id,
          title: created.title,
          message_count: 0,
          has_pending_confirm: false
        }]
        bindSnapshotToL0(created.id, created.snapshot)
        activeConversationId.value = created.id
      } else {
        const idx = readSessionIndex(cacheOwner)
        const active = idx.activeConversationId && conversationList.value.some(c => c.id === idx.activeConversationId)
          ? idx.activeConversationId
          : conversationList.value[0].id
        activeConversationId.value = active
        const local = readSessionSnapshot(cacheOwner, active)
        if (local.messages.length || local.draft) {
          bindSnapshotToL0(active, local)
        } else {
          await loadFromServer(active)
        }
        for (const cid of idx.conversationIds) {
          if (cid === active || sessionStore[cid]) continue
          const snap = readSessionSnapshot(cacheOwner, cid)
          if (snap.messages.length || snap.draft) bindSnapshotToL0(cid, snap)
        }
      }
    }
    syncToL1(activeConversationId.value)
    ready.value = true
  }

  async function switchConversation(targetId, { afterBind } = {}) {
    if (!targetId || targetId === activeConversationId.value) return
    const leaving = activeConversationId.value
    try {
      if (leaving && leaving !== targetId && isListedConversation(leaving)) {
        cancelDebouncePatch(leaving)
        syncToL1(leaving)
        await flushPatchL2(leaving, { sync: true })
      } else if (leaving) {
        cancelDebouncePatch(leaving)
      }
      activeConversationId.value = targetId
      if (!sessionStore[targetId] || (!sessionStore[targetId].messages.length && !sessionStore[targetId].draft)) {
        const local = readSessionSnapshot(cacheOwner, targetId)
        if (local.messages.length || local.draft) {
          bindSnapshotToL0(targetId, local)
        } else {
          await loadFromServer(targetId)
        }
      }
      ensureL0(targetId)
      const idx = readSessionIndex(cacheOwner)
      const ids = new Set([
        ...conversationList.value.map(c => c.id),
        ...idx.conversationIds.filter(id => isListedConversation(id)),
        targetId
      ])
      writeSessionIndex(cacheOwner, targetId, [...ids])
      if (afterBind) await afterBind(targetId)
    } catch (e) {
      ElMessage.error(e.message || '切换会话失败')
    }
  }

  async function createNewConversation() {
    const leaving = activeConversationId.value
    if (leaving) {
      try {
        cancelDebouncePatch(leaving)
        syncToL1(leaving)
        await flushPatchL2(leaving, { sync: true })
      } catch (e) {
        ElMessage.error(e.message || '保存当前会话失败')
        return
      }
    }
    const created = await createConversation()
    ensureL0(created.id)
    sessionStore[created.id].messages = []
    sessionStore[created.id].draft = ''
    sessionStore[created.id].seq = 0
    activeConversationId.value = created.id
    syncToL1(created.id)
    await refreshList()
  }

  async function removeConversation(conversationId) {
    if (isConversationSending(conversationId)) {
      ElMessage.warning('该会话正在生成，无法删除')
      return
    }
    const wasActive = activeConversationId.value === conversationId
    await deleteConversation(conversationId)
    cancelDebouncePatch(conversationId)
    cancelPatchRetry(conversationId)
    if (patchSyncFailed[conversationId]) delete patchSyncFailed[conversationId]
    removeSessionSnapshot(cacheOwner, conversationId)
    delete sessionStore[conversationId]
    await refreshList()
    const idx = readSessionIndex(cacheOwner)
    const validIds = [
      ...new Set([
        ...conversationList.value.map(c => c.id),
        ...idx.conversationIds.filter(id => id !== conversationId && isListedConversation(id))
      ])
    ]
    if (wasActive) {
      activeConversationId.value = ''
      writeSessionIndex(cacheOwner, '', validIds)
      if (conversationList.value.length) {
        await switchConversation(conversationList.value[0].id)
      } else {
        await createNewConversation()
      }
    } else {
      writeSessionIndex(cacheOwner, activeConversationId.value, validIds)
    }
  }

  function persistPagehide() {
    if (!sameAccount() || !cacheOwner) return
    const id = activeConversationId.value
    const idx = readSessionIndex(cacheOwner)
    const ids = new Set([...idx.conversationIds, id, ...conversationList.value.map(c => c.id)].filter(Boolean))
    for (const cid of ids) {
      if (cid !== id) syncToL1(cid)
    }
    if (!id) return
    cancelDebouncePatch(id)
    syncToL1(id)
    flushPatchL2(id, { sync: true, retries: 1 }).catch(() => {})
  }

  function isConversationSyncFailed(conversationId) {
    return Boolean(patchSyncFailed[conversationId])
  }

  function onSessionDataChange() {
    const id = activeConversationId.value
    if (!id || !ready.value) return
    syncToL1(id)
    schedulePatchL2(id)
  }

  function onConversationDataChange(conversationId) {
    if (!conversationId || !ready.value) return
    syncToL1(conversationId)
    schedulePatchL2(conversationId)
  }

  return {
    ready,
    activeConversationId,
    conversationList,
    sessionStore,
    messages,
    question,
    sending,
    sameAccount,
    cacheOwner,
    ensureL0,
    findRound,
    initialize,
    switchConversation,
    createNewConversation,
    removeConversation,
    persistPagehide,
    onSessionDataChange,
    onConversationDataChange,
    flushPatchL2,
    cancelDebouncePatch,
    syncToL1,
    nextRoundId,
    isConversationSending,
    isConversationSyncFailed,
    patchSyncFailed,
    setSending(conversationId, val) {
      ensureL0(conversationId).sending = val
    },
    setActiveRun(conversationId, run) {
      ensureL0(conversationId).activeRun = run
    },
    getActiveRun(conversationId) {
      return sessionStore[conversationId]?.activeRun
    },
    setActiveRoundId(conversationId, id) {
      ensureL0(conversationId).activeRoundId = id
    },
    getActiveRoundId(conversationId) {
      return sessionStore[conversationId]?.activeRoundId || 0
    },
    clearChatCaches
  }
}