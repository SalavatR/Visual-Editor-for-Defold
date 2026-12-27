// Letters of real translations that a font lacks: node dist/test/letters-corpus.js <project> <font file> [<font file> behind it]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lettersIn, lettersOfTtf } from '../src/core/fontLetters';
import { ProjectSource } from '../src/host/project';
import { readCatalogs } from '../src/host/translations';

void (async () => {
  const [root, ...fonts] = process.argv.slice(2);
  const letters = fonts.map(f => lettersOfTtf(readFileSync(join(root, f))));
  console.log(fonts.map((f, i) => `${f}: ${letters[i]?.size}`));
  const { catalogs } = await readCatalogs(new ProjectSource(root), { files: [] });
  const count = new Map<string, Map<string, number>>();
  for (const c of catalogs.filter(c => c.lang && !c.path.includes('merged')))
    for (const e of c.entries) for (const l of lettersIn(e.text || (c.lang === 'en' ? e.key : ''))) {
      const code = l.codePointAt(0)!;
      if (letters[0]?.has(code)) continue;
      const by = count.get(c.lang!) ?? new Map();
      count.set(c.lang!, by);
      const id = `${l.trim() || 'space'} U+${code.toString(16)}${letters.slice(1).some(f => f?.has(code)) ? ' (other font)' : ''}`;
      by.set(id, (by.get(id) ?? 0) + 1);
    }
  for (const [l, by] of [...count].sort()) console.log(l, by.size, [...by].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([c, n]) => `${c} ×${n}`).join(', '));
})();
