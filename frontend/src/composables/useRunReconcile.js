import { getRun } from '@/api/observability'

export const RUN_INTERRUPT_HINT = '连接中断，可重新提问或到运行历史查看'

export function validRunId(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function applyRunDetail(round, data) {
  let changed = false
  const preview = typeof data.answer_preview === 'string' ? data.answer_preview : ''
  if (preview && !round.answer?.trim()) {
    round.answer = preview
    changed = true
  }
  if (data.feedback) {
    round.feedback = data.feedback
    changed = true
  }
  round.confirmation = data.pending_confirmation || null
  if (round.cacheHadConfirmation && !round.confirmation) {
    round.actionMessage = data.status === 'cancelled' ? '原计划已取消'
      : data.status === 'success' ? '原计划已处理' : '原计划检查点已不可用，请在运行历史核对'
    changed = true
  }
  if (data.status === 'interrupted') {
    round.runStatus = 'interrupted'
    round.completed = false
    round.stopped = true
    round.done = true
    if (round.error && /连接提前结束|网络异常|请求失败/.test(round.error)) {
      round.error = ''
    }
    changed = true
  } else if (data.status === 'error') {
    round.runStatus = 'error'
    if (data.error_message && !round.error) {
      round.error = data.error_message
      changed = true
    }
    round.completed = false
    round.done = true
  } else if (data.status === 'success') {
    round.runStatus = 'success'
    round.stopped = false
    round.done = true
    if (!round.completed) {
      round.completed = true
      changed = true
    }
  } else if (data.status === 'awaiting_confirm') {
    round.runStatus = 'awaiting_confirm'
    round.done = true
    round.completed = false
    changed = true
  }
  if (Number.isFinite(data.elapsed_ms) && data.elapsed_ms >= 0 && round.elapsed === 0) {
    round.elapsed = data.elapsed_ms / 1000
    changed = true
  }
  return changed
}

/**
 * 将会话内带 runId 或待核对确认的轮次与 agent_runs 对齐
 */
export async function reconcileConversationRounds(conversationId, ctx) {
  const {
    sessionStore,
    sameAccount,
    isDisposed,
    onChanged
  } = ctx
  const s = sessionStore[conversationId]
  if (!s || !Array.isArray(s.messages)) return false
  let anyChanged = false
  for (const round of [...s.messages]) {
    const runId = validRunId(round.runId)
    const needRun = runId || round.restoring || round.cacheHadConfirmation
    if (!needRun) continue
    if (!runId) {
      if (round.cacheHadConfirmation) {
        round.confirmation = null
        round.actionMessage = '暂时无法核对原计划，请在运行历史查看'
      }
      delete round.cacheHadConfirmation
      round.restoring = false
      anyChanged = true
      continue
    }
    try {
      const data = await getRun(runId)
      if (isDisposed?.() || !sameAccount?.()) return anyChanged
      if (!s.messages.includes(round)) continue
      if (applyRunDetail(round, data)) anyChanged = true
    } catch {
      if (isDisposed?.() || !sameAccount?.()) return anyChanged
      if (!s.messages.includes(round)) continue
      round.confirmation = null
      if (round.cacheHadConfirmation) {
        round.actionMessage = '暂时无法核对原计划，请在运行历史查看'
      }
      anyChanged = true
    }
    delete round.cacheHadConfirmation
    round.restoring = false
  }
  if (anyChanged) onChanged?.(conversationId)
  return anyChanged
}

export function shouldOfferRetry(round) {
  if (!round || round.answerFailedWithPlan) return false
  if (round.error) return true
  return Boolean(round.stopped && !round.completed)
}