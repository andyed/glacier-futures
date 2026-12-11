// Render web/two-futures.html frame by frame on this machine's GPU and encode a
// looping GIF (the README's), or a few stills to check a frame.
//
//   node scripts/capture.mjs [slug]                      docs/<slug>-two-futures.gif, 800 px wide
//   node scripts/capture.mjs [slug] --gif <path> [--width 800]
//   node scripts/capture.mjs [slug] --stills 0.5,7,12 [--out output/stills]
//
// Serves web/ itself on a spare port. Needs installed Google Chrome (driven by
// playwright-core, channel 'chrome': ANGLE on D3D11 on Windows, Metal on macOS)
// and ffmpeg on PATH. The GIF uses one palette built from every frame
// (palettegen/paletteuse) and loops forever.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const slug = args[0] && !args[0].startsWith('--') ? args[0] : 'mendenhall';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = +(process.env.PORT || 8431);

const server = spawn(process.execPath, [path.join(repo, 'scripts', 'serve.mjs'), String(port)], { stdio: 'ignore' });
const BASE = `http://127.0.0.1:${port}`;
for (let i = 0; ; i++) {
  try { if ((await fetch(`${BASE}/two-futures.html`)).ok) break; } catch {}
  if (i > 50) throw new Error(`no server on ${BASE}`);
  await new Promise((r) => setTimeout(r, 100));
}

const gl = process.platform === 'win32' ? 'd3d11' : 'metal';
const browser = await chromium.launch({ channel: 'chrome', args: [`--use-angle=${gl}`, '--enable-gpu', '--ignore-gpu-blocklist', '--force-color-profile=srgb'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`${r.status()} ${r.url()}`); });
let done = false;
try {
  await page.goto(`${BASE}/two-futures.html?g=${encodeURIComponent(slug)}&capture=1`);
  await page.waitForFunction(() => window.__loop || document.body.dataset.error, null, { timeout: 120000 });
  const info = await page.evaluate(() => window.__loop && { duration: window.__loop.duration, fps: window.__loop.fps, size: window.__loop.size, bakeMs: window.__loop.bakeMs });
  if (!info) throw new Error(errors.join('; ') || 'the page did not start');
  await page.setViewportSize({ width: info.size[0], height: info.size[1] });
  console.log(`${slug}: ${info.duration} s at ${info.fps} fps, light bake ${Math.round(info.bakeMs)} ms`);

  const frame = async (t) => {
    await page.evaluate((t) => window.__loop.seek(t), t);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return page.screenshot({ type: 'png' });
  };

  if (opt('stills')) {
    const out = path.resolve(repo, opt('out', 'output/stills'));
    fs.mkdirSync(out, { recursive: true });
    for (const t of opt('stills').split(',').map(Number)) fs.writeFileSync(path.join(out, `${slug}-t${t.toFixed(2).padStart(5, '0')}.png`), await frame(t));
    console.log(`stills in ${out}`);
  } else {
    const out = path.resolve(repo, opt('gif', `docs/${slug}-two-futures.gif`)), width = +opt('width', 800);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const graph = `fps=${info.fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle`;
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'png', '-i', '-',
      '-filter_complex', graph, '-loop', '0', out], { stdio: ['pipe', 'inherit', 'inherit'] });
    const closed = new Promise((r, j) => { ff.on('error', j); ff.on('close', (c) => (c === 0 ? r() : j(new Error(`ffmpeg exit ${c}`)))); });
    const n = Math.round(info.duration * info.fps);
    for (let i = 0; i < n; i++) {
      const png = await frame(i / info.fps);
      if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
    }
    ff.stdin.end();
    await closed;
    console.log(`${path.relative(repo, out)}: ${n} frames, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
  }
  done = true;
} catch (e) { console.error(e.message); } finally {
  await browser.close();
  server.kill();
}
if (!done || errors.length) { console.error('page errors:', errors); process.exit(1); }
