import { apiFetch, authAtom, logout } from '@/utils/auth'
import { useAtom } from 'jotai'
import React, { useCallback, useEffect, useState } from 'react'
import { Button } from './ui/button'
import { FIELD } from './ui/styles'

interface UserStats {
  word_count: number
  practice_minutes: number
  wrong_count: number
  last_practice_at: number | null
  item_count: number
}

interface AdminUser {
  id: number
  username: string
  display_name: string
  role: 'user' | 'admin'
  status: 'active' | 'disabled'
  created_at: string
  last_login_at: string | null
  stats: UserStats
}

interface Overview {
  total_users: number
  active_users: number
  total_words: number
  total_practice_minutes: number
  total_wrong: number
}

const inputClass = `${FIELD} mt-1 w-full px-2.5 py-1.5`

function formatTime(ms: number | null): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleDateString('zh-CN')
}

function AdminPanel({ onClose }: { onClose: () => void }) {
  const [users, setUsers] = useState<AdminUser[]>([])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      const [u, o] = await Promise.all([
        apiFetch<{ users: AdminUser[] }>('/api/admin/users'),
        apiFetch<Overview>('/api/admin/overview'),
      ])
      setUsers(u.users)
      setOverview(o)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败')
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const createUser = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          password: newPassword,
          display_name: newDisplayName.trim(),
          role: 'user',
        }),
      })
      setNewUsername('')
      setNewPassword('')
      setNewDisplayName('')
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : '建号失败')
    } finally {
      setBusy(false)
    }
  }

  const toggleStatus = async (user: AdminUser) => {
    setError('')
    try {
      await apiFetch(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: user.status === 'active' ? 'disabled' : 'active' }),
      })
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-3 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="max-h-[88vh] w-full max-w-3xl overflow-auto rounded-2xl border border-border bg-card p-5 text-foreground sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">用户管理</h2>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </div>

        {overview && (
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['用户数', overview.total_users],
              ['总练习词数', overview.total_words],
              ['总练习分钟', overview.total_practice_minutes],
              ['总错误次数', overview.total_wrong],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl border border-border bg-muted px-3 py-2">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="mt-0.5 text-lg font-semibold text-foreground">{value}</div>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={createUser} className="mt-5 rounded-xl border border-border bg-muted p-3">
          <div className="text-sm font-medium text-secondary-foreground">创建新账号</div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
            <div>
              <label className="text-xs text-muted-foreground">用户名</label>
              <input required value={newUsername} onChange={(e) => setNewUsername(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">初始密码</label>
              <input required type="text" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">显示名</label>
              <input value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} className={inputClass} />
            </div>
            <div className="flex items-end">
              <Button type="submit" className="w-full" disabled={busy}>
                建号
              </Button>
            </div>
          </div>
        </form>

        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}

        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">用户</th>
                <th className="py-2 pr-3 font-medium">角色</th>
                <th className="py-2 pr-3 font-medium">练习词数</th>
                <th className="py-2 pr-3 font-medium">时长(分)</th>
                <th className="py-2 pr-3 font-medium">错误</th>
                <th className="py-2 pr-3 font-medium">最后练习</th>
                <th className="py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} className="border-b border-border/60">
                  <td className="py-2 pr-3">
                    <div className="font-medium text-foreground">{user.username}</div>
                    {user.display_name && <div className="text-xs text-muted-foreground">{user.display_name}</div>}
                  </td>
                  <td className="py-2 pr-3 text-muted-foreground">{user.role === 'admin' ? '管理员' : '用户'}</td>
                  <td className="py-2 pr-3">{user.stats.word_count}</td>
                  <td className="py-2 pr-3">{user.stats.practice_minutes}</td>
                  <td className="py-2 pr-3">{user.stats.wrong_count}</td>
                  <td className="py-2 pr-3 text-muted-foreground">{formatTime(user.stats.last_practice_at)}</td>
                  <td className="py-2">
                    {user.role !== 'admin' && (
                      <Button variant="outline" onClick={() => void toggleStatus(user)}>
                        {user.status === 'active' ? '禁用' : '启用'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

export default function AccountMenu() {
  const [auth, setAuth] = useAtom(authAtom)
  const [showAdmin, setShowAdmin] = useState(false)
  const user = auth.user
  if (!user) return null

  const handleLogout = async () => {
    try {
      await logout()
    } finally {
      window.location.reload()
    }
  }

  return (
    <>
      <div className="fixed right-3 bottom-3 z-40 flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs text-secondary-foreground">
        <span className="max-w-24 truncate font-medium">{user.display_name || user.username}</span>
        {user.role === 'admin' && (
          <button type="button" className="font-medium text-brand hover:underline" onClick={() => setShowAdmin(true)}>
            管理
          </button>
        )}
        <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => void handleLogout()}>
          退出
        </button>
      </div>
      {showAdmin && <AdminPanel onClose={() => setShowAdmin(false)} />}
    </>
  )
}
