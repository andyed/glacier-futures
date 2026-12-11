// The gallery: one card per baked glacier, from its meta.json and check.json.
const pct = (v) => `${Math.round(v * 100)}%`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

const list = document.querySelector('.gf-gallery');
const [index, notes] = await Promise.all([getJson('glaciers/index.json').then((i) => i ?? []), getJson('glaciers/notes.json')]);
const cards = await Promise.all(index.map(async (g) => {
  const [meta, check] = await Promise.all([getJson(`glaciers/${g.slug}/meta.json`), g.checked ? getJson(`glaciers/${g.slug}/check.json`) : null]);
  if (!meta) return '';
  const last = meta.years[1] - meta.years[0];
  const rows = meta.scenarios.map((s) => {
    const v = s.volumeLeft;
    return `<li><span>${esc(s.label)} <small>${esc(s.name)}</small></span><b>${pct(v.median[last])}</b> <small>(${pct(v.min[last])}–${pct(v.max[last])})</small></li>`;
  }).join('');
  const checked = check?.passed ? `Volume matches OGGM's published projection within ${check.worstPoints.toFixed(1)} points`
    : check ? `Volume differs from OGGM's published projection by ${check.worstPoints.toFixed(1)} points` : 'Not yet checked';
  return `<li class="gf-card"><a href="index.html?g=${encodeURIComponent(g.slug)}">
    <h2>${esc(meta.name)}</h2><p>${esc(meta.region)}</p>
    <ul class="gf-card-ssp">${rows}</ul><p class="gf-card-check">${checked}</p>${notes?.[g.slug] ? `<p class="gf-card-note">${esc(notes[g.slug])}</p>` : ''}</a></li>`;
}));
list.innerHTML = cards.join('') || '<li>No glaciers baked yet.</li>';
