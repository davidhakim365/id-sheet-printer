import { GlobalWorkerOptions, getDocument, type PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { ContentBox } from './pdfDesign'

GlobalWorkerOptions.workerSrc = workerUrl

/** Top and bottom strips where page numbers and repeated footers usually sit. */
const EDGE_BAND = 0.12
const RENDER_SCALE = 0.6

type TextLine = { text: string; key: string; x0: number; x1: number; y0: number; y1: number }

/**
 * Finds, for every page, the box that holds the real content in PDF units, leaving out
 * page numbers and footer/header lines repeated on many pages.
 * Returns null for a page that could not be measured (it is then used whole).
 */
export async function measurePages(
  data: ArrayBuffer,
  options: { fit: boolean; dropPageNumbers: boolean },
): Promise<(ContentBox | null)[]> {
  const task = getDocument({ data: new Uint8Array(data.slice(0)) })
  const pdf = await task.promise
  try {
    const pages: PDFPageProxy[] = []
    for (let n = 1; n <= pdf.numPages; n += 1) pages.push(await pdf.getPage(n))

    const lines = await Promise.all(pages.map(edgeLines))
    const counts = new Map<string, number>()
    for (const pageLines of lines) {
      for (const key of new Set(pageLines.map((l) => l.key))) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const repeatAt = Math.max(3, Math.ceil(pages.length * 0.35))

    const out: (ContentBox | null)[] = []
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i]
      if (page.rotate % 360 !== 0) {
        out.push(null)
        continue
      }
      const furniture = options.dropPageNumbers
        ? lines[i].filter((l) => isPageNumber(l.text) || (counts.get(l.key) ?? 0) >= repeatAt)
        : []
      try {
        out.push(await contentBox(page, furniture, options.fit))
      } catch {
        out.push(null)
      }
    }
    return out
  } finally {
    await task.destroy()
  }
}

function isPageNumber(text: string) {
  return /^\s*(page\s*)?\d{1,3}\s*$/i.test(text)
}

/** Text lines in the top and bottom strips of a page, in viewport pixels at RENDER_SCALE. */
async function edgeLines(page: PDFPageProxy): Promise<TextLine[]> {
  const viewport = page.getViewport({ scale: RENDER_SCALE })
  const content = await page.getTextContent()
  const items: TextLine[] = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
    const h = Math.max(4, Math.hypot(item.transform[2], item.transform[3]) * RENDER_SCALE)
    const w = Math.max(2, item.width * RENDER_SCALE)
    const top = y - h
    if (top > viewport.height * EDGE_BAND && y < viewport.height * (1 - EDGE_BAND)) continue
    items.push({ text: item.str, key: '', x0: x, x1: x + w, y0: top, y1: y + h * 0.25 })
  }
  // Join pieces on the same row into lines.
  const rows: TextLine[] = []
  for (const it of items.sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0)) {
    const row = rows.find((r) => Math.abs(r.y1 - it.y1) < (r.y1 - r.y0) * 0.6)
    if (row) {
      row.text += ` ${it.text}`
      row.x0 = Math.min(row.x0, it.x0)
      row.x1 = Math.max(row.x1, it.x1)
      row.y0 = Math.min(row.y0, it.y0)
      row.y1 = Math.max(row.y1, it.y1)
    } else rows.push({ ...it })
  }
  return rows.map((r) => ({
    ...r,
    text: r.text.trim(),
    // Digits removed, so "Mr Mina Tayeh 2" and "Mr Mina Tayeh 3" count as the same footer.
    key: r.text.toLowerCase().replace(/[0-9]+/g, '').replace(/\s+/g, ' ').trim(),
  }))
}

async function contentBox(page: PDFPageProxy, furniture: TextLine[], fit: boolean): Promise<ContentBox> {
  const viewport = page.getViewport({ scale: RENDER_SCALE })
  const W = Math.ceil(viewport.width)
  const H = Math.ceil(viewport.height)
  const [vx0, vy0, vx1, vy1] = page.view
  const toPdf = (px: number, py: number) => ({ x: vx0 + px / RENDER_SCALE, y: vy1 - py / RENDER_SCALE })
  const whole: ContentBox = { left: vx0, bottom: vy0, right: vx1, top: vy1 }

  if (!fit && !furniture.length) return whole

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return whole
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, W, H)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise

  // Blank out page numbers and repeated footers so they do not count as content.
  ctx.fillStyle = '#fff'
  for (const f of furniture) ctx.fillRect(f.x0 - 4, f.y0 - 3, f.x1 - f.x0 + 8, f.y1 - f.y0 + 6)

  const { data } = ctx.getImageData(0, 0, W, H)
  const rowInk = new Uint32Array(H)
  const colInk = new Uint32Array(W)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4
      if (Math.min(data[i], data[i + 1], data[i + 2]) < 232) {
        rowInk[y] += 1
        colInk[x] += 1
      }
    }
  }
  // Ignore stray specks: a row or column needs a little ink to count.
  const first = (arr: Uint32Array, min: number) => arr.findIndex((v) => v >= min)
  const last = (arr: Uint32Array, min: number) => {
    for (let i = arr.length - 1; i >= 0; i -= 1) if (arr[i] >= min) return i
    return -1
  }
  let top = first(rowInk, 2)
  let bottom = last(rowInk, 2)
  let left = first(colInk, 2)
  let right = last(colInk, 2)
  if (top < 0 || left < 0) return whole

  if (!fit) {
    // Keep the full width, only cut off the strips that held the page number or footer.
    left = 0
    right = W - 1
    const bottomCut = furniture.filter((f) => f.y0 > H * (1 - EDGE_BAND)).map((f) => f.y0 - 4)
    const topCut = furniture.filter((f) => f.y1 < H * EDGE_BAND).map((f) => f.y1 + 4)
    top = topCut.length ? Math.max(...topCut) : 0
    bottom = bottomCut.length ? Math.min(...bottomCut) : H - 1
  } else {
    const pad = 6 * RENDER_SCALE
    top = Math.max(0, top - pad)
    left = Math.max(0, left - pad)
    bottom = Math.min(H - 1, bottom + pad)
    right = Math.min(W - 1, right + pad)
  }

  const a = toPdf(left, bottom + 1)
  const b = toPdf(right + 1, top)
  return { left: a.x, bottom: a.y, right: b.x, top: b.y }
}
