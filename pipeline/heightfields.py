"""
The muriel.heightfield/2 headers for a bundle's four raster files.

Each bundle file stays raw little-endian samples, byte for byte what bake.py
and detail.py wrote before 2026-12-17. What changes is that each file is now
described by a muriel.heightfield/2 header (muriel/geo_heightfield.py, pinned
in pyproject.toml), kept in meta.json and detail.json under "heightfields":

  meta.json    bed.i16      int16le  linear, metres            provenance inferred (OGGM)
               ice.u8       uint8    square, scale = iceMaxM,  provenance inferred (OGGM)
                            bands = scenario x year
  detail.json  surface.u16  uint16le linear, 0.1 m above surfaceOffsetM, measured (GLO-30)
               thick.u16    uint16le linear, 0.1 m,          provenance inferred (consensus)

All four are point-registered: meta.json's x0, y0 is the centre of the
north-west cell, rows run north to south, and detail node (i * factor,
j * factor) is meta node (i, j), so the detail grid shares that origin.
None has a nodata code: the bake refuses holes rather than storing them.

The legacy fields (iceMaxM, surfaceOffsetM, encoding) stay, for Icemelt's
adapter and for people reading the JSON.

`python pipeline/heightfields.py` backfills the headers into every bundle and
verifies each file against them, without rebaking.
"""

import json
import os
import sys

import numpy as np
from muriel.geo_heightfield import decode_bands, read_header

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GLACIERS = os.path.join(ROOT, 'web', 'glaciers')
_NP = {'int16le': '<i2', 'uint16le': '<u2', 'uint8': 'u1'}
_RAW_MAX = {'int16le': 32767, 'uint16le': 65535, 'uint8': 255}


def _valid(header):
    read_header(header)   # raises on anything muriel cannot read
    return header


def _base(meta, nx, ny, cell):
    return {
        'format': 'muriel.heightfield/2', 'nx': nx, 'ny': ny, 'bands': 1, 'nodata': None,
        'transform': {'x0': meta['x0'], 'y0': meta['y0'], 'dx': cell, 'dy': cell},
        'registration': 'point', 'crs': meta['proj4'], 'unit': 'm',
    }


def bundle_headers(meta):
    """Headers for bed.i16 and ice.u8, from the fields bake.py puts in meta.json."""
    base = _base(meta, meta['nx'], meta['ny'], meta['dxM'])
    y0, y1 = meta['years']
    years = list(range(y0, y1 + 1, meta['step']))
    scenarios = [s['id'] for s in meta['scenarios']]
    bed = {**base, 'dtype': 'int16le', 'transfer': 'linear', 'scale': 1, 'offset': 0,
           'provenance': 'inferred', 'source': f"OGGM {meta['oggm']} glacier directory terrain minus its inverted ice thickness, {meta['rgi']}"}
    ice = {**base, 'dtype': 'uint8', 'transfer': 'square', 'scale': meta['iceMaxM'], 'offset': 0,
           'bands': len(scenarios) * len(years),
           'axes': [{'name': 'scenario', 'values': scenarios}, {'name': 'year', 'values': years}],
           'provenance': 'inferred',
           'source': f"OGGM {meta['oggm']} simulated thickness (distribute_2d), per-cell median over the climate models, {meta['rgi']}"}
    return {'bed.i16': _valid(bed), 'ice.u8': _valid(ice)}


def detail_headers(meta, detail):
    """Headers for surface.u16 and thick.u16, from meta.json and detail.json."""
    base = _base(meta, detail['nx'], detail['ny'], detail['cellM'])
    surface = {**base, 'dtype': 'uint16le', 'transfer': 'linear', 'scale': 0.1, 'offset': detail['surfaceOffsetM'],
               'datum': 'EGM2008', 'provenance': 'measured', 'source': detail['sources']['surface']}
    thick = {**base, 'dtype': 'uint16le', 'transfer': 'linear', 'scale': 0.1, 'offset': 0,
             'provenance': 'inferred', 'source': detail['sources']['thickness']}
    return {'surface.u16': _valid(surface), 'thick.u16': _valid(thick)}


def check_file(path, header, source=None):
    """
    Raise unless `path` is exactly what `header` describes: the byte count,
    muriel's decode agreeing with a NumPy decode of the same bytes, and, when
    the float values it was written from are given, each code within half a
    step of them (so the header is the encoding, not a description of it).
    """
    h = read_header(header)
    raw = np.fromfile(path, _NP[h['dtype']])
    n = h['nx'] * h['ny']
    if raw.size != n * h['bands']:
        raise SystemExit(f'{path}: {raw.size} samples, header says {n} x {h["bands"]}')
    scale, offset = h['scale'], h['offset']
    if h['transfer'] == 'square':
        ours = (raw / _RAW_MAX[h['dtype']]) ** 2 * scale + offset
    else:
        ours = raw * scale + offset
    with open(path, 'rb') as f:
        grids = decode_bands(h, f.read())
    theirs = np.concatenate([np.asarray(g.data, dtype=np.float64) for g in grids])
    # muriel's JS half stores Float32; Python keeps doubles. Either way agree to float32 precision.
    worst = float(np.max(np.abs(theirs - ours) / np.maximum(1, np.abs(ours))))
    if worst > 1e-6:
        raise SystemExit(f'{path}: muriel decodes differently from the header rule (relative {worst:.2e})')
    if source is not None:
        src = np.asarray(source, dtype=np.float64).reshape(-1)
        if h['transfer'] == 'square':
            want = np.sqrt(np.maximum(0, (src - offset) / scale)) * _RAW_MAX[h['dtype']]
        else:
            want = (src - offset) / scale
        off = float(np.max(np.abs(want - raw)))
        if off > 0.5 + 1e-6:
            raise SystemExit(f'{path}: a code is {off:.3f} steps from the value it was written from')


def _write_json(obj, path):
    with open(path, 'w', newline='\n') as f:
        json.dump(obj, f, indent=1)


def backfill(slug):
    dest = os.path.join(GLACIERS, slug)
    meta_path, detail_path = os.path.join(dest, 'meta.json'), os.path.join(dest, 'detail.json')
    with open(meta_path) as f:
        meta = json.load(f)
    meta['heightfields'] = bundle_headers(meta)
    for name, h in meta['heightfields'].items():
        check_file(os.path.join(dest, name), h)
    _write_json(meta, meta_path)
    done = list(meta['heightfields'])
    if os.path.exists(detail_path):
        with open(detail_path) as f:
            detail = json.load(f)
        detail['heightfields'] = detail_headers(meta, detail)
        for name, h in detail['heightfields'].items():
            check_file(os.path.join(dest, name), h)
        _write_json(detail, detail_path)
        done += list(detail['heightfields'])
    print(f'{slug}: {", ".join(done)}')


if __name__ == '__main__':
    with open(os.path.join(GLACIERS, 'index.json')) as f:
        slugs = sys.argv[1:] or [g['slug'] for g in json.load(f)]
    for s in slugs:
        backfill(s)
