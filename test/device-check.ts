// Runs a game in an engine that only knows our address, as a phone does, and reloads it:
//   node dist/test/device-check.js <address of this computer> <Defold.app> [...]
import assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Builder, OUTPUT } from '../src/host/build';
import { findDefold } from '../src/host/defold';
import { DeviceGame } from '../src/host/device';

const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; !ok(); i++) {
    if (i > 150) throw new Error(`Timed out: ${what}`);
    await new Promise(r => setTimeout(r, 100));
  }
};
const project = (dir: string, name: string) => {
  mkdirSync(join(dir, 'main'), { recursive: true });
  mkdirSync(join(dir, 'input'), { recursive: true });
  writeFileSync(join(dir, 'game.project'), `[project]\ntitle = ${name}\n[bootstrap]\nmain_collection = /main/main.collectionc\n[display]\nwidth = 300\nheight = 200\n`);
  writeFileSync(join(dir, 'input/game.input_binding'), '');
  writeFileSync(join(dir, 'main/main.collection'), 'name: "main"\ninstances {\n  id: "go"\n  prototype: "/main/main.go"\n}\n');
  writeFileSync(join(dir, 'main/main.go'), 'components {\n  id: "script"\n  component: "/main/main.script"\n}\n');
  writeFileSync(join(dir, 'main/main.script'), `function init(self) print("HELLO ${name}") end\n`);
};
void (async () => {
  const [host, ...apps] = process.argv.slice(2);
  let port = 18100;
  for (const app of apps) {
    const defold = findDefold(app)!;
    const dir = mkdtempSync(join(tmpdir(), 'device-'));
    const builder = new Builder(defold, dir, join(__dirname, '../java'), () => {});
    let phone: ChildProcess | undefined;
    let game: DeviceGame | undefined;
    let log = '';
    try {
      const [there, here] = [join(dir, 'there'), join(dir, 'here')];
      project(there, 'THERE');
      project(here, 'HERE');
      for (const p of [there, here]) assert.deepEqual((await builder.content(p)).errors, []);
      let own = '';
      // The app on the phone has a copy of its own, away from the project.
      cpSync(join(there, OUTPUT), join(dir, 'app'), { recursive: true });
      phone = spawn(await builder.engine(there), [join(dir, 'app/game.projectc')], { cwd: dir, env: { ...process.env, DM_SERVICE_PORT: String(++port) } });
      for (const s of [phone.stdout!, phone.stderr!]) s.setEncoding('utf8').on('data', t => (own += t));
      await until('the app', () => /HELLO THERE/.test(own));
      game = await DeviceGame.start({ host, port }, join(here, OUTPUT), defold.version, t => (log += t));
      await until('our game', () => /HELLO HERE/.test(own));
      const start = Date.now();
      writeFileSync(join(here, 'main/main.script'), 'function init(self) end\nfunction on_reload(self) print("RELOADED") end\n');
      const { changed, errors } = await builder.rebuild(here, ['/main/main.script']);
      assert.deepEqual(errors, []);
      await game.reload(changed.filter(p => p !== '/game.projectc'));
      await until('the new script', () => /RELOADED/.test(log));
      const took = Date.now() - start;
      phone.kill();
      await Promise.race([game.ended, new Promise((_, no) => setTimeout(() => no(new Error('The end was not noticed')), 15000))]);
      console.log(`${app}: ${defold.version}, reloaded in ${took} ms, log ${log.split('\n').length} lines`);
    } catch (e) {
      console.log(app, 'FAILED', (e as Error).message, '\n', log);
      process.exitCode = 1;
    } finally {
      game?.stop();
      phone?.kill();
      builder.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }
})();
