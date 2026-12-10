import { useEffect, useId, useRef, useState, type DragEvent } from 'react'
import { AppTabs, type AppTab } from './AppTabs'
import { loadImage } from './compose'
import {
  DEFAULT_COVER,
  NO_ART,
  drawCover,
  loadCoverFonts,
  renderCoverJpeg,
  type CoverArt,
  type CoverSettings,
} from './coverDesign'
import {
  KEEP_MS,
  folderFor,
  loadCloudFiles,
  removeFiles,
  saveSettings,
  uploadOriginal,
  uploadResult,
  type CloudSettings,
} from './cloudFiles'
import { formatEgp } from './money'
import type { PageTheme } from './pdfDesign'
import {
  ledgerCsv,
  ledgerTotals,
  loadLedger,
  printCost,
  saveLedger,
  type PrintJob,
  type PrintLedger,
  type PrintSides,
} from './printLedger'
import {
  WrongPasscodeError,
  loadRemote,
  markMovedOnline,
  wasMovedOnline,
  rememberPasscode,
  saveRemote,
  savedPasscode,
  syncConfigured,
} from './printSync'

type SyncState =
  | { status: 'off' }
  | { status: 'locked'; error?: string }
  | { status: 'connecting' }
  | { status: 'saving' }
  | { status: 'saved'; at: Date }
  | { status: 'error'; error: string }
import darkBackgroundUrl from './assets/page-design/background-dark.jpg'
import lightBackgroundUrl from './assets/page-design/background-light.jpg'
import darkLogoUrl from './assets/page-design/logo-dark.png'
import lightLogoUrl from './assets/page-design/logo-light.png'
import watermarkUrl from './assets/page-design/watermark.png'

type PdfItem = {
  id: string
  name: string
  file: File
  /** When the file was first uploaded; it is kept online for 24 hours from then. */
  uploadedAt: number
  /** Pages of the uploaded PDF; `pages` becomes the designed page count once designed. */
  sourcePages: number | null
  pages: number | null
  status: 'ready' | 'working' | 'done' | 'error'
  progress?: { done: number; total: number }
  resultUrl?: string
  resultSize?: number
  error?: string
  /** Cover text read from the file; the teacher can edit it. */
  coverText?: CoverText
  autoText?: CoverText
  /** Clean line drawings cut out of the file's pages, best first. */
  figures?: HTMLImageElement[]
  /** Cartoons, comics and real-life photos from the file, best first. */
  hooks?: HTMLImageElement[]
  /** Which set of pictures the cover uses; "Pick other pictures" moves to the next set. */
  artSet?: number
  /** Print settings and the balance entry made when the file was marked as printed. */
  sides: PrintSides
  copies: number
  jobId?: string
  reading?: boolean
  /** Background label of the designed result, for its file name. */
  resultLabel?: string
  /** Online copy: being uploaded, saved, or failed. Undefined while not connected. */
  cloud?: 'uploading' | 'saved' | 'error'
  cloudError?: string
  /** The designed result is saved online too. */
  resultOnline?: boolean
  /** Pages of the designed result. */
  resultPages?: number
  /** The last design used the quiz layout. */
  resultQuiz?: boolean
  /** Options changed since the last design: the old result is kept until it is designed again. */
  stale?: boolean
}

type CoverText = Pick<CoverSettings, 'kicker' | 'title' | 'subtitle' | 'topics'>

/** Quizzes (by file name or their own title) of this many pages or fewer get the quiz layout. */
const QUIZ_MAX_PAGES = 2
const QUIZ_NAME = /\b(quiz|exam|test)\b|كويز|امتحان|اختبار/i

const BACKGROUNDS: Record<PageTheme, { label: string; url: string }> = {
  light: { label: 'Light', url: lightBackgroundUrl },
  dark: { label: 'Dark', url: darkBackgroundUrl },
}

const LOGOS: Record<PageTheme, string> = { light: lightLogoUrl, dark: darkLogoUrl }

const FILE_LABEL = /^((session|lesson|unit|chapter|quiz|prep|sec|grade)\s*\d+|\d+\s*(prep|sec))$/i

/** How many different picture sets a file offers. */
function artSetCount(item: PdfItem, withHook: boolean) {
  const hooks = withHook ? (item.hooks?.length ?? 0) : 0
  const drawings = item.figures?.length ?? 0
  const perSet = hooks ? 2 : 3
  return Math.max(1, hooks, Math.ceil(drawings / perSet))
}

/** The pictures for one set: a fun picture (if any) plus line drawings, rotating through the file's pool. */
function pickArt(item: PdfItem | null, withHook: boolean, usePictures: boolean): CoverArt {
  if (!item || !usePictures) return NO_ART
  const set = item.artSet ?? 0
  const hooks = withHook ? (item.hooks ?? []) : []
  const drawings = item.figures ?? []
  const hook = hooks.length ? hooks[set % hooks.length] : null
  const want = hook ? 2 : 3
  if (drawings.length <= want) return { hook, drawings }
  const start = (set * want) % drawings.length
  const chosen = Array.from({ length: want }, (_, i) => drawings[(start + i) % drawings.length])
  return { hook, drawings: chosen }
}

function same(a: string, b: string) {
  return a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

/**
 * Builds the cover text from the file name ("Session 12 - Pythagoras - Print")
 * and what was read from the pages (title page text, page headings).
 */
function autoCoverText(fileName: string, details: { title: string; topics: string[] } | null): CoverText {
  const parts = fileName
    .split(/\s+-\s+/)
    .map((part) => part.trim())
    .filter((part) => part && !/^print$/i.test(part))
  const labels = parts.filter((part) => FILE_LABEL.test(part))
  const rest = parts.filter((part) => !FILE_LABEL.test(part))
  const pageTitle = details?.title ?? ''
  const title = rest[rest.length - 1] || pageTitle || labels.join(' ') || fileName
  const kickerParts = [...labels, ...rest.slice(0, -1)].filter((part) => !same(part, title))
  const topics = [...(pageTitle ? [pageTitle] : []), ...(details?.topics ?? [])].filter(
    (topic, index, all) => !same(topic, title) && all.findIndex((t) => same(t, topic)) === index,
  )
  return {
    kicker: kickerParts.join(' · ') || 'Mathematics',
    title,
    subtitle: kickerParts.length ? 'Mathematics' : '',
    topics: topics.slice(0, 10).join('\n'),
  }
}

function makeId() {
  return crypto.randomUUID()
}

function baseName(name: string) {
  return name.replace(/\.pdf$/i, '').replace(/\s*-\s*print\s*$/i, '')
}

function formatSize(bytes: number) {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`
}

async function fetchBytes(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error('Could not load the template image.')
  return res.arrayBuffer()
}

const loadEngine = () => import('./pdfDesign')

const OPTIONS_STORAGE_KEY = 'tayeh-design-options'

type SavedOptions = {
  theme: PageTheme
  watermark: boolean
  removeWhiteBox: boolean
  coverOn: boolean
  replaceFirst: boolean
  cover: CoverSettings
  useFigures: boolean
  useHook: boolean
  fitContent: boolean
  dropPageNumbers: boolean
  numberPages: boolean
  quizLayout: boolean
}

/** Design options are remembered on this computer, so files restored from online match them. */
function loadOptions(): Partial<SavedOptions> {
  try {
    const raw = localStorage.getItem(OPTIONS_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as Partial<SavedOptions>) : {}
  } catch {
    return {}
  }
}

function settingsOf(item: PdfItem): CloudSettings {
  return {
    id: item.id,
    name: item.name,
    fileName: item.file.name,
    uploadedAt: item.uploadedAt,
    sourcePages: item.sourcePages,
    sides: item.sides,
    copies: item.copies,
    jobId: item.jobId,
    coverText: item.coverText,
    artSet: item.artSet,
    result:
      item.resultUrl && item.resultOnline && item.resultPages && item.resultSize
        ? { pages: item.resultPages, size: item.resultSize, label: item.resultLabel ?? 'Light', stale: Boolean(item.stale) }
        : undefined,
  }
}

function keptUntil(uploadedAt: number) {
  return new Date(uploadedAt + KEEP_MS).toLocaleString('en-GB', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function PageDesign({
  tab,
  onTab,
}: {
  tab: AppTab
  onTab: (tab: AppTab) => void
}) {
  const [items, setItems] = useState<PdfItem[]>([])
  const [saved] = useState(loadOptions)
  const [theme, setTheme] = useState<PageTheme>(saved.theme === 'dark' ? 'dark' : 'light')
  const [watermark, setWatermark] = useState(saved.watermark ?? true)
  const [removeWhiteBox, setRemoveWhiteBox] = useState(saved.removeWhiteBox ?? true)
  const [fitContent, setFitContent] = useState(saved.fitContent ?? true)
  const [dropPageNumbers, setDropPageNumbers] = useState(saved.dropPageNumbers ?? true)
  const [numberPages, setNumberPages] = useState(saved.numberPages ?? true)
  const [quizLayout, setQuizLayout] = useState(saved.quizLayout ?? true)
  const [busy, setBusy] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const itemsRef = useRef(items)
  const watermarkId = useId()
  const whiteBoxId = useId()
  const coverId = useId()
  const [coverOn, setCoverOn] = useState(saved.coverOn ?? false)
  const [replaceFirst, setReplaceFirst] = useState(saved.replaceFirst ?? true)
  const [cover, setCover] = useState<CoverSettings>({ ...DEFAULT_COVER, ...saved.cover })
  const [logos, setLogos] = useState<Partial<Record<PageTheme, HTMLImageElement>>>({})
  const [fontsReady, setFontsReady] = useState(false)
  const [useFigures, setUseFigures] = useState(saved.useFigures ?? true)
  const [useHook, setUseHook] = useState(saved.useHook ?? true)
  /** Online files folder for this passcode; null while not connected. */
  const folderRef = useRef<string | null>(null)
  const [online, setOnline] = useState(false)
  const [filesNote, setFilesNote] = useState<string | null>(null)
  const savedSettingsRef = useRef(new Map<string, string>())
  const settingsTimers = useRef(new Map<string, number>())
  const [ledger, setLedger] = useState<PrintLedger>(loadLedger)
  const [ledgerSaved, setLedgerSaved] = useState(true)
  const ledgerRef = useRef(ledger)
  ledgerRef.current = ledger
  const copiesId = useId()
  const passcodeId = useId()
  const [sync, setSync] = useState<SyncState>(() =>
    syncConfigured ? (savedPasscode() ? { status: 'connecting' } : { status: 'locked' }) : { status: 'off' },
  )
  const [passcodeInput, setPasscodeInput] = useState('')
  const passcodeRef = useRef('')
  /** The balance as last saved in (or loaded from) Supabase, to skip saving it back unchanged. */
  const syncedRef = useRef<string | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)
  const coverCanvasRef = useRef<HTMLCanvasElement>(null)
  itemsRef.current = items

  const selected = items.find((item) => item.id === selectedId) ?? null
  /** The file whose cover is shown and edited. */
  const coverItem = selected ?? items[0] ?? null
  const coverText = coverItem?.coverText ?? autoCoverText(coverItem?.name ?? 'Revision', null)
  const previewArt = pickArt(coverItem, useHook, useFigures)
  const setCount = coverItem ? artSetCount(coverItem, useHook) : 1

  useEffect(() => {
    let alive = true
    Promise.all([loadImage(lightLogoUrl), loadImage(darkLogoUrl)])
      .then(([light, dark]) => {
        if (alive) setLogos({ light, dark })
      })
      .catch(() => undefined)
    void loadCoverFonts().then(() => {
      if (alive) setFontsReady(true)
    })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const canvas = coverCanvasRef.current
    if (!coverOn || !canvas) return
    drawCover(canvas, 420, theme, { ...cover, ...coverText }, coverText.title, logos[theme] ?? null, previewArt)
  }, [coverOn, theme, cover, coverText, previewArt, logos, fontsReady])

  // Any change of design options makes earlier results out of date.
  const optionsKey = JSON.stringify([
    theme,
    watermark,
    removeWhiteBox,
    coverOn,
    replaceFirst,
    cover,
    useFigures,
    useHook,
    fitContent,
    dropPageNumbers,
    numberPages,
    quizLayout,
  ])
  const lastOptionsKey = useRef(optionsKey)
  useEffect(() => {
    if (lastOptionsKey.current === optionsKey) return
    lastOptionsKey.current = optionsKey
    resetResults()
  }, [optionsKey])

  useEffect(() => {
    setLedgerSaved(saveLedger(ledger))
  }, [ledger])

  async function pushLedger(next: PrintLedger) {
    const passcode = passcodeRef.current
    if (!passcode) return
    const snapshot = JSON.stringify(next)
    setSync({ status: 'saving' })
    try {
      await saveRemote(passcode, next)
      syncedRef.current = snapshot
      setSync({ status: 'saved', at: new Date() })
    } catch (err) {
      if (err instanceof WrongPasscodeError) {
        passcodeRef.current = ''
        rememberPasscode(null)
        setSync({ status: 'locked', error: 'The passcode was changed. Type the new one.' })
      } else {
        setSync({ status: 'error', error: err instanceof Error ? err.message : 'Could not save online.' })
      }
    }
  }

  /** Opens the online balance. The first time, a balance kept only in this browser is moved up. */
  async function connect(passcode: string) {
    setSync({ status: 'connecting' })
    try {
      const remote = await loadRemote(passcode)
      passcodeRef.current = passcode
      rememberPasscode(passcode)
      setPasscodeInput('')
      folderRef.current = await folderFor(passcode)
      setOnline(true)
      void restoreFiles(folderRef.current)
      const local = loadLedger()
      // Only the very first time: move a balance kept in this browser up to Supabase.
      if (!remote.jobs.length && local.jobs.length && !wasMovedOnline()) {
        markMovedOnline()
        setLedger(local)
        await pushLedger(local)
      } else {
        markMovedOnline()
        syncedRef.current = JSON.stringify(remote)
        setLedger(remote)
        setSync({ status: 'saved', at: new Date() })
      }
    } catch (err) {
      if (err instanceof WrongPasscodeError) {
        rememberPasscode(null)
        setSync({ status: 'locked', error: err.message })
      } else {
        setSync({ status: 'error', error: err instanceof Error ? err.message : 'Could not reach Supabase.' })
      }
    }
  }

  function disconnect() {
    folderRef.current = null
    setOnline(false)
    passcodeRef.current = ''
    syncedRef.current = null
    rememberPasscode(null)
    setSync({ status: 'locked' })
  }

  // Connect with the passcode remembered on this computer.
  useEffect(() => {
    const passcode = savedPasscode()
    if (syncConfigured && passcode) void connect(passcode)
  }, [])

  // Save changes online a moment after they happen.
  useEffect(() => {
    if (!passcodeRef.current || syncedRef.current === null) return
    if (JSON.stringify(ledger) === syncedRef.current) return
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void pushLedger(ledger), 700)
    return () => window.clearTimeout(saveTimer.current)
  }, [ledger])

  // Coming back to the tab: pick up changes made on another computer.
  useEffect(() => {
    function onFocus() {
      if (!passcodeRef.current || syncedRef.current === null) return
      if (JSON.stringify(ledgerRef.current) !== syncedRef.current) return
      loadRemote(passcodeRef.current)
        .then((remote) => {
          if (JSON.stringify(ledgerRef.current) !== syncedRef.current) return
          syncedRef.current = JSON.stringify(remote)
          setLedger(remote)
        })
        .catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  /** Pages that will come out of the printer for this file (cover included). */
  function printPages(item: PdfItem) {
    if (item.status === 'done' && item.pages) return item.pages
    const source = item.sourcePages ?? item.pages ?? 0
    // A quiz keeps to its two pages and gets no cover.
    if (quizLayout && source > 0 && source <= QUIZ_MAX_PAGES && QUIZ_NAME.test(item.name.replace(/_/g, " "))) return source
    return source + (coverOn && !replaceFirst ? 1 : 0)
  }

  function updateJobs(change: (jobs: PrintJob[]) => PrintJob[]) {
    setLedger((prev) => ({ ...prev, jobs: change(prev.jobs) }))
  }

  /** Ticking "Printed" adds the file's cost to the balance; unticking takes it out again. */
  function setPrinted(item: PdfItem, printed: boolean) {
    if (printed) {
      const pages = printPages(item)
      if (!pages) return
      const { sheets, pricePerSheet, cost } = printCost(pages, item.sides, item.copies, ledger.prices)
      const job: PrintJob = {
        id: makeId(),
        name: item.name,
        pages,
        sides: item.sides,
        copies: item.copies,
        sheets,
        pricePerSheet,
        cost,
        printedAt: new Date().toISOString(),
        paid: false,
      }
      updateJobs((jobs) => [job, ...jobs])
      patch(item.id, { jobId: job.id })
    } else {
      const jobId = item.jobId
      updateJobs((jobs) => jobs.filter((job) => job.id !== jobId))
      patch(item.id, { jobId: undefined })
    }
  }

  /** Copies or sides changed; a file already marked as printed updates its balance entry too. */
  function changePrint(item: PdfItem, next: { copies?: number; sides?: PrintSides }) {
    patch(item.id, next)
    if (item.jobId) editJob(item.jobId, next)
  }

  function editJob(id: string, next: { copies?: number; sides?: PrintSides }) {
    updateJobs((jobs) =>
      jobs.map((job) => {
        if (job.id !== id) return job
        const copies = next.copies ?? job.copies
        const sides = next.sides ?? job.sides
        const { sheets, pricePerSheet, cost } = printCost(job.pages, sides, copies, ledger.prices)
        // A paid job that now costs more goes back to unpaid, so the extra shows as due.
        const stillPaid = job.paid && cost <= job.cost
        return { ...job, copies, sides, sheets, pricePerSheet, cost, paid: stillPaid, paidAt: stillPaid ? job.paidAt : undefined }
      }),
    )
    setItems((prev) => prev.map((item) => (item.jobId === id ? { ...item, ...next } : item)))
  }

  function setJobPaid(id: string, paid: boolean) {
    const now = new Date().toISOString()
    updateJobs((jobs) => jobs.map((job) => (job.id === id ? { ...job, paid, paidAt: paid ? now : undefined } : job)))
  }

  function removeJob(id: string) {
    updateJobs((jobs) => jobs.filter((job) => job.id !== id))
    setItems((prev) => prev.map((item) => (item.jobId === id ? { ...item, jobId: undefined } : item)))
  }

  function markAllPaid() {
    const now = new Date().toISOString()
    updateJobs((jobs) => jobs.map((job) => (job.paid ? job : { ...job, paid: true, paidAt: now })))
  }

  function setPrice(sides: PrintSides, value: string) {
    const price = Number(value)
    if (!Number.isFinite(price) || price < 0) return
    setLedger((prev) => ({ ...prev, prices: { ...prev.prices, [sides]: price } }))
  }

  function downloadCsv() {
    const blob = new Blob(['\ufeff' + ledgerCsv(ledger.jobs)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `Print balance ${new Date().toISOString().slice(0, 10)}.csv`
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  useEffect(() => {
    try {
      const value: SavedOptions = {
        theme,
        watermark,
        removeWhiteBox,
        coverOn,
        replaceFirst,
        cover,
        useFigures,
        useHook,
        fitContent,
        dropPageNumbers,
        numberPages,
        quizLayout,
      }
      localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(value))
    } catch {
      // Not saved; the defaults come back next time.
    }
  }, [theme, watermark, removeWhiteBox, coverOn, replaceFirst, cover, useFigures, useHook, fitContent, dropPageNumbers, numberPages, quizLayout])

  /** Uploads a file that is not online yet (new, or added before the passcode was typed). */
  async function putOnline(item: PdfItem) {
    const folder = folderRef.current
    if (!folder) return
    patch(item.id, { cloud: 'uploading', cloudError: undefined })
    try {
      const settings = settingsOf({ ...item, resultOnline: false })
      await uploadOriginal(folder, settings, item.file)
      savedSettingsRef.current.set(item.id, JSON.stringify(settings))
      patch(item.id, { cloud: 'saved' })
    } catch (err) {
      patch(item.id, { cloud: 'error', cloudError: err instanceof Error ? err.message : 'Upload failed.' })
    }
  }

  /** Brings back the files saved online in the last 24 hours (from any computer). */
  async function restoreFiles(folder: string) {
    setFilesNote('Loading your online files…')
    try {
      const stored = await loadCloudFiles(folder)
      const known = new Set(itemsRef.current.map((item) => item.id))
      const restored: PdfItem[] = stored
        .filter((f) => !known.has(f.id))
        .map((f): PdfItem => {
          const resultUrl = f.resultBlob ? URL.createObjectURL(f.resultBlob) : undefined
          const current = Boolean(resultUrl && f.result && !f.result.stale)
          const item: PdfItem = {
            id: f.id,
            name: f.name,
            file: f.file,
            uploadedAt: f.uploadedAt,
            sourcePages: f.sourcePages,
            pages: current && f.result ? f.result.pages : f.sourcePages,
            status: current ? 'done' : 'ready',
            resultUrl,
            resultSize: f.result?.size,
            resultPages: f.result?.pages,
            stale: Boolean(resultUrl) && !current,
            resultLabel: f.result?.label,
            resultOnline: Boolean(resultUrl),
            sides: f.sides,
            copies: f.copies,
            jobId: f.jobId,
            coverText: f.coverText,
            artSet: f.artSet,
            reading: true,
            cloud: 'saved',
          }
          savedSettingsRef.current.set(f.id, JSON.stringify(settingsOf(item)))
          return item
        })
      if (restored.length) {
        setItems((prev) => [...prev, ...restored])
        setSelectedId((current) => current ?? restored[0].id)
      }
      // Files added before the passcode was typed go online now.
      for (const item of itemsRef.current) if (!item.cloud) void putOnline(item)
      setFilesNote(null)
      if (restored.length) void readDetails(restored)
    } catch (err) {
      setFilesNote(err instanceof Error ? err.message : 'Could not load the online files.')
    }
  }

  // Keep each file's settings online, a moment after they change.
  useEffect(() => {
    const folder = folderRef.current
    if (!folder) return
    for (const item of items) {
      if (item.cloud !== 'saved' || item.status === 'working') continue
      const next = settingsOf(item)
      const json = JSON.stringify(next)
      const before = savedSettingsRef.current.get(item.id)
      if (before === json) continue
      window.clearTimeout(settingsTimers.current.get(item.id))
      settingsTimers.current.set(
        item.id,
        window.setTimeout(() => {
          savedSettingsRef.current.set(item.id, json)
          // The designed file stays online for the full 24 hours; designing again overwrites it.
          void saveSettings(folder, next).catch(() => savedSettingsRef.current.delete(item.id))
        }, 800),
      )
    }
  }, [items])

  function setCoverField<K extends keyof CoverSettings>(key: K, value: CoverSettings[K]) {
    setCover((prev) => ({ ...prev, [key]: value }))
  }

  /** Edits the cover text of one file; only that file needs designing again. */
  function setFileCover(id: string, next: CoverText) {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item
        return { ...outOfDate(item), coverText: next }
      }),
    )
  }

  /** Moves this file's cover to the next set of pictures; only that file needs designing again. */
  function nextArtSet(id: string) {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item
        return { ...outOfDate(item), artSet: ((item.artSet ?? 0) + 1) % artSetCount(item, useHook) }
      }),
    )
  }

  function setTextField(key: keyof CoverText, value: string) {
    if (coverItem) setFileCover(coverItem.id, { ...coverText, [key]: value })
  }

  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) if (item.resultUrl) URL.revokeObjectURL(item.resultUrl)
    }
  }, [])

  function patch(id: string, next: Partial<PdfItem>) {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...next } : item)))
  }

  /** The file needs designing again; its last design stays downloadable until then. */
  function outOfDate(item: PdfItem): PdfItem {
    if (item.status === 'error') return item
    return {
      ...item,
      status: 'ready',
      pages: item.sourcePages ?? item.pages,
      stale: Boolean(item.resultUrl),
      progress: undefined,
    }
  }

  function resetResults() {
    setItems((prev) => prev.map(outOfDate))
  }

  async function addFiles(list: FileList | File[] | null) {
    const files = Array.from(list ?? []).filter(
      (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name),
    )
    if (!files.length) {
      if (list && Array.from(list).length) setError('Only PDF files can be designed.')
      return
    }
    setError(null)
    const added: PdfItem[] = files.map((file) => ({
      id: makeId(),
      name: baseName(file.name),
      file,
      uploadedAt: Date.now(),
      sourcePages: null,
      pages: null,
      status: 'ready',
      reading: true,
      sides: 'double',
      copies: 1,
    }))
    setItems((prev) => [...prev, ...added])
    setSelectedId((current) => current ?? added[0].id)

    const { countPdfPages } = await loadEngine()
    for (const item of added) {
      try {
        const pages = await countPdfPages(await item.file.arrayBuffer())
        patch(item.id, { pages, sourcePages: pages })
        if (folderRef.current) void putOnline({ ...item, pages, sourcePages: pages })
      } catch {
        patch(item.id, { status: 'error', error: 'This PDF could not be opened.' })
      }
    }

    await readDetails(added)
  }

  /** Reads the title, headings and figures of each file for the front cover. */
  async function readDetails(list: PdfItem[]) {
    const { readPdfDetails } = await import('./pdfRead')
    for (const item of list) {
      let details: Awaited<ReturnType<typeof readPdfDetails>> | null = null
      try {
        details = await readPdfDetails(await item.file.arrayBuffer())
      } catch {
        details = null
      }
      const toImages = async (urls: string[]) =>
        (await Promise.all(urls.map((url) => loadImage(url).catch(() => null)))).filter(
          (img): img is HTMLImageElement => img !== null,
        )
      const figures = details ? await toImages(details.figures) : []
      const hooks = details ? await toImages(details.hooks) : []
      const text = autoCoverText(item.name, details)
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? { ...it, reading: false, figures, hooks, artSet: 0, autoText: text, coverText: it.coverText ?? text }
            : it,
        ),
      )
    }
  }

  function removeItem(id: string) {
    const target = items.find((item) => item.id === id)
    if (folderRef.current && target?.cloud) void removeFiles(folderRef.current, [id]).catch(() => undefined)
    savedSettingsRef.current.delete(id)
    setItems((prev) => {
      const target = prev.find((item) => item.id === id)
      if (target?.resultUrl) URL.revokeObjectURL(target.resultUrl)
      const next = prev.filter((item) => item.id !== id)
      if (selectedId === id) setSelectedId(next[0]?.id ?? null)
      return next
    })
  }

  function clearAll() {
    const onlineIds = items.filter((item) => item.cloud).map((item) => item.id)
    if (folderRef.current && onlineIds.length) void removeFiles(folderRef.current, onlineIds).catch(() => undefined)
    for (const item of items) if (item.resultUrl) URL.revokeObjectURL(item.resultUrl)
    setItems([])
    setSelectedId(null)
    setError(null)
  }

  async function designAll() {
    const queue = items.filter((item) => item.status === 'ready')
    if (!queue.length) return
    setBusy(true)
    setError(null)
    try {
      const [{ designPdf }, background, mark, coverLogo] = await Promise.all([
        loadEngine(),
        fetchBytes(BACKGROUNDS[theme].url),
        watermark ? fetchBytes(watermarkUrl) : Promise.resolve(null),
        coverOn ? (logos[theme] ?? loadImage(LOGOS[theme]).catch(() => null)) : Promise.resolve(null),
        coverOn ? loadCoverFonts() : Promise.resolve(),
      ])
      for (const item of queue) {
        patch(item.id, { status: 'working', progress: { done: 0, total: item.pages ?? 0 } })
        try {
          const bytes = await item.file.arrayBuffer()
          const quizPlan =
            quizLayout && (item.sourcePages ?? Infinity) <= QUIZ_MAX_PAGES
              ? await import('./quizLayout')
                  .then(({ measureQuiz }) => measureQuiz(bytes, item.file.name))
                  .catch(() => null)
              : null
          const contentBoxes = quizPlan
            ? undefined
            : 
            fitContent || dropPageNumbers
              ? await import('./pageBounds')
                  .then(({ measurePages }) => measurePages(bytes, { fit: fitContent, dropPageNumbers }))
                  .catch(() => undefined)
              : undefined
          const result = await designPdf(bytes, {
            background,
            contentBoxes,
            pageNumbers: numberPages ? { theme } : null,
            watermark: mark,
            removeWhiteBox,
            quiz: quizPlan ? { plan: quizPlan, theme } : null,
            cover: coverOn && !quizPlan
              ? {
                  jpeg: await renderCoverJpeg(
                    theme,
                    { ...cover, ...(item.coverText ?? autoCoverText(item.name, null)) },
                    item.name,
                    coverLogo,
                    pickArt(item, useHook, useFigures),
                  ),
                  replaceFirstPage: replaceFirst,
                }
              : null,
            onProgress: (done, total) => patch(item.id, { progress: { done, total } }),
          })
          const blob = new Blob([result.bytes as BlobPart], { type: 'application/pdf' })
          const oldUrl = itemsRef.current.find((it) => it.id === item.id)?.resultUrl
          if (oldUrl) URL.revokeObjectURL(oldUrl)
          patch(item.id, {
            status: 'done',
            resultUrl: URL.createObjectURL(blob),
            resultSize: blob.size,
            resultPages: result.pages,
            stale: false,
            pages: result.pages,
            resultLabel: BACKGROUNDS[theme].label,
            resultQuiz: Boolean(quizPlan),
            resultOnline: false,
          })
          const folder = folderRef.current
          if (folder && item.cloud === 'saved') {
            uploadResult(folder, item.id, item.name, blob)
              .then(() => patch(item.id, { resultOnline: true }))
              .catch((err) =>
                patch(item.id, { cloudError: err instanceof Error ? err.message : 'Designed file not saved online.' }),
              )
          }
          setSelectedId((current) => current ?? item.id)
        } catch (err) {
          patch(item.id, {
            status: 'error',
            error: err instanceof Error ? err.message : 'Could not design this PDF.',
          })
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the design.')
    } finally {
      setBusy(false)
    }
  }

  function download(item: PdfItem) {
    if (!item.resultUrl) return
    // The result URL stays alive while the file is listed, so the browser keeps the file name.
    const link = document.createElement('a')
    link.href = item.resultUrl
    link.download = `${item.name} - A4 ${item.resultLabel ?? BACKGROUNDS[theme].label}.pdf`
    document.body.append(link)
    link.click()
    link.remove()
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    setDragOver(false)
    void addFiles(event.dataTransfer.files)
  }

  const totalPages = items.reduce((sum, item) => sum + (item.pages ?? 0), 0)
  const totals = ledgerTotals(ledger.jobs)
  const printedCount = items.filter((item) => item.jobId).length
  const plannedCost = items
    .filter((item) => !item.jobId)
    .reduce((sum, item) => sum + printCost(printPages(item), item.sides, item.copies, ledger.prices).cost, 0)
  const readyCount = items.filter((item) => item.status === 'ready').length

  return (
    <div className="app">
      <div className="screen-ui">
        <AppTabs value={tab} onChange={onTab} />
        <header className="hero">
          <div className="hero-copy">
            <p className="brand">Tayeh Design and Print</p>
            <h1>Put your template behind any PDF and get print-ready A4 pages.</h1>
            <p className="lede">
              Upload session notes or quizzes. Every page is fitted inside the template&rsquo;s white
              area, with the logo watermark behind it. Files stay in your browser.
            </p>
          </div>
          <div className="hero-stats" aria-hidden="true">
            <div>
              <span>{items.length}</span>
              <small>PDF files</small>
            </div>
            <div>
              <span>{totalPages}</span>
              <small>pages</small>
            </div>
            <div>
              <span>{formatEgp(totals.due)}</span>
              <small>balance due</small>
            </div>
          </div>
        </header>

        <section className="panel actions">
          <div
            className="design-drop"
            data-over={dragOver}
            onDragOver={(event) => {
              event.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <p>
              <strong>Drop PDF files here</strong> or
            </p>
            <button type="button" className="btn primary" onClick={() => inputRef.current?.click()}>
              Choose PDFs
            </button>
          </div>
          <p className="hint design-online-note">
            {filesNote ??
              (online
                ? 'Files are saved online for 24 hours, so you can open them from any computer with the passcode.'
                : syncConfigured
                  ? 'Type the passcode in “Print cost & balance” below to keep files online for 24 hours.'
                  : 'Files stay on this computer until the page is closed.')}
          </p>

          <div className="design-options">
            <fieldset className="design-themes">
              <legend>Background</legend>
              {(Object.keys(BACKGROUNDS) as PageTheme[]).map((key) => (
                <label key={key} data-active={theme === key}>
                  <input
                    type="radio"
                    name="page-design-theme"
                    value={key}
                    checked={theme === key}
                    onChange={() => setTheme(key)}
                  />
                  <img src={BACKGROUNDS[key].url} alt="" />
                  <span>{BACKGROUNDS[key].label}</span>
                </label>
              ))}
            </fieldset>

            <div className="toggles design-toggles">
              <label htmlFor={watermarkId}>
                <input
                  id={watermarkId}
                  type="checkbox"
                  checked={watermark}
                  onChange={(e) => setWatermark(e.target.checked)}
                />
                Add the MT logo as a faint watermark
              </label>
              <label htmlFor={whiteBoxId}>
                <input
                  id={whiteBoxId}
                  type="checkbox"
                  checked={removeWhiteBox}
                  onChange={(e) => setRemoveWhiteBox(e.target.checked)}
                />
                Remove the white box behind each page
              </label>
              <label>
                <input type="checkbox" checked={fitContent} onChange={(e) => setFitContent(e.target.checked)} />
                Fit to margins (trim empty space and zoom in)
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={dropPageNumbers}
                  onChange={(e) => setDropPageNumbers(e.target.checked)}
                />
                Remove the file&rsquo;s own page numbers
              </label>
              <label>
                <input type="checkbox" checked={numberPages} onChange={(e) => setNumberPages(e.target.checked)} />
                Number the pages next to the year (&ldquo;Page 5 | 2027&rdquo;)
              </label>
              <label>
                <input type="checkbox" checked={quizLayout} onChange={(e) => setQuizLayout(e.target.checked)} />
                Quiz layout for quizzes of 1&ndash;2 pages (question cards, Name / ID / Mark, answer lines; no cover)
              </label>
            </div>
          </div>

          <div className="print-row">
            <button
              type="button"
              className="btn primary"
              disabled={!readyCount || busy}
              onClick={() => void designAll()}
            >
              {busy ? 'Designing…' : readyCount ? `Design ${readyCount} PDF${readyCount === 1 ? '' : 's'}` : 'Design PDFs'}
            </button>
            <button type="button" className="btn danger" onClick={clearAll} disabled={!items.length || busy}>
              Clear all
            </button>
            {error && <p className="hint warn">{error}</p>}
          </div>

          <ol className="howto">
            <li>Add one or more PDFs (session notes, quizzes, revision booklets).</li>
            <li>Pick the light or dark background. Turn on the front cover to build one from the file.</li>
            <li>Design, check the preview, then download and print at 100% on A4.</li>
          </ol>

          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            hidden
            onChange={(e) => {
              void addFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </section>


        <section className="panel design-cover">
          <div className="design-cover-head">
            <h2>Front cover</h2>
            <label className="design-switch" htmlFor={coverId}>
              <input
                id={coverId}
                type="checkbox"
                role="switch"
                checked={coverOn}
                onChange={(e) => setCoverOn(e.target.checked)}
              />
              <span>{coverOn ? 'On' : 'Off'}</span>
            </label>
          </div>

          {!coverOn ? (
            <p className="empty">No cover — the PDF keeps its own first page. Turn this on to design one.</p>
          ) : (
            <div className="design-cover-body">
              <div className="design-cover-form">
                <fieldset className="design-segment">
                  <legend>Cover page</legend>
                  <label data-active={replaceFirst}>
                    <input
                      type="radio"
                      name="page-design-cover-mode"
                      checked={replaceFirst}
                      onChange={() => setReplaceFirst(true)}
                    />
                    Replace page 1
                  </label>
                  <label data-active={!replaceFirst}>
                    <input
                      type="radio"
                      name="page-design-cover-mode"
                      checked={!replaceFirst}
                      onChange={() => setReplaceFirst(false)}
                    />
                    Add before page 1
                  </label>
                </fieldset>

                {coverItem ? (
                  <div className="design-source">
                    <p>
                      <strong>Filled in from &ldquo;{coverItem.name}&rdquo;</strong>
                      {coverItem.reading
                        ? ' · reading the pages…'
                        : ` · ${(coverItem.figures ?? []).length} drawing${(coverItem.figures ?? []).length === 1 ? '' : 's'}${
                            coverItem.hooks?.length
                              ? ` and ${coverItem.hooks.length} fun picture${coverItem.hooks.length === 1 ? '' : 's'}`
                              : ''
                          } found`}
                    </p>
                    <div className="design-source-actions">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={coverItem.reading || !useFigures || setCount < 2 || busy}
                        onClick={() => nextArtSet(coverItem.id)}
                      >
                        Pick other pictures
                        {setCount > 1 && useFigures ? ` (${(coverItem.artSet ?? 0) + 1}/${setCount})` : ''}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={!coverItem.autoText || busy}
                        onClick={() => coverItem.autoText && setFileCover(coverItem.id, coverItem.autoText)}
                      >
                        Read text again
                      </button>
                    </div>
                    {items.length > 1 && (
                      <p className="hint">Each file gets its own cover. Select a file in the list to see or edit it.</p>
                    )}
                  </div>
                ) : (
                  <p className="hint">
                    Add a PDF and its title, topics and pictures are taken from the file. You can still change them here.
                  </p>
                )}

                <label className="field">
                  <span>Title</span>
                  <textarea
                    className="design-title-input"
                    rows={2}
                    value={coverText.title}
                    disabled={!coverItem}
                    onChange={(e) => setTextField('title', e.target.value)}
                  />
                </label>
                <div className="design-field-row">
                  <label className="field">
                    <span>Line above title</span>
                    <input
                      value={coverText.kicker}
                      disabled={!coverItem}
                      onChange={(e) => setTextField('kicker', e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Line under title</span>
                    <input
                      value={coverText.subtitle}
                      disabled={!coverItem}
                      placeholder="Mathematics · Algebra & Geometry"
                      onChange={(e) => setTextField('subtitle', e.target.value)}
                    />
                  </label>
                </div>
                <label className="field">
                  <span>Topics</span>
                  <textarea
                    className="design-topics-input"
                    rows={6}
                    value={coverText.topics}
                    disabled={!coverItem}
                    onChange={(e) => setTextField('topics', e.target.value)}
                  />
                </label>
                <p className="hint">
                  Taken from the page headings. One topic per line; a line ending in &ldquo;:&rdquo; starts a second card.
                </p>
                <div className="design-field-row">
                  <label className="field">
                    <span>Teacher</span>
                    <input value={cover.teacher} onChange={(e) => setCoverField('teacher', e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Year</span>
                    <input value={cover.year} onChange={(e) => setCoverField('year', e.target.value)} />
                  </label>
                </div>
                <div className="toggles design-toggles">
                  <label>
                    <input
                      type="checkbox"
                      checked={cover.nameAndId}
                      onChange={(e) => setCoverField('nameAndId', e.target.checked)}
                    />
                    Name and ID lines for the student
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={useFigures}
                      onChange={(e) => setUseFigures(e.target.checked)}
                    />
                    Use pictures from the file (otherwise a drawn triangle)
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={useHook}
                      disabled={!useFigures}
                      onChange={(e) => setUseHook(e.target.checked)}
                    />
                    Add a fun picture (cartoon or real-life photo) when the file has one
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={cover.winter}
                      onChange={(e) => setCoverField('winter', e.target.checked)}
                    />
                    Winter decoration (snow and trees)
                  </label>
                </div>
              </div>
              <figure className="design-cover-preview">
                <canvas ref={coverCanvasRef} aria-label="Front cover preview" />
                <figcaption className="hint">
                  {coverItem ? `Cover for “${coverItem.name}”` : 'Example cover'}
                </figcaption>
              </figure>
            </div>
          )}
        </section>

        {items.length > 0 && (
          <section className="panel queue">
            <div className="design-files-head">
              <h2>Files · {items.length}</h2>
              <p className="hint">
                Printed {printedCount} of {items.length}
                {plannedCost > 0 ? ` · still to print: ${formatEgp(plannedCost)}` : ''}
              </p>
            </div>
            <ul className="card-list design-list">
              {items.map((item) => {
                const pages = printPages(item)
                const estimate = printCost(pages, item.sides, item.copies, ledger.prices)
                const job = ledger.jobs.find((j) => j.id === item.jobId)
                const shown = job ?? estimate
                return (
                <li key={item.id} data-selected={item.id === selectedId} data-printed={Boolean(job)}>
                  <button
                    type="button"
                    className="design-file"
                    onClick={() => setSelectedId(item.id)}
                    aria-label={`Preview ${item.name}`}
                  >
                    PDF
                  </button>
                  <div className="meta">
                    <strong>{item.name}</strong>
                    <span>
                      {item.status === 'error'
                        ? item.error
                        : item.status === 'working'
                          ? `Designing page ${item.progress?.done ?? 0} of ${item.progress?.total || item.pages || '…'}`
                          : item.status === 'done'
                            ? `${item.pages} A4 pages · ${formatSize(item.resultSize ?? 0)}${item.resultQuiz ? ' · quiz layout' : ''} · ready`
                            : item.stale
                              ? `${item.resultPages} A4 pages · last design kept · press Design to update it`
                              : item.pages === null
                              ? 'Reading…'
                              : `${item.pages} page${item.pages === 1 ? '' : 's'} · ${formatSize(item.file.size)}`}
                    </span>
                    <span className="design-online" data-state={item.cloud ?? 'local'}>
                      {item.cloud === 'saved'
                        ? `Online until ${keptUntil(item.uploadedAt)}${item.resultUrl ? (item.resultOnline ? ' · designed file saved online' : item.cloudError ? '' : ' · uploading designed file…') : ''}${item.cloudError ? ` · ${item.cloudError}` : ''}`
                        : item.cloud === 'uploading'
                          ? 'Uploading to Supabase…'
                          : item.cloud === 'error'
                            ? `Not online: ${item.cloudError ?? 'upload failed'}`
                            : 'Only on this computer until you open the online balance'}
                    </span>
                  </div>
                  <div className="design-row-actions">
                    {item.resultUrl && item.status !== 'working' && (
                      <button
                        type="button"
                        className={item.stale ? 'btn' : 'btn primary'}
                        onClick={() => download(item)}
                        title={item.stale ? 'The design from before the options changed' : undefined}
                      >
                        {item.stale ? 'Download last design' : 'Download'}
                      </button>
                    )}
                    {item.cloud === 'error' && online && (
                      <button type="button" className="btn" onClick={() => void putOnline(item)}>
                        Upload again
                      </button>
                    )}
                    <button
                      type="button"
                      className="danger-text design-remove"
                      onClick={() => removeItem(item.id)}
                      disabled={busy}
                    >
                      Remove
                    </button>
                  </div>
                  <div className="design-print">
                    <label className="design-print-field" htmlFor={`${copiesId}-${item.id}`}>
                      Copies
                      <input
                        id={`${copiesId}-${item.id}`}
                        type="number"
                        min={1}
                        step={1}
                        inputMode="numeric"
                        value={item.copies}
                        onChange={(e) => changePrint(item, { copies: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                      />
                    </label>
                    <label className="design-print-field">
                      Sides
                      <select
                        value={item.sides}
                        onChange={(e) => changePrint(item, { sides: e.target.value as PrintSides })}
                      >
                        <option value="double">Two-sided ({formatEgp(ledger.prices.double)} / sheet)</option>
                        <option value="single">One-sided ({formatEgp(ledger.prices.single)} / sheet)</option>
                      </select>
                    </label>
                    <p className="design-print-cost">
                      {pages ? (
                        <>
                          {pages} pages × {job?.copies ?? item.copies} = {shown.sheets} sheet{shown.sheets === 1 ? '' : 's'} ·{' '}
                          <strong>{formatEgp(shown.cost)}</strong>
                        </>
                      ) : (
                        'Counting pages…'
                      )}
                    </p>
                    <label className="design-printed">
                      <input
                        type="checkbox"
                        checked={Boolean(job)}
                        disabled={!pages || Boolean(job?.paid)}
                        title={job?.paid ? 'Already paid — remove it from the balance below to undo' : undefined}
                        onChange={(e) => setPrinted(item, e.target.checked)}
                      />
                      Printed
                    </label>
                  </div>
                </li>
                )
              })}
            </ul>
          </section>
        )}

        <section className="panel print-balance">
          <div className="design-files-head">
            <h2>Print cost &amp; balance</h2>
            <div className="print-prices">
              <label className="design-print-field">
                Two-sided, per sheet
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  value={ledger.prices.double}
                  onChange={(e) => setPrice('double', e.target.value)}
                />
              </label>
              <label className="design-print-field">
                One-sided, per sheet
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  value={ledger.prices.single}
                  onChange={(e) => setPrice('single', e.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="print-sync" data-status={sync.status}>
            {sync.status === 'off' && (
              <p className="hint">
                Saved in this browser only. Add the Supabase keys (see the README) to keep it online.
              </p>
            )}
            {sync.status === 'locked' && (
              <form
                className="print-sync-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (passcodeInput.trim()) void connect(passcodeInput.trim())
                }}
              >
                <label className="design-print-field" htmlFor={passcodeId}>
                  Passcode
                  <input
                    id={passcodeId}
                    type="password"
                    autoComplete="current-password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                  />
                </label>
                <button type="submit" className="btn primary" disabled={!passcodeInput.trim()}>
                  Open online balance
                </button>
                <p className="hint">
                  {sync.error ?? 'Type the passcode once on this computer to save the balance in Supabase.'}
                </p>
              </form>
            )}
            {sync.status === 'connecting' && <p className="hint">Opening the online balance…</p>}
            {sync.status === 'saving' && <p className="hint">Saving online…</p>}
            {sync.status === 'saved' && (
              <p className="hint">
                <span className="print-sync-ok">Saved online</span> ·{' '}
                {sync.at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} ·{' '}
                <button type="button" className="print-sync-link" onClick={disconnect}>
                  Forget the passcode on this computer
                </button>
              </p>
            )}
            {sync.status === 'error' && (
              <p className="hint warn">
                Not saved online: {sync.error}{' '}
                <button
                  type="button"
                  className="print-sync-link"
                  onClick={() =>
                    syncedRef.current === null ? void connect(passcodeRef.current || savedPasscode()) : void pushLedger(ledger)
                  }
                >
                  Try again
                </button>
              </p>
            )}
          </div>

          <div className="money-summary print-summary">
            <div data-tone="owed">
              <span>{formatEgp(totals.due)}</span>
              <small>Balance due</small>
            </div>
            <div data-tone="in">
              <span>{formatEgp(totals.printed)}</span>
              <small>Total printed</small>
            </div>
            <div data-tone="saved">
              <span>{formatEgp(totals.paid)}</span>
              <small>Paid</small>
            </div>
            <div>
              <span>{totals.sheets}</span>
              <small>Sheets printed</small>
            </div>
          </div>

          {ledger.jobs.length ? (
            <>
              <div className="print-table-wrap">
                <table className="print-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>File</th>
                      <th>Pages</th>
                      <th>Sides</th>
                      <th>Copies</th>
                      <th>Sheets</th>
                      <th>Cost</th>
                      <th>Paid</th>
                      <th>
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledger.jobs.map((job) => (
                      <tr key={job.id} data-paid={job.paid}>
                        <td>{new Date(job.printedAt).toLocaleDateString('en-GB')}</td>
                        <td className="print-file">{job.name}</td>
                        <td>{job.pages}</td>
                        <td>{job.sides === 'double' ? 'Two-sided' : 'One-sided'}</td>
                        <td>
                          <input
                            className="print-copies"
                            type="number"
                            min={1}
                            step={1}
                            inputMode="numeric"
                            aria-label={`${job.name} copies`}
                            value={job.copies}
                            onChange={(e) => editJob(job.id, { copies: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                          />
                        </td>
                        <td>{job.sheets}</td>
                        <td className="print-money">{formatEgp(job.cost)}</td>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`${job.name} paid`}
                            checked={job.paid}
                            onChange={(e) => setJobPaid(job.id, e.target.checked)}
                          />
                        </td>
                        <td>
                          <button type="button" className="danger-text design-remove" onClick={() => removeJob(job.id)}>
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="print-row">
                <button type="button" className="btn primary" disabled={!totals.due} onClick={markAllPaid}>
                  Mark all as paid
                </button>
                <button type="button" className="btn" onClick={downloadCsv}>
                  Download as CSV
                </button>
              </div>
            </>
          ) : (
            <p className="empty">No printed files yet. Tick &ldquo;Printed&rdquo; on a file and its cost is added here.</p>
          )}
          {!ledgerSaved && (
            <p className="hint warn">This browser is not saving the balance (private window?). Download it as CSV to keep it.</p>
          )}
        </section>

        <section className="panel preview">
          <h2>Preview{selected ? ` · ${selected.name}` : ''}</h2>
          {selected?.resultUrl ? (
            <iframe className="design-preview" src={selected.resultUrl} title={`${selected.name} preview`} />
          ) : (
            <p className="empty">
              {items.length
                ? 'Press Design to see the pages with the background.'
                : 'Add a PDF to start.'}
            </p>
          )}
        </section>
      </div>
    </div>
  )
}
