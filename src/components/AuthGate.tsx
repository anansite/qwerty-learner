import Loading from './Loading'
import logo from '@/assets/logo.svg'
import { authAtom, ApiError, getMe, login, type AuthUser } from '@/utils/auth'
import { clearLocalSyncData, flushBeforeLogin, getActiveUserId, setActiveUserId, startSync } from '@/utils/sync'
import { useAtom } from 'jotai'
import React, { useEffect, useState } from 'react'
import { Button } from './ui/button'
import { FIELD } from './ui/styles'

function LoginPage({ onSuccess }: { onSuccess: (user: AuthUser) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      await flushBeforeLogin()
      const user = await login(username.trim(), password)
      if (getActiveUserId() !== user.id) await clearLocalSyncData()
      setActiveUserId(user.id)
      onSuccess(user)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '无法连接服务器，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 sm:p-8">
        <div className="flex flex-col items-center text-center">
          <img src={logo} className="h-10 w-10" alt="" />
          <h1 className="mt-3 text-lg font-semibold text-foreground">Qwerty Learner</h1>
          <p className="mt-1 text-sm text-muted-foreground">登录后开始练习，进度自动同步</p>
        </div>
        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="auth-username" className="block text-sm font-medium text-secondary-foreground">
              用户名
            </label>
            <input
              id="auth-username"
              name="username"
              autoComplete="username"
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={`${FIELD} mt-1.5 w-full px-3 py-2`}
            />
          </div>
          <div>
            <label htmlFor="auth-password" className="block text-sm font-medium text-secondary-foreground">
              密码
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`${FIELD} mt-1.5 w-full px-3 py-2`}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button type="submit" size="lg" className="w-full" disabled={submitting}>
            {submitting ? '正在登录…' : '登录'}
          </Button>
        </form>
        <p className="mt-5 text-center text-xs text-muted-foreground">账号由管理员创建</p>
      </div>
    </div>
  )
}

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useAtom(authAtom)

  useEffect(() => {
    let active = true
    getMe()
      .then((user) => {
        setActiveUserId(user.id)
        if (active) setAuth({ status: 'authed', user })
      })
      .catch(() => {
        if (active) setAuth({ status: 'guest', user: null })
      })
    return () => {
      active = false
    }
  }, [setAuth])

  useEffect(() => {
    if (auth.status !== 'authed' || !auth.user) return
    return startSync()
  }, [auth.status, auth.user?.id])

  if (auth.status === 'loading') return <Loading />

  if (auth.status === 'guest' || !auth.user) {
    return <LoginPage onSuccess={(user) => setAuth({ status: 'authed', user })} />
  }

  return <>{children}</>
}
