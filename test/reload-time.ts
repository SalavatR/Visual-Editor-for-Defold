// Builds a project and times small rebuilds. It writes into the project: use a copy.
//   node dist/test/reload-time.js <copy of a project> <file>...
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Builder } from '../src/host/build';
import { findDefold } from '../src/host/defold';
import { ProjectSource } from '../src/host/project';
import { affected } from '../src/host/references';
const [root, ...files] = process.argv.slice(2);
void (async () => {
  const builder = new Builder(findDefold(process.env.DEFOLD)!, join(root, '../cache'), join(__dirname, '../java'), () => {});
  const source = new ProjectSource(root);
  for (const f of [files[0], ...files]) {
    const file = join(root, f);
    const before = readFileSync(file);
    if (/\.(script|gui_script|lua)$/.test(f)) writeFileSync(file, `local _ = ${Date.now()}\n` + before);
    else if (!/\.png$/.test(f)) appendFileSync(file, '\n');
    const start = Date.now();
    const inputs = await affected(source, [f]);
    const search = Date.now() - start;
    const r = await builder.rebuild(root, inputs);
    console.log(f, `search ${search} ms, all ${Date.now() - start} ms,`, inputs.length, 'inputs,', r.changed.length, 'outputs', r.errors.slice(0, 2));
    writeFileSync(file, before);
  }
  builder.dispose();
})();
