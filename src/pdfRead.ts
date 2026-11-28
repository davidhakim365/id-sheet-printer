import { GlobalWorkerOptions, OPS, Util, getDocument, type PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

export type PdfDetails = {
  /** The text of page 1 when it is a title page (a few short lines), otherwise ''. */
  title: string
  /** Main heading of each page (after the title page), in order, without repeats. */
  topics: string[]
  /** Clean line drawings cut out of the pages (transparent PNG data URLs), best first. */
  figures: string[]
  /** Eye-catching pictures (cartoons, comics, real-life photos) as PNG data URLs, best first. */
  hooks: string[]
}

type Line = { text: string; size: number; top: number }

const MAX_PAGES = 30
const MAX_FIGURES = 9
const MAX_HOOKS = 4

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

    const { figures, hooks } = await pickFigures(pages)
    return { title, topics, figures, hooks }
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

type Box = { page: number; x: number; y: number; w: number; h: number; score: number; small: boolean }

async function pickFigures(pages: PDFPageProxy[]): Promise<{ figures: string[]; hooks: string[] }> {
  const boxes: Box[] = []
  for (let index = 0; index < pages.length; index += 1) {
    const found = await imageBoxes(pages[index], index)
    found.sort((a, b) => b.score - a.score)
    boxes.push(...found.filter((b) => !b.small).slice(0, 6), ...found.filter((b) => b.small).slice(0, 4))
  }
  // Prefer pages after the title page, then the largest pictures.
  boxes.sort((a, b) => (a.page === 0 ? 1 : 0) - (b.page === 0 ? 1 : 0) || b.score - a.score)

  // Clean up the candidates. Whole line drawings and cartoon-style pictures are kept; the rest is dropped.
  const drawings: (Figure & { rank: number })[] = []
  const hooks: (Figure & { rank: number })[] = []
  const candidates = [...boxes.filter((b) => !b.small).slice(0, 45), ...boxes.filter((b) => b.small).slice(0, 20)]
  for (const box of candidates) {
    const figure = await cropFigure(pages[box.page], box)
    if (!figure) continue
    if (box.small && figure.kind !== 'hook') continue
    const list = figure.kind === 'hook' ? hooks : drawings
    if (figure.kind === 'none') continue
    if ([...drawings, ...hooks].some((other) => hashDistance(other.hash, figure.hash) < 10)) continue
    list.push({ ...figure, rank: figure.drawing + box.score })
  }
  const best = (list: (Figure & { rank: number })[], max: number) =>
    list
      .sort((a, b) => b.rank - a.rank)
      .slice(0, max)
      .map((f) => f.url)
  return { figures: best(drawings, MAX_FIGURES), hooks: best(hooks, MAX_HOOKS) }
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
    else if (fn === OPS.paintFormXObjectBegin) {
      // Pictures inside a form use the form's own matrix.
      stack.push(ctm)
      const matrix = args[0] as number[] | null
      if (matrix) ctm = Util.transform(ctm, matrix)
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]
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
      // Small pictures can only be cartoon hooks; line drawings need a fair size.
      if (share < 0.002 || share > 0.6 || aspect < 0.35 || aspect > 3) continue
      const small = share < 0.015
      const score = share * (1 - Math.min(0.8, Math.abs(Math.log(aspect / 1.3)) / 1.2))
      boxes.push({ page: index, x, y, w, h, score, small })
    }
  }
  return boxes
}

type Figure = {
  /** 'drawing' = line figure, 'hook' = cartoon or illustration, 'none' = text, cut, or a plain screenshot. */
  kind: 'drawing' | 'hook' | 'none'
  url: string
  /** Coloured line work scores high, plain text scores low. */
  drawing: number
  hash: boolean[]
}

/** Pixel that belongs to the drawing (not white or the light grey of book scans). */
function isInk(r: number, g: number, b: number) {
  const hi = Math.max(r, g, b)
  const lo = Math.min(r, g, b)
  return lo < 200 || hi - lo > 45
}

/**
 * Renders one picture from the page and cleans it for the cover:
 * keeps only the main drawing (dropping captions and separate text lines),
 * trims the empty margin and makes the paper background transparent.
 */
async function cropFigure(page: PDFPageProxy, box: Box): Promise<Figure | null> {
  // Small pictures are rendered larger so they stay sharp on the cover.
  const scale = Math.min(box.small ? 9 : 3, 700 / Math.max(box.w, box.h))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise

  const sx = Math.max(0, Math.floor(box.x * scale))
  const sy = Math.max(0, Math.floor(box.y * scale))
  const W = Math.min(canvas.width - sx, Math.ceil(box.w * scale))
  const H = Math.min(canvas.height - sy, Math.ceil(box.h * scale))
  if (W < 20 || H < 20) return null
  const img = ctx.getImageData(sx, sy, W, H)
  const px = img.data

  // Ink map on a coarse grid of cells.
  const cell = 3
  const cw = Math.ceil(W / cell)
  const ch = Math.ceil(H / cell)
  const ink = new Uint8Array(cw * ch)
  let inkPixels = 0
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4
      if (isInk(px[i], px[i + 1], px[i + 2])) {
        ink[Math.floor(y / cell) * cw + Math.floor(x / cell)] = 1
        inkPixels += 1
      }
    }
  }
  if (inkPixels < W * H * 0.01) return null

  const hook = hookPicture(px, W, H, inkPixels)
  if (hook) {
    const out = document.createElement('canvas')
    out.width = W
    out.height = H
    const octx = out.getContext('2d')
    if (!octx) return null
    clearWhiteSurround(img.data, W, H)
    octx.putImageData(img, 0, 0)
    return { kind: 'hook', url: out.toDataURL('image/png'), drawing: hook, hash: averageHash(octx, W, H) }
  }

  // Join strokes that are close together, then find connected groups.
  const reach = Math.max(2, Math.round(Math.max(cw, ch) * 0.025))
  const grown = dilate(ink, cw, ch, reach)
  const label = new Int32Array(cw * ch).fill(-1)
  const groups: { count: number; x0: number; y0: number; x1: number; y1: number }[] = []
  const queue: number[] = []
  for (let start = 0; start < cw * ch; start += 1) {
    if (!grown[start] || label[start] !== -1) continue
    const g = { count: 0, x0: cw, y0: ch, x1: 0, y1: 0 }
    label[start] = groups.length
    queue.length = 0
    queue.push(start)
    while (queue.length) {
      const at = queue.pop() as number
      const x = at % cw
      const y = (at - x) / cw
      if (ink[at]) g.count += 1
      g.x0 = Math.min(g.x0, x)
      g.y0 = Math.min(g.y0, y)
      g.x1 = Math.max(g.x1, x)
      g.y1 = Math.max(g.y1, y)
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue
        const n = ny * cw + nx
        if (grown[n] && label[n] === -1) {
          label[n] = groups.length
          queue.push(n)
        }
      }
    }
    groups.push(g)
  }
  if (!groups.length) return null

  // The main drawing is the biggest group; keep groups that sit inside or right next to it.
  const size = (g: (typeof groups)[number]) => (g.x1 - g.x0) * (g.y1 - g.y0) + g.count
  const main = groups.reduce((a, b) => (size(b) > size(a) ? b : a))
  const margin = reach * 2
  const keep = groups.map(
    (g) =>
      g === main ||
      (g.x0 >= main.x0 - margin && g.x1 <= main.x1 + margin && g.y0 >= main.y0 - margin && g.y1 <= main.y1 + margin),
  )
  let x0 = cw
  let y0 = ch
  let x1 = 0
  let y1 = 0
  groups.forEach((g, i) => {
    if (!keep[i]) return
    x0 = Math.min(x0, g.x0)
    y0 = Math.min(y0, g.y0)
    x1 = Math.max(x1, g.x1)
    y1 = Math.max(y1, g.y1)
  })
  // Grown cells reach past the real ink; bring the box back in.
  x0 = Math.max(0, x0 + reach - 1)
  y0 = Math.max(0, y0 + reach - 1)
  x1 = Math.min(cw - 1, x1 - reach + 1)
  y1 = Math.min(ch - 1, y1 - reach + 1)
  if (x1 - x0 < 8 || y1 - y0 < 8) return null

  // Ink along the picture's edge means the drawing (or text) continues outside it.
  let touching = 0
  for (let cy = 0; cy < ch; cy += 1) {
    for (let cx = 0; cx < cw; cx += 1) {
      if (cx > 0 && cy > 0 && cx < cw - 1 && cy < ch - 1) continue
      const c = cy * cw + cx
      if (ink[c] && label[c] !== -1 && keep[label[c]]) touching += 1
    }
  }
  const cutOff = touching > 4

  // Share of the ink that belongs to long strokes. Drawings are made of long lines;
  // text is made of many small letters.
  const longShare = strokeShare(ink, cw, ch, x0, y0, x1, y1)

  // Copy the kept drawing with a transparent background.
  const pad = 6
  const ox = x0 * cell
  const oy = y0 * cell
  const ow = Math.min(W, (x1 + 1) * cell) - ox
  const oh = Math.min(H, (y1 + 1) * cell) - oy
  const out = document.createElement('canvas')
  out.width = ow + pad * 2
  out.height = oh + pad * 2
  const octx = out.getContext('2d')
  if (!octx) return null
  const outImg = octx.createImageData(out.width, out.height)
  const o = outImg.data
  let colour = 0
  let dark = 0
  let kept = 0
  for (let y = 0; y < oh; y += 1) {
    for (let x = 0; x < ow; x += 1) {
      const gx = ox + x
      const gy = oy + y
      const c = Math.floor(gy / cell) * cw + Math.floor(gx / cell)
      if (label[c] === -1 || !keep[label[c]]) continue
      const i = (gy * W + gx) * 4
      const r = px[i]
      const g = px[i + 1]
      const b = px[i + 2]
      const lo = Math.min(r, g, b)
      const hi = Math.max(r, g, b)
      // Paper white and light grey fade out; coloured strokes and dark text stay solid.
      const alpha = hi - lo > 45 ? Math.min(1, (250 - lo) / 80) : Math.min(1, (238 - lo) / 70)
      if (alpha <= 0) continue
      const j = ((y + pad) * out.width + (x + pad)) * 4
      o[j] = r
      o[j + 1] = g
      o[j + 2] = b
      o[j + 3] = Math.round(alpha * 255)
      if (isInk(r, g, b)) {
        kept += 1
        if (hi - lo > 70) colour += 1
        else if (hi < 110) dark += 1
      }
    }
  }
  if (!kept) return null
  octx.putImageData(outImg, 0, 0)

  const colourShare = colour / kept
  const darkShare = dark / kept
  // Line drawings leave most of their box empty; photos and screenshots fill it.
  const density = kept / (ow * oh)
  // Text lines: dark ink spread in thin rows across the full width.
  const aspect = ow / oh
  const notDrawing =
    density > 0.28 ||
    aspect > 2.4 ||
    aspect < 0.42 ||
    longShare < 0.5 ||
    (darkShare > 0.45 && colourShare < 0.3) ||
    colourShare < 0.12

  return {
    kind: cutOff || notDrawing ? 'none' : 'drawing',
    url: out.toDataURL('image/png'),
    drawing: colourShare - darkShare * 0.5 + longShare,
    hash: averageHash(octx, out.width, out.height),
  }
}

/**
 * A cartoon, comic, illustration or real-life photo: the picture is well filled with colour,
 * in more than one hue, and is not a block of text. Returns a score above 0, or 0 when it is not one.
 */
function hookPicture(px: Uint8ClampedArray, w: number, h: number, inkPixels: number) {
  const fill = inkPixels / (w * h)
  if (fill < 0.3) return 0
  const hues = new Array(12).fill(0)
  let coloured = 0
  let dark = 0
  let samples = 0
  for (let i = 0; i < px.length; i += 4 * 5) {
    const r = px[i]
    const g = px[i + 1]
    const b = px[i + 2]
    const hi = Math.max(r, g, b)
    const lo = Math.min(r, g, b)
    samples += 1
    if (hi < 90) dark += 1
    if (hi - lo < 50 || hi < 70) continue
    coloured += 1
    let hue: number
    if (hi === r) hue = ((g - b) / (hi - lo) + 6) % 6
    else if (hi === g) hue = (b - r) / (hi - lo) + 2
    else hue = (r - g) / (hi - lo) + 4
    hues[Math.floor(hue * 2) % 12] += 1
  }
  if (!samples || !coloured) return 0
  const colourShare = coloured / samples
  const variety = hues.filter((n) => n / coloured > 0.04).length
  const darkShare = dark / samples
  if (colourShare < 0.2 || variety < 2 || darkShare > 0.6) return 0
  return colourShare + variety / 12
}

/**
 * Cartoons on a white page: makes the white around the character transparent (flood fill from
 * the edges), so it looks like a sticker. White inside the character stays. Photos are left alone.
 */
function clearWhiteSurround(px: Uint8ClampedArray, w: number, h: number) {
  const white = (i: number) => Math.min(px[i], px[i + 1], px[i + 2]) > 228
  let border = 0
  let whiteBorder = 0
  for (let x = 0; x < w; x += 1) {
    for (const y of [0, h - 1]) {
      border += 1
      if (white((y * w + x) * 4)) whiteBorder += 1
    }
  }
  for (let y = 0; y < h; y += 1) {
    for (const x of [0, w - 1]) {
      border += 1
      if (white((y * w + x) * 4)) whiteBorder += 1
    }
  }
  if (whiteBorder / border < 0.6) return

  const seen = new Uint8Array(w * h)
  const stack: number[] = []
  const push = (x: number, y: number) => {
    const at = y * w + x
    if (seen[at] || !white(at * 4)) return
    seen[at] = 1
    stack.push(at)
  }
  for (let x = 0; x < w; x += 1) {
    push(x, 0)
    push(x, h - 1)
  }
  for (let y = 0; y < h; y += 1) {
    push(0, y)
    push(w - 1, y)
  }
  while (stack.length) {
    const at = stack.pop() as number
    px[at * 4 + 3] = 0
    const x = at % w
    const y = (at - x) / w
    if (x > 0) push(x - 1, y)
    if (x < w - 1) push(x + 1, y)
    if (y > 0) push(x, y - 1)
    if (y < h - 1) push(x, y + 1)
  }
}

/** Fraction of ink cells inside the box that belong to strokes at least 18% as long as the box. */
function strokeShare(ink: Uint8Array, w: number, _h: number, x0: number, y0: number, x1: number, y1: number) {
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  const minLen = Math.max(bw, bh) * 0.18
  const seen = new Uint8Array(bw * bh)
  const stack: number[] = []
  let total = 0
  let long = 0
  for (let sy = 0; sy < bh; sy += 1) {
    for (let sx = 0; sx < bw; sx += 1) {
      const start = sy * bw + sx
      if (seen[start] || !ink[(y0 + sy) * w + x0 + sx]) continue
      seen[start] = 1
      stack.length = 0
      stack.push(start)
      let count = 0
      let ax = bw
      let ay = bh
      let bx = 0
      let by = 0
      while (stack.length) {
        const at = stack.pop() as number
        const x = at % bw
        const y = (at - x) / bw
        count += 1
        ax = Math.min(ax, x)
        ay = Math.min(ay, y)
        bx = Math.max(bx, x)
        by = Math.max(by, y)
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue
            const n = ny * bw + nx
            if (!seen[n] && ink[(y0 + ny) * w + x0 + nx]) {
              seen[n] = 1
              stack.push(n)
            }
          }
        }
      }
      total += count
      if (Math.max(bx - ax, by - ay) + 1 >= minLen) long += count
    }
  }
  return total ? long / total : 0
}

function dilate(src: Uint8Array, w: number, h: number, r: number) {
  const tmp = new Uint8Array(w * h)
  for (let y = 0; y < h; y += 1) {
    let last = -Infinity
    for (let x = 0; x < w; x += 1) {
      if (src[y * w + x]) last = x
      if (x - last <= r) tmp[y * w + x] = 1
    }
    last = Infinity
    for (let x = w - 1; x >= 0; x -= 1) {
      if (src[y * w + x]) last = x
      if (last - x <= r) tmp[y * w + x] = 1
    }
  }
  const out = new Uint8Array(w * h)
  for (let x = 0; x < w; x += 1) {
    let last = -Infinity
    for (let y = 0; y < h; y += 1) {
      if (tmp[y * w + x]) last = y
      if (y - last <= r) out[y * w + x] = 1
    }
    last = Infinity
    for (let y = h - 1; y >= 0; y -= 1) {
      if (tmp[y * w + x]) last = y
      if (last - y <= r) out[y * w + x] = 1
    }
  }
  return out
}

/** 8 × 8 fingerprint, so the same figure from two pages is only used once. */
function averageHash(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const small = document.createElement('canvas')
  small.width = 8
  small.height = 8
  const sctx = small.getContext('2d')
  if (!sctx) return []
  sctx.fillStyle = '#fff'
  sctx.fillRect(0, 0, 8, 8)
  sctx.drawImage(ctx.canvas, 0, 0, w, h, 0, 0, 8, 8)
  const d = sctx.getImageData(0, 0, 8, 8).data
  const values: number[] = []
  for (let i = 0; i < d.length; i += 4) values.push(d[i] + d[i + 1] + d[i + 2])
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  return values.map((v) => v < mean)
}

function hashDistance(a: boolean[], b: boolean[]) {
  if (a.length !== b.length) return 64
  let d = 0
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) d += 1
  return d
}
