import { AnalysisView } from './Analysis'
import { collectStats, type RemoteStatsRecords, type Stats } from './Analysis/stats/collect'
import { apiFetch } from '@/utils/auth'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

interface SyncItem {
  store: string
  item_id: string
  payload: Record<string, any>
  updated_at: number
}

/** Rebuilds the shape that collectStats reads from the synced server items. */
function toRemoteRecords(items: SyncItem[]): RemoteStatsRecords {
  const ofStore = (store: string) => items.filter((item) => item.store === store).map((item) => item.payload as any)
  // Synced word records have their numeric auto-increment id stripped; collectStats chunks by it.
  const wordRecords = ofStore('RecordDB.wordRecords').map((row, index) => ({ ...row, id: index + 1 }))
  return {
    wordRecords,
    chapterRecords: ofStore('RecordDB.chapterRecords'),
    texts: {
      sentences: ofStore('SentenceDB.records'),
      articleRecords: ofStore('ArticleDB.records'),
      articleProgress: ofStore('ArticleDB.progress'),
      articleTexts: [],
    },
  }
}

/** Administrator's view of any user's full statistics, using the same page as the personal analysis. */
export default function AdminUserStats() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { key } = useLocation()
  const [stats, setStats] = useState<Stats | null | undefined>(undefined)
  const [title, setTitle] = useState('用户统计')

  useEffect(() => {
    let active = true
    setStats(undefined)
    ;(async () => {
      const [users, data] = await Promise.all([
        apiFetch<{ users: { id: number; username: string; display_name: string }[] }>('/api/admin/users'),
        apiFetch<{ items: SyncItem[] }>(`/api/admin/users/${id}/items?limit=10000`),
      ])
      const target = users.users.find((user) => user.id === Number(id))
      const collected = await collectStats(undefined, toRemoteRecords(data.items))
      if (active) {
        setTitle(`${target?.display_name || target?.username || '用户'} 的统计`)
        setStats(collected)
      }
    })().catch((error) => {
      console.error('Failed to load user statistics:', error)
      if (active) setStats(null)
    })
    return () => {
      active = false
    }
  }, [id])

  const onClose = () => (key === 'default' ? navigate('/', { replace: true }) : navigate(-1))

  return (
    <AnalysisView
      stats={stats}
      title={title}
      onClose={onClose}
      shareable={false}
      showLocalMeta={false}
      scrollKey={`admin-stats-${id}`}
    />
  )
}
