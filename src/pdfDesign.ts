import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  StandardFonts,
  decodePDFRawStream,
  rgb,
  type PDFContext,
  type PDFFont,
  type PDFImage,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib'

export type PageTheme = 'light' | 'dark'

/** Part of a source page to keep, in PDF units (from the bottom-left corner). */
export type ContentBox = { left: number; bottom: number; right: number; top: number }

export type DesignOptions = {
  background: ArrayBuffer
  watermark?: ArrayBuffer | null
  /** Remove the large white box many note apps draw behind each page's content. */
  removeWhiteBox: boolean
  /** A full-page A4 JPEG cover, added before the pages or in place of page 1. */
  cover?: { jpeg: ArrayBuffer; replaceFirstPage: boolean } | null
  /**
   * For each source page, the box with its real content (page number and repeated footer left out).
   * The box is zoomed to fill the template's white area. A missing entry uses the whole page.
   */
  contentBoxes?: (ContentBox | null)[]
  /** Print "Page N" in the footer, left of the template's year. */
  pageNumbers?: { theme: PageTheme } | null
  /** A quiz cut into questions: laid out again on two pages with answer lines (no cover). */
  quiz?: { plan: QuizPlan; theme: PageTheme } | null
  onProgress?: (done: number, total: number) => void
}

/** One part of a quiz: a section heading or a question, in PDF units of its source page. */
export type QuizBlock = {
  kind: 'heading' | 'question'
  /** A multiple-choice question (it still gets lines for the steps). */
  mcq: boolean
  page: number
  top: number
  bottom: number
  left: number
  right: number
  /** Blank space (or old answer lines) that followed it in the original, in points. */
  gap: number
  /** One of several questions set side by side: cut to its own column. */
  ownColumn?: boolean
  /** The question's printed number and its box; it is covered and shown as a badge instead. */
  number?: { text: string; left: number; right: number; top: number; bottom: number }
}

export type QuizPlan = { title: string; kicker: string; subtitle?: string; blocks: QuizBlock[] }

export type DesignResult = {
  bytes: Uint8Array
  pages: number
  whiteBoxesRemoved: number
}

/** A4 in PDF points. */
export const A4 = { width: 595.28, height: 841.89 }

/**
 * The white writing area of the template, as fractions of the page
 * (measured on the 1107 × 1600 px template image).
 */
export const SAFE_AREA = {
  left: 40 / 1107,
  right: 1068 / 1107,
  top: 172 / 1600,
  bottom: 1448 / 1600,
}

const WATERMARK_WIDTH = 340
const WATERMARK_OPACITY = 0.07

/** Zoom limit compared with fitting the whole page, so a nearly empty page is not blown up. */
const MAX_ZOOM = 1.8

/**
 * The page number sits left of the divider before the template's year ("Page 5 | 2027"),
 * measured on the 1107 × 1600 px template image: divider at x 810, year text from y 1519 to 1543.
 */
const PAGE_NUMBER = {
  right: 790 / 1107,
  baseline: 1543 / 1600,
  capHeight: 24 / 1600,
  colour: { light: rgb(0.086, 0.306, 0.498), dark: rgb(0.49, 0.682, 0.953) },
}

export async function countPdfPages(data: ArrayBuffer): Promise<number> {
  const doc = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false })
  return doc.getPageCount()
}

export async function designPdf(source: ArrayBuffer, options: DesignOptions): Promise<DesignResult> {
  const src = await PDFDocument.load(source, { ignoreEncryption: true, updateMetadata: false })
  const srcPages = src.getPages()

  let whiteBoxesRemoved = 0
  if (options.removeWhiteBox) {
    for (const page of srcPages) {
      const { width, height } = page.getSize()
      if (stripWhiteBox(src.context, page.node, width, height, 0)) whiteBoxesRemoved += 1
    }
  }

  const out = await PDFDocument.create()
  const background = await out.embedJpg(options.background)
  const watermark = options.watermark ? await out.embedPng(options.watermark) : null

  if (options.quiz) {
    await layoutQuiz(out, srcPages, options.quiz.plan, options.quiz.theme, background, watermark, options)
    out.setTitle(options.quiz.plan.title)
    out.setProducer('Tayeh Design and Print')
    const bytes = await out.save({ useObjectStreams: true })
    return { bytes, pages: out.getPageCount(), whiteBoxesRemoved }
  }

  const firstKept = options.cover?.replaceFirstPage && srcPages.length > 1 ? 1 : 0
  const keptPages = srcPages.slice(firstKept)
  const boxes = keptPages.map((page, i) => usableBox(options.contentBoxes?.[firstKept + i], page.getSize()))
  const embedded = await out.embedPages(
    keptPages,
    boxes.map((box) => box ?? undefined),
  )
  const numberFont = options.pageNumbers ? await out.embedFont(StandardFonts.HelveticaBold) : null
  const labelFont = options.pageNumbers ? await out.embedFont(StandardFonts.Helvetica) : null

  if (options.cover) {
    const coverImage = await out.embedJpg(options.cover.jpeg)
    out.addPage([A4.width, A4.height]).drawImage(coverImage, {
      x: 0,
      y: 0,
      width: A4.width,
      height: A4.height,
    })
  }

  const areaX = SAFE_AREA.left * A4.width
  const areaW = (SAFE_AREA.right - SAFE_AREA.left) * A4.width
  const areaTop = A4.height - SAFE_AREA.top * A4.height
  const areaH = (SAFE_AREA.bottom - SAFE_AREA.top) * A4.height
  const areaY = areaTop - areaH

  embedded.forEach((content, index) => {
    const page = out.addPage([A4.width, A4.height])
    decoratePage(page, background, watermark)

    const box = boxes[index]
    const full = keptPages[index].getSize()
    const fitWhole = Math.min(areaW / full.width, areaH / full.height)
    const scale = Math.min(areaW / content.width, areaH / content.height, box ? fitWhole * MAX_ZOOM : Infinity)
    const w = content.width * scale
    const h = content.height * scale
    page.drawPage(content, {
      x: areaX + (areaW - w) / 2,
      // A cropped page starts at the top of the white area; a whole page is centred as before.
      y: box ? areaTop - h - Math.min(6, (areaH - h) / 2) : areaY + (areaH - h) / 2,
      xScale: scale,
      yScale: scale,
    })

    if (options.pageNumbers && numberFont && labelFont) {
      drawPageNumber(page, out.getPageCount(), options.pageNumbers.theme, numberFont, labelFont)
    }
    options.onProgress?.(index + 1, embedded.length)
  })

  out.setTitle(src.getTitle() ?? 'Designed pages')
  out.setProducer('Tayeh Design and Print')
  const bytes = await out.save({ useObjectStreams: true })
  return { bytes, pages: out.getPageCount(), whiteBoxesRemoved }
}

const AREA = {
  x: SAFE_AREA.left * A4.width,
  w: (SAFE_AREA.right - SAFE_AREA.left) * A4.width,
  top: A4.height - SAFE_AREA.top * A4.height,
  h: (SAFE_AREA.bottom - SAFE_AREA.top) * A4.height,
}

/** Template background and the faint logo in the middle of the white area. */
function decoratePage(page: PDFPage, background: PDFImage, watermark: PDFImage | null) {
  page.drawImage(background, { x: 0, y: 0, width: A4.width, height: A4.height })
  if (!watermark) return
  const w = WATERMARK_WIDTH
  const h = (w * watermark.height) / watermark.width
  page.drawImage(watermark, {
    x: AREA.x + (AREA.w - w) / 2,
    y: AREA.top - AREA.h + (AREA.h - h) / 2,
    width: w,
    height: h,
    opacity: WATERMARK_OPACITY,
  })
}

function drawPageNumber(page: PDFPage, n: number, theme: PageTheme, numberFont: PDFFont, labelFont: PDFFont) {
  const text = String(n)
  const size = (PAGE_NUMBER.capHeight * A4.height) / 0.72
  const labelSize = size * 0.62
  const colour = PAGE_NUMBER.colour[theme]
  const right = PAGE_NUMBER.right * A4.width
  const baseline = A4.height - PAGE_NUMBER.baseline * A4.height
  const numberWidth = numberFont.widthOfTextAtSize(text, size)
  const label = 'Page'
  const labelWidth = labelFont.widthOfTextAtSize(label, labelSize)
  page.drawText(text, { x: right - numberWidth, y: baseline, size, font: numberFont, color: colour })
  page.drawText(label, {
    x: right - numberWidth - labelWidth - size * 0.25,
    y: baseline,
    size: labelSize,
    font: labelFont,
    color: colour,
    opacity: 0.85,
  })
}

/* ------------------------------------------------------------------ */
/* Quiz layout                                                         */
/* ------------------------------------------------------------------ */

const QUIZ = {
  /** Pages a quiz is fitted into. */
  pages: 2,
  /** Space between answer lines, in points (real writing size, never scaled down). */
  line: 20,
  /** Lines at least: multiple choice gets room for the steps, other questions more. */
  minLines: { mcq: 2, written: 3 },
  header: 66,
  /** Room at the left of each card for the question-number badge. */
  badge: 24,
  gap: 7,
  padX: 10,
  padY: 7,
  maxScale: 1.5,
  minScale: 0.5,
  colours: {
    light: {
      ink: rgb(0.086, 0.306, 0.498),
      soft: rgb(0.39, 0.52, 0.66),
      card: rgb(1, 1, 1),
      cardOpacity: 0.72,
      border: rgb(0.78, 0.85, 0.93),
      line: rgb(0.55, 0.64, 0.74),
      accent: rgb(0.2, 0.48, 0.85),
    },
    // The white writing area looks the same on the dark template, so the colours do too.
    dark: {
      ink: rgb(0.086, 0.306, 0.498),
      soft: rgb(0.39, 0.52, 0.66),
      card: rgb(1, 1, 1),
      cardOpacity: 0.85,
      border: rgb(0.72, 0.8, 0.9),
      line: rgb(0.55, 0.64, 0.74),
      accent: rgb(0.2, 0.48, 0.85),
    },
  },
}

/** The quiz column: inside the white area, clear of the dots on the template's left edge. */
const QA = { x: AREA.x + 14, w: AREA.w - 20 }

type Placed = { block: number; page: number; y: number; contentH: number; answer: number }

async function layoutQuiz(
  out: PDFDocument,
  srcPages: PDFPage[],
  plan: QuizPlan,
  theme: PageTheme,
  background: PDFImage,
  watermark: PDFImage | null,
  options: DesignOptions,
) {
  const blocks = plan.blocks
  // One column for all questions, so they line up and share one scale.
  const left = Math.min(...blocks.map((b) => b.left))
  // A question cut from a side-by-side pair counts by its own width.
  const right = Math.max(...blocks.map((b) => (b.ownColumn ? left + (b.right - b.left) : b.right)))
  const embedded = await out.embedPages(
    blocks.map((b) => srcPages[b.page]),
    blocks.map((b) =>
      b.ownColumn
        ? { left: b.left, right: b.right, bottom: b.bottom, top: b.top }
        : { left, right, bottom: b.bottom, top: b.top },
    ),
  )
  const colours = QUIZ.colours[theme]
  const bold = await out.embedFont(StandardFonts.HelveticaBold)
  const regular = await out.embedFont(StandardFonts.Helvetica)

  const innerW = QA.w - 2 * QUIZ.padX - 6 - QUIZ.badge
  const widest = Math.min(QUIZ.maxScale, innerW / (right - left))
  const minAnswer = (b: QuizBlock) =>
    b.kind === 'heading' ? 0 : QUIZ.line * (b.mcq ? QUIZ.minLines.mcq : QUIZ.minLines.written) + 4
  const frame = (b: QuizBlock) => (b.kind === 'heading' ? 2 : 2 * QUIZ.padY)

  /** Places the blocks top to bottom at one scale; a heading never ends a page. */
  function pack(scale: number): Placed[] {
    const placed: Placed[] = []
    let page = 0
    let y = AREA.top - QUIZ.header
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i]
      const contentH = (b.top - b.bottom) * scale
      const need = contentH + frame(b) + minAnswer(b)
      const floor = AREA.top - AREA.h
      let keep = need
      if (b.kind === 'heading' && i + 1 < blocks.length) {
        const n = blocks[i + 1]
        keep += QUIZ.gap + (n.top - n.bottom) * scale + frame(n) + minAnswer(n)
      }
      if (y - keep < floor && y < AREA.top - (page === 0 ? QUIZ.header : 0) - 1) {
        page += 1
        y = AREA.top
      }
      placed.push({ block: i, page, y, contentH, answer: minAnswer(b) })
      y -= need + QUIZ.gap
    }
    return placed
  }

  let scale = widest
  let placed = pack(scale)
  while (placed[placed.length - 1].page >= QUIZ.pages && scale > QUIZ.minScale) {
    scale *= 0.96
    placed = pack(scale)
  }
  const pageCount = placed[placed.length - 1].page + 1

  // Share the space left on each page out as more answer lines, more where the original left more room.
  for (let p = 0; p < pageCount; p += 1) {
    const onPage = placed.filter((x) => x.page === p)
    const last = onPage[onPage.length - 1]
    const lastB = blocks[last.block]
    const used = AREA.top - (last.y - last.contentH - frame(lastB) - last.answer)
    const spare = AREA.h - used
    const questions = onPage.filter((x) => blocks[x.block].kind === 'question')
    if (spare <= 0 || !questions.length) continue
    const weights = questions.map((x) => {
      const b = blocks[x.block]
      return Math.max(0, b.gap * scale - x.answer) + (b.mcq ? QUIZ.line * 0.6 : QUIZ.line * 2)
    })
    const total = weights.reduce((a, w) => a + w, 0)
    let shift = 0
    for (const x of onPage) {
      x.y -= shift
      const qi = questions.indexOf(x)
      if (qi < 0) continue
      const extra = (spare * weights[qi]) / total
      x.answer += extra
      shift += extra
    }
  }

  const pages: PDFPage[] = []
  for (let p = 0; p < pageCount; p += 1) {
    const page = out.addPage([A4.width, A4.height])
    decoratePage(page, background, watermark)
    pages.push(page)
  }
  drawQuizHeader(pages[0], plan, colours, bold, regular)

  placed.forEach((x, i) => {
    const b = blocks[x.block]
    const page = pages[x.page]
    const content = embedded[x.block]
    if (b.kind === 'heading') {
      page.drawPage(content, { x: QA.x + QUIZ.padX, y: x.y - 1 - x.contentH, xScale: scale, yScale: scale })
    } else {
      const h = x.contentH + 2 * QUIZ.padY + x.answer
      roundedBox(page, QA.x, x.y - h, QA.w, h, 7, colours)
      page.drawRectangle({ x: QA.x, y: x.y - h + 7, width: 3, height: h - 14, color: colours.accent })
      const cx = QA.x + QUIZ.padX + 6 + QUIZ.badge
      const cy = x.y - QUIZ.padY - x.contentH
      page.drawPage(content, { x: cx, y: cy, xScale: scale, yScale: scale })
      if (b.number) {
        // Cover the printed number and show it as a badge in the card's margin.
        const n = b.number
        const cropLeft = b.ownColumn ? b.left : left
        page.drawRectangle({
          x: cx + (n.left - cropLeft) * scale - 1.5,
          y: cy + (n.bottom - b.bottom) * scale - 1.5,
          width: (n.right - n.left) * scale + 3,
          height: (n.top - n.bottom) * scale + 3,
          color: rgb(1, 1, 1),
        })
        const size = 18
        const bx = QA.x + QUIZ.padX + 4
        const by = Math.min(x.y - QUIZ.padY - size, cy + ((n.top + n.bottom) / 2 - b.bottom) * scale - size / 2)
        badge(page, bx, by, size, n.text, colours, bold)
      }
      // Dashed answer lines, at real writing size.
      const lines = Math.floor((x.answer - 4) / QUIZ.line)
      const top = x.y - QUIZ.padY - x.contentH - 2
      for (let n = 1; n <= lines; n += 1) {
        const ly = top - n * QUIZ.line
        page.drawLine({
          start: { x: QA.x + QUIZ.padX + 6, y: ly },
          end: { x: QA.x + QA.w - QUIZ.padX, y: ly },
          thickness: 0.7,
          color: colours.line,
          dashArray: [4, 3],
          opacity: 0.9,
        })
      }
    }
    options.onProgress?.(i + 1, placed.length)
  })

  if (options.pageNumbers) pages.forEach((page, i) => drawPageNumber(page, i + 1, theme, bold, regular))
}

type QuizColours = (typeof QUIZ.colours)['light']

/** A rounded square in the accent colour with the question number in white. */
function badge(page: PDFPage, x: number, y: number, size: number, text: string, c: QuizColours, font: PDFFont) {
  const r = 5
  const path = `M ${r} 0 H ${size - r} Q ${size} 0 ${size} ${r} V ${size - r} Q ${size} ${size} ${size - r} ${size} H ${r} Q 0 ${size} 0 ${size - r} V ${r} Q 0 0 ${r} 0 Z`
  page.drawSvgPath(path, { x, y: y + size, color: c.accent })
  const fontSize = text.length > 1 ? 9.5 : 10.5
  const w = font.widthOfTextAtSize(text, fontSize)
  page.drawText(text, { x: x + (size - w) / 2, y: y + (size - fontSize * 0.7) / 2, size: fontSize, font, color: rgb(1, 1, 1) })
}

function roundedBox(page: PDFPage, x: number, y: number, w: number, h: number, r: number, c: QuizColours) {
  // SVG paths in pdf-lib run downwards from the given point, so start at the top-left corner.
  const path = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`
  page.drawSvgPath(path, {
    x,
    y: y + h,
    color: c.card,
    opacity: c.cardOpacity,
    borderColor: c.border,
    borderWidth: 0.8,
    borderOpacity: 1,
  })
}

function drawQuizHeader(page: PDFPage, plan: QuizPlan, c: QuizColours, bold: PDFFont, regular: PDFFont) {
  const x = QA.x + 4
  let y = AREA.top - 4
  const kicker = winAnsi(plan.kicker).toUpperCase()
  if (kicker) {
    y -= 9
    page.drawText(kicker.split('').join(' '), { x, y, size: 7.5, font: bold, color: c.soft })
  }
  const title = winAnsi(plan.title) || 'Quiz'
  y -= 22
  page.drawText(title, { x, y, size: 21, font: bold, color: c.ink })
  const subtitle = winAnsi(plan.subtitle ?? '')
  if (subtitle) {
    const size = 10
    const sx = x + bold.widthOfTextAtSize(title, 21) + 14
    const room = QA.x + QA.w - 4 - sx
    if (regular.widthOfTextAtSize(subtitle, size) <= room) {
      page.drawText(subtitle, { x: sx, y, size, font: regular, color: c.soft })
    }
  }

  // Name, ID and Mark on one row.
  const rowY = AREA.top - QUIZ.header + 12
  const fields: [string, number][] = [
    ['Name', 0.52],
    ['ID', 0.24],
    ['Mark', 0.24],
  ]
  let fx = x
  const total = QA.w - 8
  for (const [label, share] of fields) {
    const w = total * share
    page.drawText(label, { x: fx, y: rowY, size: 9.5, font: bold, color: c.ink })
    const lx = fx + bold.widthOfTextAtSize(label, 9.5) + 5
    const end = fx + w - 14
    page.drawLine({ start: { x: lx, y: rowY - 2 }, end: { x: end, y: rowY - 2 }, thickness: 0.8, color: c.line, dashArray: [4, 3] })
    if (label === 'Mark') {
      const slash = ' / '
      page.drawText(slash, { x: end - 30, y: rowY, size: 9.5, font: regular, color: c.soft })
    }
    fx += w
  }
}

/** The standard fonts only cover Western characters; leave out anything else. */
function winAnsi(text: string) {
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '').replace(/\s+/g, ' ').trim()
}

/** A content box worth using: inside the page and not tiny. Otherwise null (use the whole page). */
function usableBox(box: ContentBox | null | undefined, size: { width: number; height: number }): ContentBox | null {
  if (!box) return null
  const w = box.right - box.left
  const h = box.top - box.bottom
  if (!(w > size.width * 0.15 && h > size.height * 0.08)) return null
  return box
}

/* ------------------------------------------------------------------ */
/* White page box removal                                              */
/* ------------------------------------------------------------------ */

const NUM = String.raw`-?(?:\d+\.?\d*|\.\d+)`
const WHITE_FILL = new RegExp(
  String.raw`(?:^|\s)(?:1(?:\.0+)?\s+1(?:\.0+)?\s+1(?:\.0+)?\s+(?:sc|scn|rg)|1(?:\.0+)?\s+g)\s+` +
    String.raw`((?:(?:${NUM}\s+)+(?:m|l|c|v|y|re|h)\s+|h\s+)+)(f\*?)(?=\s|$)`,
  'g',
)

/**
 * Turns the first large white fill (at least half the width and 40% of the height of the page or form)
 * into an invisible path, so the background shows through.
 * Looks in the page content first, then in form XObjects up to three levels deep.
 */
function stripWhiteBox(
  context: PDFContext,
  node: PDFDict,
  width: number,
  height: number,
  depth: number,
): boolean {
  const contents = node.get(PDFName.of('Contents'))
  if (contents) {
    const refs: PDFObject[] = contents instanceof PDFArray ? contents.asArray() : [contents]
    for (const item of refs) {
      if (item instanceof PDFRef && replaceInStream(context, item, width, height)) return true
    }
  }
  return stripInXObjects(context, node, depth)
}

function stripInXObjects(context: PDFContext, owner: PDFDict, depth: number): boolean {
  if (depth > 3) return false
  const resources = context.lookupMaybe(owner.get(PDFName.of('Resources')), PDFDict)
  const xobjects = resources && context.lookupMaybe(resources.get(PDFName.of('XObject')), PDFDict)
  if (!xobjects) return false

  for (const [, value] of xobjects.entries()) {
    if (!(value instanceof PDFRef)) continue
    const stream = context.lookup(value)
    if (!(stream instanceof PDFRawStream)) continue
    if (stream.dict.get(PDFName.of('Subtype')) !== PDFName.of('Form')) continue

    const bbox = context.lookupMaybe(stream.dict.get(PDFName.of('BBox')), PDFArray)
    const nums = bbox?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0))
    if (nums && nums.length === 4) {
      const w = Math.abs(nums[2] - nums[0])
      const h = Math.abs(nums[3] - nums[1])
      if (replaceInStream(context, value, w, h)) return true
    }
    if (stripInXObjects(context, stream.dict, depth + 1)) return true
  }
  return false
}

function replaceInStream(context: PDFContext, ref: PDFRef, width: number, height: number): boolean {
  const stream = context.lookup(ref)
  if (!(stream instanceof PDFRawStream)) return false

  let decoded: Uint8Array
  try {
    decoded = decodePDFRawStream(stream).decode()
  } catch {
    return false
  }

  const text = latin1(decoded)
  WHITE_FILL.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WHITE_FILL.exec(text))) {
    const box = pathBounds(match[1])
    if (!box) continue
    if (box.w < width * 0.5 || box.h < height * 0.4) continue

    const fillAt = match.index + match[0].length - match[2].length
    const next = text.slice(0, fillAt) + 'n' + text.slice(fillAt + match[2].length)

    const replacement = context.flateStream(fromLatin1(next))
    for (const [key, val] of stream.dict.entries()) {
      const name = key.asString()
      if (name === '/Filter' || name === '/DecodeParms' || name === '/Length') continue
      replacement.dict.set(key, val)
    }
    context.assign(ref, replacement)
    return true
  }
  return false
}

function pathBounds(ops: string): { w: number; h: number } | null {
  const tokens = ops.trim().split(/\s+/)
  const xs: number[] = []
  const ys: number[] = []
  let stack: number[] = []
  for (const token of tokens) {
    const value = Number(token)
    if (!Number.isNaN(value) && token !== '') {
      stack.push(value)
      continue
    }
    if (token === 're' && stack.length >= 4) {
      const [x, y, w, h] = stack.slice(-4)
      xs.push(x, x + w)
      ys.push(y, y + h)
    } else {
      for (let i = 0; i + 1 < stack.length; i += 2) {
        xs.push(stack[i])
        ys.push(stack[i + 1])
      }
    }
    stack = []
  }
  if (!xs.length) return null
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
}

function latin1(bytes: Uint8Array): string {
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return out
}

function fromLatin1(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff
  return bytes
}
