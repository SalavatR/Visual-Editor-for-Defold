// Runs test/vscode.ts inside the installed VS Code, with a throwaway profile and project.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const code = process.env.VSCODE ?? ['/Applications/Visual Studio Code.app/Contents/MacOS/Code', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron', '/usr/share/code/code'].find(existsSync);
if (!code) throw new Error('Set VSCODE to the path of the VS Code binary');
// Short path: VS Code opens a socket inside its profile.
const dir = mkdtempSync(join(tmpdir(), 'ds-'));
spawnSync('node', ['scripts/make-fixture.mjs', join(dir, 'p')], { stdio: 'inherit' });
// Optional: SPINE_LIB=<extension-spine archive from a project's .internal/lib> tests the real plugin.
// A library for the fetching test.
mkdirSync(join(dir, 'lib-1/lib'), { recursive: true });
writeFileSync(join(dir, 'lib-1/game.project'), '[project]\ntitle = lib\n\n[library]\ninclude_dirs = lib\n');
writeFileSync(join(dir, 'lib-1/lib/ext.properties'), '[lib]\nspeed.type = number\nspeed.default = 2\n');
execFileSync('zip', ['-qr', 'lib.zip', 'lib-1'], { cwd: dir });
process.env.LIBRARY_ZIP = join(dir, 'lib.zip');
// SPINE_COPY=<folder of a project>:<path in it>,... copies files for SPINE_SAMPLE=<path of a .spinescene>.
if (process.env.SPINE_COPY) {
  for (const [from, list] of process.env.SPINE_COPY.split(';').map(s => s.split(':'))) for (const f of list.split(',')) cpSync(join(from, f), join(dir, 'p', f), { recursive: true });
}
if (process.env.SPINE_LIB) {
  const { copyFileSync, appendFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const url = 'https://example.com/spine.zip';
  mkdirSync(join(dir, 'p/.internal/lib'), { recursive: true });
  copyFileSync(process.env.SPINE_LIB, join(dir, 'p/.internal/lib', createHash('sha1').update(url).digest('hex') + '-x.zip'));
  appendFileSync(join(dir, 'p/game.project'), `\n[project]\ndependencies#0 = ${url}\n`);
}
for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture']]) spawnSync('git', args, { cwd: join(dir, 'p') });
// Dialogs that the runner can see and answer.
mkdirSync(join(dir, 'u/User'), { recursive: true });
writeFileSync(join(dir, 'u/User/settings.json'), JSON.stringify({
  'window.dialogStyle': 'custom',
  // In a new profile the chat opens by itself, sometimes late, and then takes the key presses. CHAT=1 leaves it on.
  ...(!process.env.CHAT && { 'chat.disableAIFeatures': true, 'workbench.secondarySideBar.defaultVisibility': 'hidden' }),
}));
const env = { ...process.env, FIXTURE: join(dir, 'p') };
delete env.ELECTRON_RUN_AS_NODE;
// Its own process group, so that a hang leaves no helper processes behind.
// TEST_PORT: another one for each part that runs at the same time.
const PORT = Number(process.env.TEST_PORT ?? 9387);
const child = spawn(code, [`--remote-debugging-port=${PORT}`, join(dir, 'p'), `--extensionDevelopmentPath=${resolve('.')}`, `--extensionTestsPath=${resolve('dist/test/vscode.js')}`, `--user-data-dir=${join(dir, 'u')}`, `--extensions-dir=${join(dir, 'e')}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates',
  // Draw also while other windows cover this one.
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], { env, detached: true });
const all = process.argv.includes('--verbose');
// Commands go to whatever has the keyboard focus, so undo is tested with real input events.
let page;
let lastId = 0;
async function send(method, params) {
  if (!page) {
    const target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === 'page' && /workbench/.test(t.url));
    page = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(r => (page.onopen = r));
    // Undo and the active tab follow the focus, which any other window can take away.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  }
  return new Promise(done => {
    const id = ++lastId;
    page.addEventListener('message', function on(e) {
      const m = JSON.parse(e.data);
      if (m.id === id) page.removeEventListener('message', on), done(m.result);
    });
    page.send(JSON.stringify({ id, method, params }));
  });
}
const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
async function key(key, code, keyCode, modifiers = 0) {
  for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, modifiers, key, code, windowsVirtualKeyCode: keyCode });
}
async function press(what) {
  if (what.startsWith('drag ')) {
    // drag name x y x y: as fractions of the window.
    const [, name, ...n] = what.split(' ');
    const size = JSON.parse(await evaluate('JSON.stringify([innerWidth, innerHeight])'));
    const p = n.map((v, i) => Number(v) * size[i % 2]);
    const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', p[0], p[1]);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', p[0] + ((p[2] - p[0]) * i) / 8, p[1] + ((p[3] - p[1]) * i) / 8), await new Promise(r => setTimeout(r, 40));
    await mouse('mouseReleased', p[2], p[3]);
    return shot(name);
  }
  if (what === 'trial') {
    // Opens the constants below a material and makes the first one 0.
    const at = JSON.parse(await evaluate(`(() => { const r = [...document.querySelectorAll('iframe.webview')].map(f => f.getBoundingClientRect()).find(r => r.width > 100); return JSON.stringify({ x: r.left + 50, y: r.bottom - 20 }); })()`));
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    await new Promise(r => setTimeout(r, 500));
    await key('Tab', 'Tab', 9);
    await send('Input.insertText', { text: '0' });
    return shot('trial');
  }
  if (what === 'pose' || what === 'clip' || what === 'compression' || what === 'style' || what.startsWith('seek ')) {
    // Chooses an animation in a scene, plays or moves the one of a model, compresses a packed atlas, or chooses the style of a font.
    const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter(t => t.type === 'iframe' && /^vscode-webview:/.test(t.url));
    for (const t of pages) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise(r => (ws.onopen = r));
      const answer = new Promise(r => (ws.onmessage = e => r(JSON.parse(e.data))));
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, awaitPromise: true, expression: `(async () => {
        const d = document.querySelector('iframe')?.contentDocument;
        if (!d) return 'no page';
        const W = d.defaultView;
        const what = ${JSON.stringify(what)};
        const clock = () => d.querySelector('.clock')?.textContent;
        if (what === 'compression') return [...d.querySelectorAll('button')].find(b => b.textContent === 'Compression')?.click(), 'compression';
        if (what === 'style') {
          const s = d.querySelector('[aria-label=Style]');
          s.value = 'title';
          s.dispatchEvent(new W.Event('change'));
          return s.value;
        }
        if (what === 'clip') return d.querySelector('.play').click(), d.querySelector('.play').textContent + ' ' + clock();
        if (what !== 'pose') {
          const i = d.querySelector('.timeline input');
          i.value = what.split(' ')[1];
          i.dispatchEvent(new W.Event('input', { bubbles: true }));
          return clock();
        }
        const row = [...d.querySelectorAll('[role=treeitem]')].find(e => /^\\W*post/.test(e.innerText));
        row.dispatchEvent(new W.PointerEvent('pointerdown', { bubbles: true }));
        row.click();
        await new Promise(r => setTimeout(r, 700));
        const s = d.querySelector('.poses select');
        s.value = 'bend';
        s.dispatchEvent(new W.Event('change'));
        const play = [...d.querySelectorAll('button')].find(b => b.textContent === 'Play');
        await new Promise(r => setTimeout(r, 700));
        return s.value + ', play ' + (play.hidden ? 'hidden' : 'there');
      })()` } }));
      console.log('TEST pressed', (await answer).result?.result?.value);
      ws.close();
    }
    return;
  }
  if (what.startsWith('page ')) {
    // Clicks in a page: page <selector> | <text in it>, and says what the page shows then.
    const [selector, text] = what.slice(5).split(' | ');
    const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter(t => t.type === 'iframe' && /^vscode-webview:/.test(t.url));
    for (const t of pages) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise(r => (ws.onopen = r));
      const answer = new Promise(r => (ws.onmessage = e => r(JSON.parse(e.data))));
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, awaitPromise: true, expression: `(async () => {
        const d = document.querySelector('iframe')?.contentDocument;
        const e = [...(d?.querySelectorAll(${JSON.stringify(selector)}) ?? [])].find(e => e.textContent.includes(${JSON.stringify(text)}));
        if (!e) return 'nothing to click';
        e.click();
        await new Promise(r => setTimeout(r, 300));
        return [...d.querySelectorAll('.body .row')].slice(0, 6).map(r => r.innerText.replace(/\\n+/g, ' / ')).join(' ; ');
      })()` } }));
      console.log('TEST pressed', (await answer).result?.result?.value);
      ws.close();
    }
    return;
  }
  if (what === 'try') {
    // Selects the model and changes a constant of its material in the panel of the scene.
    const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter(t => t.type === 'iframe' && /^vscode-webview:/.test(t.url));
    for (const t of pages) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise(r => (ws.onopen = r));
      const answer = new Promise(r => (ws.onmessage = e => r(JSON.parse(e.data))));
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, awaitPromise: true, expression: `(async () => {
        const d = document.querySelector('iframe')?.contentDocument;
        const row = [...(d?.querySelectorAll('[role=treeitem]') ?? [])].find(e => /^\\W*model/.test(e.innerText));
        if (!row) return 'no model';
        const W = d.defaultView;
        row.dispatchEvent(new W.PointerEvent('pointerdown', { bubbles: true }));
        row.click();
        await new Promise(r => setTimeout(r, 1500));
        const p = d.querySelector('.scene-trials');
        if (p.hidden) return 'no panel';
        p.open = true;
        const i = p.querySelector('[aria-label="tint x"]');
        const before = i.value;
        i.value = 0;
        i.dispatchEvent(new W.Event('input', { bubbles: true }));
        return 'tint ' + before + ' to ' + i.value;
      })()` } }));
      console.log('TEST tried', (await answer).result?.result?.value);
      ws.close();
    }
    return;
  }
  if (what.startsWith('screen ')) {
    // Picks a screen size in every GUI that is open, and collects what the console would say.
    const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter(t => t.type === 'iframe' && /^vscode-webview:/.test(t.url));
    for (const t of pages) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise(r => (ws.onopen = r));
      const answer = new Promise(r => (ws.onmessage = e => r(JSON.parse(e.data))));
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true, expression: `(() => {
        const d = document.querySelector('iframe')?.contentDocument;
        const s = d?.querySelector('select[aria-label="Screen"]');
        if (!s) return 'no picker';
        s.value = ${JSON.stringify(what.slice(7))};
        s.dispatchEvent(new Event('change'));
        return [...d.querySelectorAll('.note')].filter(n => !n.hidden).map(n => n.textContent + ' ' + n.title).join() || 'fine';
      })()` } }));
      console.log('screen', (await answer).result?.result?.value);
      ws.close();
    }
    return;
  }
  if (what === 'link') {
    // MATERIALS=<file from preview-check.js> with the shaders of real projects.
    const list = JSON.parse(readFileSync(process.env.MATERIALS, 'utf8'));
    const failed = await evaluate(`(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      return ${JSON.stringify(list)}.flatMap(([path, vertex, fragment]) => {
        const p = gl.createProgram();
        for (const [kind, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
          const s = gl.createShader(kind);
          gl.shaderSource(s, code);
          gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return [path + ' ' + gl.getShaderInfoLog(s)];
          gl.attachShader(p, s);
        }
        gl.linkProgram(p);
        return gl.getProgramParameter(p, gl.LINK_STATUS) ? [] : [path + ' ' + gl.getProgramInfoLog(p)];
      });
    })()`);
    return console.log(`TEST linked ${list.length} materials, failed:`, failed);
  }
  if (what === 'start') {
    // The explorer takes a moment to show the field for the name.
    const ready = () => evaluate(`!!document.activeElement?.closest('.explorer-item-edited')`);
    let there = false;
    for (let i = 0; i < 100 && !(there = await ready()); i++) await new Promise(r => setTimeout(r, 100));
    if (!there) console.log('TEST no field for the name, focus is on', await evaluate('document.activeElement.tagName + "." + document.activeElement.className'));
    await send('Input.insertText', { text: 'start' });
    return key('Enter', 'Enter', 13);
  }
  if (what === 'undomove') {
    console.log('TEST focus is on', await evaluate('document.activeElement.tagName + "." + document.activeElement.className'));
    await key('z', 'KeyZ', 90, process.platform === 'darwin' ? 4 : 2);
    // Accept the questions that VS Code asks before it undoes a change of many files.
    for (let i = 0; i < 6; i++) {
      await new Promise(r => setTimeout(r, 700));
      const text = await evaluate(`document.querySelector('.monaco-dialog-box')?.innerText ?? ''`);
      if (text) console.log('TEST dialog:', text.replace(/\s+/g, ' ')), await key('Enter', 'Enter', 13);
    }
    return;
  }
  const shift = what === 'redo';
  await send('Page.bringToFront');
  // The bottom left corner of the scene: empty space, away from the toolbar.
  const at = JSON.parse(await evaluate(`(() => { const r = [...document.querySelectorAll('iframe.webview')].map(f => f.getBoundingClientRect()).find(r => r.width > 100); return JSON.stringify({ x: r.left + 40, y: r.bottom - 40 }); })()`));
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await new Promise(r => setTimeout(r, 400));
  console.log('TEST focus is on', await evaluate('document.activeElement.tagName + "." + document.activeElement.className'));
  const letter = { play: 'p', packed: 'v', size: 't' }[what];
  if (letter) {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: letter, code: 'Key' + letter.toUpperCase(), windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), ...(type === 'keyDown' && { text: letter }) });
    return;
  }
  const modifiers = (process.platform === 'darwin' ? 4 : 2) + (shift ? 8 : 0);
  for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, modifiers, key: shift ? 'Z' : 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
}

/** CPU time and memory of every process of the test instance. */
function usage() {
  const seconds = t => t.split(/[:-]/).reduce((sum, v) => sum * 60 + Number(v), 0);
  return new Map(
    spawnSync('ps', ['-axo', 'pid=,pgid=,time=,rss=,command='], { encoding: 'utf8' }).stdout.split('\n').map(l => l.trim().split(/\s+/)).filter(r => Number(r[1]) === child.pid)
      .map(r => {
        const command = r.slice(4).join(' ');
        const name = /--type=([\w-]+)/.exec(command)?.[1] ?? /(extension-host|fileWatcher|pty-host|tsserver|shared-process)/i.exec(command)?.[1] ?? 'main';
        return [r[0], { name: `${name} ${r[0]}`, cpu: seconds(r[2]), mb: r[3] / 1024 }];
      }),
  );
}
async function measure(what) {
  const from = usage();
  const start = Date.now();
  await new Promise(r => setTimeout(r, 8000));
  const to = [...usage()].map(([pid, p]) => ({ ...p, cpu: ((p.cpu - (from.get(pid)?.cpu ?? 0)) * 100000) / (Date.now() - start) }));
  const sum = k => to.reduce((n, p) => n + p[k], 0);
  const busy = to.filter(p => p.cpu >= 0.5).sort((x, y) => y.cpu - x.cpu).map(p => `${p.name}: ${p.cpu.toFixed(1)}%`);
  console.log(`TEST usage, ${what}: CPU ${sum('cpu').toFixed(1)}% of a core, memory ${sum('mb').toFixed(0)} MB; ${busy.join(', ') || 'all idle'}`);
}
/** Saves a picture of the window, for looking at the result: SHOTS=<folder>. */
async function shot(name) {
  await new Promise(r => setTimeout(r, process.env.SHOTS ? 1500 : 0));
  // A window in the background is not repainted by itself.
  await send('Page.bringToFront');
  if (!process.env.SHOTS) return;
  await new Promise(r => setTimeout(r, 1200));
  writeFileSync(join(process.env.SHOTS, name + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
}
const onLine = l => {
  // What the window looked like when a key press had no effect.
  if (/TEST lost/.test(l)) evaluate(`JSON.stringify({ focus: document.hasFocus(), visible: document.visibilityState, active: document.activeElement?.className, dialog: document.querySelector('.monaco-dialog-box')?.innerText, quick: [...document.querySelectorAll('.quick-input-widget')].some(e => e.offsetParent), notes: [...document.querySelectorAll('.notification-list-item-message')].map(e => e.innerText), editor: document.querySelector('.monaco-editor.focused')?.closest('.part')?.className })`).then(v => console.log('TEST window', v));
  const [, what, arg] = /TEST (press|measure|shot) (.*)/.exec(l) ?? [];
  if (what) (what === 'press' ? press(arg) : what === 'shot' ? shot(arg) : measure(arg)).catch(e => console.log('TEST runner failed', e));
};
const show = d => String(d).split('\n').filter(l => (all ? l.trim() : /TEST|Timed out|AssertionError/.test(l))).forEach(l => (console.log(l.slice(0, 300)), onLine(l)));
child.stdout.on('data', show);
child.stderr.on('data', show);
const timer = setTimeout(() => {
  console.log('TEST timed out');
  process.kill(-child.pid, 'SIGKILL');
}, 400000);
child.on('close', status => {
  clearTimeout(timer);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  process.exit(status ?? 1);
});
