import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Service-role client for cron and webhook routes.
 * Next 14 caches fetch() GETs even in force-dynamic routes, so without
 * no-store a cron keeps reading old rows (2026-12-06: the Meta backfill and
 * crm-sync saw stale leads and markers; same bug as Heliopolis CRM 417486b).
 */
export function serviceClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  });
}
