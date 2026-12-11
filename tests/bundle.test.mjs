// Every baked glacier bundle is whole, matches its metadata, carries its
// citations, and loses ice in the order its scenarios promise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../web/glaciers/', import.meta.url);
const index = JSON.parse(fs.readFileSync(new URL('index.json', root)));

test('the index lists at least one glacier, each with a bundle', () => {
  assert.ok(index.length >= 1);
  for (const g of index) assert.ok(fs.existsSync(new URL(`${g.slug}/meta.json`, root)), g.slug);
});

for (const g of index) {
  const dir = new URL(`${g.slug}/`, root);
  const meta = JSON.parse(fs.readFileSync(new URL('meta.json', dir)));
  const bed = fs.readFileSync(new URL('bed.i16', dir)), ice = fs.readFileSync(new URL('ice.u8', dir));
  const years = meta.years[1] - meta.years[0] + 1, frames = (years - 1) / meta.step + 1;

  test(`${g.slug}: files match the metadata`, () => {
    assert.ok(Number.isInteger(frames), 'step divides the years');
    assert.equal(bed.length, 2 * meta.nx * meta.ny);
    assert.equal(ice.length, meta.scenarios.length * frames * meta.nx * meta.ny);
    assert.deepEqual(meta.scenarios.map((s) => s.id), ['ssp126', 'ssp245', 'ssp585']);
    assert.ok(meta.iceMaxM > 0 && meta.iceMaxM < 2000, `iceMaxM ${meta.iceMaxM}`);
  });

  test(`${g.slug}: volume left starts at 1, falls, and orders low > middle > high by ${meta.years[1]}`, () => {
    for (const s of meta.scenarios) {
      const v = s.volumeLeft;
      assert.equal(v.median.length, years);
      assert.ok(Math.abs(v.median[0] - 1) < 1e-6, `${s.id} starts at its own ${meta.years[0]} volume`);
      assert.ok(v.median[years - 1] < v.median[0]);
      for (let y = 0; y < years; y++) assert.ok(v.min[y] <= v.median[y] && v.median[y] <= v.max[y], `${s.id} ${meta.years[0] + y}`);
      assert.equal(s.models, meta.models.length);
    }
    const end = meta.scenarios.map((s) => s.volumeLeft.median[years - 1]);
    // Strictly ordered while ice is left; two scenarios may tie only once both have lost it all
    // (Grinnell is gone by 2100 under both SSP2-4.5 and SSP5-8.5, as OGGM's published runs agree).
    const gone = (v) => v < 0.001;
    for (let i = 0; i < 2; i++) assert.ok(end[i] > end[i + 1] || (gone(end[i]) && gone(end[i + 1])), `${end}`);
    assert.ok(end[0] > end[2], `${end}`);
  });

  test(`${g.slug}: the mapped ice thins from the first keyframe to the last`, () => {
    const n = meta.nx * meta.ny;
    const sum = (s, f) => { let t = 0; const o = (s * frames + f) * n; for (let k = 0; k < n; k++) t += (ice[o + k] / 255) ** 2; return t; };
    for (let s = 0; s < meta.scenarios.length; s++) assert.ok(sum(s, frames - 1) < sum(s, 0), meta.scenarios[s].id);
  });

  test(`${g.slug}: credits name OGGM, its projection setup, CMIP6 and the terrain`, () => {
    const dois = meta.credits.map((c) => c.doi).filter(Boolean);
    for (const d of ['10.5194/gmd-12-909-2019', '10.5281/zenodo.8286064', '10.5194/gmd-9-1937-2016', '10.7265/N5-RGI-60']) assert.ok(dois.includes(d), d);
    assert.ok(meta.credits.some((c) => /Copernicus/.test(c.text)), 'terrain credit');
    assert.match(meta.oggm, /^\d+\.\d+/);
    assert.deepEqual(meta.biasPeriod, ['2000', '2019']);
  });
}
