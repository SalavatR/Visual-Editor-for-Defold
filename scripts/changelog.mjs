// Gives the changes under "Unreleased" the version that `npm version` has just set. With --check only says whether there are any.
import { readFileSync, writeFileSync } from 'node:fs';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const text = readFileSync('CHANGELOG.md', 'utf8');
const [, notes] = /^## Unreleased[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text) ?? [];
if (!notes?.trim()) throw new Error('CHANGELOG.md has no changes under "## Unreleased"');
if (!process.argv.includes('--check')) writeFileSync('CHANGELOG.md', text.replace(/^## Unreleased[ \t]*$/m, `## ${version}`));
