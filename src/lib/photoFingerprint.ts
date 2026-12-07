// A photo's fingerprint: the photo shrunk to a tiny grey thumbnail, so the same picture uploaded
// again is recognised even after the app has cropped, resized and re-saved it (which changes every
// byte of the file). Used by attendancePhotoGate.ts to refuse a photo already used on an earlier day.
// Kept free of Vercel and browser APIs (jpeg-js is plain JavaScript) so it runs in the function and in tests.

import jpeg from 'jpeg-js'

export const FINGERPRINT_WIDTH = 32
export const FINGERPRINT_HEIGHT = 24

// The largest mean difference, in grey levels (0–255) per thumbnail pixel, at which two photos count
// as the same picture. Tried on test scenes: the same photo saved again at another JPEG quality, or
// resized and back, came out at 0–1.1; a new photo of the same scene with the head moved 8px came
// out at 2.1, and with the light 5% brighter at 6.6. Kept low on purpose: a wrong match only costs a
// retake, but it's a real person being told no.
export const SAME_PHOTO_MAX_DIFFERENCE = 2

/** The photo as a base64 thumbnail, or null when it isn't a JPEG that can be read. */
export function photoFingerprint(bytes: Uint8Array): string | null {
  let image: { width: number; height: number; data: Uint8Array }
  try {
    // The app sends photos 480 wide; the limits only stop a hand-made file from eating the function's memory.
    image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 4, maxMemoryUsageInMB: 64 })
  } catch {
    return null
  }
  const { width, height, data } = image
  if (width < FINGERPRINT_WIDTH || height < FINGERPRINT_HEIGHT) return null

  // Each thumbnail pixel is the average grey of its block of the photo.
  const sums = new Float64Array(FINGERPRINT_WIDTH * FINGERPRINT_HEIGHT)
  const counts = new Uint32Array(FINGERPRINT_WIDTH * FINGERPRINT_HEIGHT)
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * FINGERPRINT_HEIGHT) / height) * FINGERPRINT_WIDTH
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const cell = row + Math.floor((x * FINGERPRINT_WIDTH) / width)
      sums[cell] += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      counts[cell]++
    }
  }
  const thumbnail = new Uint8Array(sums.length)
  for (let i = 0; i < sums.length; i++) thumbnail[i] = Math.round(sums[i] / counts[i])
  return toBase64(thumbnail)
}

/** The mean difference in grey levels between two fingerprints; Infinity when one can't be read. */
export function fingerprintDifference(a: string, b: string): number {
  const x = fromBase64(a)
  const y = fromBase64(b)
  if (!x || !y || x.length !== y.length) return Infinity
  let total = 0
  for (let i = 0; i < x.length; i++) total += Math.abs(x[i] - y[i])
  return total / x.length
}

export const samePhoto = (a: string, b: string) => fingerprintDifference(a, b) <= SAME_PHOTO_MAX_DIFFERENCE

function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}

function fromBase64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}
