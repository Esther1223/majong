import { createClient as createSupabaseClient } from '@supabase/supabase-js';

export const ROOM_TABLE = 'mahjong_rooms';

let cachedClient: ReturnType<typeof createSupabaseClient> | null = null;

export function isSupabaseConfigured() {
  return Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
}

export function createClient() {
  if (!isSupabaseConfigured()) {
    return null;
  }

  if (!cachedClient) {
    cachedClient = createSupabaseClient(
      import.meta.env.VITE_SUPABASE_URL,
      import.meta.env.VITE_SUPABASE_ANON_KEY,
    );
  }

  return cachedClient;
}
