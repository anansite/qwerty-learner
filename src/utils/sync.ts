import { db } from '@/utils/db'
import { articleDB } from '@/utils/db/articles'
import { customDictDB } from '@/utils/db/custom-dict-db'
import { knownWordsDB } from '@/utils/db/known-words'
import { getWordContent } from '@/utils/db/record'
import { sentenceDB } from '@/utils/db/sentences'
import { wordBookDB } from '@/utils/db/word-book'
import { safeStorage } from '@/utils/safeStorage'
import { apiFetch } from './auth'

interface SyncItem {
  store: string
  item_id: string
  payload: Record<string, unknown>
  updated_at: number
}

interface TableDef {
  store: string
  table: any
  appendOnly?: boolean
  keyOf: (row: any) => string
}

const PULL_CURSOR_KEY = 'words_sync_pull_cursor'
const STATE_KEYS = [
  'currentDict',
  'currentChapter',
  'chapterProgress',
  'chapterPlaces',
  'isOpenDarkModeAtom',
  'interfaceLanguage',
  'fontsize',
  'pronunciation',
  'keySoundsConfig',
  'hintSoundsConfig',
  'loopWordConfig',
  'soundsConfig',
]

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  const obj = value as Record<string, unknown>
  return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + stable(obj[k])).join(',') + '}'
}

function hash(value: unknown): string {
  const text = stable(value)
  let h1 = 2166136261
  let h2 = 0x811c9dc5 ^ 0x9e3779b9
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619)
    h2 = Math.imul(h2 ^ text.charCodeAt(i), 16777619)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

function stripAutoId(row: any): Record<string, unknown> {
  const copy = { ...row }
  if (typeof copy.id === 'number') delete copy.id
  return copy
}

function stringIdOrHash(row: any): string {
  return typeof row.id === 'string' && row.id.length > 0 ? row.id : hash(stripAutoId(row))
}

const TABLE_DEFS: TableDef[] = [
  {
    store: 'RecordDB.wordRecords',
    table: db.wordRecords,
    appendOnly: true,
    keyOf: (row) => hash(getWordContent(row)),
  },
  {
    store: 'RecordDB.chapterRecords',
    table: db.chapterRecords,
    appendOnly: true,
    keyOf: (row) => hash([row.dict, row.chapter, row.timeStamp, row.time]),
  },
  { store: 'RecordDB.reviewRecords', table: db.reviewRecords, appendOnly: true, keyOf: stringIdOrHash },
  { store: 'SentenceDB.records', table: sentenceDB.records, keyOf: stringIdOrHash },
  { store: 'WordBookDB.words', table: wordBookDB.words, keyOf: (row) => hash(stripAutoId(row)) },
  { store: 'KnownWordsDB.words', table: knownWordsDB.words, keyOf: (row) => hash(stripAutoId(row)) },
  { store: 'ArticleDB.progress', table: articleDB.progress, keyOf: stringIdOrHash },
  { store: 'ArticleDB.records', table: articleDB.records, keyOf: stringIdOrHash },
  { store: 'CustomDictDB.dicts', table: customDictDB.dicts, keyOf: stringIdOrHash },
  { store: 'CustomDictDB.words', table: customDictDB.words, keyOf: stringIdOrHash },
  { store: 'CustomDictDB.changes', table: customDictDB.changes, appendOnly: true, keyOf: stringIdOrHash },
]

const DEXIES = [db, sentenceDB, wordBookDB, knownWordsDB, customDictDB, articleDB]

let started = false
let isSyncing = false
let suppressUntil = 0
let pushTimer: ReturnType<typeof setTimeout> | null = null

function getCursor(): number {
  return Number(safeStorage.getItem(PULL_CURSOR_KEY) || 0) || 0
}

function setCursor(value: number) {
  safeStorage.setItem(PULL_CURSOR_KEY, String(value))
}

async function collectItems(): Promise<SyncItem[]> {
  const now = Date.now()
  const items: SyncItem[] = []
  for (const def of TABLE_DEFS) {
    const rows: any[] = await def.table.toArray().catch(() => [])
    for (const row of rows) {
      items.push({
        store: def.store,
        item_id: def.keyOf(row),
        payload: stripAutoId(row),
        updated_at: now,
      })
    }
  }
  for (const key of STATE_KEYS) {
    const raw = safeStorage.getItem(key)
    if (raw === null) continue
    let value: unknown = raw
    try {
      value = JSON.parse(raw)
    } catch {
      // Plain string setting.
    }
    items.push({ store: 'localStorage', item_id: key, payload: { value }, updated_at: now })
  }
  return items
}

export async function pushAll(): Promise<void> {
  if (isSyncing || Date.now() < suppressUntil) return
  isSyncing = true
  try {
    const items = await collectItems()
    for (let i = 0; i < items.length; i += 400) {
      await apiFetch('/api/me/push', {
        method: 'POST',
        body: JSON.stringify({ items: items.slice(i, i + 400) }),
      })
    }
  } catch (error) {
    console.warn('[sync] push failed:', error)
  } finally {
    isSyncing = false
  }
}

function schedulePush() {
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    void pushAll()
  }, 5000)
}

export async function pullAll(): Promise<void> {
  if (isSyncing) return
  isSyncing = true
  suppressUntil = Date.now() + 2500
  try {
    let since = getCursor()
    for (let round = 0; round < 5; round++) {
      const data = await apiFetch<{ items: SyncItem[]; count: number }>(`/api/me/pull?since=${since}&limit=10000`)
      if (!data.items.length) break
      for (const def of TABLE_DEFS) {
        const incoming = data.items.filter((item) => item.store === def.store).map((item) => item.payload)
        if (!incoming.length) continue
        if (def.appendOnly) {
          const existing = new Set((await def.table.toArray().catch(() => [])).map(def.keyOf))
          const fresh = incoming.filter((row) => !existing.has(def.keyOf(row)))
          if (fresh.length) await def.table.bulkAdd(fresh).catch((error) => console.warn('[sync] add:', def.store, error))
        } else {
          for (const row of incoming) {
            await def.table.put(row).catch((error) => console.warn('[sync] put:', def.store, error))
          }
        }
      }
      for (const item of data.items) {
        if (item.store !== 'localStorage') continue
        const value = (item.payload as { value?: unknown }).value
        const raw = typeof value === 'string' ? value : JSON.stringify(value)
        if (raw === undefined) continue
        if (safeStorage.getItem(item.item_id) !== raw) {
          safeStorage.setItem(item.item_id, raw)
          window.dispatchEvent(new StorageEvent('storage', { key: item.item_id, newValue: raw }))
        }
      }
      since = Math.max(...data.items.map((item) => item.updated_at))
      setCursor(since)
      if (data.count < 10000) break
    }
  } catch (error) {
    console.warn('[sync] pull failed:', error)
  } finally {
    isSyncing = false
  }
}

export function startSync(): () => void {
  if (started) return () => undefined
  started = true

  const onChanges = () => {
    if (Date.now() < suppressUntil || isSyncing) return
    schedulePush()
  }
  for (const dexie of DEXIES) (dexie as any).on('changes', onChanges)

  const onStorage = (event: StorageEvent) => {
    if (event.key && STATE_KEYS.includes(event.key) && !isSyncing && Date.now() >= suppressUntil) schedulePush()
  }
  window.addEventListener('storage', onStorage)

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') void pushAll()
    else void pullAll()
  }
  document.addEventListener('visibilitychange', onVisibility)

  // 首次登录：先把本机已有进度上传，再把服务端数据合并回来
  void (async () => {
    await pushAll()
    await pullAll()
  })()
  const timer = window.setInterval(() => void pullAll(), 60000)

  return () => {
    for (const dexie of DEXIES) (dexie as any).off('changes', onChanges)
    window.removeEventListener('storage', onStorage)
    document.removeEventListener('visibilitychange', onVisibility)
    window.clearInterval(timer)
    started = false
  }
}
