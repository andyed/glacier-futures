"""Cut the CMIP6 monthly temperature and precipitation over one point out of
OGGM's hosted GCM files, without downloading the whole files.

OGGM hosts each GCM run as a global NetCDF4 file of about 600 MB
(https://cluster.klima.uni-bremen.de/~oggm/cmip6/GCM/, open, no login). Most
store one uncompressed (1, lat, lon) chunk per month, and the server takes
byte ranges. For those, this reads the file's metadata over HTTP, works out
where the 3 x 3 cells around the point sit in each monthly chunk, fetches only
those bytes, and writes a small file (about 100 KB) with the variables and
attributes that OGGM's gcm_climate.process_cmip_data reads. Compressed or
NetCDF3 files can't be cut this way: those are downloaded whole, cut and
deleted.

Checked: a byte-range cut of EC-Earth3 ssp126 tas matched the whole file
exactly, all nine cells, every month.
"""
import asyncio
import os

import aiohttp
import fsspec
import h5py
import numpy as np
import xarray as xr

BASE = 'https://cluster.klima.uni-bremen.de/~oggm/cmip6/GCM'
MEMBER = 'r1i1p1f1'
# Every GCM OGGM hosts with SSP1-2.6, SSP2-4.5 and SSP5-8.5 to 2100
# (all_gcm_list.csv, checked 2026-12-10).
GCMS = ['BCC-CSM2-MR', 'CAMS-CSM1-0', 'CESM2', 'CESM2-WACCM', 'EC-Earth3', 'EC-Earth3-Veg', 'FGOALS-f3-L',
        'GFDL-ESM4', 'INM-CM4-8', 'INM-CM5-0', 'MPI-ESM1-2-HR', 'MRI-ESM2-0', 'NorESM2-MM']
SSPS = ['ssp126', 'ssp245', 'ssp585']


async def _fetch_ranges(url, ranges, conc=48):
    sem = asyncio.Semaphore(conc)
    out = [None] * len(ranges)
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120)) as s:
        async def one(k, a, b):
            for attempt in range(6):
                try:
                    async with sem, s.get(url, headers={'Range': f'bytes={a}-{b - 1}'}) as r:
                        if r.status != 206:
                            raise RuntimeError(f'HTTP {r.status}')
                        out[k] = await r.read()
                        if len(out[k]) != b - a:
                            raise RuntimeError('short read')
                        return
                except Exception:
                    if attempt == 5:
                        raise
                    await asyncio.sleep(1 + attempt * 2)
        await asyncio.gather(*(one(k, a, b) for k, (a, b) in enumerate(ranges)))
    return out


def _window(lat, lon, plat, plon):
    """Row and column indices of the 3 x 3 cells around the point."""
    ny, nx = len(lat), len(lon)
    j0 = int(np.argmin(np.abs(lat - plat)))
    i0 = int(np.argmin(np.abs(((lon - plon % 360) + 180) % 360 - 180)))
    js = [min(max(j, 0), ny - 1) for j in (j0 - 1, j0, j0 + 1)]
    cols = [(i0 + d) % nx for d in (-1, 0, 1)]
    if cols != sorted(cols):
        raise RuntimeError('3 x 3 window crosses the date line')
    return js, cols, j0, i0


def _save(ds, dest, url, plat, plon):
    ds.attrs['glacier_futures_subset'] = f'3 x 3 cells around {plat}, {plon} cut from {url}'
    ds.to_netcdf(dest + '.part')
    os.replace(dest + '.part', dest)


def _cut_whole(name, url, var, dest, plat, plon, tmp):
    import requests
    os.makedirs(tmp, exist_ok=True)
    path = os.path.join(tmp, name)
    with requests.get(url, stream=True, timeout=600) as r:
        r.raise_for_status()
        with open(path, 'wb') as fh:
            fh.writelines(r.iter_content(2 ** 22))
    try:
        with xr.open_dataset(path, decode_times=False) as full:
            js, cols, _, _ = _window(full['lat'].values, full['lon'].values, plat, plon)
            ds = full[[var]].isel(lat=js, lon=cols).load()
            ds.attrs = dict(full.attrs)
        _save(ds, dest, url, plat, plon)
    finally:
        os.remove(path)


def cut(gcm, ssp, var, plat, plon, out_dir):
    """Write <out_dir>/<gcm>_<ssp>_r1i1p1f1_<var>.nc unless it exists; return its path."""
    name = f'{gcm}_{ssp}_{MEMBER}_{var}.nc'
    dest = os.path.join(out_dir, name)
    if os.path.exists(dest):
        return dest
    os.makedirs(out_dir, exist_ok=True)
    url = f'{BASE}/{gcm}/{name}'
    f = fsspec.open(url, block_size=2 ** 16).open()
    try:
        h = h5py.File(f, 'r')
    except OSError:   # NetCDF3, not HDF5
        _cut_whole(name, url, var, dest, plat, plon, os.path.join(out_dir, 'tmp'))
        return dest
    v = h[var]
    nt, ny, nx = v.shape
    if v.chunks != (1, ny, nx) or v.compression:
        h.close()
        _cut_whole(name, url, var, dest, plat, plon, os.path.join(out_dir, 'tmp'))
        return dest
    lat, lon = h['lat'][:], h['lon'][:]
    js, cols, _, _ = _window(lat, lon, plat, plon)
    dsid, size = v.id, v.dtype.itemsize
    ranges = []
    for t in range(nt):
        off = dsid.get_chunk_info_by_coord((t, 0, 0)).byte_offset
        for j in js:
            a = off + (j * nx + cols[0]) * size
            ranges.append((a, a + 3 * size))
    raw = asyncio.run(_fetch_ranges(url, ranges))
    vals = np.frombuffer(b''.join(raw), dtype=v.dtype).astype('f4').reshape(nt, 3, 3)
    # Time and attributes through xarray (small variables), so the cut keeps the
    # GCM's calendar and units exactly.
    full = xr.open_dataset(fsspec.open(url, block_size=2 ** 16).open(), engine='h5netcdf', decode_times=False)
    da = xr.DataArray(vals, dims=('time', 'lat', 'lon'),
                      coords={'time': full['time'], 'lat': full['lat'][js], 'lon': full['lon'][cols]},
                      attrs=dict(full[var].attrs), name=var)
    ds = da.to_dataset()
    ds.attrs = dict(full.attrs)
    _save(ds, dest, url, plat, plon)
    full.close()
    h.close()
    return dest


def cut_all(plat, plon, out_dir, gcms=GCMS, ssps=SSPS, log=print):
    for gcm in gcms:
        for ssp in ssps:
            for var in ('tas', 'pr'):
                cut(gcm, ssp, var, plat, plon, out_dir)
            log(f'climate {gcm} {ssp}: cut')
