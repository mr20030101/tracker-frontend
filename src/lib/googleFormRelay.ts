// Posts a form answer to Google for the two Google Form senders (attendanceGoogleForm.ts and
// taskBackupForm.ts). With GOOGLE_FORM_RELAY "on", the post is made by the google-form-relay edge
// function (supabase/functions/google-form-relay), because Google answers posts from Cloudflare's
// servers with its "unusual traffic" check instead of saving them. Either way the caller gets
// Google's own reply (status, Location and page), as if it had posted itself.
// Kept free of Vercel and browser APIs (hence the .js import).

import { serverSupabaseConfig, type ServerSupabaseEnv } from './serverAuth.js'

export interface GoogleFormRelayEnv extends ServerSupabaseEnv {
  /** "on" to post through the google-form-relay edge function. Anything else posts directly. */
  GOOGLE_FORM_RELAY?: string
}

export const RELAY_PATH = '/functions/v1/google-form-relay'

/** The relay itself failed (not deployed, refused the key, couldn't reach Google): nothing was saved. */
export class RelayError extends Error {}

export async function postToGoogleForm(formUrl: string, body: URLSearchParams, env: GoogleFormRelayEnv, fetchImpl: typeof fetch): Promise<Response> {
  if (env.GOOGLE_FORM_RELAY?.trim().toLowerCase() !== 'on') {
    return fetchImpl(formUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept-Language': 'en' },
      body,
      redirect: 'manual',
    })
  }

  const { url, serviceKey } = serverSupabaseConfig(env)
  if (!serviceKey) throw new RelayError('The Google Form relay needs SUPABASE_SERVICE_ROLE_KEY.')
  const relay = await fetchImpl(`${url}${RELAY_PATH}`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: formUrl, body: body.toString() }),
  })
  if (!relay.ok) {
    const detail = (await relay.json().catch(() => null)) as { message?: string } | null
    throw new RelayError(`The Google Form relay failed (${relay.status})${detail?.message ? `: ${detail.message}` : '.'}`)
  }
  const answer = (await relay.json()) as { status: number; location: string | null; body: string }
  return new Response(answer.body, { status: answer.status, headers: answer.location ? { location: answer.location } : {} })
}
