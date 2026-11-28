import type { PageTheme } from './pdfDesign'

export type CoverSettings = {
  /** Small line above the title, e.g. "Revision booklet". */
  kicker: string
  /** Leave empty to use the file name. A line break splits the two title lines. */
  title: string
  /** Line under the title, e.g. "Mathematics · Algebra & Geometry". */
  subtitle: string
  /** One topic per line. A line ending in ":" starts a new card (max two cards). */
  topics: string
  year: string
  teacher: string
  nameAndId: boolean
  winter: boolean
}

export const DEFAULT_COVER: CoverSettings = {
  kicker: 'Revision booklet',
  title: '',
  subtitle: 'Mathematics',
  topics: '',
  year: '2027',
  teacher: 'Mr Mina Tayeh',
  nameAndId: true,
  winter: false,
}

/** Pictures from the uploaded file for the cover. */
export type CoverArt = {
  /** A cartoon, comic or real-life photo to catch the eye. */
  hook: HTMLImageElement | null
  /** Clean line drawings with a transparent background. */
  drawings: HTMLImageElement[]
}

export const NO_ART: CoverArt = { hook: null, drawings: [] }

/** A4 at 200 dpi. */
export const COVER_PX = { width: 1654, height: 2339 }

type Palette = {
  bgTop: string
  bgBottom: string
  glow: string
  ink: string
  muted: string
  accent: string
  accentSoft: string
  line: string
  card: string
  cardBorder: string
  cardText: string
  angle: string
  angleText: string
  footerBg: string
  footerInk: string
  snow: string
  hill: string
  hillBack: string
}

const PALETTES: Record<PageTheme, Palette> = {
  light: {
    bgTop: '#F5F9FF',
    bgBottom: '#EAF1FD',
    glow: 'rgba(47,107,255,0.16)',
    ink: '#0B1B44',
    muted: '#4A5A80',
    accent: '#2F6BFF',
    accentSoft: 'rgba(47,107,255,0.30)',
    line: 'rgba(47,107,255,0.10)',
    card: '#FFFFFF',
    cardBorder: '#CFDCF7',
    cardText: '#33415F',
    angle: '#F59E0B',
    angleText: '#D97706',
    footerBg: 'rgba(255,255,255,0.6)',
    footerInk: '#0B1B44',
    snow: '#9CC0FF',
    hill: '#FFFFFF',
    hillBack: '#EAF2FF',
  },
  dark: {
    bgTop: '#000C24',
    bgBottom: '#00102E',
    glow: 'rgba(47,107,255,0.30)',
    ink: '#FFFFFF',
    muted: '#C9D9FF',
    accent: '#4C88FF',
    accentSoft: 'rgba(91,155,255,0.35)',
    line: 'rgba(91,155,255,0.08)',
    card: 'rgba(47,107,255,0.14)',
    cardBorder: 'rgba(91,155,255,0.45)',
    cardText: '#D7E3FF',
    angle: '#FFB74D',
    angleText: '#FFCF86',
    footerBg: '#000A1F',
    footerInk: '#FFFFFF',
    snow: '#BFD6FF',
    hill: '#E9F1FF',
    hillBack: 'rgba(233,241,255,0.35)',
  },
}

const FONT = '"Instrument Sans", "Segoe UI", system-ui, sans-serif'

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function splitTitle(title: string): [string, string] {
  const clean = title.trim()
  if (clean.includes('\n')) {
    const [first, ...rest] = clean.split('\n')
    return [first.trim(), rest.join(' ').trim()]
  }
  const words = clean.split(/\s+/).filter(Boolean)
  if (words.length < 2) return [clean, '']
  return [words.slice(0, -1).join(' '), words[words.length - 1]]
}

export function parseTopics(text: string): { heading: string; items: string[] }[] {
  const cards: { heading: string; items: string[] }[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.endsWith(':')) {
      cards.push({ heading: line.slice(0, -1).trim(), items: [] })
    } else {
      if (!cards.length) cards.push({ heading: 'Inside this booklet', items: [] })
      cards[cards.length - 1].items.push(line.replace(/^[-•*]\s*/, ''))
    }
  }
  return cards.filter((card) => card.items.length).slice(0, 2)
}

export async function loadCoverFonts() {
  if (!('fonts' in document)) return
  await Promise.all(
    ['400', '500', '600', '700'].map((w) =>
      document.fonts.load(`${w} 40px "Instrument Sans"`).catch(() => undefined),
    ),
  )
}

/** Draws the cover onto a canvas of any width (height follows A4). */
export function drawCover(
  canvas: HTMLCanvasElement,
  width: number,
  theme: PageTheme,
  settings: CoverSettings,
  fallbackTitle: string,
  logo: HTMLImageElement | null,
  art: CoverArt = NO_ART,
) {
  const hasArt = Boolean(art.hook || art.drawings.length)
  const height = Math.round((width * 297) / 210)
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const p = PALETTES[theme]
  const mm = (v: number) => (v * width) / 210
  const font = (weight: number, sizeMm: number) => `${weight} ${mm(sizeMm)}px ${FONT}`

  // Background
  const bg = ctx.createLinearGradient(0, 0, 0, height)
  bg.addColorStop(0, p.bgTop)
  bg.addColorStop(1, p.bgBottom)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)
  for (const [cx, cy, r] of [
    [164, 113, 120],
    [17, 282, 90],
  ]) {
    const g = ctx.createRadialGradient(mm(cx), mm(cy), 0, mm(cx), mm(cy), mm(r))
    g.addColorStop(0, p.glow)
    g.addColorStop(1, 'rgba(47,107,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, width, height)
  }

  // Grid
  ctx.strokeStyle = p.line
  ctx.lineWidth = mm(0.25)
  ctx.beginPath()
  for (let x = 0; x <= 210; x += 8) {
    ctx.moveTo(mm(x), 0)
    ctx.lineTo(mm(x), height)
  }
  for (let y = 0; y <= 297; y += 8) {
    ctx.moveTo(0, mm(y))
    ctx.lineTo(width, mm(y))
  }
  ctx.stroke()

  // Constellation network
  const network = (x0: number, y0: number, x1: number, y1: number, n: number, seed: number) => {
    const rand = rng(seed)
    const pts = Array.from({ length: n }, () => [x0 + rand() * (x1 - x0), y0 + rand() * (y1 - y0)])
    ctx.strokeStyle = p.accentSoft
    ctx.lineWidth = mm(0.22)
    ctx.beginPath()
    for (const a of pts) {
      const near = [...pts].sort(
        (u, v) => (u[0] - a[0]) ** 2 + (u[1] - a[1]) ** 2 - ((v[0] - a[0]) ** 2 + (v[1] - a[1]) ** 2),
      )
      for (const b of near.slice(1, 3)) {
        ctx.moveTo(mm(a[0]), mm(a[1]))
        ctx.lineTo(mm(b[0]), mm(b[1]))
      }
    }
    ctx.stroke()
    ctx.fillStyle = p.accent
    for (const a of pts) {
      ctx.globalAlpha = 0.55
      ctx.beginPath()
      ctx.arc(mm(a[0]), mm(a[1]), mm(0.35 + rand() * 0.4), 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
  network(110, 2, 208, hasArt ? 26 : 48, hasArt ? 16 : 26, 3)
  network(2, 140, 60, 200, 14, 8)

  if (!hasArt) drawTriangle(ctx, mm, font, p, theme)

  ctx.fillStyle = p.accent
  ctx.globalAlpha = 0.3
  if (!hasArt) {
    ctx.font = `italic ${font(400, 6)}`
    ctx.fillText('x + y + z = 180°', mm(158), mm(84))
  }
  ctx.font = `italic ${font(400, 7)}`
  ctx.fillText('2x + 4 = 10', mm(20), mm(98))
  ctx.font = `italic ${font(400, 5)}`
  ctx.fillText('3x² − x + 5', mm(28), mm(80))
  ctx.globalAlpha = 1

  // Winter
  if (settings.winter) drawWinter(ctx, mm, p)
  if (hasArt) drawArt(ctx, mm, art, theme)

  // Logo and year
  if (logo) {
    const w = mm(80)
    ctx.drawImage(logo, mm(13), mm(12), w, (w * logo.naturalHeight) / logo.naturalWidth)
  }
  if (settings.year.trim()) {
    ctx.font = font(700, 4.6)
    const label = settings.year.trim()
    const tw = ctx.measureText(label).width
    const pw = tw + mm(10)
    const px = width - mm(14) - pw
    ctx.beginPath()
    ctx.roundRect(px, mm(18), pw, mm(8.5), mm(4.25))
    ctx.fillStyle = theme === 'light' ? '#FFFFFF' : 'rgba(0,0,0,0)'
    ctx.fill()
    ctx.strokeStyle = p.accentSoft
    ctx.lineWidth = mm(0.35)
    ctx.stroke()
    ctx.fillStyle = p.accent
    ctx.textBaseline = 'middle'
    ctx.fillText(label, px + mm(5), mm(22.4))
    ctx.textBaseline = 'alphabetic'
  }

  // Kicker
  let y = 124
  if (settings.kicker.trim()) {
    ctx.fillStyle = p.accent
    ctx.fillRect(mm(16), mm(y - 1.4), mm(12), mm(0.5))
    ctx.font = font(600, 3.8)
    ctx.letterSpacing = `${mm(1.6)}px`
    ctx.fillText(settings.kicker.trim().toUpperCase(), mm(31), mm(y))
    ctx.letterSpacing = '0px'
  }

  // Title
  const [line1, line2] = splitTitle(settings.title.trim() || fallbackTitle)
  const maxW = mm(180)
  let size = 25
  ctx.font = font(700, size)
  while (size > 12 && Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) > maxW) {
    size -= 1
    ctx.font = font(700, size)
  }
  y += 4 + size * 0.95
  ctx.fillStyle = p.ink
  ctx.fillText(line1, mm(14), mm(y))
  if (line2) {
    y += size * 0.98
    ctx.fillStyle = p.accent
    ctx.fillText(line2, mm(14), mm(y))
  }

  // Subtitle
  if (settings.subtitle.trim()) {
    y += 11
    ctx.fillStyle = p.muted
    let s = 4.4
    ctx.font = font(500, s)
    while (s > 3 && ctx.measureText(settings.subtitle).width > maxW) {
      s -= 0.2
      ctx.font = font(500, s)
    }
    ctx.fillText(settings.subtitle.trim(), mm(16), mm(y))
  }

  // Topic cards
  const cards = parseTopics(settings.topics)
  if (cards.length) {
    const top = Math.max(y + 9, 198)
    const gap = 6
    const cw = (178 - gap * (cards.length - 1)) / cards.length
    // A single card with many topics uses two columns.
    const columns = cards.length === 1 && cards[0].items.length > 4 ? 2 : 1
    const perColumn = columns === 2 ? 5 : 6
    const rows = Math.min(perColumn, Math.max(...cards.map((c) => Math.ceil(c.items.length / columns))))
    const ch = 17 + rows * 6.2
    cards.forEach((card, i) => {
      const x = 16 + i * (cw + gap)
      ctx.save()
      ctx.shadowColor = theme === 'light' ? 'rgba(20,60,160,0.12)' : 'transparent'
      ctx.shadowBlur = mm(5)
      ctx.shadowOffsetY = mm(1.5)
      ctx.beginPath()
      ctx.roundRect(mm(x), mm(top), mm(cw), mm(ch), mm(5))
      ctx.fillStyle = p.card
      ctx.fill()
      ctx.restore()
      ctx.strokeStyle = p.cardBorder
      ctx.lineWidth = mm(0.3)
      ctx.stroke()
      ctx.beginPath()
      ctx.roundRect(mm(x + 6), mm(top + 5), mm(8), mm(8), mm(2))
      ctx.fillStyle = '#2F6BFF'
      ctx.fill()
      ctx.fillStyle = '#FFFFFF'
      ctx.font = font(700, 4)
      ctx.textAlign = 'center'
      ctx.fillText(String(i + 1), mm(x + 10), mm(top + 10.4))
      ctx.textAlign = 'left'
      ctx.fillStyle = p.ink
      ctx.font = font(700, 4.4)
      ctx.fillText(fit(ctx, card.heading, mm(cw - 22)), mm(x + 17), mm(top + 10.6))
      ctx.font = font(400, 3.4)
      const colW = cw / columns
      card.items.slice(0, perColumn * columns).forEach((item, j) => {
        const col = Math.floor(j / rows)
        const ix = x + col * colW
        const iy = top + 19.5 + (j % rows) * 6.2
        ctx.fillStyle = '#5B9BFF'
        ctx.beginPath()
        ctx.arc(mm(ix + 7.4), mm(iy - 1.1), mm(0.8), 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = p.cardText
        ctx.fillText(fit(ctx, item, mm(colW - 15)), mm(ix + 10.5), mm(iy))
      })
    })
  }

  // Name / ID
  if (settings.nameAndId) {
    const ny = 266
    // On snow the ground is light, so the labels stay dark in both themes.
    const onSnow = settings.winter
    ctx.fillStyle = onSnow ? '#0B1B44' : p.ink
    ctx.font = font(600, 3.8)
    ctx.fillText('Name', mm(16), mm(ny))
    ctx.fillText('ID', mm(136), mm(ny))
    ctx.strokeStyle = onSnow || theme === 'light' ? '#8FAEE8' : 'rgba(156,192,255,0.8)'
    ctx.lineWidth = mm(0.35)
    ctx.setLineDash([mm(1.2), mm(1)])
    ctx.beginPath()
    ctx.moveTo(mm(29), mm(ny + 0.6))
    ctx.lineTo(mm(128), mm(ny + 0.6))
    ctx.moveTo(mm(143), mm(ny + 0.6))
    ctx.lineTo(mm(194), mm(ny + 0.6))
    ctx.stroke()
    ctx.setLineDash([])
  }

  // Footer
  ctx.fillStyle = p.footerBg
  ctx.fillRect(0, mm(280), width, mm(17))
  ctx.fillStyle = p.accentSoft
  ctx.fillRect(0, mm(280), width, mm(0.4))
  ctx.fillStyle = p.footerInk
  ctx.font = font(600, 3.9)
  ctx.fillText(settings.teacher.trim(), mm(16), mm(290))
  ctx.fillStyle = p.accent
  ctx.font = font(500, 3.1)
  ctx.textAlign = 'right'
  ctx.letterSpacing = `${mm(0.35)}px`
  ctx.fillText(`MASTERMATHEMATICS${settings.year.trim() ? ` · ${settings.year.trim()}` : ''}`, mm(194), mm(290))
  ctx.letterSpacing = '0px'
  ctx.textAlign = 'left'
}

/** Default graphic when the file has no figures: two parallel lines and a triangle. */
function drawTriangle(
  ctx: CanvasRenderingContext2D,
  mm: (v: number) => number,
  font: (weight: number, sizeMm: number) => string,
  p: Palette,
  theme: PageTheme,
) {
  ctx.lineCap = 'round'
  ctx.strokeStyle = p.accent
  ctx.globalAlpha = 0.6
  ctx.lineWidth = mm(0.7)
  ctx.beginPath()
  ctx.moveTo(mm(78), mm(62))
  ctx.lineTo(mm(205), mm(62))
  ctx.moveTo(mm(70), mm(112))
  ctx.lineTo(mm(205), mm(112))
  for (const [x, y] of [
    [190, 59],
    [196, 59],
    [190, 109],
    [196, 109],
  ]) {
    ctx.moveTo(mm(x), mm(y))
    ctx.lineTo(mm(x + 3), mm(y + 3))
    ctx.lineTo(mm(x), mm(y + 6))
  }
  ctx.stroke()
  ctx.setLineDash([mm(2), mm(1.6)])
  ctx.globalAlpha = 0.45
  ctx.beginPath()
  ctx.moveTo(mm(122), mm(40))
  ctx.lineTo(mm(160), mm(128))
  ctx.stroke()
  ctx.setLineDash([])
  ctx.globalAlpha = 1
  ctx.beginPath()
  ctx.moveTo(mm(96), mm(112))
  ctx.lineTo(mm(148), mm(62))
  ctx.lineTo(mm(186), mm(112))
  ctx.closePath()
  ctx.fillStyle = theme === 'light' ? 'rgba(47,107,255,0.07)' : 'rgba(47,107,255,0.12)'
  ctx.fill()
  ctx.strokeStyle = theme === 'light' ? '#1846C9' : '#8FD0FF'
  ctx.lineWidth = mm(1.1)
  ctx.stroke()
  ctx.strokeStyle = p.angle
  ctx.lineWidth = mm(0.9)
  for (const [cx, cy, r, a0, a1] of [
    [96, 112, 8.5, -0.77, 0],
    [186, 112, 7, Math.PI, Math.PI + 0.92],
    [148, 62, 7, 0.92, 2.38],
  ]) {
    ctx.beginPath()
    ctx.arc(mm(cx), mm(cy), mm(r), a0, a1)
    ctx.stroke()
  }
  ctx.fillStyle = p.ink
  ctx.font = font(500, 5)
  ctx.fillText('A', mm(90), mm(118))
  ctx.fillText('B', mm(146), mm(57))
  ctx.fillText('C', mm(187), mm(118))
  ctx.fillStyle = p.angleText
  ctx.font = font(500, 3.6)
  ctx.fillText('x°', mm(107), mm(108))
  ctx.fillText('y°', mm(170), mm(108))
}
type Rect = { x: number; y: number; w: number; h: number }

/** True when the picture already has a transparent background (a cut-out cartoon or a drawing). */
function isCutOut(img: HTMLImageElement) {
  const probe = document.createElement('canvas')
  probe.width = 16
  probe.height = 16
  const pctx = probe.getContext('2d', { willReadFrequently: true })
  if (!pctx) return false
  pctx.drawImage(img, 0, 0, 16, 16)
  const d = pctx.getImageData(0, 0, 16, 16).data
  let clear = 0
  for (let i = 3; i < d.length; i += 4) if (d[i] < 20) clear += 1
  return clear > 16
}

function fitInto(img: HTMLImageElement, slot: Rect, pad = 0): Rect {
  const a = img.naturalWidth / Math.max(1, img.naturalHeight)
  let w = slot.w - pad * 2
  let h = w / a
  if (h > slot.h - pad * 2) {
    h = slot.h - pad * 2
    w = h * a
  }
  return { x: slot.x + (slot.w - w) / 2, y: slot.y + (slot.h - h) / 2, w, h }
}

/**
 * Pictures from the uploaded file in the top right of the cover, with no panel behind them.
 * A fun picture (cartoon or photo) takes the large slot; line drawings sit straight on the background.
 */
function drawArt(ctx: CanvasRenderingContext2D, mm: (v: number) => number, art: CoverArt, theme: PageTheme) {
  const area: Rect = { x: 84, y: 30, w: 116, h: 86 }
  const gap = 5
  const items: { img: HTMLImageElement; hook: boolean }[] = [
    ...(art.hook ? [{ img: art.hook, hook: true }] : []),
    ...art.drawings.map((img) => ({ img, hook: false })),
  ].slice(0, 3)

  let slots: Rect[]
  if (items.length === 1) {
    slots = [area]
  } else if (items.length === 2) {
    const w = (area.w - gap) / 2
    slots = [
      { x: area.x, y: area.y, w, h: area.h },
      { x: area.x + w + gap, y: area.y, w, h: area.h },
    ]
  } else {
    // A wide photo gets more room than a tall cartoon.
    const first = items[0].img
    const wide = first.naturalWidth / Math.max(1, first.naturalHeight) > 1.2
    const bigW = area.w * (wide ? 0.64 : 0.55)
    const smallW = area.w - bigW - gap
    const smallH = (area.h - gap) / 2
    slots = [
      { x: area.x, y: area.y, w: bigW, h: area.h },
      { x: area.x + bigW + gap, y: area.y, w: smallW, h: smallH },
      { x: area.x + bigW + gap, y: area.y + smallH + gap, w: smallW, h: smallH },
    ]
  }

  items.forEach(({ img, hook }, i) => {
    const slot = slots[i]
    if (hook && !isCutOut(img)) {
      // A photo or comic panel: white border, rounded corners and a slight tilt, like a printed snapshot.
      const r = fitInto(img, slot, 4)
      ctx.save()
      ctx.translate(mm(r.x + r.w / 2), mm(r.y + r.h / 2))
      ctx.rotate((-3 * Math.PI) / 180)
      const border = 2
      ctx.shadowColor = 'rgba(10,30,90,0.25)'
      ctx.shadowBlur = mm(6)
      ctx.shadowOffsetY = mm(2)
      ctx.beginPath()
      ctx.roundRect(mm(-r.w / 2 - border), mm(-r.h / 2 - border), mm(r.w + border * 2), mm(r.h + border * 2), mm(3))
      ctx.fillStyle = '#FFFFFF'
      ctx.fill()
      ctx.shadowColor = 'transparent'
      ctx.beginPath()
      ctx.roundRect(mm(-r.w / 2), mm(-r.h / 2), mm(r.w), mm(r.h), mm(2))
      ctx.clip()
      ctx.drawImage(img, mm(-r.w / 2), mm(-r.h / 2), mm(r.w), mm(r.h))
      ctx.restore()
      return
    }

    const r = fitInto(img, slot, hook ? 0 : 2)
    ctx.save()
    if (!hook && theme === 'dark') {
      // Dark lines would disappear on the dark cover, so drawings get a soft light card there.
      ctx.beginPath()
      ctx.roundRect(mm(r.x - 3), mm(r.y - 3), mm(r.w + 6), mm(r.h + 6), mm(4))
      ctx.fillStyle = 'rgba(255,255,255,0.92)'
      ctx.fill()
    }
    if (hook) {
      // Cut-out cartoon: a soft shadow that follows its outline, like a sticker.
      ctx.shadowColor = 'rgba(10,30,90,0.22)'
      ctx.shadowBlur = mm(4)
      ctx.shadowOffsetY = mm(1.5)
    }
    ctx.drawImage(img, mm(r.x), mm(r.y), mm(r.w), mm(r.h))
    ctx.restore()
  })
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text
  let t = text
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1)
  return `${t.trimEnd()}…`
}

function drawWinter(ctx: CanvasRenderingContext2D, mm: (v: number) => number, p: Palette) {
  const rand = rng(11)
  ctx.fillStyle = p.snow
  for (let i = 0; i < 70; i += 1) {
    ctx.globalAlpha = 0.35 + rand() * 0.45
    ctx.beginPath()
    ctx.arc(mm(rand() * 210), mm(rand() * 250), mm([0.4, 0.55, 0.7, 0.9][Math.floor(rand() * 4)]), 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1

  const flake = (x: number, y: number, size: number, alpha: number, rot: number) => {
    ctx.save()
    ctx.translate(mm(x), mm(y))
    ctx.rotate((rot * Math.PI) / 180)
    ctx.globalAlpha = alpha
    ctx.strokeStyle = '#5B9BFF'
    ctx.lineWidth = mm(Math.max(0.3, size * 0.05))
    ctx.lineCap = 'round'
    const r = mm(size / 2)
    for (let k = 0; k < 6; k += 1) {
      ctx.save()
      ctx.rotate((k * Math.PI) / 3)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0, -r)
      for (const [at, len] of [
        [0.4, 0.26],
        [0.7, 0.18],
      ]) {
        ctx.moveTo(0, -r * at)
        ctx.lineTo(-r * len, -r * (at + len * 0.9))
        ctx.moveTo(0, -r * at)
        ctx.lineTo(r * len, -r * (at + len * 0.9))
      }
      ctx.stroke()
      ctx.restore()
    }
    ctx.restore()
  }
  flake(176, 128, 16, 0.55, 10)
  flake(40, 56, 9, 0.45, 0)
  flake(192, 182, 9, 0.4, 20)
  flake(12, 62, 7, 0.35, 15)
  flake(100, 22, 6, 0.3, 0)
  flake(168, 152, 5, 0.3, 10)
  flake(200, 96, 6, 0.35, 0)
  flake(184, 170, 5, 0.28, 25)
  flake(10, 232, 6, 0.3, 5)
  flake(110, 238, 6, 0.3, 30)

  // Snowy hills
  const hill = (pts: number[][], fill: string) => {
    ctx.beginPath()
    ctx.moveTo(0, mm(297))
    ctx.lineTo(0, mm(pts[0][1]))
    for (let i = 1; i < pts.length; i += 1) {
      const [cx, cy, x, yy] = pts[i]
      ctx.quadraticCurveTo(mm(cx), mm(cy), mm(x), mm(yy))
    }
    ctx.lineTo(mm(210), mm(297))
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
  }
  hill([[0, 258], [22, 248, 48, 254], [72, 260, 96, 251], [124, 242, 150, 252], [176, 261, 210, 248]], p.hill)
  hill([[0, 268], [30, 262, 60, 268], [100, 276, 140, 266], [175, 258, 210, 266]], p.hillBack)

  const tree = (x: number, y: number, h: number, color: string) => {
    const w = h * 0.55
    ctx.fillStyle = color
    for (const [top, base, half] of [
      [1, 0.45, 0.55],
      [0.72, 0.18, 0.75],
      [0.45, 0, 1],
    ]) {
      ctx.beginPath()
      ctx.moveTo(mm(x), mm(y - h * top))
      ctx.lineTo(mm(x - w * half), mm(y - h * base))
      ctx.lineTo(mm(x + w * half), mm(y - h * base))
      ctx.closePath()
      ctx.fill()
    }
    ctx.fillStyle = '#8AA6D6'
    ctx.fillRect(mm(x - h * 0.05), mm(y), mm(h * 0.1), mm(h * 0.12))
    ctx.fillStyle = '#FFFFFF'
    ctx.beginPath()
    ctx.moveTo(mm(x), mm(y - h))
    ctx.lineTo(mm(x - w * 0.25), mm(y - h * 0.78))
    ctx.lineTo(mm(x + w * 0.25), mm(y - h * 0.78))
    ctx.closePath()
    ctx.fill()
  }
  tree(186, 255, 22, '#2F6BFF')
  tree(200, 258, 15, '#5B9BFF')
  tree(172, 259, 12, '#8FB3F5')
  tree(18, 260, 16, '#5B9BFF')
  tree(8, 262, 10, '#8FB3F5')
}

export async function renderCoverJpeg(
  theme: PageTheme,
  settings: CoverSettings,
  fallbackTitle: string,
  logo: HTMLImageElement | null,
  art: CoverArt = NO_ART,
): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas')
  drawCover(canvas, COVER_PX.width, theme, settings, fallbackTitle, logo, art)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.93))
  if (!blob) throw new Error('Could not draw the cover.')
  return blob.arrayBuffer()
}
