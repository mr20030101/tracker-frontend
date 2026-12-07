// Made-up attendance photos for tests (photoFingerprint.test.ts, attendancePhotoGate.test.ts).
import jpeg from 'jpeg-js'

const WIDTH = 480
const HEIGHT = 360

/**
 * A made-up 480x360 attendance photo as a JPEG: a room, a head and a shirt, with camera noise.
 * `seed` changes the noise and where the head is, so another seed is another photo of the same desk.
 */
export function testPhoto(seed = 1, quality = 75, gain = 1): Uint8Array {
  let state = seed
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647
  const headX = 240 + (seed - 1) * 12
  const data = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const dx = (x - headX) / 70
      const dy = (y - 170) / 90
      let grey = 120 + 50 * Math.sin(x / 37) * Math.cos(y / 23) + (x > 380 ? 60 : 0)
      if (dx * dx + dy * dy < 1) grey = 190 - 30 * dy
      else if (y > 255 && Math.abs(x - headX) < 150) grey = 90
      grey = grey * gain + (random() - 0.5) * 8
      const i = (y * WIDTH + x) * 4
      data[i] = data[i + 1] = data[i + 2] = Math.max(0, Math.min(255, grey))
      data[i + 3] = 255
    }
  }
  return new Uint8Array(jpeg.encode({ width: WIDTH, height: HEIGHT, data }, quality).data)
}
