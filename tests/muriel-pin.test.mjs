// The pipeline (pyproject.toml) and the viewer (import maps) must decode the
// bundles with the same muriel: one commit, written in full, in all three places.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('pipeline and viewer pin the same muriel commit', () => {
  const py = /muriel @ git\+https:\/\/github\.com\/andyed\/muriel@([0-9a-f]+)/.exec(read('pyproject.toml'))?.[1];
  assert.match(py ?? '', /^[0-9a-f]{40}$/, 'pyproject.toml pins muriel by a full commit');
  for (const page of ['web/index.html', 'web/two-futures.html']) {
    const map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(read(page))[1]);
    assert.equal(map.imports['muriel/'], `https://cdn.jsdelivr.net/gh/andyed/muriel@${py}/muriel/`, page);
  }
});
