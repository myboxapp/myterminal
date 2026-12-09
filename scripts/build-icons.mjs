// Renders build/icon.svg to the files the app and electron-builder use:
//   build/icon.png (1024 px: Linux, and the window icon)
//   build/icon.ico (16-256 px: the Windows exe, installer, window and taskbar)
// Run after changing the SVG:  node scripts/build-icons.mjs
// Needs Playwright's Chromium (npx playwright install chromium), or set
// CHROMIUM_PATH to another Chromium binary.
import { Buffer } from 'node:buffer'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

/* global Image, document -- used inside page.evaluate, which runs in the browser */

const dir = join(import.meta.dirname, '..', 'build')
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8')
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
)
const page = await browser.newPage()
await page.setContent('<body style="margin:0"></body>')

/** Draws the SVG at `size` px and returns PNG bytes and raw RGBA pixels. */
async function render(size) {
  const { png, rgba } = await page.evaluate(
    async ({ svg, size }) => {
      const img = new Image()
      img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, size, size)
      const rgba = Array.from(ctx.getImageData(0, 0, size, size).data)
      const png = canvas.toDataURL('image/png').split(',')[1]
      return { png, rgba }
    },
    { svg, size }
  )
  return { png: Buffer.from(png, 'base64'), rgba: Buffer.from(rgba) }
}

/**
 * A 32-bit BMP icon entry (BITMAPINFOHEADER, BGRA rows bottom-up, then an
 * empty AND mask). Small sizes must be bitmaps: Windows draws title bar and
 * taskbar icons with APIs that don't all read PNG entries.
 */
function bmpEntry(size, rgba) {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8) // colour rows + mask rows
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4
      const to = ((size - 1 - y) * size + x) * 4
      pixels[to] = rgba[from + 2]
      pixels[to + 1] = rgba[from + 1]
      pixels[to + 2] = rgba[from]
      pixels[to + 3] = rgba[from + 3]
    }
  }
  const maskRow = Math.ceil(size / 32) * 4
  return Buffer.concat([header, pixels, Buffer.alloc(maskRow * size)])
}

writeFileSync(join(dir, 'icon.png'), (await render(1024)).png)

const images = []
for (const size of ICO_SIZES) {
  const { png, rgba } = await render(size)
  images.push({ size, data: size >= 256 ? png : bmpEntry(size, rgba) })
}
await browser.close()

const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(images.length, 4)
let offset = 6 + 16 * images.length
const entries = images.map(({ size, data }) => {
  const e = Buffer.alloc(16)
  e.writeUInt8(size >= 256 ? 0 : size, 0)
  e.writeUInt8(size >= 256 ? 0 : size, 1)
  e.writeUInt16LE(1, 4) // colour planes
  e.writeUInt16LE(32, 6) // bits per pixel
  e.writeUInt32LE(data.length, 8)
  e.writeUInt32LE(offset, 12)
  offset += data.length
  return e
})
writeFileSync(
  join(dir, 'icon.ico'),
  Buffer.concat([header, ...entries, ...images.map((i) => i.data)])
)
process.stdout.write('Wrote build/icon.png and build/icon.ico\n')
