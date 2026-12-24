// Prints the changes of the version that a tag names. Fails when the tag, package.json and CHANGELOG.md do not agree.
import { readFileSync } from 'node:fs';
const tag = process.argv[2];
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (tag !== `v${version}`) throw new Error(`The tag is ${tag}, but package.json has version ${version}`);
const part = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).slice(1).find(p => p.split(/\r?\n/, 1)[0].trim() === version);
const notes = part?.slice(part.indexOf('\n')).trim();
if (!notes) throw new Error(`CHANGELOG.md says nothing about ${version}`);
console.log(notes);
