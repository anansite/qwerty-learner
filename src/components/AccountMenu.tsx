import { adminPanelOpenAtom } from './AdminPanel'
import { authAtom, logout } from '@/utils/auth'
import { clearLocalSyncData, pushAll, setActiveUserId } from '@/utils/sync'
import { useIsPhone } from '@/hooks/useIsPhone'
import { useAtomValue, useSetAtom } from 'jotai'
import { useNavigate } from 'react-router-dom'

/** Desktop-only account capsule; on phones the account controls live inside the menu sheet. */
export default function AccountMenu() {
  const isPhone = useIsPhone()
  const setShowAdmin = useSetAtom(adminPanelOpenAtom)
  const navigate = useNavigate()
  const user = useAtomValue(authAtom).user
  if (isPhone || !user) return null

  const handleLogout = async () => {
    try {
      await pushAll()
      await logout()
      await clearLocalSyncData()
      setActiveUserId(null)
    } finally {
      window.location.reload()
    }
  }

  return (
    <div className="fixed right-3 bottom-3 z-40 flex items-center gap-2 rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs text-secondary-foreground">
      <span className="max-w-24 truncate font-medium">{user.display_name || user.username}</span>
      <button type="button" className="font-medium text-brand hover:underline" onClick={() => navigate('/analysis')}>
        统计
      </button>
      {user.role === 'admin' && (
        <button type="button" className="font-medium text-brand hover:underline" onClick={() => setShowAdmin(true)}>
          管理
        </button>
      )}
      <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => void handleLogout()}>
        退出
      </button>
    </div>
  )
}
