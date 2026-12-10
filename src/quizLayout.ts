import { GlobalWorkerOptions, getDocument, type PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { QuizBlock, QuizPlan } from './pdfDesign'

GlobalWorkerOptions.workerSrc = workerUrl

/** Quizzes are short: only files with this many pages or fewer get the quiz layout. */
export const QUIZ_MAX_PAGES = 2

const QUIZ_WORD = /\b(quiz|exam|test)\b|كويز|امتحان|اختبار/i
const RENDER_SCALE = 1.5

type Line = {
  text: string
  x0: number
  x1: number
  top: number
  bottom: number
  size: number
  /** Where more question numbers start on the same line, for questions set side by side. */
  cols?: number[]
  /** The question numbers printed on this line ("1." at the start, more for side-by-side questions). */
  nums?: Num[]
}

/** A printed question number and where it sits, in points from the top-left corner. */
type Num = { text: string; x0: number; x1: number; top: number; bottom: number }

/** The number at the start of a piece of text, with the share of the piece's width it takes. */
function numberIn(part: Line, pattern: RegExp): Num | null {
  const m = part.text.match(pattern)
  if (!m) return null
  const digits = m[0].match(/\d+/)?.[0] ?? ''
  const share = part.text.length ? m[0].trimEnd().length / part.text.length : 1
  return { text: digits, x0: part.x0, x1: part.x0 + (part.x1 - part.x0) * share, top: part.top, bottom: part.bottom }
}

/** Whether a file name says it is a quiz. */
export function namedLikeQuiz(name: string) {
  return QUIZ_WORD.test(name.replace(/[_-]+/g, ' '))
}

/**
 * Reads a short quiz and cuts it into blocks: section headings and questions, each with the
 * blank space that followed it. Header lines (title, Name / Date) and page numbers are left out,
 * as the new layout draws its own. Returns null when the file does not look like a quiz.
 */
export async function measureQuiz(data: ArrayBuffer, fileName: string): Promise<QuizPlan | null> {
  const task = getDocument({ data: new Uint8Array(data.slice(0)) })
  const pdf = await task.promise
  try {
    if (pdf.numPages > QUIZ_MAX_PAGES) return null
    const pages: PDFPageProxy[] = []
    for (let n = 1; n <= pdf.numPages; n += 1) pages.push(await pdf.getPage(n))
    if (pages.some((p) => p.rotate % 360 !== 0)) return null

    const lines = await Promise.all(pages.map(pageLines))
    const top = lines[0].filter((l) => l.top < pageHeight(pages[0]) * 0.22)
    const titleAt = top.findIndex((l) => QUIZ_WORD.test(l.text) && l.text.length < 50)
    const sourceTitle = titleAt >= 0 ? top[titleAt].text : ''
    // A short line above the title is usually the grade ("Prep 1 Mathematics"); one below, the topic.
    const above = titleAt > 0 && top[titleAt - 1].text.length <= 40 ? top[titleAt - 1].text : ''
    const below = top[titleAt + 1]
    const subtitle =
      titleAt >= 0 && below && !NAME_LINE.test(below.text) && below.text.length <= 60 && !QUESTION_START.test(below.text)
        ? below.text
        : ''
    if (!namedLikeQuiz(fileName) && !sourceTitle) return null

    const blocks: QuizBlock[] = []
    for (let i = 0; i < pages.length; i += 1) {
      blocks.push(...(await pageBlocks(pages[i], i, lines[i], sourceTitle)))
    }
    const questions = blocks.filter((b) => b.kind === 'question')
    if (questions.length < 2) return null

    // A time ("15-20 minutes") on the title line goes with the topic.
    const time = sourceTitle.match(TIME)?.[0] ?? ''
    const kicker = [above, kickerFrom(sourceTitle.replace(TIME, ''))].filter(Boolean).join(' · ')
    const sub = [subtitle, time].filter(Boolean).join(' · ')
    return { title: quizTitle(fileName, sourceTitle.replace(TIME, '').trim()), kicker, subtitle: sub, blocks }
  } finally {
    await task.destroy()
  }
}

function pageHeight(page: PDFPageProxy) {
  return page.view[3] - page.view[1]
}

/** Text lines of a page in PDF points, measured from the top-left corner. */
async function pageLines(page: PDFPageProxy): Promise<Line[]> {
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const items: Line[] = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
    const size = Math.max(3, Math.hypot(item.transform[2], item.transform[3]))
    items.push({ text: item.str, x0: x, x1: x + Math.max(1, item.width), top: y - size * 0.8, bottom: y + size * 0.22, size })
  }
  const rows: (Line & { parts: Line[] })[] = []
  for (const it of items.sort((a, b) => b.size - a.size || a.bottom - b.bottom)) {
    // Bigger pieces first, so small superscripts join the line they sit on.
    const row = rows.find((r) => it.bottom > r.top + r.size * 0.25 && it.top < r.bottom - r.size * 0.25 && Math.abs(r.bottom - it.bottom) < r.size * 0.6)
    if (row) {
      row.parts.push(it)
      row.x0 = Math.min(row.x0, it.x0)
      row.x1 = Math.max(row.x1, it.x1)
      row.top = Math.min(row.top, it.top)
      row.bottom = Math.max(row.bottom, it.bottom)
      row.size = Math.max(row.size, it.size)
    } else rows.push({ ...it, parts: [it] })
  }
  return rows
    .map(({ parts, ...r }) => {
      // Join the pieces from left to right.
      let text = ''
      let x1 = -Infinity
      const cols: number[] = []
      const nums: Num[] = []
      for (const part of parts.sort((a, b) => a.x0 - b.x0)) {
        if (!text) {
          const first = numberIn(part, QUESTION_START)
          if (first) nums.push(first)
        } else if (part.x0 > r.x0 + 60 && SIDE_NUMBER.test(part.text) && part.x0 - x1 > 4) {
          cols.push(part.x0)
          const side = numberIn(part, SIDE_NUMBER)
          if (side) nums.push(side)
        }
        text += (text && part.x0 - x1 > 1 ? ' ' : '') + part.text
        x1 = part.x1
      }
      return { ...r, text: text.replace(/\s+/g, ' ').trim(), cols, nums }
    })
    .sort((a, b) => a.top - b.top)
}

const SIDE_NUMBER = /^\(?\d{1,2}\s*[.)](\s|$)/
const QUESTION_START = /^\(?\d{1,2}\s*[.)-]\s*/
const HEADING_WORDS = /^([a-e][.)]\s*)?(part|section|multiple|choose|written|response|show your|answer the|essay|questions?)\b/i
const NAME_LINE = /\b(name|student)\b/i
const PAGE_NUMBER = /^(page\s*)?\d{1,3}(\s*(of|\/)\s*\d{1,3})?$/i
const TIME = /\d{1,3}\s*([-–]\s*\d{1,3}\s*)?(min(ute)?s?|mins?)\b/i
const FOOTER = /\b\d{1,2}\s*(of|\/)\s*\d{1,2}\s*$|turn over|\bpage\s*\d/i
const CHOICE = /(?:^|\s|\))\(?([a-dA-D])\s*[.)]\s*\S/g

async function pageBlocks(page: PDFPageProxy, pageIndex: number, lines: Line[], sourceTitle: string): Promise<QuizBlock[]> {
  const [vx0, , , vy1] = page.view
  const width = page.view[2] - vx0
  const height = pageHeight(page)

  // Header: the quiz title and the Name / Class / Date line, with everything above them.
  let headerBottom = 0
  for (const line of lines) {
    if (line.top > height * 0.3) break
    const isTitle = (sourceTitle && line.text === sourceTitle) || (QUIZ_WORD.test(line.text) && line.text.length < 50)
    if (isTitle || NAME_LINE.test(line.text)) headerBottom = line.bottom + 2
  }
  // Footer: a page number ("2", "1 of 2", "Turn over…") near the bottom, and anything under it.
  let footerTop = height
  for (const line of lines) {
    if (line.top > height * 0.88 && (PAGE_NUMBER.test(line.text) || FOOTER.test(line.text)))
      footerTop = Math.min(footerTop, line.top - 2)
  }
  const body = lines.filter((l) => l.top >= headerBottom && l.bottom <= footerTop)
  if (!body.length) return []

  const minX = Math.min(...body.map((l) => l.x0))
  const sizes = body.map((l) => l.size).sort((a, b) => a - b)
  const bodySize = sizes[Math.floor(sizes.length / 2)]

  type Start = { top: number; kind: 'heading' | 'question'; cols?: number[]; nums?: Num[] }

  const starts: Start[] = []
  for (const line of body) {
    const atMargin = line.x0 <= minX + 30
    if (!atMargin) continue
    if (QUESTION_START.test(line.text)) {
      // Take in pieces that stick up above the first line, like the top of a fraction.
      const above = body.filter(
        (l) => l !== line && l.top < line.top && l.bottom > line.top - line.size * 0.6 && l.x0 > line.x0 + 4,
      )
      starts.push({ top: Math.min(line.top, ...above.map((l) => l.top)), kind: 'question', cols: line.cols, nums: line.nums })
    } else if (
      line.text.length <= 60 &&
      countChoices(line.text) < 2 &&
      (line.size > bodySize * 1.12 || HEADING_WORDS.test(line.text))
    ) {
      // Lines of one heading ("Multiple Choice" + "Choose one answer…") stay together.
      const prev = starts[starts.length - 1]
      if (!prev || prev.kind !== 'heading') starts.push({ top: line.top, kind: 'heading' })
    }
  }

  // Render once to find where the ink is (text, drawings) and which rows are only ruled lines.
  const viewport = page.getViewport({ scale: RENDER_SCALE })
  const W = Math.ceil(viewport.width)
  const H = Math.ceil(viewport.height)
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return []
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, W, H)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise
  const pixels = ctx.getImageData(0, 0, W, H).data
  const ink = (x: number, y: number) => {
    const i = (y * W + x) * 4
    return Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 210
  }

  const px = (pt: number) => Math.round(pt * RENDER_SCALE)
  const inkRow = (y: number) => {
    for (let x = 0; x < W; x += 1) if (ink(x, y)) return true
    return false
  }
  // A question's picture or figure can reach above its number: move each start up to the blank row above.
  for (const s of starts) {
    let y = px(s.top)
    const limit = Math.max(px(headerBottom), y - px(30))
    while (y > limit && inkRow(y)) y -= 1
    s.top = y / RENDER_SCALE
  }
  type Region = { from: number; to: number; kind: 'heading' | 'question'; x0?: number; x1?: number; num?: Num }
  const regions: Region[] = []
  const firstStart = starts.length ? starts[0].top : footerTop
  // Something before the first numbered line (the rest of a question from the page before).
  if (firstStart - headerBottom > 12) regions.push({ from: headerBottom, to: firstStart - 2, kind: 'question' })
  starts.forEach((s, i) => {
    const next = i + 1 < starts.length ? starts[i + 1].top - 2 : footerTop
    const from = Math.max(headerBottom, s.top - 3)
    if (!s.cols?.length) {
      regions.push({ from, to: next, kind: s.kind, num: s.nums?.[0] })
      return
    }
    // Questions side by side: one block per question, each with its own column.
    const edges = [0, ...s.cols.map((c) => c - 4), width]
    for (let c = 0; c + 1 < edges.length; c += 1) {
      regions.push({ from, to: next, kind: 'question', x0: edges[c], x1: edges[c + 1], num: s.nums?.[c] })
    }
  })

  const out: QuizBlock[] = []
  for (const region of regions) {
    const y0 = Math.max(0, px(region.from))
    const y1 = Math.min(H - 1, px(region.to))
    if (y1 - y0 < 4) continue
    const xa = region.x0 === undefined ? 0 : Math.max(0, px(region.x0))
    const xb = region.x1 === undefined ? W : Math.min(W, px(region.x1))
    const rowInk = new Uint32Array(y1 - y0 + 1)
    for (let y = y0; y <= y1; y += 1) {
      let c = 0
      for (let x = xa; x < xb; x += 1) if (ink(x, y)) c += 1
      rowInk[y - y0] = c
    }
    // Runs of inked rows. A thin, wide run is a ruled line (an old answer line or a divider).
    const content: [number, number][] = []
    let y = 0
    while (y < rowInk.length) {
      if (!rowInk[y]) {
        y += 1
        continue
      }
      let end = y
      let widest = 0
      while (end < rowInk.length && rowInk[end]) {
        widest = Math.max(widest, rowInk[end])
        end += 1
      }
      const thin = end - y <= 6
      if (!(thin && widest > (xb - xa) * 0.15)) content.push([y, end - 1])
      y = end
    }
    if (!content.length) continue
    const top = y0 + content[0][0]
    const bottom = y0 + content[content.length - 1][1]
    let left = W
    let right = 0
    for (const [a, b] of content) {
      for (let yy = y0 + a; yy <= y0 + b; yy += 1) {
        for (let x = xa; x < xb; x += 1) {
          if (!ink(x, yy)) continue
          if (x < left) left = x
          if (x > right) right = x
        }
      }
    }
    const text = body
      .filter((l) => l.top >= region.from - 1 && l.bottom <= region.to + 1)
      .filter((l) => region.x0 === undefined || (l.x0 < (region.x1 ?? width) && l.x1 > region.x0))
      .map((l) => l.text)
      .join(' ')
    // "Written questions continued" only made sense at a page break of the original.
    if (region.kind === 'heading' && /continued/i.test(text)) continue
    const pad = 3
    const toPdfY = (py: number) => vy1 - py / RENDER_SCALE
    out.push({
      kind: region.kind,
      mcq: region.kind === 'question' && countChoices(text) >= 3,
      page: pageIndex,
      top: Math.min(vy1, toPdfY(top) + pad),
      bottom: toPdfY(bottom + 1) - pad,
      left: Math.max(vx0, vx0 + left / RENDER_SCALE - pad),
      right: Math.min(vx0 + width, vx0 + (right + 1) / RENDER_SCALE + pad),
      gap: Math.max(0, (y1 - bottom) / RENDER_SCALE),
      ownColumn: region.x0 !== undefined,
      number: region.num
        ? {
            text: region.num.text,
            left: vx0 + region.num.x0,
            right: vx0 + region.num.x1,
            top: vy1 - region.num.top,
            bottom: vy1 - region.num.bottom,
          }
        : undefined,
    })
  }
  return out
}

/** How many different choice letters (A–D or a–d) a piece of text has, e.g. "A. 2  B. 4  C. 6". */
function countChoices(text: string) {
  const letters = new Set<string>()
  for (const m of text.matchAll(CHOICE)) letters.add(m[1].toLowerCase())
  return letters.size
}

function quizTitle(fileName: string, sourceTitle: string) {
  const name = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (namedLikeQuiz(name) && name.length <= 40) return titleCase(name)
  return sourceTitle ? titleCase(sourceTitle) : 'Quiz'
}

/** The subject from the quiz's own title ("Mathematics Quiz" → "Mathematics"). */
function kickerFrom(sourceTitle: string) {
  return sourceTitle.replace(QUIZ_WORD, '').replace(/\s+/g, ' ').trim()
}

function titleCase(text: string) {
  return text
    .toLowerCase()
    .replace(/(^|\s)([a-z])/g, (_, space: string, c: string) => space + c.toUpperCase())
}
