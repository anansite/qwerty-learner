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
const ACTIVE_USER_KEY = 'words_active_user_id'
const ITEM_TIMES_KEY = 'words_sync_item_times'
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

let started = false
let isSyncing = false
let lastPushSignature = ''

function getCursor(): number {
  return Number(safeStorage.getItem(PULL_CURSOR_KEY) || 0) || 0
}

function readItemTimes(): Record<string, number> {
  try {
    const parsed = JSON.parse(safeStorage.getItem(ITEM_TIMES_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeItemTimes(times: Record<string, number>): void {
  safeStorage.setItem(ITEM_TIMES_KEY, JSON.stringify(times))
}

export function getActiveUserId(): number | null {
  const value = Number(safeStorage.getItem(ACTIVE_USER_KEY))
  return Number.isInteger(value) && value > 0 ? value : null
}

export function setActiveUserId(userId: number | null): void {
  if (userId === null) safeStorage.removeItem(ACTIVE_USER_KEY)
  else safeStorage.setItem(ACTIVE_USER_KEY, String(userId))
}

/** IndexedDB and localStorage are shared by the browser, so switch accounts with a clean local copy. */
export async function clearLocalSyncData(): Promise<void> {
  for (let i = 0; i < 50 && isSyncing; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  await Promise.all(TABLE_DEFS.map((def) => def.table.clear().catch(() => undefined)))
  for (const key of [...STATE_KEYS, PULL_CURSOR_KEY, ITEM_TIMES_KEY]) safeStorage.removeItem(key)
  lastPushSignature = ''
}

/** Called just before /api/auth/login, while the previous session cookie is still active. */
export async function flushBeforeLogin(): Promise<void> {
  if (getActiveUserId() === null) return
  await pushAll()
}

async function collectItems(): Promise<SyncItem[]> {
  const now = Date.now()
  const times = readItemTimes()
  let timesChanged = false
  // Keep each item's first push time stable: re-uploading everything with Date.now() lets the last device overwrite all.
  const stamp = (store: string, id: string): number => {
    const key = `${store}|${id}`
    if (!times[key]) {
      times[key] = now
      timesChanged = true
    }
    return times[key]
  }
  const items: SyncItem[] = []
  for (const def of TABLE_DEFS) {
    const rows: any[] = await def.table.toArray().catch(() => [])
    for (const row of rows) {
      const itemId = def.keyOf(row)
      items.push({
        store: def.store,
        item_id: itemId,
        payload: stripAutoId(row),
        updated_at: stamp(def.store, itemId),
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
    items.push({ store: 'localStorage', item_id: key, payload: { value }, updated_at: stamp('localStorage', key) })
  }
  if (timesChanged) writeItemTimes(times)
  return items
}

export async function pushAll(): Promise<void> {
  if (isSyncing) return
  isSyncing = true
  try {
    const items = await collectItems()
    const signature = hash(items.map((item) => [item.store, item.item_id, item.payload]))
    if (signature === lastPushSignature) return
    for (let i = 0; i < items.length; i += 400) {
      await apiFetch('/api/me/push', {
        method: 'POST',
        body: JSON.stringify({ items: items.slice(i, i + 400) }),
      })
    }
    lastPushSignature = signature
  } catch (error) {
    console.warn('[sync] push failed:', error)
  } finally {
    isSyncing = false
  }
}

export async function pullAll(): Promise<void> {
  if (isSyncing) return
  isSyncing = true
  try {
    let since = getCursor()
    let changed = false
    for (let round = 0; round < 5; round++) {
      const data = await apiFetch<{ items: SyncItem[]; count: number }>(`/api/me/pull?since=${since}&limit=10000`)
      if (!data.items.length) break
      changed = true
      for (const def of TABLE_DEFS) {
        const incoming = data.items.filter((item) => item.store === def.store).map((item) => item.payload)
        if (!incoming.length) continue
        if (def.appendOnly) {
          const existing = new Set((await def.table.toArray().catch(() => [])).map(def.keyOf))
          const fresh = incoming.filter((row) => !existing.has(def.keyOf(row)))
          if (fresh.length) await def.table.bulkAdd(fresh).catch((error: unknown) => console.warn('[sync] add:', def.store, error))
        } else {
          for (const row of incoming) {
            await def.table.put(row).catch((error: unknown) => console.warn('[sync] put:', def.store, error))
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
      const times = readItemTimes()
      let timesChanged = false
      for (const item of data.items) {
        const key = `${item.store}|${item.item_id}`
        if (!times[key] || times[key] < item.updated_at) {
          times[key] = item.updated_at
          timesChanged = true
        }
      }
      if (timesChanged) writeItemTimes(times)
      since = Math.max(...data.items.map((item) => item.updated_at))
      safeStorage.setItem(PULL_CURSOR_KEY, String(since))
      if (data.count < 10000) break
    }
    if (changed) {
      const items = await collectItems()
      lastPushSignature = hash(items.map((item) => [item.store, item.item_id, item.payload]))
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
  const pushTimer = window.setInterval(() => void pushAll(), 15000)
  const pullTimer = window.setInterval(() => void pullAll(), 60000)

  return () => {
    document.removeEventListener('visibilitychange', onVisibility)
    window.clearInterval(pushTimer)
    window.clearInterval(pullTimer)
    started = false
  }
}
