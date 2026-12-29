import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lettersIn, lettersOfFnt, lettersOfTtf, readFontFile } from '../src/core/fontLetters';
import { leaves, parseCsv, parseJson, parseLua } from '../src/core/textData';
import { buildTable, isLanguage, languageOf, matchPattern, parsePo, placeholders } from '../src/core/translations';
import { chooseFields, CONFIG, markId, markOfId, parseConfig, TranslationSettings, writeConfig } from '../src/core/translationConfig';
import { dataUses, findUses } from '../src/core/translationUses';
import { FunctionSearch, isSureFunction, patternsOf, Start, starter } from '../src/core/translationSetup';
import { SetupState, TranslationSetup } from '../src/host/translationSetup';
import { checkTranslations, findData, isSure } from '../src/host/translations';

const memory = (files: Record<string, string>) => ({ own: async () => Object.keys(files), readText: async (p: string) => files[p], readBytes: async (): Promise<Uint8Array | undefined> => undefined });
const check = (files: Record<string, string>, more: Partial<TranslationSettings> = {}) => checkTranslations(memory(files), { files: [], sourceLanguage: '', functions: [], texts: [], fonts: {}, ...more });
const flat = (d: ReturnType<typeof parseLua>) => Object.fromEntries(leaves(d!).map(l => [l.key, l.text]));
const uses = (text: string, more?: string[]) => findUses(text, more).map(u => [u.kind, u.key]);
const po = (entries: Record<string, string>, lang = '') => `msgid ""\nmsgstr ""\n"Language: ${lang}\\n"\n\n` + Object.entries(entries).map(([k, v]) => `msgid ${JSON.stringify(k)}\nmsgstr ${JSON.stringify(v)}\n`).join('\n');

test('Lua tables are read without running them', () => {
  assert.deepEqual(flat(parseLua('-- texts\nreturn {\n a = "x" .. \'y\', ["b c"] = [[\nlong]], -- "no"\n d = { "one", [0] = "zero", "two" },\n f = function() if a then return "}" end end,\n n = 5, e = "\\208\\174\\n",\n}')), { a: 'xy', 'b c': 'long', 'd.1': 'one', 'd.0': 'zero', 'd.2': 'two', e: 'Ю\n' });
  assert.deepEqual(flat(parseLua('local M = { a = "1" }\nM.en = { b = "2" }\nM.en.c = "3"\nfunction M.f() return M.a end\nreturn M')), { a: '1', 'en.b': '2', 'en.c': '3' });
  assert.equal(parseLua('return require("x").y()'), undefined);
  assert.equal(parseLua('local x = 1'), undefined);
});
test('JSON gives the places of its texts, and broken files are refused', () => {
  const text = '{ // note\n "a": {"b": "x\\"y"}, "l": ["p", 2,], }';
  const found = leaves(parseJson(text)!);
  assert.deepEqual(found.map(l => [l.key, l.text]), [['a.b', 'x"y'], ['l.1', 'p']]);
  assert.equal(text.slice(found[0].start, found[0].start + 2), '"x');
  for (const bad of ['{"a": "x"', '{"a" "x"}', '{"a": }', '"open', '', '{} x', '/* open']) assert.equal(parseJson(bad), undefined, bad);
});
test('CSV with quotes, other separators and line ends', () => {
  assert.deepEqual(parseCsv('\uFEFFid;en;ru\r\na;"x;\n""q""";\r\nb;y;z').map(r => r.map(c => c.text)), [['id', 'en', 'ru'], ['a', 'x;\n"q"', ''], ['b', 'y', 'z']]);
});
test('entries of a .po file', () => {
  const { entries, lang } = parsePo('msgid ""\nmsgstr "Language: ru\\n"\n\n#, fuzzy\n#| msgid "Old"\nmsgid "A"\n"B\\n"\nmsgstr "Б"\n\nmsgctxt "menu"\nmsgid "Play"\nmsgstr ""\nmsgid "%d day"\nmsgid_plural "%d days"\nmsgstr[0] "%d день"\nmsgstr[1] "%d дня"\n\n#~ msgid "Gone"\n#~ msgstr "Нет"\n');
  assert.equal(lang, 'ru');
  assert.deepEqual(entries.map(e => [e.key, e.text, !!e.fuzzy, e.plural]), [['AB\n', 'Б', true, undefined], ['menu\u0004Play', '', false, undefined], ['%d day', '%d день | %d дня', false, '%d days']]);
});
test('languages are found in names and folders', () => {
  assert.deepEqual(['en', 'pt-BR', 'zh_Hans', 'zh-Hant-TW', 'kr', 'main', 'ui', 'xx'].map(isLanguage), [true, true, true, true, true, false, false, false]);
  assert.deepEqual(languageOf('/locale/ru/messages.po'), { lang: 'ru', group: '/locale/{lang}/messages.po' });
  assert.deepEqual(languageOf('/i18n/menu_en-US.json'), { lang: 'en-US', group: '/i18n/menu_{lang}.json' });
  assert.equal(languageOf('/main/hud.lua'), undefined);
  assert.deepEqual(matchPattern('data/{lang}/**/*.json', '/data/ru/a/b.json'), { lang: 'ru', group: '/data/{lang}/a/b.json' });
  assert.equal(matchPattern('/data/*.json', '/data/a/b.json'), undefined);
});
test('placeholders are compared without their order numbers', () => {
  assert.deepEqual(placeholders('%1$s has %d, 100% or 50%discount %% {name} <color=#fff>x</color>'), ['%d', '%s', '</color>', '<color=#fff>', '{name}']);
  assert.deepEqual(placeholders('%dT %02dStd'), placeholders('%dd %02dh'));
});

test('gettext: the template tells what is missing, also when a file lacks the entry', async () => {
  const files = {
    '/locale/messages.pot': po({ Play: '', 'Day %d': '', New: '', OK: '' }),
    '/locale/en/messages.po': po({ Play: '', 'Day %d': '', New: '', OK: '' }, 'en'),
    '/locale/ru/messages.po': po({ Play: 'Играть', 'Day %d': 'День', New: '', OK: 'OK' }, 'ru'),
    '/locale/ja/messages.po': po({ Play: '遊ぶ', 'Day %d': '%d日目', OK: '良い', Old: '古い' }, 'ja'),
    // Made from the other files for the game.
    '/locale/ru/merged.po': po({ Play: 'Играть', 'Day %d': 'День' }, 'ru'),
  };
  const r = await check(files);
  assert.deepEqual([r.source, r.groups, r.derived], ['en', ['/locale/{lang}/messages.po'], ['/locale/{lang}/merged.po']]);
  const row = (key: string) => r.rows.find(x => x.key === key)!;
  assert.deepEqual(row('New').missing.sort(), ['ja', 'ru']);
  assert.deepEqual(row('Play').missing, []);
  assert.deepEqual(row('Old').extra, ['ja']);
  assert.deepEqual(row('Day %d').cells.ru.issues, ['placeholders']);
  assert.deepEqual(row('OK').cells.ru.issues, ['same']);
  const { file, start } = row('Play').cells.ru;
  assert.ok(files[r.files[file] as keyof typeof files].slice(start).startsWith('msgstr "Играть"'));
});
test('one JSON, Lua or CSV table, by language or by key', async () => {
  const wanted = [['a', ['ru']], ['b', []]];
  const kinds: Record<string, string>[] = [
    { '/lang/en.json': '{"a":"Yes","b":"No"}', '/lang/ru.json': '{"b":"Нет"}' },
    { '/main/i18n/en.lua': 'return {a="Yes",b="No"}', '/main/i18n/ru.lua': 'return {a="",b="Нет"}' },
    { '/data/translations.json': '{"en":{"a":"Yes","b":"No"},"ru":{"b":"Нет"}}' },
    { '/data/strings.lua': 'return { a = { en = "Yes" }, b = { en = "No", ru = "Нет" } }' },
    { '/data/any.csv': 'id,en,ru\na,Yes,\nb,No,Нет\n' },
  ];
  for (const files of kinds) {
    const r = await check(files);
    assert.deepEqual([r.source, r.rows.map(x => [x.key, x.missing])], ['en', wanted], Object.keys(files)[0]);
  }
});
test('files that only look like translations are left alone', async () => {
  const r = await check({ '/main/id.lua': 'return { a = "x" }', '/data/is.json': '{"a":"x"}', '/lib/language.lua': 'local M = {}\nfunction M.f() end\nreturn M', '/data/levels.csv': 'id,width\n1,2\n', '/text/readme.json': '{"a":"b"}' });
  assert.deepEqual([r.rows, r.languages], [[], []]);
});
test('files from the settings, and tables kept in other Lua files', async () => {
  const r = await check({ '/d/t_en.lua': 'return { a = "A", more = require("d.more_en") }', '/d/more_en.lua': 'return { b = "B" }', '/d/t_ru.lua': 'return { a = "А" }', '/lang/en.json': '{"z":"z"}' }, { files: ['d/t_{lang}.lua'] });
  assert.deepEqual(r.rows.map(x => [x.key, x.missing]), [['a', []], ['more.b', ['ru']]]);
  assert.equal(r.files[r.rows[1].cells.en.file], '/d/more_en.lua');
});

test('calls in code: texts, beginnings and what cannot be known', () => {
  assert.deepEqual(uses('-- _("no")\nlocal s = "_(\'no\')"\nfor _, v in pairs(t) do end\nprint(_("a"), _ "b", _([[c]]), M.gettext(\'d\'))'), [['text', 'a'], ['text', 'b'], ['text', 'c'], ['text', 'd']]);
  assert.deepEqual(uses('_(x and "a" or "b") _(title or "c") _(n)'), [['text', 'a'], ['text', 'b'], ['unknown', ''], ['text', 'c'], ['unknown', '']]);
  assert.deepEqual(uses('lang.txt("quest_" .. id) lang.txt(("day_%d"):format(n)) lang.txt("a" .. "b") lang.txt(id .. "_x")'), [['start', 'quest_'], ['start', 'day_'], ['text', 'ab'], ['unknown', '']]);
  assert.deepEqual(uses('ngettext("%d day", "%d days", n) pgettext("menu", "Play") function M.gettext(text) end'), [['text', '%d day'], ['text', 'menu\u0004Play']]);
  assert.deepEqual(uses('local t = require("lang.lang").txt\nlocal tr = i18n.translate\nt("a") tr("b") other.t("c")'), [['text', 'a'], ['text', 'b']]);
  assert.deepEqual(uses('loc.get("a") get("b")', ['loc.get']), [['text', 'a']]);
});
test('tables of texts, also under another name', () => {
  const T = ['l10n.text.*'];
  assert.deepEqual(uses('x = l10n.text.menu.play\ny = l10n.text.deny[reason]\nz = l10n.text.name:upper()\nl10n.text = {}', T), [['table', 'menu.play'], ['table', 'deny.'], ['table', 'name']]);
  assert.deepEqual(uses('local a, n = l10n.text.menu, 1\nprint(a.play)\nlocal a = {}\nprint(a.other)', T), [['table', 'menu.play']]);
});
test('what the code asks for is looked up, and what it does not use is told', async () => {
  const files = {
    '/lang/en.json': '{"play":"Play","quest_1":"One","old":"Old"}',
    '/lang/ru.json': '{"play":"Играть","quest_1":"Раз","old":"Старый","gone":"Нет"}',
    '/main/a.script': 'print(lang.txt("play"))\n  lang.txt("stop")\nlang.txt("quest_" .. i)\nlang.txt("shop_" .. i)\nlang.txt("gone")\nlang.txt(v)',
    '/data/q.json': '{"list":[{"title":"stop","id":"nothing"}]}',
  };
  const r = await check(files, { texts: [{ file: 'data/q.json', fields: ['title'] }, { file: '/none.json', fields: [] }] });
  assert.deepEqual(r.absent.map(a => [a.key, a.start, a.places.map(p => [p.path, p.line, p.column])]), [
    ['stop', false, [['/data/q.json', 0, 18], ['/main/a.script', 1, 11]]],
    ['shop_', true, [['/main/a.script', 3, 9]]],
    ['gone', false, [['/main/a.script', 4, 9]]],
  ]);
  assert.deepEqual(r.rows.filter(x => x.unused).map(x => x.key), ['old']);
  assert.equal(r.unknown.length, 1);
  assert.deepEqual(r.unreadable, ['/none.json']);
  assert.equal(r.used[0][0].code, 'print(lang.txt("play"))');
});
test('fields of data files, also lists of texts', () => {
  assert.deepEqual(dataUses(parseJson('{"title":["a","b"],"x":{"title":"c","id":"d"}}')!, ['title']).map(u => u.key), ['a', 'b', 'c']);
});
test('gettext with keys that are not English takes the keys as the source', () => {
  const entries = [{ key: 'Играть', text: '', start: 0 }];
  const t = buildTable([{ path: '/l/en/m.po', group: '/l/{lang}/m.po', lang: 'en', gettext: true, entries }]);
  assert.deepEqual([t.source, t.rows[0].missing, t.rows[0].source], ['', ['en'], 'Играть']);
});

/** A font with the letters a, b (without a picture), a space and an emoji, in a cmap of format 4 or 12. */
function ttf(format: 4 | 12): Uint8Array {
  const u16 = (...n: number[]) => n.flatMap(x => [(x >> 8) & 255, x & 255]);
  const u32 = (...n: number[]) => n.flatMap(x => [(x >>> 24) & 255, (x >> 16) & 255, (x >> 8) & 255, x & 255]);
  const sub = format === 4
    ? u16(4, 40, 0, 6, 0, 0, 0, 32, 98, 0xffff, 0, 32, 97, 0xffff, (3 - 32) & 0xffff, (1 - 97) & 0xffff, 1, 0, 0, 0)
    : [...u16(12, 0), ...u32(52, 0, 3, 32, 32, 3, 97, 98, 1, 0x1f600, 0x1f600, 4)];
  const tables: [string, number[]][] = [
    ['cmap', [...u16(0, 1, 3, format === 4 ? 1 : 10), ...u32(12), ...sub]],
    ['glyf', new Array(8).fill(0)],
    ['head', [...new Array(50).fill(0), ...u16(1, 0)]],
    // Glyphs 1 and 4 have a picture.
    ['loca', u32(0, 0, 4, 4, 4, 8)],
    ['maxp', [...u32(0x10000), ...u16(5)]],
  ];
  let at = 12 + tables.length * 16;
  const dir = tables.flatMap(([name, d]) => {
    const entry = [...Buffer.from(name), ...u32(0, at, d.length)];
    at += d.length;
    return entry;
  });
  return new Uint8Array([...u32(0x10000), ...u16(tables.length, 0, 0, 0), ...dir, ...tables.flatMap(([, d]) => d)]);
}
test('letters of font files; one without a picture does not count', () => {
  assert.deepEqual([...lettersOfTtf(ttf(4))!].sort((a, b) => a - b), [32, 97]);
  assert.deepEqual([...lettersOfTtf(ttf(12))!].sort((a, b) => a - b), [32, 97, 0x1f600]);
  assert.equal(lettersOfTtf(new Uint8Array([1, 2, 3])), undefined);
  assert.deepEqual([...lettersOfFnt('info face="x"\nchar id=65 x=1\nchar   id=8212 x=2\n')], [65, 8212]);
});
test('a .font says which letters are built in', () => {
  assert.equal(readFontFile('font: "/a.ttf"\ncharacters: "a"\nruntime: true\n').only, undefined);
  assert.equal(readFontFile('font: "/a.ttf"\nall_chars: true\n').only, undefined);
  assert.deepEqual([...readFontFile('font: "/a.ttf"\ncharacters: "a"\nextra_characters: "\\342\\200\\224"\n').only!], [97, 8212]);
  assert.equal(readFontFile('font: "/a.ttf"\n').only!.size, 95);
});
test('marks and unseen signs need no letter', () => {
  assert.deepEqual(lettersIn('a<color=#fff>a</color>\n\u200c—\u00a0'), ['a', '—', '\u00a0']);
});
test('letters that the font of a language lacks', async () => {
  const files: Record<string, string> = {
    '/lang/en.json': '{"x":"a a"}', '/lang/fr.json': '{"x":"aé 😀"}', '/lang/de.json': '{"x":"aé"}',
    '/f/main.font': 'font: "/f/main.ttf"\nruntime: true\n', '/f/small.font': 'font: "/f/small.fnt"\n', '/f/small.fnt': 'char id=233\n',
  };
  const source = { ...memory(files), readBytes: async (p: string) => (p === '/f/main.ttf' ? ttf(12) : p === '/f/simple.ttf' ? ttf(4) : undefined) };
  const run = async (fonts: Record<string, string[]>) => {
    const r = await checkTranslations(source, { files: [], sourceLanguage: '', functions: [], texts: [], fonts });
    const { cells } = r.rows[0];
    return { ...Object.fromEntries(Object.entries(cells).filter(([, c]) => c.letters || c.otherFont).map(([l, c]) => [l, [c.letters, c.otherFont]])), unreadable: r.unreadable };
  };
  assert.deepEqual(await run({}), { unreadable: [] }, 'some font has each of them');
  assert.deepEqual(await run({ '*': ['/f/main.font'], fr: ['f/simple.ttf', '/f/small.font'] }), { de: ['é', undefined], fr: ['😀', 'é'], unreadable: [] });
  assert.deepEqual(await run({ fr: ['/f/none.font', '/f/main.font'] }), { unreadable: ['/f/none.font'] });
  delete files['/f/small.font'];
  assert.deepEqual(await run({}), { de: ['é', undefined], fr: ['é', undefined], unreadable: [] });
});

test('exact paths in data files', () => {
  const d = parseJson('{"quests":[{"title":"a","body":["b","c"]}],"mail":{"x":{"body":"d"}},"body":"e"}')!;
  const at = (...fields: string[]) => dataUses(d, fields).map(u => u.key).join('');
  assert.equal(at('body'), 'bcde');
  assert.equal(at('quests.*.body'), 'bc');
  assert.equal(at('quests.*.body.*'), 'bc');
  assert.equal(at('mail.**'), 'd');
  assert.equal(at('mail.*.body', 'quests.1.title'), 'ad');
  assert.equal(at('.body'), 'e');
  assert.equal(at('mail.body', '*.title', ''), '');
});
test('places with translated texts are found in data files, with what is not translated there', async () => {
  const files = {
    '/lang/en.json': JSON.stringify({ 'Go home': '1', 'Eat it': '2', Joe: '3', One: '4', Two: '5' }), '/lang/ru.json': '{}',
    '/d/game.json': JSON.stringify({
      quests: [{ title: 'Go home', id: 'q1' }, { title: 'Eat it', id: 'q2' }],
      // Names of things of one kind become *, those of different things stay.
      people: { joe: { name: 'Joe', age: 1 }, ann: { name: 'ann_01', age: 2 } },
      shop: { offers: [{ body: 'Go home' }], logs: [{ body: 'x' }] },
    }),
    '/d/none.json': '{"a":"b"}', '/d/code.lua': 'local M = {}\nfunction M.f() end\nreturn M',
  };
  const found = await findData(memory(files), await check(files));
  assert.deepEqual(found.map(f => [f.path, f.texts]), [['/d/game.json', 3]]);
  assert.deepEqual(found[0].paths.map(p => [p.path, p.known, p.texts, p.others, isSure(p)]), [
    ['quests.*.title', 2, 2, [], true], ['shop.offers.*.body', 1, 1, [], true], ['people.*.name', 1, 2, ['ann_01'], false],
  ]);
  const r = await check(files, { texts: [{ file: '/d/game.json', fields: ['quests.*.title', 'quests.*.titel'] }] });
  assert.deepEqual([r.empty, r.absent], [['/d/game.json: quests.*.titel'], []]);
});

test('the shared file: settings and marks survive reading and writing', async () => {
  const marks = [{ file: '/l/{lang}.po', key: 'b\n"x"', lang: 'de', issue: 'same', text: 'b' }, { file: '/l/{lang}.po', context: 'menu', key: 'a', issue: 'unused' }];
  const ids = marks.map(markId);
  assert.deepEqual(ids.map(markOfId), marks);
  const text = writeConfig({ note: 'kept', files: ['old'] }, { files: ['/l/{lang}.po'], fonts: { '*': ['/a.font'] } }, [...ids, ids[0]]);
  const read = parseConfig(text)!;
  assert.deepEqual([read.settings, [...read.fine].sort(), read.raw.note], [{ files: ['/l/{lang}.po'], fonts: { '*': ['/a.font'] } }, [...ids].sort(), 'kept']);
  assert.equal(writeConfig(read.raw, {}, read.fine.reverse()), text, 'the order does not depend on who marked first');
  assert.equal(text.split('\n').filter(l => l.includes('"issue"')).length, 2, 'a line for each mark');
  assert.deepEqual(JSON.parse(writeConfig({}, {}, [])), { fine: [] });
});
test('a shared file written by hand', async () => {
  for (const bad of ['[]', '{', '<<<<<<< HEAD\n{}', '3']) assert.equal(parseConfig(bad), undefined, bad);
  const c = parseConfig('{"files":"/a.csv","texts":[{"file":"x"},3],"fonts":{"ja":"/j.font"},"fine":[{"key":"a"},null],"sourceLanguage":5}')!;
  assert.deepEqual([c.settings, c.fine], [{ files: ['/a.csv'], texts: [{ file: 'x', fields: [] }], fonts: { ja: ['/j.font'] } }, []]);
  const r = await check({ [CONFIG]: '{"en":{"a":"b"},"ru":{"a":"c"}}' });
  assert.deepEqual(r.rows, [], 'it is no translation file itself');
});

test('several entries for one data file, with properties of the project itself', async () => {
  const text = '{"texts":[{"file":"/d.json","fields":["a.*","b"],"template":"one"},{"file":"d.json","fields":["c"],"template":"two"}]}';
  const { texts } = parseConfig(text)!.settings;
  assert.deepEqual(chooseFields(texts!, '/d.json', ['a.*', 'c', 'new']), [{ file: '/d.json', fields: ['a.*', 'new'], template: 'one' }, { file: 'd.json', fields: ['c'], template: 'two' }]);
  assert.deepEqual(chooseFields(texts!, '/d.json', ['c']), [texts![1]]);
  assert.deepEqual(chooseFields([], '/d.json', ['c']), [{ file: '/d.json', fields: ['c'] }]);
  const r = await check({ '/lang/en.json': '{"k":"v"}', '/lang/ru.json': '{"k":"w"}', '/d.json': '{"b":"x","c":"y"}' }, { texts });
  assert.deepEqual(r.absent.map(a => a.key).sort(), ['x', 'y']);
});

test('a GUI with the font of one language needs those of all', async () => {
  const gui = (fonts: string[], ...templates: string[]) => fonts.map(f => `fonts {\n  name: "${f}"\n  font: "/f/${f}.font"\n}\n`).join('') + templates.map(t => `nodes {\n  type: TYPE_TEMPLATE\n  id: "t"\n  template: "${t}"\n}\n`).join('');
  const inside = (path: string) => `embedded_instances {\n  id: "gui"\n  data: "components {\\n"\n  "  id: \\"w\\"\\n"\n  "  component: \\"${path}\\"\\n"\n  "}\\n"\n  ""\n}\n`;
  const files: Record<string, string> = {
    '/lang/en.json': '{"k":"v"}', '/lang/fa.json': '{"k":"w"}',
    '/bad.gui': 'script: ""\n' + gui(['main', 'ja']), '/bad.collection': inside('/bad.gui'), '/bad.go': 'components {\n  id: "g"\n  component: "/bad.gui"\n}\n',
    '/good.gui': gui(['main', 'ja', 'fa']), '/good.collection': inside('/good.gui'),
    // Its template brings what it lacks; the template alone is in no collection.
    '/whole.gui': gui(['main', 'ja'], '/part.gui'), '/part.gui': gui(['fa']), '/whole.collection': inside('/whole.gui'),
    '/debug.gui': gui(['mono']), '/debug.collection': inside('/debug.gui'),
    '/unknown.gui': gui(['main'], '/gone.gui'), '/unknown.collection': inside('/unknown.gui'),
  };
  const fonts = { '*': ['/f/main.font', '/f/fa.ttf'], ja: ['f/ja.font'], fa: ['/f/fa.font'], ur: ['/f/fa.font'] };
  const r = await check(files, { fonts });
  assert.deepEqual(r.guiFonts, [{ path: '/bad.gui', missing: [{ font: '/f/fa.font', languages: ['fa', 'ur'] }], users: ['/bad.collection', '/bad.go'], offset: 11 }]);
  assert.ok(r.unreadable.includes('/gone.gui'));
  assert.deepEqual((await check(files)).guiFonts, [], 'without fonts in the settings nothing is known');
  assert.deepEqual((await check(files, { fonts: { '*': ['/f/main.font'] } })).guiFonts, []);
});
test('functions and tables that take texts are found by the texts', () => {
  const find = (keys: string[], ...code: string[]) => {
    const s = new FunctionSearch(new Set(keys));
    for (const c of code) s.add(c, new Set());
    return s.result().map(f => [f.name, f.known, f.calls, isSureFunction(f)]);
  };
  const keys = ['play', 'stop', 'day', 'Go home'];
  assert.deepEqual(find(keys, 'loc.get("play") loc.get("stop", 1) loc.get "day" hash("play") msg.post("play") x.f(a, "play")'), [['loc.get', 3, 3, true]]);
  assert.deepEqual(find(keys, 'self:tr("Go home") item.get("play") item.get("a") item.get("b")'), [['self.tr', 1, 1, true], ['item.get', 1, 3, false]]);
  // Texts taken from a table, also under other names.
  const tree = ['journal.title', 'journal.rare', 'map.north', 'ok'];
  assert.deepEqual(find(tree, 'local l10n = require("view.l10n")\nlocal text = l10n.text\nput(l10n.text.ok, text.map.north)\nlocal j = text.journal\nput(j.title, j.rare:upper())', 'local text = require("view.l10n").text\nput(text.ok)')[0].slice(0, 1), ['l10n.text.*']);
  assert.deepEqual(find(tree, 'self.ok = 1 self.a() print(self.b, self.c, self.ok)'), []);
});
test('one translation file tells where the others are', () => {
  assert.deepEqual(patternsOf('/data/de/ui.json').map(p => p.pattern), ['/data/{lang}/ui.json']);
  assert.deepEqual(patternsOf('/data/texts_russian.json').map(p => [p.pattern, p.lang, p.sure]).slice(0, 2), [['/data/texts_{lang}.json', 'russian', false], ['/data/{lang}_russian.json', 'texts', false]]);
});
test('the first files of every format are read by the page', async () => {
  for (const format of ['json', 'lua', 'csv', 'po'] as Start['format'][]) {
    const s = starter({ format, folder: 'data/my texts/', source: 'en', languages: ['de', 'pt-BR', 'en'] });
    const r = await check(s.files, { files: [s.pattern], sourceLanguage: 'en' });
    assert.deepEqual([r.languages, r.source, r.rows.length, r.rows[0].source, r.rows[0].missing, r.unreadable], [['de', 'en', 'pt-BR'], 'en', 1, 'Hello!', ['de', 'pt-BR'], []], format);
    if (format !== 'po') assert.deepEqual(uses(s.code), [['text', 'hello']], format);
  }
  for (const bad of [{ folder: '../x' }, { folder: '/' }, { source: '' }, { languages: ['german'] }]) assert.throws(() => starter({ format: 'json', folder: '/lang', source: 'en', languages: [], ...bad }), JSON.stringify(bad));
});
test('the setup suggests, takes changes and keeps what was set', async () => {
  const files: Record<string, string> = {
    '/lang/en.json': '{"play":"Play","stop":"Stop","day":"Day"}', '/lang/ru.json': '{"play":"Играть"}', '/other/texts/a_en.json': '{"x":"X"}', '/other/texts/a_ru.json': '{"x":"Х"}',
    '/words/russian.json': '{"w":"Слово"}',
    '/m.lua': 'T("play") T("stop") T("day") T("lost")', '/d.json': '{"q":[{"t":"play"},{"t":"stop"},{"t":"day"},{"t":"play"}]}',
  };
  const none: TranslationSettings = { files: [], sourceLanguage: '', functions: [], texts: [], fonts: {} };
  const shown: SetupState[] = [];
  const start = async (settings = none, exists = false) => {
    const s = new TranslationSetup(memory(files), settings, exists, x => shown.push(structuredClone(x)));
    await s.scan();
    return s;
  };
  const s = await start();
  assert.equal(none.functions.length, 0);
  assert.deepEqual([s.state.busy, s.state.files.map(f => [f.pattern, f.texts, f.on]), s.state.draft.texts], [false, [['/lang/{lang}.json', 3, true], ['/other/texts/a_{lang}.json', 1, true]], [{ file: '/d.json', fields: ['q.*.t'] }]]);
  assert.ok(shown.some(x => x.busy && !x.data), 'what is known is shown while the rest is looked for');
  await s.set({ functions: ['T'] });
  assert.equal(s.state.summary.absent, 1);
  await s.set({ files: ['/lang/{lang}.json'] });
  assert.deepEqual([s.state.draft.files, s.state.summary.texts, s.state.draft.functions], [['/lang/{lang}.json'], 3, ['T']]);
  assert.equal(await s.addFiles('/nothing/{lang}.json'), false);
  assert.equal(await s.addFiles('/words/{lang}.json'), true);
  assert.deepEqual(s.state.files.map(f => f.on), [true, false, true]);
  await s.set({ files: ['/lang/{lang}.json', '/other/texts/a_{lang}.json'] });
  assert.deepEqual(s.state.draft.files, [], 'as found is no setting');
  await s.set({ functions: [] });
  await s.scan();
  assert.deepEqual(s.state.draft.functions, [], 'what was taken out does not come back');
  // Settings that are there are not guessed over.
  assert.deepEqual((await start({ ...none, sourceLanguage: 'ru' }, true)).state.draft, { ...none, sourceLanguage: 'ru' });
  const empty = new TranslationSetup(memory({}), none, false, () => {});
  await empty.scan();
  assert.deepEqual([empty.state.busy, empty.state.files], [false, []]);
});
