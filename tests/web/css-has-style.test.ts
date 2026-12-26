import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';

// 11-09 publish sheet scroll: an attribute inside :has() makes Chromium re-check every :has() anchor
// (body included) whenever that attribute changes anywhere. A [style] test there meant each inline
// style write (the sheet's pointer spot, progress bars) restyled every button and image on the page.
const files = (dir: string): string[] => readdirSync(dir, {withFileTypes: true})
  .flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : []);

test('no :has() argument tests the style attribute', () => {
  for (const file of files('src/web')) {
    const css = readFileSync(file, 'utf8');
    for (let at = css.indexOf(':has('); at >= 0; at = css.indexOf(':has(', at + 1)) {
      let depth = 0, end = at + 4;
      for (; end < css.length; end++) { if (css[end] === '(') depth++; else if (css[end] === ')' && --depth === 0) break; }
      const argument = css.slice(at, end + 1);
      assert.ok(!/\[\s*style\b/.test(argument), `${file}: ${argument.slice(0, 120)}`);
    }
  }
});
