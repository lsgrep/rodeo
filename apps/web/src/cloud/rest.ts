import { PostgrestClient } from '@supabase/postgrest-js';
import { auth, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase';

let client: PostgrestClient | undefined;

// Queries run as the signed-in user, so row-level security applies.
export function rest(): PostgrestClient {
  client ??= new PostgrestClient(SUPABASE_URL + '/rest/v1', {
    fetch: async (input, init) => {
      const { data } = await auth().getSession();
      const headers = new Headers(init?.headers);
      headers.set('apikey', SUPABASE_PUBLISHABLE_KEY);
      if (data.session) headers.set('Authorization', 'Bearer ' + data.session.access_token);
      return fetch(input, { ...init, headers });
    },
  });
  return client;
}
