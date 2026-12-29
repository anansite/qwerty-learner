import { atom } from 'jotai'

export interface AuthUser {
  id: number
  username: string
  display_name: string
  role: 'user' | 'admin'
  status: 'active' | 'disabled'
  created_at: string
  last_login_at: string | null
}

export interface AuthState {
  status: 'loading' | 'authed' | 'guest'
  user: AuthUser | null
}

export const authAtom = atom<AuthState>({ status: 'loading', user: null })

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) }
  if (init.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' })
  let data: any = {}
  try {
    data = await res.json()
  } catch {
    // Empty response.
  }
  if (!res.ok) {
    const msg = typeof data?.detail === 'string' ? data.detail : `请求失败 (${res.status})`
    throw new ApiError(res.status, msg)
  }
  return data as T
}

export const getMe = () => apiFetch<AuthUser>('/api/me')

export const login = (username: string, password: string) =>
  apiFetch<AuthUser>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })

export const logout = () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
