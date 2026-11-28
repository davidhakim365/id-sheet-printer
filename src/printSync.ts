import type { PrintJob, PrintLedger } from './printLedger'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './supabaseConfig'

/**
 * Saves the print balance in Supabase through two database functions
 * (see supabase/print_balance.sql). Every call carries the teacher's passcode;
 * the database refuses anything without the right one.
 */

const url = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) || SUPABASE_URL).replace(/\/+$/, '')
const anonKey = ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || SUPABASE_ANON_KEY).trim()
const passcodeKey = 'tayeh-design-print-passcode'

/** Secret keys must never be used in the website; treat one as "not configured". */
const usableKey = Boolean(anonKey) && !anonKey.startsWith('sb_secret_')

export const syncConfigured = Boolean(url && usableKey)

export class WrongPasscodeError extends Error {
  constructor() {
    super('That passcode is not right.')
  }
}

async function rpc<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        // Older "anon" keys are JWTs and also go in Authorization; new sb_publishable_ keys do not.
        ...(anonKey.startsWith('eyJ') ? { Authorization: `Bearer ${anonKey}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('No connection to Supabase. Check the internet.')
  }
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { message?: string; code?: string } | null
    if (detail?.message?.includes('wrong passcode')) throw new WrongPasscodeError()
    throw new Error(detail?.message ? `Supabase: ${detail.message}` : `Supabase answered ${res.status}.`)
  }
  const text = await res.text()
  return (text ? JSON.parse(text) : null) as T
}

type RemoteJob = Omit<PrintJob, 'paidAt'> & { paidAt: string | null }

export async function loadRemote(passcode: string): Promise<PrintLedger> {
  const data = await rpc<{ prices: { double: number; single: number } | null; jobs: RemoteJob[] }>(
    'print_load',
    { p_passcode: passcode },
  )
  return {
    prices: {
      double: Number(data.prices?.double ?? 0.8),
      single: Number(data.prices?.single ?? 0.7),
    },
    jobs: (data.jobs ?? []).map((job) => ({
      ...job,
      pages: Number(job.pages),
      copies: Number(job.copies),
      sheets: Number(job.sheets),
      pricePerSheet: Number(job.pricePerSheet),
      cost: Number(job.cost),
      paidAt: job.paidAt ?? undefined,
    })),
  }
}

export async function saveRemote(passcode: string, ledger: PrintLedger): Promise<void> {
  await rpc('print_save', { p_passcode: passcode, p_prices: ledger.prices, p_jobs: ledger.jobs })
}

export function savedPasscode(): string {
  try {
    return localStorage.getItem(passcodeKey) ?? ''
  } catch {
    return ''
  }
}

export function rememberPasscode(passcode: string | null) {
  try {
    if (passcode) localStorage.setItem(passcodeKey, passcode)
    else localStorage.removeItem(passcodeKey)
  } catch {
    // Storage blocked: the teacher types the passcode again next time.
  }
}

const movedKey = 'tayeh-design-print-moved-online'

/** Whether this browser's balance has already been moved to Supabase once. */
export function wasMovedOnline(): boolean {
  try {
    return localStorage.getItem(movedKey) === '1'
  } catch {
    return false
  }
}

export function markMovedOnline() {
  try {
    localStorage.setItem(movedKey, '1')
  } catch {
    // Storage blocked; nothing to remember.
  }
}
