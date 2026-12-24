import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProject, folderName, projectTemplates } from '../src/host/projectTemplates';

/** An archive without compression. */
function zip(files: Record<string, string | Uint8Array>): Buffer {
  const [parts, list]: Buffer[][] = [[], []];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const [n, data] = [Buffer.from(name), Buffer.from(content as string)];
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    list.push(entry, n);
    parts.push(head, n, data);
    at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length / 2, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

test('new projects from what Defold offers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'defold-new-'));
  try {
    const jar = join(dir, 'defold.jar');
    const github = 'https://github.com/defold/t/archive/1a2b.zip';
    writeFileSync(jar, zip({
      'welcome/welcome.edn': `{:new-project {:categories [{:label "welcome.tab.templates" :templates [{:name "t.empty" ;; note :name "no"\n :description "t.d" :zip-url "${github}" :bundle true}\n {:name "Other \\"One\\"" :description "Far" :zip-url "${github}"} {:name "Bad" :zip-url "http://example.com/x.zip"}]} {:label "Samples" :templates [{:name "S" :zip-url "${github}"}]}]}}`.replace(/;; .*/, ''),
      'localization/en.editor_localization': 'welcome.tab.templates = TEMPLATES\nwelcome.x = y\n',
      'template-projects/t.empty.zip': zip({ 'root-1/': '', 'root-1/game.project': '[display]\nwidth = 960\n', 'root-1/main/main.collection': 'name: "main"\n', 'root-1/sub/game.project': 'x' }),
    }));
    const list = await projectTemplates(jar);
    assert.deepEqual(list.map(t => [t.group, t.name, !!t.entry, t.url]), [['Templates', 't.empty', true, undefined], ['Templates', 'Other "One"', false, github], ['Samples', 'S', false, github]]);

    const folder = join(dir, 'games', folderName(' My Game! '));
    assert.equal(folder, join(dir, 'games', 'my-game'));
    await createProject({ template: list[0], folder, title: 'My Game!', jar });
    assert.equal(readFileSync(join(folder, 'game.project'), 'utf8').match(/title = (.*)/)![1], 'My Game!');
    assert.equal(readFileSync(join(folder, 'main/main.collection'), 'utf8'), 'name: "main"\n');
    await assert.rejects(createProject({ template: list[0], folder, title: 'x', jar }), /already exists and is not empty/);

    // An empty folder may be there already. Without Defold there is still an empty project.
    const [basic] = await projectTemplates(undefined);
    const second = join(dir, 'games', 'second');
    mkdirSync(second);
    await createProject({ template: basic, folder: second, title: 'Second' });
    assert.ok(existsSync(join(second, 'input/game.input_binding')));

    // Downloads that fail or try to write elsewhere leave nothing.
    const answer = (body: Buffer, status = 200) => (async () => new Response(new Uint8Array(body), { status })) as unknown as typeof fetch;
    const third = join(dir, 'games', 'third');
    const get = (f: typeof fetch, signal?: AbortSignal) => createProject({ template: list[1], folder: third, title: 'T', fetch: f, signal });
    await assert.rejects(get(answer(Buffer.from('gone'), 404)), /status 404/);
    await assert.rejects(get(answer(Buffer.from('not a zip'))), /not a zip/);
    await assert.rejects(get(answer(zip({ 'r/readme': '' }))), /no game\.project/);
    await assert.rejects(get(answer(zip({ 'r/game.project': '', 'r/../../evil': 'x' }))), /forbidden name/);
    await assert.rejects(get(answer(zip({ 'game.project': '' })), AbortSignal.abort()));
    assert.deepEqual(readdirSync(join(dir, 'games')).sort(), ['my-game', 'second']);
    await get(answer(zip({ 'r/game.project': '' })));
    assert.match(readFileSync(join(third, 'game.project'), 'utf8'), /title = T/);
    assert.equal(folderName('Игра №1'), 'игра-1');
    assert.equal(folderName('../'), 'my-project');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
