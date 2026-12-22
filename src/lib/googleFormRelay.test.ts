import { describe, expect, it, vi } from 'vitest'
import { postToGoogleForm, RELAY_PATH, RelayError, type GoogleFormRelayEnv } from './googleFormRelay'

const FORM = 'https://docs.google.com/forms/d/e/form-id/formResponse'
const ENV: GoogleFormRelayEnv = { SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service', GOOGLE_FORM_RELAY: 'on' }
const RELAY = `https://project.supabase.co${RELAY_PATH}`
const answer = () => new URLSearchParams({ 'entry.1': 'cb@example.com', fvv: '1' })

describe('postToGoogleForm', () => {
  it('posts straight to the form while the relay is off', async () => {
    const fetchImpl = vi.fn(async () => new Response('saved', { status: 200 }))
    const response = await postToGoogleForm(FORM, answer(), { ...ENV, GOOGLE_FORM_RELAY: undefined }, fetchImpl)
    expect(response.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledWith(FORM, expect.objectContaining({ method: 'POST', redirect: 'manual' }))
  })

  it('asks the relay to post it, with the service key, and hands back what Google said', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ status: 200, location: null, body: 'Your response has been recorded.' }))
    const response = await postToGoogleForm(FORM, answer(), ENV, fetchImpl)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('Your response has been recorded.')

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(RELAY)
    expect(init.headers).toMatchObject({ apikey: 'service', Authorization: 'Bearer service' })
    expect(JSON.parse(String(init.body))).toEqual({ url: FORM, body: answer().toString() })
  })

  it("passes on Google's redirect, so it is still recorded as not saved", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ status: 302, location: 'https://www.google.com/sorry/index', body: '' }))
    const response = await postToGoogleForm(FORM, answer(), ENV, fetchImpl)
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('https://www.google.com/sorry/index')
  })

  it('says so when the relay itself fails, e.g. before it is deployed', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ code: 'NOT_FOUND', message: 'Requested function was not found' }, { status: 404 }))
    const failure = postToGoogleForm(FORM, answer(), ENV, fetchImpl)
    await expect(failure).rejects.toBeInstanceOf(RelayError)
    await expect(postToGoogleForm(FORM, answer(), ENV, fetchImpl)).rejects.toThrow('The Google Form relay failed (404): Requested function was not found')
  })

  it("won't call the relay without the service key", async () => {
    const fetchImpl = vi.fn()
    await expect(postToGoogleForm(FORM, answer(), { ...ENV, SUPABASE_SERVICE_ROLE_KEY: undefined }, fetchImpl)).rejects.toBeInstanceOf(RelayError)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
