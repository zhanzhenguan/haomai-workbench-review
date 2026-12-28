import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// 11-09 app speed check: these pages re-render every second (header clock) or format a date per row.
// Building an Intl.DateTimeFormat costs ~50x formatting with one, so each formatter is built once at module level.
const files = ['src/web/features/hot/HotController.ts', 'src/web/features/digital/ExtractController.ts', 'src/web/hooks/video-read.ts', 'src/web/features/digital/DigitalController.ts', 'src/web/features/data/BenchmarkUI.tsx', 'src/web/features/data/Data.tsx'];

test('per-render date formatting reuses module-level formatters', () => {
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/new Intl\.DateTimeFormat\(|\.toLocale(Date|Time)String\(/.test(line))
        assert.match(line, /^const \w+=new Intl\.DateTimeFormat\(/, `${file}:${index + 1} builds a formatter inside a function`);
    });
  }
});
