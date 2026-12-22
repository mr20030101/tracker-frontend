// Google saves a posted form answer with a 200 (its "Your response has been recorded" page). A
// redirect instead (to a sign-in page, an "unusual traffic" check, or the form moving) means the
// answer wasn't saved, though it isn't an error status either. Both Google Form senders
// (attendanceGoogleForm.ts and taskBackupForm.ts) post with redirect: 'manual' and check this, so
// such an answer is recorded as not sent, with where Google pointed, rather than as sent.

/** Why Google didn't save an answer it met with a redirect, or null if the response isn't one. */
export function redirectError(response: Response): string | null {
  if (response.status < 300 || response.status >= 400) return null
  let where = 'another page'
  const location = response.headers.get('location')
  if (location) {
    try {
      const target = new URL(location, 'https://docs.google.com')
      where = `${target.host}${target.pathname}`
    } catch {
      // An unreadable Location still means it wasn't saved.
    }
  }
  return `Google sent it to ${where} instead of saving it (${response.status}).`
}
