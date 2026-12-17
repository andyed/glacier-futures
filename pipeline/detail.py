"""Bake a finer map of a glacier's terrain and starting ice for the viewer to draw.

    uv run python -I pipeline/detail.py mendenhall

bake.py's bundle holds OGGM's map: terrain and ice on the grid OGGM models on
(156 m for Mendenhall). That grid stays the source of every number on the page
and of where and how fast the ice goes. This step adds, over the same extent
and in the same projection, a finer grid for drawing only (about 30 m; OGGM's
grid divided by a whole number, so every OGGM grid node is also a node here):

  - surface: Copernicus DEM GLO-30 (global, 30 m), read straight from its
    cloud-optimised tiles, bilinear (area average where the grid is coarser)
  - thickness: the consensus estimate of Farinotti et al. 2019 for this glacier
    (an ensemble of up to five inversion models), as OGGM hosts it per glacier
  - bed: surface minus thickness. Modelled, not surveyed: the DEM's surface
    (2011-2015) and the consensus outline's date can differ, so thin edges can
    disagree by metres.

The viewer draws the ice as this thickness times OGGM's share left in each map
cell (the scenario's median thickness in that year over its median in the first
year), so the ice keeps its mapped shape and thins and retreats where OGGM says
it does. Nothing here changes a modelled number. Only the chosen glacier's ice
is drawn; neighbouring glaciers show as their surface, without ice.

Output, web/glaciers/<slug>/:
  detail.json   grid (nx, ny, cellM, factor) tied to meta.json, encoding, sources, credits
  surface.u16   decimetres above surfaceOffsetM, row 0 = north
  thick.u16     decimetres
  (detail.json carries a muriel.heightfield/2 header for each: pipeline/heightfields.py)
Downloads go to data/detail/ (ignored by git).
"""
import argparse
import json
import math
import os
import sys
import urllib.request

import numpy as np
import rasterio
from pyproj import CRS, Transformer
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I leaves the script's folder off sys.path
from heightfields import check_file, detail_headers

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CACHE = os.path.join(ROOT, 'data', 'detail')
TARGET_M = 30        # GLO-30's spacing; the factor is chosen to land near it
MAX_NODES = 700      # nodes along the longer side, to keep the mesh light enough for phones
GLO30 = 'https://copernicus-dem-30m.s3.amazonaws.com/{n}/{n}.tif'
CONSENSUS = 'https://cluster.klima.uni-bremen.de/~fmaussion/icevol/composite/{reg}/{rgi}_thickness.tif'
CREDITS = [   # `layer` places each in the viewer's Sources sheet
    {'layer': 'terrain', 'text': 'Copernicus DEM GLO-30 (2011-2015), read from its open tiles on AWS. Produced using '
             'Copernicus WorldDEM-30 (c) DLR e.V. 2010-2014 and (c) Airbus Defence and Space GmbH 2014-2018, '
             'provided under COPERNICUS by the European Union and ESA; all rights reserved',
     'doi': '10.5270/ESA-c5d3d65'},
    {'layer': 'ice', 'text': 'Consensus ice thickness of Farinotti et al. 2019 (Nature Geoscience 12, 168-173), an '
             'ensemble of up to five inversion models, as OGGM hosts it for this glacier',
     'doi': '10.1038/s41561-019-0300-3'},
]
GDAL_ENV = {'GDAL_DISABLE_READDIR_ON_OPEN': 'EMPTY_DIR', 'CPL_VSIL_CURL_ALLOWED_EXTENSIONS': '.tif',
            'GDAL_HTTP_MAX_RETRY': '3', 'GDAL_HTTP_RETRY_DELAY': '2'}


def tile_name(lat, lon):
    """GLO-30 tile whose south-west corner is (lat, lon), both whole degrees."""
    ns, ew = ('N' if lat >= 0 else 'S'), ('E' if lon >= 0 else 'W')
    return f'Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM'


def exists(url):
    req = urllib.request.Request(url, method='HEAD')
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status == 200
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):   # no tile: open ocean
            return False
        raise


def fetch(url, dest):
    if not os.path.exists(dest):
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        tmp = dest + '.part'
        urllib.request.urlretrieve(url, tmp)
        os.replace(tmp, dest)
    return dest


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('slug', help='a glacier already baked by bake.py, e.g. mendenhall')
    a = ap.parse_args()

    dest = os.path.join(ROOT, 'web', 'glaciers', a.slug)
    with open(os.path.join(dest, 'meta.json')) as f:
        meta = json.load(f)
    nx, ny, dx, rgi = meta['nx'], meta['ny'], meta['dxM'], meta['rgi']
    factor = max(1, min(round(dx / TARGET_M), (MAX_NODES - 1) // (max(nx, ny) - 1)))
    cell = dx / factor
    nxd, nyd = (nx - 1) * factor + 1, (ny - 1) * factor + 1
    # meta's x0, y0 are the centre of OGGM's north-west cell; the detail grid's
    # pixel centres sit on the same nodes.
    transform = Affine(cell, 0, meta['x0'] - cell / 2, 0, -cell, meta['y0'] + cell / 2)
    crs = CRS.from_proj4(meta['proj4'])
    print(f'{meta["name"]}: OGGM grid {nx} x {ny} at {dx:.0f} m; detail {nxd} x {nyd} at {cell:.1f} m (x{factor})')

    # Surface: every GLO-30 tile under the extent (plus a cell), warped straight into the grid.
    to_ll = Transformer.from_crs(crs, 'EPSG:4326', always_xy=True)
    xs = np.linspace(meta['x0'] - cell, meta['x0'] + (nxd - 1) * cell + cell, 50)
    ys = np.linspace(meta['y0'] + cell, meta['y0'] - (nyd - 1) * cell - cell, 50)
    gx, gy = np.meshgrid(xs, ys)
    lon, lat = to_ll.transform(gx.ravel(), gy.ravel())
    tiles = sorted({tile_name(la, lo) for la in range(math.floor(min(lat)), math.floor(max(lat)) + 1)
                    for lo in range(math.floor(min(lon)), math.floor(max(lon)) + 1)})
    surface = np.full((nyd, nxd), np.nan, np.float32)
    resampling = Resampling.bilinear if cell <= 36 else Resampling.average
    with rasterio.Env(**GDAL_ENV):
        for name in tiles:
            url = GLO30.format(n=name)
            if not exists(url):
                print(f'  {name}: no tile (ocean)')
                continue
            with rasterio.open('/vsicurl/' + url) as src:
                reproject(source=rasterio.band(src, 1), destination=surface, src_nodata=src.nodata,
                          dst_transform=transform, dst_crs=crs, dst_nodata=np.nan, init_dest_nodata=False,
                          resampling=resampling)
            print(f'  {name}: read')
    holes = int(np.isnan(surface).sum())
    if holes:
        raise SystemExit(f'{holes} cells without GLO-30 terrain; not baking')

    # Thickness: the consensus GeoTIFF for this glacier; outside the glacier is no ice, not unknown.
    reg = rgi[:8]
    tif = fetch(CONSENSUS.format(reg=reg, rgi=rgi), os.path.join(CACHE, f'{rgi}_thickness.tif'))
    thick = np.zeros((nyd, nxd), np.float32)
    with rasterio.open(tif) as src:
        t = src.read(1).astype(np.float32)
        bad = ~np.isfinite(t) | (t < 0)
        if src.nodata is not None:
            bad |= t == src.nodata
        t[bad] = 0
        src_cell = abs(src.transform.a)
        reproject(source=t, destination=thick, src_transform=src.transform, src_crs=src.crs,
                  dst_transform=transform, dst_crs=crs,
                  resampling=Resampling.bilinear if cell <= src_cell * 1.2 else Resampling.average)
        print(f'  consensus thickness: {src.width} x {src.height} at {src_cell:.0f} m, max {t.max():.0f} m')
    thick[thick < 0.5] = 0

    # How well the two grids line up: off the ice, OGGM's terrain and GLO-30 should agree.
    bed_o = np.fromfile(os.path.join(dest, 'bed.i16'), '<i2').reshape(ny, nx).astype(np.float32)
    ice_o = np.fromfile(os.path.join(dest, 'ice.u8'), np.uint8)[:nx * ny].reshape(ny, nx)
    off = (ice_o == 0) & (thick[::factor, ::factor] == 0)
    diff = surface[::factor, ::factor][off] - bed_o[off]
    print(f'  off the ice, GLO-30 minus OGGM terrain at OGGM nodes: median {np.median(diff):+.1f} m, '
          f'mean |d| {np.abs(diff).mean():.1f} m over {off.sum()} cells')

    offset = math.floor(float(surface.min())) - 1
    s16 = np.round((surface - offset) * 10)
    t16 = np.round(thick * 10)
    if s16.max() > 65535 or t16.max() > 65535:
        raise SystemExit('heights do not fit Uint16 decimetres')
    s16.astype('<u2').tofile(os.path.join(dest, 'surface.u16'))
    t16.astype('<u2').tofile(os.path.join(dest, 'thick.u16'))
    detail = {
        'of': {k: meta[k] for k in ('rgi', 'nx', 'ny', 'dxM', 'x0', 'y0')},
        'nx': nxd, 'ny': nyd, 'factor': factor, 'cellM': cell, 'surfaceOffsetM': offset,
        'iceAreaKm2': round(float((thick > 0).sum()) * cell * cell / 1e6, 2),
        'iceVolumeKm3': round(float(thick.sum()) * cell * cell / 1e9, 3),
        'encoding': 'surface.u16: Uint16 decimetres above surfaceOffsetM; thick.u16: Uint16 decimetres; '
                    '[row][col], row 0 = north; node (i * factor, j * factor) is meta.json\'s node (i, j)',
        'sources': {'surface': 'Copernicus DEM GLO-30 (' + ', '.join(tiles) + ')',
                    'thickness': CONSENSUS.format(reg=reg, rgi=rgi)},
        'credits': CREDITS,
    }
    detail['heightfields'] = detail_headers(meta, detail)
    check_file(os.path.join(dest, 'surface.u16'), detail['heightfields']['surface.u16'], surface)
    check_file(os.path.join(dest, 'thick.u16'), detail['heightfields']['thick.u16'], thick)
    with open(os.path.join(dest, 'detail.json'), 'w', newline='\n') as f:   # same bytes on Windows
        json.dump(detail, f, indent=1)
    size = sum(os.path.getsize(os.path.join(dest, x)) for x in ('surface.u16', 'thick.u16')) / 1e6
    print(f'wrote web/glaciers/{a.slug}/detail.json + surface.u16 + thick.u16 ({size:.1f} MB); '
          f'starting ice {detail["iceAreaKm2"]} km2, {detail["iceVolumeKm3"]} km3')


if __name__ == '__main__':
    main()
