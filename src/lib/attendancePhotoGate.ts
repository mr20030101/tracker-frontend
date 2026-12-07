// Server side of attendance photos, run by the Vercel Function in api/attendance-photo.ts. Photos
// live in Google Drive (see googleDrive.ts), never in Supabase:
//   POST  the camera's JPEG, from a signed-in contributor during the attendance window. Uploaded to
//         that day's folder in Drive and recorded in attendance_photo_uploads, which file_attendance() checks. Returns
//         { ref }, the Drive file id the form then files with. A photo the contributor already used on an
//         earlier day is refused (see photoFingerprint.ts).
//   GET   ?ref=<id>, the photo on an attendance entry, for whoever can see that entry (themselves,
//         their lead, an admin, or a teammate on a public team): can_view_attendance_photo().
// Kept free of Vercel and browser APIs so it can be tested with a fake fetch (hence the .js imports).

import { serverSupabaseConfig as config, signedInCaller, type ServerSupabaseEnv } from './serverAuth.js'
import { ATTENDANCE_CLOSES_MIN, attendanceTimeLabel, attendanceWindow } from './attendanceWindow.js'
import { toISODate, fromISODate } from './week.js'
import { downloadFromDrive, driveConfigured, uploadToDrive, type DriveEnv } from './googleDrive.js'
import { photoFingerprint, samePhoto } from './photoFingerprint.js'

export interface AttendancePhotoEnv extends DriveEnv, ServerSupabaseEnv {}

// The app shrinks a photo to a few dozen KB; these bound what a hand-made request can send.
export const MAX_PHOTO_BYTES = 300 * 1024
const MIN_PHOTO_BYTES = 1024
// Retakes allowed in one day, so a script can't fill the Drive.
export const MAX_UPLOADS_PER_DAY = 10
// How far back a new photo is compared with the contributor's earlier ones.
export const REUSE_LOOKBACK_DAYS = 60

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
const refuse = (status: number, message: string) => json(status, { message })

// Singapore wall-clock time as HH.MM.SS, so each photo (a retake included) gets its own file name in Drive.
const sgTime = (date: Date) =>
  date.toLocaleTimeString('en-GB', { timeZone: 'Asia/Singapore', hour12: false }).replace(/:/g, '.')

const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff

const sgDayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', weekday: 'long', day: 'numeric', month: 'long' })

// When the caller already used this photo on an earlier day (today's own retakes don't count, so a
// failed save can be sent again), the time it was first uploaded. A failed lookup lets the photo
// through: attendance isn't blocked by this check going wrong.
async function earlierUseOf(
  fingerprint: string,
  userId: string,
  startOfToday: Date,
  url: string,
  serviceHeaders: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const since = new Date(startOfToday.getTime() - REUSE_LOOKBACK_DAYS * 86_400_000)
  const response = await fetchImpl(
    `${url}/rest/v1/attendance_photo_uploads?user_id=eq.${userId}` +
      `&created_at=gte.${encodeURIComponent(since.toISOString())}&created_at=lt.${encodeURIComponent(startOfToday.toISOString())}` +
      '&fingerprint=not.is.null&select=fingerprint,created_at&order=created_at.asc',
    { headers: serviceHeaders },
  ).catch(() => null)
  if (!response?.ok) {
    console.error('api/attendance-photo: checking for a reused photo failed:', response?.status)
    return null
  }
  const earlier = ((await response.json().catch(() => [])) as { fingerprint: string; created_at: string }[]) ?? []
  return earlier.find((upload) => samePhoto(fingerprint, upload.fingerprint))?.created_at ?? null
}

// When the caller's attendance closes (their team's time, or the default), asked with their own
// access. Falls back to the default: file_attendance() checks the real time either way.
async function callerClosesMin(url: string, anonKey: string, token: string, fetchImpl: typeof fetch): Promise<number> {
  const response = await fetchImpl(`${url}/rest/v1/rpc/attendance_closes_min`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(() => null)
  const minutes = response?.ok ? await response.json().catch(() => null) : null
  return typeof minutes === 'number' ? minutes : ATTENDANCE_CLOSES_MIN
}

export async function handleUploadAttendancePhoto(
  request: Request,
  env: AttendancePhotoEnv,
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<Response> {
  const { url, serviceKey } = config(env)
  if (!serviceKey || !driveConfigured(env)) {
    console.error('api/attendance-photo: SUPABASE_SERVICE_ROLE_KEY or the Google Drive settings are not set.')
    return refuse(500, "Attendance photos can't be saved right now. Please tell your lead.")
  }

  const caller = await signedInCaller(request, env, fetchImpl)
  if (!caller) return refuse(401, 'Sign in again to file attendance.')
  const closesMin = await callerClosesMin(url, config(env).anonKey, caller.token, fetchImpl)
  if (attendanceWindow(now, closesMin) !== 'open') return refuse(403, `Attendance is only taken from 6:00 AM to ${attendanceTimeLabel(closesMin)}.`)

  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.length > MAX_PHOTO_BYTES) return refuse(413, 'That photo is too large. Please take it again.')
  const fingerprint = bytes.length >= MIN_PHOTO_BYTES && isJpeg(bytes) ? photoFingerprint(bytes) : null
  if (!fingerprint) return refuse(400, 'That photo could not be read. Please take it again.')

  const serviceHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  const today = toISODate(now)
  const countResponse = await fetchImpl(
    `${url}/rest/v1/attendance_photo_uploads?user_id=eq.${caller.id}&created_at=gte.${encodeURIComponent(fromISODate(today).toISOString())}&select=id`,
    { method: 'HEAD', headers: { ...serviceHeaders, Prefer: 'count=exact' } },
  )
  const uploadedToday = Number(countResponse.headers.get('content-range')?.split('/')[1] ?? 0)
  if (uploadedToday >= MAX_UPLOADS_PER_DAY) return refuse(429, "You've retaken your photo too many times today. Ask your lead to file your attendance.")

  const usedAt = await earlierUseOf(fingerprint, caller.id, fromISODate(today), url, serviceHeaders, fetchImpl)
  if (usedAt) return refuse(409, `You already used this photo on ${sgDayLabel(usedAt)}. Take a new photo for today.`)

  let fileId: string
  try {
    fileId = await uploadToDrive(
      env,
      {
        name: `${today} ${sgTime(now)} ${caller.email || caller.id}.jpg`,
        mimeType: 'image/jpeg',
        data: bytes,
        description: `Attendance photo, ${caller.email} (${caller.id}), ${today}`,
        // One folder per day (e.g. 2026-11-11), created with the day's first photo.
        folder: today,
      },
      fetchImpl,
    )
  } catch (error) {
    console.error('api/attendance-photo: upload failed:', error)
    return refuse(502, "Your photo couldn't be saved just now. Please try again.")
  }

  const recordResponse = await fetchImpl(`${url}/rest/v1/attendance_photo_uploads`, {
    method: 'POST',
    headers: { ...serviceHeaders, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ user_id: caller.id, drive_file_id: fileId, fingerprint }),
  })
  if (!recordResponse.ok) {
    console.error('api/attendance-photo: recording the upload failed:', recordResponse.status, await recordResponse.text().catch(() => ''))
    return refuse(500, "Your photo couldn't be saved just now. Please try again.")
  }
  return json(200, { ref: fileId })
}

export async function handleViewAttendancePhoto(request: Request, env: AttendancePhotoEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!driveConfigured(env)) return refuse(500, "Attendance photos can't be shown right now.")
  const ref = new URL(request.url).searchParams.get('ref') ?? ''
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(ref)) return refuse(400, 'Not a photo.')

  const caller = await signedInCaller(request, env, fetchImpl)
  if (!caller) return refuse(401, 'Sign in again to see this photo.')

  // Asked with the caller's own token, so the database decides: whoever can read the entry, or a
  // teammate when the team's attendance is public.
  const { url, anonKey } = config(env)
  const checkResponse = await fetchImpl(`${url}/rest/v1/rpc/can_view_attendance_photo`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${caller.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_ref: ref }),
  })
  const allowed = checkResponse.ok ? (await checkResponse.json()) === true : false
  if (!allowed) return refuse(404, 'Photo not found.')

  let photo: Response | null
  try {
    photo = await downloadFromDrive(env, ref, fetchImpl)
  } catch (error) {
    console.error('api/attendance-photo: download failed:', error)
    return refuse(502, "This photo couldn't be loaded just now.")
  }
  if (!photo) return refuse(404, 'This photo is no longer in Google Drive.')
  return new Response(photo.body, {
    status: 200,
    // Private: only this signed-in viewer's browser keeps it. A photo never changes once taken.
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400, immutable' },
  })
}
