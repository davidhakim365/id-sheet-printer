/**
 * Supabase project for saving the print balance online.
 *
 * Paste the publishable key (starts with sb_publishable_) or the older "anon public" key
 * from Supabase → Project Settings → API Keys below.
 * This key is meant to be public and is safe to keep in the code: the database only
 * accepts requests that carry the teacher's passcode (see supabase/print_balance.sql).
 * Never put the secret key (sb_secret_…), the service_role key or the database password here.
 *
 * VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY environment variables, if set, take priority.
 */
export const SUPABASE_URL = 'https://zaqnazpvqgkwcaohxicz.supabase.co'
export const SUPABASE_ANON_KEY = 'sb_publishable_bqpPBiCd3QSQAQs2P0v7UQ_HrocR1HC'
