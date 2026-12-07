import { describe, expect, it } from 'vitest'
import { fingerprintDifference, photoFingerprint, samePhoto } from './photoFingerprint'
import { testPhoto } from './testPhoto'

describe('photoFingerprint', () => {
  it('is a 32x24 thumbnail', () => {
    expect(atob(photoFingerprint(testPhoto())!).length).toBe(32 * 24)
  })

  it("is null for anything that isn't a readable JPEG", () => {
    const fake = new Uint8Array(4096)
    fake.set([0xff, 0xd8, 0xff])
    expect(photoFingerprint(fake)).toBeNull()
    expect(photoFingerprint(new Uint8Array(0))).toBeNull()
  })

  it('matches the same photo saved again at another quality', () => {
    const first = photoFingerprint(testPhoto(1, 90))!
    for (const quality of [50, 60, 75, 95]) expect(samePhoto(first, photoFingerprint(testPhoto(1, quality))!)).toBe(true)
  })

  it('tells apart a new photo of the same desk', () => {
    const first = photoFingerprint(testPhoto(1))!
    // The head a little to the side.
    expect(samePhoto(first, photoFingerprint(testPhoto(2))!)).toBe(false)
    // The same pose in other light.
    expect(samePhoto(first, photoFingerprint(testPhoto(1, 75, 1.08))!)).toBe(false)
  })
})

describe('fingerprintDifference', () => {
  it("is Infinity when a fingerprint can't be read", () => {
    const good = photoFingerprint(testPhoto())!
    expect(fingerprintDifference(good, 'not base64!')).toBe(Infinity)
    expect(fingerprintDifference(good, btoa('short'))).toBe(Infinity)
  })
})
