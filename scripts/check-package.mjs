// Fails when a helper that works here, the colors of the log, or the licenses of others, are missing from the package.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const file = `${name}-${version}.vsix`;
const packed = new Set(execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n'));
const missing = [...readdirSync('resources/java').map(f => 'dist/java/' + f), 'dist/lua/editor.lua', 'dist/scriptDialog.js', 'dist/scriptDialog.css', 'dist/translations.js', 'dist/translations.css', 'THIRD_PARTY_NOTICES.md', 'resources/defold-log.tmLanguage.json', 'resources/translations.schema.json', 'resources/defold-log.language.json'].filter(f => !packed.has('extension/' + f));
if (missing.length) {
  rmSync(file);
  throw new Error(`Missing in ${file}, which was removed: ${missing.join(', ')}`);
}
