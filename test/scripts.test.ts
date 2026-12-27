// Runs editor scripts with the Lua engine of an installed Defold.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findDefold } from '../src/host/defold';
import { ScriptProgram } from '../src/host/scripts';

const defold = findDefold();

test('editor scripts run', { skip: !defold && 'Defold is not installed' }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'scripts-')));
  const files: Record<string, string> = {
    '/lib/names.lua': 'local M = {} function M.shout(s) return s:upper() .. "!" end return M',
    '/a.editor_script': `
local names = require("lib.names")
local M = {}
function M.get_prefs_schema()
  return { ["my.count"] = editor.prefs.schema.integer({ default = 3 }), ["my.box"] = editor.prefs.schema.object({ scope = editor.prefs.SCOPE.PROJECT, properties = { on = editor.prefs.schema.boolean({ default = true }) } }) }
end
function M.get_commands()
  return {
    { label = "Values", locations = { "Edit" }, run = function()
        print("Привет", names.shout("done"))
        assert(editor.prefs.get("my.count") == 3 and editor.prefs.get("my.box").on == true and not editor.prefs.is_set("my.count"))
        editor.prefs.set("my.count", 5)
        assert(editor.prefs.get("my.count") == 5 and not pcall(editor.prefs.set, "my.count", "x") and not pcall(editor.prefs.get, "other"))
        local v = json.decode('{"a":[1,2.5,-3e2,true,null,"\\\\u0416\\\\n"],"b":{}}')
        assert(v.a[3] == -300 and v.a[4] == true and v.a[6] == "Ж\\n")
        assert(json.encode({ 1, "a\\"b", { x = true } }) == '[1,"a\\\\"b",{"x":true}]')
        assert(#json.decode("1 2 3", { all = true }) == 3 and not pcall(json.decode, "[1,"))
        assert(zlib.inflate(zlib.deflate(("abc"):rep(1000))) == ("abc"):rep(1000))
        zip.pack("out.zip", { "note.txt", { "note.txt", "in/copy.txt", method = zip.METHOD.STORED } })
        zip.unpack("out.zip", "un")
        assert(io.open("un/in/copy.txt"):read("*a") == "hello" and not pcall(zip.unpack, "out.zip", "un"))
        zip.unpack("out.zip", "un", { on_conflict = zip.ON_CONFLICT.OVERWRITE }, { "note.txt" })
        local tiles = tilemap.tiles.new()
        tilemap.tiles.set(tiles, 1, 2, { index = 4, v_flip = true })
        assert(tilemap.tiles.get_tile(tiles, 1, 2) == 4 and tilemap.tiles.get_info(tiles, 1, 2).v_flip)
        for x, y, i in tilemap.tiles.iterator(tiles) do assert(x == 1 and y == 2 and i == 4) end
        assert(tostring(localization.message("hi", { name = "Bob" })) == "Hello Bob")
        assert(not luajava and not pcall(os.exit))
      end },
    { label = "Selected", query = { selection = { type = "resource", cardinality = "one" } }, active = function(o) return o.selection:match("%.gui$") end,
      run = function(o) editor.transact({ editor.tx.set(o.selection, "script", "/x.gui_script") }) end },
    { label = "Dialog", run = function()
        local Form = editor.ui.component(function(props)
          local name, set_name = editor.ui.use_state(props.name)
          local long = editor.ui.use_memo(function(n) return #n > 3 end, name)
          return editor.ui.dialog({ title = "T", content = editor.ui.vertical({ children = {
              long and editor.ui.label({ text = "long" }), editor.ui.string_field({ value = name, on_value_changed = set_name }),
              editor.ui.select_box({ value = "b", options = { "a", "b" }, on_value_changed = function(v) set_name(v .. v .. v .. v) end }),
              editor.ui.resource_field({ value = "/a.gui" }),
              editor.ui.grid({ children = { editor.bundle.grid_row(nil, editor.ui.check_box({ text = "in a grid", value = true })), editor.bundle.grid_row("Row", { editor.ui.label({ text = "one" }) }) } }) } }),
            buttons = { editor.ui.dialog_button({ text = "Cancel", cancel = true, result = "no" }), editor.ui.dialog_button({ text = "OK", default = true, result = { name = name } }) } })
        end)
        local r = editor.ui.show_dialog(Form({ name = "me" }))
        print("result", type(r) == "table" and r.name or r)
      end },
    { label = "Fails", run = function() error("on purpose") end },
    { label = "Broken", active = function() error("active is broken") end, run = print },
  }
end
return M`,
    '/broken.editor_script': 'local M = {',
    '/hooks.editor_script': 'return { on_build_started = function(o) if o.platform == "bad" then error("stop") end end }',
  };
  writeFileSync(join(root, 'note.txt'), 'hello');
  const prefs = new Map<string, unknown>();
  const asked: [string, unknown[]][] = [];
  let shown: { content: { children: { kind: string; text?: string; change?: string; value?: string; rows?: ({ kind: string; children?: unknown[] } | false)[][] }[] }; buttons: { press: string }[] }[] = [];
  let events: unknown[] = [];
  let printed = '';
  const program = new ScriptProgram(defold!, root, { classes: join(__dirname, '../java'), lua: join(__dirname, '../lua/editor.lua') }, async (name, args) => {
    asked.push([name, args]);
    if (name === 'source') return files[args[0] as string];
    if (name === 'texts') return { hi: 'Hello {name}' };
    if (name === 'pref_get') return prefs.get(args[0] as string);
    if (name === 'pref_set') return void prefs.set(args[0] as string, args[3]);
    if (name === 'resource_attributes') return { exists: true, is_file: true, is_directory: false };
    if (name === 'dialog_open') return '1';
    if (name === 'dialog_show') return shown.push(args[1] as never), events.shift();
    if (name === 'transact') return undefined;
    if (name === 'dialog_close') return undefined;
    throw new Error(`no ${name}`);
  }, t => (printed += t));
  try {
    await program.call('load', Object.keys(files).filter(f => f.endsWith('.editor_script')));
    assert.match(printed, /broken\.editor_script/);
    const list = (await program.call('commands', { resource: ['/a.gui'] })) as { label: string; path: string }[];
    assert.deepEqual(list.map(c => c.label), ['Values', 'Selected', 'Dialog', 'Fails']);
    assert.match(printed, /active is broken/);
    await program.call('run', 1);
    assert.match(printed, /Привет\s+DONE!/);
    assert.deepEqual(prefs.get('my.count'), 5);
    assert.equal(readFileSync(join(root, 'un/note.txt'), 'utf8'), 'hello');
    await program.call('run', 2);
    assert.deepEqual(asked.find(([n]) => n === 'transact')![1], [[{ op: 'set', node: '/a.gui', name: 'script', value: '/x.gui_script' }]]);
    await assert.rejects(program.call('run', 4), /on purpose/);

    // Typing, a choice, and OK with the state after them.
    const place = (kind: string) => shown[shown.length - 1].content.children.find(c => c.kind === kind)!.change!;
    const run = program.call('run', 3);
    events = [{ handler: '/f/c/c2', value: 'you' }, { handler: '/f/c/c3', value: 1 }, { handler: '/f/b2' }];
    await run;
    assert.equal(place('string_field'), '/f/c/c2');
    assert.deepEqual(shown.map(s => s.content.children.find(c => c.kind === 'string_field')!.value), ['me', 'you', 'aaaa']);
    assert.deepEqual(shown.map(s => s.content.children.some(c => c.text === 'long')), [false, false, true]);
    assert.match(printed, /result\s+aaaa/);
    // The Lua code of Defold tells components from lists of them by their type.
    assert.deepEqual(shown[0].content.children.find(c => c.kind === 'grid')!.rows!.map(r => r.map(c => c && c.kind)), [[false, 'check_box'], ['label', 'vertical']]);
    shown = [];
    events = [{ closed: true }];
    await program.call('run', 3);
    assert.match(printed, /result\s+no/);

    await program.call('hook', 'on_build_started', { platform: 'good' });
    await assert.rejects(program.call('hook', 'on_build_started', { platform: 'bad' }), /stop/);
    assert.equal((await program.call('commands', {}) as unknown[]).length, 3);
  } finally {
    program.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
