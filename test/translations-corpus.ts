// Reads the translations of real projects: node dist/test/translations-corpus.js <project>…
import { ProjectSource } from '../src/host/project';
import { checkTranslations } from '../src/host/translations';

void (async () => {
  for (const root of process.argv.slice(2)) {
    const options = { files: [] as string[], sourceLanguage: '', functions: process.env.FUNCTIONS?.split(',') ?? [], texts: process.env.TEXTS ? JSON.parse(process.env.TEXTS) : [], fonts: process.env.FONTS ? JSON.parse(process.env.FONTS) : {} };
    const from = performance.now();
    const r = await checkTranslations(new ProjectSource(root), options);
    const issues: Record<string, number> = {};
    const missing: Record<string, number> = {};
    const extra: Record<string, number> = {};
    for (const row of r.rows) {
      for (const l of row.missing) missing[l] = (missing[l] ?? 0) + 1;
      for (const l of row.extra) extra[l] = (extra[l] ?? 0) + 1;
      for (const c of Object.values(row.cells)) for (const i of c.issues) issues[i] = (issues[i] ?? 0) + 1;
    }
    console.log(root, `${Math.round(performance.now() - from)} ms`, JSON.stringify(r).length);
    console.log({ languages: r.languages.join(), source: r.source, groups: r.groups, derived: r.derived, rows: r.rows.length, uses: r.uses, unknown: r.unknown.length, unused: r.rows.filter(x => x.unused).length, unreadable: r.unreadable });
    console.log({ issues, missing, extra }, r.absent.slice(0, 15).map(a => [a.key, a.start, a.places[0].path, a.places[0].line + 1]), r.absent.length);
    for (const g of r.guiFonts) console.log('GUI', g.path, g.missing, g.users);
    const lacking: Record<string, string[]> = {};
    for (const row of r.rows) for (const [l, c] of Object.entries(row.cells)) if (c.letters || c.otherFont) (lacking[c.letters ? `none: ${c.letters}` : `other: ${c.otherFont}`] ??= []).push(`${l} ${c.text.slice(0, 40)}`);
    for (const [k, list] of Object.entries(lacking)) console.log('LETTERS', k, list.length, list[0]);
    console.log(r.rows.flatMap(x => Object.entries(x.cells).filter(([, c]) => c.issues.includes('placeholders')).map(([l, c]) => [l, x.source, c.text])).slice(0, 6));
  }
})();
