import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

interface Rule {
  begin?: string;
  match?: string;
  name?: string;
  contentName?: string;
}
const grammar: { patterns: Rule[] } = JSON.parse(readFileSync(join(__dirname, '../../resources/defold-log.tmLanguage.json'), 'utf8'));

/** How a line stands out. As in VS Code, the rule that matches first in the line wins, then the one that comes first in the file. */
function level(line: string): 'error' | 'warning' | '' {
  let best: { at: number; rule: Rule } | undefined;
  for (const rule of grammar.patterns) {
    const source = rule.begin ?? rule.match;
    const at = source === undefined ? -1 : line.search(new RegExp(source));
    if (at >= 0 && (!best || at < best.at)) best = { at, rule };
  }
  const scope = best?.rule.contentName ?? best?.rule.name ?? '';
  return scope.includes('token.error-token') ? 'error' : scope.includes('token.warn-token') ? 'warning' : '';
}

test('errors and warnings of the engine stand out in the log', () => {
  assert.equal(level('ERROR:SCRIPT: main/hero.script:2: oops'), 'error');
  assert.equal(level('FATAL:ENGINE: Unable to load project file'), 'error');
  assert.equal(level('WARNING:RENDER: slow'), 'warning');
  assert.equal(level('INFO:ENGINE: Defold Engine 1.14.1'), '');
});

test('prints that start with ERROR: or WARNING: stand out in the log', () => {
  assert.equal(level('DEBUG:SCRIPT: ERROR: no ammo in main/hero.script:12'), 'error');
  assert.equal(level('DEBUG:SCRIPT: ERROR:\t42\tnil'), 'error');
  assert.equal(level('DEBUG:SCRIPT: WARNING: low health'), 'warning');
});

test('other prints do not stand out in the log', () => {
  for (const line of ['DEBUG:SCRIPT: after', 'DEBUG:SCRIPT: ', 'DEBUG:SCRIPT: WARNINGS: 3', 'DEBUG:SCRIPT: no WARNING: here', 'DEBUG:SCRIPT: error: x', 'DEBUG:SCRIPT: ERROR 5', 'DEBUG:RENDER: ERROR: x', '  a = "WARNING: x"']) assert.equal(level(line), '', line);
});
