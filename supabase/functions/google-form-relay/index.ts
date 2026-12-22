// Posts an answer to one of the team's Google Forms on behalf of the site's own server code
// (src/lib/googleFormRelay.ts, used by the attendance and backup form senders), and hands back
// Google's reply as it came: status, Location and page.
//
// Why it exists: Google meets form posts from Cloudflare's servers, where the site's Functions run,
// with its "unusual traffic" check (a 302 to www.google.com/sorry) instead of saving them. Posts
// from Supabase's servers are saved, so the post itself is made from here.
//
// Only the service role may call it (the caller's apikey must be the project's service key), and it
// posts only to the two forms' formResponse addresses, so it can't be used as an open relay.
//
// Self-contained (no imports) so it can be pasted into the dashboard's editor. Deploy with JWT
// verification off, since the service key may be a non-JWT secret key; the key is checked here:
//   supabase functions deploy google-form-relay --no-verify-jwt

const FORMS = new Set([
  // "Centralize | Attendance" (src/lib/attendanceGoogleForm.ts)
  'https://docs.google.com/forms/d/e/1FAIpQLSdItgT4AYcL14m0A3t5Rx7nGaySxDe64J1VZtInYD0ukepAfg/formResponse',
  // "Back Up Task Tracker Remote" (src/lib/taskBackupForm.ts)
  'https://docs.google.com/forms/d/e/1FAIpQLSeDF3s0JAiTkqNy5og8gApRXxko8qJ2Wy413K1AFfAR8Uf1sg/formResponse',
])

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

// The project's service key: the legacy service_role JWT Supabase gives every function, or else any
// key the auth admin API accepts (a newer sb_secret_ key).
async function isServiceKey(key: string): Promise<boolean> {
  if (!key) return false
  if (key === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) return true
  try {
    const response = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/admin/users?per_page=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json(405, { message: 'POST only.' })
  if (!(await isServiceKey(request.headers.get('apikey') ?? ''))) return json(401, { message: 'Not allowed.' })

  const input = (await request.json().catch(() => null)) as { url?: unknown; body?: unknown } | null
  if (typeof input?.url !== 'string' || !FORMS.has(input.url) || typeof input.body !== 'string') {
    return json(400, { message: 'Which form, and what answer?' })
  }

  try {
    const google = await fetch(input.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept-Language': 'en' },
      body: input.body,
      redirect: 'manual',
    })
    return json(200, { status: google.status, location: google.headers.get('location'), body: await google.text() })
  } catch (err) {
    console.error('google-form-relay: posting failed:', err)
    return json(502, { message: "Google couldn't be reached." })
  }
})
