import { GlobalWorkerOptions, OPS, Util, getDocument, type PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

export type PdfDetails = {
  /** The text of page 1 when it is a title page (a few short lines), otherwise ''. */
  title: string
  /** Main heading of each page (after the title page), in order, without repeats. */
  topics: string[]
  /** Figures cut out of the pages, as PNG data URLs. */
  figures: string[]
}

type Line = { text: string; size: number; top: number }

const MAX_PAGES = 30
const MAX_FIGURES = 3

/** Reads the title, topic headings and a few figures from a PDF, in the browser. */
export async function readPdfDetails(data: ArrayBuffer): Promise<PdfDetails> {
  const task = getDocument({ data: new Uint8Array(data.slice(0)) })
  const pdf = await task.promise
  try {
    const pageCount = Math.min(pdf.numPages, MAX_PAGES)
    const pages: PDFPageProxy[] = []
    for (let n = 1; n <= pageCount; n += 1) pages.push(await pdf.getPage(n))

    const linesPerPage = await Promise.all(pages.map(readLines))
    const repeated = repeatedLines(linesPerPage)
    const usable = linesPerPage.map((lines) => lines.filter((line) => isUsable(line.text, repeated)))

    const title = pickTitle(usable[0] ?? [])
    const topics: string[] = []
    const seen = new Set([normalize(title)])
    for (const lines of title ? usable.slice(1) : usable) {
      const heading = pickHeading(lines)
      if (!heading) continue
      const key = normalize(heading)
      if (seen.has(key)) continue
      seen.add(key)
      topics.push(heading)
      if (topics.length >= 10) break
    }

    const figures = await pickFigures(pages)
    return { title, topics, figures }
  } finally {
    await task.destroy()
  }
}

/* ---------------- text ---------------- */

async function readLines(page: PDFPageProxy): Promise<Line[]> {
  const content = await page.getTextContent()
  const height = page.getViewport({ scale: 1 }).height
  const rows: { y: number; size: number; parts: { x: number; text: string }[] }[] = []

  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [, b, c, d, x, y] = item.transform as number[]
    const size = Math.hypot(c, d) || Math.hypot(b, d) || item.height
    const row = rows.find((r) => Math.abs(r.y - y) < Math.max(r.size, size) * 0.5)
    if (row) {
      row.parts.push({ x, text: item.str })
      row.size = Math.max(row.size, size)
    } else {
      rows.push({ y, size, parts: [{ x, text: item.str }] })
    }
  }

  return rows
    .map((row) => ({
      text: clean(
        row.parts
          .sort((a, b) => a.x - b.x)
          .map((p) => p.text)
          .join(' '),
      ),
      size: row.size,
      top: height - row.y,
    }))
    .filter((line) => line.text)
    .sort((a, b) => a.top - b.top)
}

function clean(text: string) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+(['’])/g, '$1')
    .trim()
}

function normalize(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, ' ').trim()
}

/** Same text without digits, so "Mr Mina Tayeh 2" and "Mr Mina Tayeh 3" count as one line. */
function repeatKey(text: string) {
  return normalize(text).replace(/[0-9]+/g, '').replace(/\s+/g, ' ').trim()
}

/** Lines that appear on many pages are headers or footers (teacher name, session label). */
function repeatedLines(pages: Line[][]) {
  const counts = new Map<string, number>()
  for (const lines of pages) {
    for (const key of new Set(lines.map((l) => repeatKey(l.text)))) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const limit = Math.max(3, Math.ceil(pages.length * 0.35))
  return new Set([...counts].filter(([, n]) => n >= limit).map(([key]) => key))
}

function isUsable(text: string, repeated: Set<string>) {
  if (!normalize(text) || repeated.has(repeatKey(text))) return false
  if (!/[a-z؀-ۿ]{3}/i.test(text)) return false // page numbers, formulas
  return true
}

function titleCase(text: string) {
  return text.replace(/\s*[:：]\s*$/, '').replace(/\b([a-z])/g, (m) => m.toUpperCase())
}

function wordCount(text: string) {
  return text.split(' ').filter(Boolean).length
}

/** Page 1 counts as a title page when it holds only a few short lines, e.g. "November / Revision". */
function pickTitle(lines: Line[]) {
  const words = lines.reduce((sum, l) => sum + wordCount(l.text), 0)
  if (!lines.length || lines.length > 4 || words > 8) return ''
  return titleCase(lines.map((l) => l.text).join(' '))
}

const NOT_A_HEADING = /^(in the (given|opposite) figure|find|prove|choose|complete|questions?|example|solution|notes?)\b/i

function looksLikeHeading(text: string) {
  if (text.length > 44 || wordCount(text) > 5) return false
  if (/[=<>+]/.test(text) || /^\d/.test(text)) return false
  if (NOT_A_HEADING.test(text)) return false
  return /[a-z\u0600-\u06ff]{3}/i.test(text)
}

function pickHeading(lines: Line[]) {
  if (!lines.length) return ''
  const max = Math.max(...lines.map((l) => l.size))
  for (const share of [0.85, 0.7]) {
    const heading = lines.find((l) => l.size >= max * share && looksLikeHeading(l.text))
    if (heading) return titleCase(heading.text)
  }
  return ''
}

/* ---------------- figures ---------------- */

type Box = { page: number; x: number; y: number; w: number; h: number; score: number }

async function pickFigures(pages: PDFPageProxy[]): Promise<string[]> {
  const boxes: Box[] = []
  for (let index = 0; index < pages.length; index += 1) {
    const found = await imageBoxes(pages[index], index)
    found.sort((a, b) => b.score - a.score)
    if (found[0]) boxes.push(found[0])
  }
  // Prefer pages after the title page, then the largest figure-like images.
  boxes.sort((a, b) => (a.page === 0 ? 1 : 0) - (b.page === 0 ? 1 : 0) || b.score - a.score)

  // Cut out the best few, then keep the most drawing-like ones (coloured lines, little text).
  const cut: { url: string; rank: number; page: number }[] = []
  for (const box of boxes.slice(0, 8)) {
    const crop = await cropBox(pages[box.page], box)
    if (crop) cut.push({ url: crop.url, rank: crop.drawing + box.score, page: box.page })
  }
  return cut
    .sort((a, b) => b.rank - a.rank)
    .slice(0, MAX_FIGURES)
    .sort((a, b) => a.page - b.page)
    .map((c) => c.url)
}

async function imageBoxes(page: PDFPageProxy, index: number): Promise<Box[]> {
  const viewport = page.getViewport({ scale: 1 })
  const pageArea = viewport.width * viewport.height
  const ops = await page.getOperatorList()
  const stack: number[][] = []
  let ctm = [1, 0, 0, 1, 0, 0]
  const boxes: Box[] = []

  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i]
    const args = ops.argsArray[i] as unknown[]
    if (fn === OPS.save) stack.push(ctm)
    else if (fn === OPS.restore) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args as number[])
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      const m = Util.transform(viewport.transform, ctm)
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]]
      const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]]
      const x = Math.max(0, Math.min(...xs))
      const y = Math.max(0, Math.min(...ys))
      const w = Math.min(viewport.width, Math.max(...xs)) - x
      const h = Math.min(viewport.height, Math.max(...ys)) - y
      const share = (w * h) / pageArea
      const aspect = w / Math.max(h, 1)
      // Figure-like: a fair size, not a full-page scan, not a thin strip of text.
      if (share < 0.02 || share > 0.5 || aspect < 0.45 || aspect > 2.6) continue
      const score = share * (1 - Math.min(0.8, Math.abs(Math.log(aspect / 1.3)) / 1.2))
      boxes.push({ page: index, x, y, w, h, score })
    }
  }
  return boxes
}

async function cropBox(page: PDFPageProxy, box: Box): Promise<{ url: string; drawing: number } | null> {
  const scale = Math.min(3, 700 / Math.max(box.w, box.h))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise

  const pad = 2 * scale
  const sx = Math.max(0, box.x * scale - pad)
  const sy = Math.max(0, box.y * scale - pad)
  const sw = Math.min(canvas.width - sx, box.w * scale + pad * 2)
  const sh = Math.min(canvas.height - sy, box.h * scale + pad * 2)
  const out = document.createElement('canvas')
  out.width = Math.round(sw)
  out.height = Math.round(sh)
  const octx = out.getContext('2d')
  if (!octx || !out.width || !out.height) return null
  octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height)

  // How much of the crop is coloured line work versus dark text.
  const { data } = octx.getImageData(0, 0, out.width, out.height)
  let colour = 0
  let dark = 0
  let ink = 0
  for (let i = 0; i < data.length; i += 16) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const hi = Math.max(r, g, b)
    const lo = Math.min(r, g, b)
    if (hi > 235 && lo > 225) continue
    ink += 1
    if (hi - lo > 70) colour += 1
    else if (hi < 110) dark += 1
  }
  // Skip near-empty crops (masks, faint overlays).
  if (ink < (data.length / 16) * 0.03) return null
  const drawing = colour / ink - (dark / ink) * 0.5
  return { url: out.toDataURL('image/png'), drawing }
}
