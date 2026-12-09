// 多会话 v2：L1 sessionStorage，按用户与会话隔离
const PREFIX_V1 = 'ecom-chat:v1:'
const PREFIX_V2 = 'ecom-chat:v2:'
const MAX_ROUNDS = 20
const MAX_BYTES = 2_000_000
const TTL = 24 * 60 * 60 * 1000

const keyV1 = owner => Number.isSafeInteger(owner) && owner > 0 ? `${PREFIX_V1}${owner}` : null
const keyIndex = owner => (keyV1(owner) ? `${PREFIX_V2}${owner}:index` : null)
const keySession = (owner, conversationId) =>
  keyV1(owner) && typeof conversationId === 'string' ? `${PREFIX_V2}${owner}:${conversationId}` : null

export function clearChatCaches(storage) {
  try {
    storage ??= globalStorage()
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i)
      if (k?.startsWith(PREFIX_V1) || k?.startsWith(PREFIX_V2)) storage.removeItem(k)
    }
  } catch { /* 存储不可用时跳过 */ }
}

function globalStorage() {
  return globalThis.sessionStorage
}

function validRound(r) {
  return r && Number.isSafeInteger(r.id) && r.id > 0 &&
    typeof r.question === 'string' && typeof r.answer === 'string' &&
    Array.isArray(r.steps) && r.steps.every(s => s && typeof s.text === 'string') &&
    (!r.plan || Array.isArray(r.plan.pending_actions)) &&
    (!r.result || (Array.isArray(r.result.rows) && Array.isArray(r.result.columns)))
}

export function normalizeRounds(messages) {
  return messages.filter(validRound).map(r => {
    const rawDone = Boolean(r.done)
    const stopped = Boolean(r.stopped || !rawDone)
    const done = rawDone || stopped
    return {
    ...r,
    stopped,
    completed: Boolean(rawDone && r.completed && !stopped),
    done,
    confirming: false,
    feedbackSaving: false,
    feedbackTarget: null,
    restoring: Number.isSafeInteger(r.runId) && r.runId > 0,
    elapsed: Number.isFinite(r.elapsed) && r.elapsed >= 0 ? r.elapsed : 0,
    feedbackError: '',
    // L1 不直接恢复待确认对象，由页面根据 cacheHadConfirmation 向后端核对
    confirmation: null,
    cacheHadConfirmation: Boolean(r.confirmation || r.cacheHadConfirmation),
    followProcess: r.followProcess !== false,
    requestHistory: Array.isArray(r.requestHistory) ? r.requestHistory.filter(t =>
      t && ['user', 'assistant'].includes(t.role) && typeof t.content === 'string').slice(-6) : []
  }})
}

export function readSessionIndex(owner, storage, now = Date.now()) {
  const empty = { activeConversationId: '', conversationIds: [] }
  const key = keyIndex(owner)
  if (!key) return empty
  try {
    storage ??= globalStorage()
    const raw = storage.getItem(key)
    if (!raw) return empty
    const data = JSON.parse(raw)
    if (data.version !== 2 || data.owner !== owner || !Number.isFinite(data.expiresAt) || data.expiresAt <= now) {
      storage.removeItem(key)
      return empty
    }
    return {
      activeConversationId: typeof data.activeConversationId === 'string' ? data.activeConversationId : '',
      conversationIds: Array.isArray(data.conversationIds) ? data.conversationIds.filter(id => typeof id === 'string') : []
    }
  } catch {
    try { storage.removeItem(key) } catch { /* ignore */ }
    return empty
  }
}

export function writeSessionIndex(owner, activeConversationId, conversationIds, storage, now = Date.now()) {
  const key = keyIndex(owner)
  if (!key) return false
  try {
    storage ??= globalStorage()
    const ids = [...new Set(conversationIds.filter(id => typeof id === 'string'))]
    const raw = JSON.stringify({
      version: 2,
      owner,
      expiresAt: now + TTL,
      activeConversationId: activeConversationId || '',
      conversationIds: ids
    })
    storage.setItem(key, raw)
    return true
  } catch {
    return false
  }
}

export function readSessionSnapshot(owner, conversationId, storage, now = Date.now()) {
  const empty = { messages: [], draft: '' }
  const key = keySession(owner, conversationId)
  if (!key) return empty
  try {
    storage ??= globalStorage()
    const raw = storage.getItem(key)
    if (!raw) return empty
    if (raw.length * 2 > MAX_BYTES) throw new Error('too large')
    const data = JSON.parse(raw)
    if (data.version !== 2 || data.owner !== owner || data.conversationId !== conversationId ||
        !Number.isFinite(data.expiresAt) || data.expiresAt <= now ||
        !Array.isArray(data.messages) || typeof data.draft !== 'string') {
      throw new Error('invalid')
    }
    return {
      messages: normalizeRounds(data.messages.slice(-MAX_ROUNDS)),
      draft: data.draft.slice(0, 1000)
    }
  } catch {
    try { storage.removeItem(key) } catch { /* ignore */ }
    return empty
  }
}

export function buildSnapshotPayload(owner, conversationId, messages, draft, now = Date.now(), source) {
  const rounds = messages.slice(-MAX_ROUNDS)
  const payload = {
    version: 2,
    owner,
    conversationId,
    expiresAt: now + TTL,
    draft: (draft || '').slice(0, 1000),
    messages: rounds
  }
  if (source) payload.source = source
  return payload
}

export function writeSessionSnapshot(owner, conversationId, messages, draft, storage, now = Date.now()) {
  const key = keySession(owner, conversationId)
  if (!key) return false
  try {
    storage ??= globalStorage()
    const trimmedDraft = (draft || '').slice(0, 1000)
    let rounds = messages.slice(-MAX_ROUNDS)
    if (!rounds.length && !trimmedDraft) {
      storage.removeItem(key)
      return true
    }
    let raw
    do {
      raw = JSON.stringify(buildSnapshotPayload(owner, conversationId, rounds, trimmedDraft, now))
      if (raw.length * 2 <= MAX_BYTES) {
        storage.setItem(key, raw)
        return true
      }
      rounds.shift()
    } while (rounds.length)
    storage.removeItem(key)
    return false
  } catch {
    return false
  }
}

export function removeSessionSnapshot(owner, conversationId, storage) {
  const key = keySession(owner, conversationId)
  if (!key) return
  try {
    storage ??= globalStorage()
    storage.removeItem(key)
  } catch { /* ignore */ }
}

/** v1 迁移读取 */
export function readLegacyV1Cache(owner, storage, now = Date.now()) {
  const key = keyV1(owner)
  if (!key) return null
  try {
    storage ??= globalStorage()
    const raw = storage.getItem(key)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (data.version !== 1 || data.owner !== owner) return null
    if (!Number.isFinite(data.expiresAt) || data.expiresAt <= now) return null
    return {
      messages: normalizeRounds((data.messages || []).slice(-MAX_ROUNDS)),
      draft: typeof data.draft === 'string' ? data.draft.slice(0, 1000) : ''
    }
  } catch {
    return null
  }
}

export function removeLegacyV1(owner, storage) {
  const key = keyV1(owner)
  if (!key) return
  try {
    storage ??= globalStorage()
    storage.removeItem(key)
  } catch { /* ignore */ }
}

/** 兼容旧调用（仅用于过渡期外部引用） */
export function readChatCache(owner, storage, now) {
  const legacy = readLegacyV1Cache(owner, storage, now)
  if (legacy) return legacy
  const idx = readSessionIndex(owner, storage, now)
  if (idx.activeConversationId) {
    return readSessionSnapshot(owner, idx.activeConversationId, storage, now)
  }
  return { messages: [], draft: '' }
}

export function writeChatCache(owner, messages, draft, storage, now) {
  const idx = readSessionIndex(owner, storage, now)
  const cid = idx.activeConversationId
  if (!cid) return false
  return writeSessionSnapshot(owner, cid, messages, draft, storage, now)
}