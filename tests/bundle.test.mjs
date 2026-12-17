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

  test(`${g.slug}: every raster file has a muriel.heightfield/2 header that matches it`, () => {
    const d = JSON.parse(fs.readFileSync(new URL('detail.json', dir)));
    const headers = { ...meta.heightfields, ...d.heightfields };
    assert.deepEqual(Object.keys(headers).sort(), ['bed.i16', 'ice.u8', 'surface.u16', 'thick.u16']);
    const bytesPer = { int16le: 2, uint16le: 2, uint8: 1 };
    for (const [file, h] of Object.entries(headers)) {
      assert.equal(h.format, 'muriel.heightfield/2', file);
      assert.equal(h.registration, 'point', file);
      assert.deepEqual([h.transform.x0, h.transform.y0], [meta.x0, meta.y0], `${file} shares the OGGM origin`);
      assert.equal(fs.statSync(new URL(file, dir)).size, h.nx * h.ny * h.bands * bytesPer[h.dtype], file);
    }
    const ice = headers['ice.u8'];
    assert.equal(ice.transfer, 'square');
    assert.equal(ice.scale, meta.iceMaxM);
    assert.deepEqual(ice.axes[0].values, meta.scenarios.map((s) => s.id));
    assert.deepEqual(ice.axes[1].values, Array.from({ length: frames }, (_, i) => meta.years[0] + i * meta.step));
    assert.equal(headers['surface.u16'].offset, d.surfaceOffsetM);
    assert.equal(headers['surface.u16'].transform.dx, d.cellM);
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

  test(`${g.slug}: has a drawing grid made for this bake, with its sources credited`, () => {
    const d = JSON.parse(fs.readFileSync(new URL('detail.json', dir)));
    for (const k of ['rgi', 'nx', 'ny', 'dxM', 'x0', 'y0']) assert.equal(d.of[k], meta[k], `detail.json made for another ${k}`);
    assert.ok(Number.isInteger(d.factor) && d.factor >= 1);
    assert.equal(d.nx, (meta.nx - 1) * d.factor + 1, 'every OGGM node is a drawing-grid node (x)');
    assert.equal(d.ny, (meta.ny - 1) * d.factor + 1, 'every OGGM node is a drawing-grid node (y)');
    assert.ok(Math.abs(d.cellM * d.factor - meta.dxM) < 1e-6);
    const surface = fs.readFileSync(new URL('surface.u16', dir)), thick = fs.readFileSync(new URL('thick.u16', dir));
    assert.equal(surface.length, 2 * d.nx * d.ny);
    assert.equal(thick.length, 2 * d.nx * d.ny);
    let ice = 0;
    for (let k = 0; k < d.nx * d.ny; k++) if (thick.readUInt16LE(2 * k) > 0) ice++;
    assert.ok(ice > 0, 'some starting ice');
    const dois = d.credits.map((c) => c.doi);
    for (const doi of ['10.5270/ESA-c5d3d65', '10.1038/s41561-019-0300-3']) assert.ok(dois.includes(doi), doi);
  });

  test(`${g.slug}: credits name OGGM, its projection setup, CMIP6 and the terrain`, () => {
    const dois = meta.credits.map((c) => c.doi).filter(Boolean);
    for (const d of ['10.5194/gmd-12-909-2019', '10.5281/zenodo.8286064', '10.5194/gmd-9-1937-2016', '10.7265/N5-RGI-60']) assert.ok(dois.includes(d), d);
    assert.ok(meta.credits.some((c) => /Copernicus/.test(c.text)), 'terrain credit');
    assert.match(meta.oggm, /^\d+\.\d+/);
    assert.deepEqual(meta.biasPeriod, ['2000', '2019']);
  });
}
