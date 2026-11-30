import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabaseConfig'

/**
 * Keeps uploaded PDFs online in Supabase Storage for 24 hours (see supabase/print_files.sql).
 * Each file lives in <folder>/<file id>/ as original.pdf, result.pdf (once designed) and
 * settings.json. The folder name comes from the passcode, so only the teacher can reach it.
 */

export const KEEP_MS = 24 * 60 * 60 * 1000
const BUCKET = 'print-files'

const url = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) || SUPABASE_URL).replace(/\/+$/, '')
const key = ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || SUPABASE_ANON_KEY).trim()

/** Settings of one file that are kept with it online. */
export type CloudSettings = {
  id: string
  name: string
  fileName: string
  uploadedAt: number
  sourcePages: number | null
  sides: 'double' | 'single'
  copies: number
  jobId?: string
  coverText?: { kicker: string; title: string; subtitle: string; topics: string }
  artSet?: number
  /** The designed result, when there is one. */
  result?: { pages: number; size: number; label: string; stale?: boolean }
}

export type CloudFile = CloudSettings & { file: File; resultBlob?: Blob }

function headers(extra: Record<string, string> = {}) {
  return {
    apikey: key,
    ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
    ...extra,
  }
}

async function check(res: Response, what: string) {
  if (res.ok) return res
  const detail = (await res.json().catch(() => null)) as { message?: string; error?: string } | null
  const message = detail?.message || detail?.error || `${res.status}`
  if (/maximum allowed size|too large|413/i.test(message)) throw new Error(`${what}: the file is bigger than 50 MB.`)
  if (/row-level security|unauthorized|403/i.test(message))
    throw new Error(`${what}: Supabase refused. Run supabase/print_files.sql with the same passcode.`)
  throw new Error(`${what}: ${message}`)
}

async function request(input: string, init: RequestInit, what: string) {
  let res: Response
  try {
    res = await fetch(input, init)
  } catch {
    throw new Error(`${what}: no connection to Supabase.`)
  }
  return check(res, what)
}

/** The folder for this passcode; the database works out the same name. */
export async function folderFor(passcode: string) {
  const bytes = new TextEncoder().encode(`tayeh-files:${passcode}`)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

function objectUrl(path: string) {
  return `${url}/storage/v1/object/${BUCKET}/${path}`
}

async function upload(path: string, body: Blob, contentType: string, what: string) {
  await request(
    objectUrl(path),
    { method: 'POST', headers: headers({ 'Content-Type': contentType, 'x-upsert': 'true' }), body },
    what,
  )
}

async function download(path: string, what: string) {
  const res = await request(objectUrl(path), { headers: headers() }, what)
  return res.blob()
}

async function list(prefix: string): Promise<{ name: string; id: string | null }[]> {
  const res = await request(
    `${url}/storage/v1/object/list/${BUCKET}`,
    {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
    },
    'Listing files',
  )
  return (await res.json()) as { name: string; id: string | null }[]
}

export async function uploadOriginal(folder: string, settings: CloudSettings, file: File) {
  await upload(`${folder}/${settings.id}/original.pdf`, file, 'application/pdf', `Uploading ${settings.name}`)
  await saveSettings(folder, settings)
}

export async function saveSettings(folder: string, settings: CloudSettings) {
  const blob = new Blob([JSON.stringify(settings)], { type: 'application/json' })
  await upload(`${folder}/${settings.id}/settings.json`, blob, 'application/json', `Saving ${settings.name}`)
}

export async function uploadResult(folder: string, id: string, name: string, blob: Blob) {
  await upload(`${folder}/${id}/result.pdf`, blob, 'application/pdf', `Uploading designed ${name}`)
}

export async function removeResult(folder: string, id: string) {
  await removePaths([`${folder}/${id}/result.pdf`])
}

export async function removeFiles(folder: string, ids: string[]) {
  await removePaths(ids.flatMap((id) => ['original.pdf', 'result.pdf', 'settings.json'].map((f) => `${folder}/${id}/${f}`)))
}

async function removePaths(prefixes: string[]) {
  if (!prefixes.length) return
  await request(
    `${url}/storage/v1/object/${BUCKET}`,
    { method: 'DELETE', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes }) },
    'Deleting files',
  )
}

/** Loads the files of the last 24 hours (oldest first) and deletes older ones. */
export async function loadCloudFiles(folder: string, now = Date.now()): Promise<CloudFile[]> {
  const entries = await list(`${folder}/`)
  const ids = entries.filter((e) => e.id === null && e.name).map((e) => e.name)
  const settings: CloudSettings[] = []
  const broken: string[] = []
  for (const id of ids) {
    try {
      const blob = await download(`${folder}/${id}/settings.json`, 'Reading settings')
      settings.push(JSON.parse(await blob.text()) as CloudSettings)
    } catch {
      broken.push(id)
    }
  }
  const expired = settings.filter((s) => now - s.uploadedAt >= KEEP_MS).map((s) => s.id)
  await removeFiles(folder, [...expired, ...broken]).catch(() => undefined)

  const out: CloudFile[] = []
  for (const s of settings.filter((x) => now - x.uploadedAt < KEEP_MS).sort((a, b) => a.uploadedAt - b.uploadedAt)) {
    try {
      const original = await download(`${folder}/${s.id}/original.pdf`, `Downloading ${s.name}`)
      const file = new File([original], s.fileName || `${s.name}.pdf`, { type: 'application/pdf' })
      let resultBlob: Blob | undefined
      if (s.result) resultBlob = await download(`${folder}/${s.id}/result.pdf`, 'Downloading result').catch(() => undefined)
      out.push({ ...s, result: resultBlob ? s.result : undefined, file, resultBlob })
    } catch {
      // Original missing: skip this file.
    }
  }
  return out
}
