import { apiFetch } from '@/utils/auth'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from './ui/button'
import { FIELD } from './ui/styles'

/** Opened from the desktop account capsule or from the phone menu. */
export const adminPanelOpenAtom = atom(false)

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

export default function AdminPanel() {
  const isOpen = useAtomValue(adminPanelOpenAtom)
  const setOpen = useSetAtom(adminPanelOpenAtom)
  const navigate = useNavigate()
  const [users, setUsers] = useState<AdminUser[]>([])
  const [overview, setOverview] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [busy, setBusy] = useState(false)

  const close = useCallback(() => setOpen(false), [setOpen])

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
    if (isOpen) void reload()
  }, [isOpen, reload])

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

  const openStats = (user: AdminUser) => {
    close()
    navigate(`/admin/users/${user.id}/stats`)
  }

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-3 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div className="max-h-[88vh] w-full max-w-3xl overflow-auto rounded-2xl border border-border bg-card p-5 text-foreground sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">用户管理</h2>
          <Button variant="ghost" onClick={close}>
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

        <p className="mt-4 text-xs text-muted-foreground">点「统计详情」可查看该用户与各人统计页一致的完整记录。</p>
        <div className="mt-2 space-y-2 sm:hidden">
          {users.map((user) => (
            <div key={user.id} className="rounded-xl border border-border bg-muted p-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {user.display_name || user.username}
                  {user.display_name && <span className="ml-1 text-xs font-normal text-muted-foreground">@{user.username}</span>}
                </span>
                <span className="text-xs text-muted-foreground">{user.role === 'admin' ? '管理员' : '用户'}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span>词数 {user.stats.word_count}</span>
                <span>时长 {user.stats.practice_minutes} 分</span>
                <span>错误 {user.stats.wrong_count}</span>
                <span>最后练习 {formatTime(user.stats.last_practice_at)}</span>
              </div>
              <div className="mt-2 flex gap-2">
                <Button className="h-8 px-3 text-xs" variant="outline" onClick={() => openStats(user)}>
                  统计详情
                </Button>
                {user.role !== 'admin' && (
                  <Button className="h-8 px-3 text-xs" variant="ghost" onClick={() => void toggleStatus(user)}>
                    {user.status === 'active' ? '禁用' : '启用'}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-2 hidden overflow-x-auto sm:block">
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
                    <div className="flex flex-wrap gap-1.5">
                      <Button variant="outline" onClick={() => openStats(user)}>
                        统计详情
                      </Button>
                      {user.role !== 'admin' && (
                        <Button variant="ghost" onClick={() => void toggleStatus(user)}>
                          {user.status === 'active' ? '禁用' : '启用'}
                        </Button>
                      )}
                    </div>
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
