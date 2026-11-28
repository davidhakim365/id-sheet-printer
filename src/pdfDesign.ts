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
  type PDFObject,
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
  onProgress?: (done: number, total: number) => void
}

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
    page.drawImage(background, { x: 0, y: 0, width: A4.width, height: A4.height })

    if (watermark) {
      const w = WATERMARK_WIDTH
      const h = (w * watermark.height) / watermark.width
      page.drawImage(watermark, {
        x: areaX + (areaW - w) / 2,
        y: areaY + (areaH - h) / 2,
        width: w,
        height: h,
        opacity: WATERMARK_OPACITY,
      })
    }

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
      const n = String(out.getPageCount())
      const size = (PAGE_NUMBER.capHeight * A4.height) / 0.72
      const labelSize = size * 0.62
      const colour = PAGE_NUMBER.colour[options.pageNumbers.theme]
      const right = PAGE_NUMBER.right * A4.width
      const baseline = A4.height - PAGE_NUMBER.baseline * A4.height
      const numberWidth = numberFont.widthOfTextAtSize(n, size)
      const label = 'Page'
      const labelWidth = labelFont.widthOfTextAtSize(label, labelSize)
      page.drawText(n, { x: right - numberWidth, y: baseline, size, font: numberFont, color: colour })
      page.drawText(label, {
        x: right - numberWidth - labelWidth - size * 0.25,
        y: baseline,
        size: labelSize,
        font: labelFont,
        color: colour,
        opacity: 0.85,
      })
    }
    options.onProgress?.(index + 1, embedded.length)
  })

  out.setTitle(src.getTitle() ?? 'Designed pages')
  out.setProducer('Tayeh Design and Print')
  const bytes = await out.save({ useObjectStreams: true })
  return { bytes, pages: out.getPageCount(), whiteBoxesRemoved }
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
