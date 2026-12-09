import { getToken, logout } from '@/utils/auth'
import router from '@/router'
import { ElMessage } from 'element-plus'

async function request(path, options = {}) {
  const res = await fetch(`/api/chat${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
      ...(options.headers || {})
    }
  })
  if (res.status === 401) {
    ElMessage.error('登录状态已失效，请重新登录')
    logout()
    router.push('/login')
    throw new Error('未登录')
  }
  const payload = await res.json()
  if (!res.ok || payload.code !== 200) {
    throw new Error(payload.message || `请求失败（HTTP ${res.status}）`)
  }
  return payload.data
}

export function listConversations(page = 1, pageSize = 50) {
  return request(`/conversations?page=${page}&page_size=${pageSize}`)
}

export function createConversation(title) {
  return request('/conversations', {
    method: 'POST',
    body: JSON.stringify(title ? { title } : {})
  })
}

export function getConversation(id) {
  return request(`/conversations/${id}`)
}

export function patchConversation(id, body) {
  return request(`/conversations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body)
  })
}

export function deleteConversation(id) {
  return request(`/conversations/${id}`, { method: 'DELETE' })
}