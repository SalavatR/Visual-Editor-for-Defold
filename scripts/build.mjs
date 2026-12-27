import * as esbuild from 'esbuild';
import { readdirSync, copyFileSync, mkdirSync } from 'node:fs';
const watch = process.argv.includes('--watch');
const test = process.argv.includes('--test');
const prod = process.argv.includes('--production');
const common = { bundle: true, sourcemap: !prod, minify: prod, logLevel: 'warning' };
const configs = [
  { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node18', external: ['vscode'] },
  { ...common, entryPoints: ['src/webview/main.ts'], outfile: 'dist/webview.js', platform: 'browser', format: 'iife', target: 'es2022' },
  { ...common, entryPoints: ['src/webview/scriptDialog.ts'], outfile: 'dist/scriptDialog.js', platform: 'browser', format: 'iife', target: 'es2022' },
  { ...common, entryPoints: ['src/webview/translations.ts'], outfile: 'dist/translations.js', platform: 'browser', format: 'iife', target: 'es2022' },
];
if (test) configs.push({ ...common, entryPoints: readdirSync('test').filter(f => f.endsWith('.ts')).map(f => 'test/' + f), outdir: 'dist/test', platform: 'node', format: 'cjs', target: 'node18', external: ['vscode'] });
mkdirSync('dist', { recursive: true });
copyFileSync('src/webview/style.css', 'dist/webview.css');
copyFileSync('src/webview/scriptDialog.css', 'dist/scriptDialog.css');
copyFileSync('src/webview/translations.css', 'dist/translations.css');
mkdirSync('dist/lua', { recursive: true });
copyFileSync('resources/lua/editor.lua', 'dist/lua/editor.lua');
// Compiled by hand with `npm run build:java`, so that a build does not need a JDK.
mkdirSync('dist/java', { recursive: true });
for (const f of readdirSync('resources/java')) copyFileSync('resources/java/' + f, 'dist/java/' + f);
if (watch) for (const c of configs) await (await esbuild.context(c)).watch();
else await Promise.all(configs.map(c => esbuild.build(c)));
