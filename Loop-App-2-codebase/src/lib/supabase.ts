import { createClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'pkce'
  },
  realtime: {
    // Chat-only realtime: the socket exists only while an open chat
    // room holds its channel. supabase-js otherwise keeps the socket
    // connected for ~2 heartbeats (~50s) after the last channel is
    // removed, which would keep counting against the free plan's
    // 200-connection wall after the student leaves the chat. 0 =
    // disconnect as soon as no channels remain; subscribing the next
    // chat channel reconnects. useChatRoom also disconnects
    // explicitly, covering the unsubscribe-timeout path where the
    // channel teardown (and this option) never runs.
    disconnectOnEmptyChannelsAfterMs: 0,
  }
});
