// Renders build/icon.svg to the files electron-builder packs:
//   build/icon.png (1024 px, Linux) and build/icon.ico (16-256 px, Windows).
// Run after changing the SVG:  node scripts/build-icons.mjs
// Needs Playwright's Chromium (npx playwright install chromium), or set
// CHROMIUM_PATH to another Chromium binary.
import { Buffer } from 'node:buffer'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const dir = join(import.meta.dirname, '..', 'build')
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8')
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
)
const page = await browser.newPage()
async function render(size) {
  await page.setViewportSize({ width: size, height: size })
  const sized = svg.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`)
  await page.setContent(`<body style="margin:0;background:transparent">${sized}</body>`)
  return page.screenshot({ omitBackground: true })
}

writeFileSync(join(dir, 'icon.png'), await render(1024))

// An .ico is a small directory of images; Windows Vista and later accept PNG entries.
const images = []
for (const size of ICO_SIZES) images.push({ size, data: await render(size) })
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
