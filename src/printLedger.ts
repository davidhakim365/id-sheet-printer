import { roundMoney } from './money'

export type PrintSides = 'double' | 'single'

/** Price per sheet of paper, in EGP. */
export type PrintPrices = Record<PrintSides, number>

export const DEFAULT_PRICES: PrintPrices = { double: 0.8, single: 0.7 }

/** One printed file, kept in the balance. */
export type PrintJob = {
  id: string
  name: string
  pages: number
  sides: PrintSides
  copies: number
  /** Sheets of paper for all copies. */
  sheets: number
  pricePerSheet: number
  cost: number
  printedAt: string
  paid: boolean
  paidAt?: string
}

export type PrintLedger = {
  prices: PrintPrices
  jobs: PrintJob[]
}

const storageKey = 'tayeh-design-print-ledger'

/** Sheets of paper for one copy: two pages per sheet when printing on both sides. */
export function sheetsPerCopy(pages: number, sides: PrintSides) {
  return sides === 'double' ? Math.ceil(pages / 2) : pages
}

export function printCost(pages: number, sides: PrintSides, copies: number, prices: PrintPrices) {
  const sheets = sheetsPerCopy(pages, sides) * copies
  return { sheets, pricePerSheet: prices[sides], cost: roundMoney(sheets * prices[sides]) }
}

export function ledgerTotals(jobs: PrintJob[]) {
  let printed = 0
  let paid = 0
  let sheets = 0
  for (const job of jobs) {
    printed += job.cost
    sheets += job.sheets
    if (job.paid) paid += job.cost
  }
  return {
    printed: roundMoney(printed),
    paid: roundMoney(paid),
    due: roundMoney(printed - paid),
    sheets,
  }
}

function isJob(value: unknown): value is PrintJob {
  if (!value || typeof value !== 'object') return false
  const job = value as Record<string, unknown>
  return (
    typeof job.id === 'string' &&
    typeof job.name === 'string' &&
    typeof job.cost === 'number' &&
    typeof job.sheets === 'number' &&
    (job.sides === 'double' || job.sides === 'single')
  )
}

/** Reads the saved balance from this browser. Falls back to an empty one if storage is blocked. */
export function loadLedger(): PrintLedger {
  const empty: PrintLedger = { prices: { ...DEFAULT_PRICES }, jobs: [] }
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return empty
    const parsed = JSON.parse(raw) as Partial<PrintLedger>
    const prices = parsed.prices ?? DEFAULT_PRICES
    return {
      prices: {
        double: Number.isFinite(prices.double) ? Number(prices.double) : DEFAULT_PRICES.double,
        single: Number.isFinite(prices.single) ? Number(prices.single) : DEFAULT_PRICES.single,
      },
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs.filter(isJob) : [],
    }
  } catch {
    return empty
  }
}

/** Returns false when the browser would not save (private window, blocked storage). */
export function saveLedger(ledger: PrintLedger): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(ledger))
    return true
  } catch {
    return false
  }
}

export function ledgerCsv(jobs: PrintJob[]) {
  const head = ['Date', 'File', 'Pages', 'Sides', 'Copies', 'Sheets', 'Price per sheet', 'Cost (EGP)', 'Paid', 'Paid on']
  const rows = jobs.map((job) => [
    job.printedAt.slice(0, 10),
    job.name,
    job.pages,
    job.sides === 'double' ? 'Two-sided' : 'One-sided',
    job.copies,
    job.sheets,
    job.pricePerSheet,
    job.cost,
    job.paid ? 'Yes' : 'No',
    job.paidAt?.slice(0, 10) ?? '',
  ])
  return [head, ...rows]
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\r\n')
}
