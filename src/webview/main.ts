import type { Path } from '../core/edit';
import { Changed } from '../core/paths';
import type { Snapping, SpineRequest, ToHost, ToWebview } from '../core/protocol';
import type { SceneNode } from '../core/scene';
import type { Flipbook } from '../core/flipbook';
import type { Section } from '../core/properties';
import type { Atlas } from '../core/atlas';
import type { CompressChoice } from '../core/textures';
import { AtlasView } from './atlas';
import type { Tiles } from '../core/tiles';
import { TileState, TileView } from './tiles';
import { h, MenuItem, showMenu } from './dom';
import { calculation } from '../core/calc';
import { Inspector } from './inspector';
import { Listener } from './sound';
import { Outline } from './outline';
import type { Change } from '../core/compare';
import { GuiInfo, layoutFor } from '../core/gui';
import { MAX_SECONDS, ParticleInfo } from '../core/particles';
import type { MergeView, View } from '../core/protocol';
import type { MaterialPreview, SceneText, TextRequest } from '../core/material';
import { FontPreview, FontState } from './fontPreview';
import { MaterialState, MaterialView } from './materialPreview';
import type { SettingsForm } from '../core/settings';
import { SettingsView } from './settings';
import { SpineEditor } from './spineEditor';
import type { SpineScene } from '../core/spineScene';
import { PosePanel, Poses } from './poses';
import { materialsOf, TrialPanel, Trials } from './trials';
import { Tool, Viewport } from './viewport';

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): unknown; setState(s: unknown): void };
const vscode = acquireVsCodeApi();
const post = (m: ToHost) => vscode.postMessage(m);
/** Survives while the tab is hidden, when VS Code unloads the page. */
interface State {
  tiles?: TileState;
  width?: number;
  selection?: string[];
  expanded?: [string, boolean][];
  view?: View;
  grid?: boolean;
  layout?: string;
  hidden?: string[];
  scroll?: number;
  cell?: number;
  sort?: string;
  packed?: boolean;
  screen?: [number, number];
  category?: string;
  preview?: FontState | MaterialState;
  animation?: string;
  skin?: string;
  /** Constants of materials to try out. */
  constants?: Trials;
  poses?: Poses;
}
let state = (vscode.getState() ?? {}) as State;
const remember = (change: State) => vscode.setState((state = { ...state, ...change }));
const app = document.getElementById('app')!;

const waitingBytes = new Map<string, ((d: Uint8Array | null) => void)[]>();
const waitingPicks = new Map<number, (v: string | null) => void>();
let picks = 0;
const bytes = (path: string) =>
  new Promise<Uint8Array | null>(done => {
    const list = waitingBytes.get(path);
    if (list) list.push(done);
    else {
      waitingBytes.set(path, [done]);
      post({ type: 'bytes', path });
    }
  });
const waitingPoses = new Map<number, { done(d: Uint8Array): void; fail(e: Error): void }>();
const spine = (request: SpineRequest) =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'spine', id: picks, request });
  });
const particles = (path: string, start: number, frames: number) =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'particles', id: picks, path, start, frames });
  });
const layText = (request: TextRequest) =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'text', id: picks, request });
  });
const texts = (font: string, items: SceneText[]) =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'texts', id: picks, font, items });
  });
const program = (material: string) =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'program', id: picks, material });
  });
const pack = () =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'pack', id: picks });
  });
const profiles = () =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'profiles', id: picks });
  });
const compress = (choice: CompressChoice) =>
  new Promise<Uint8Array>((done, fail) => {
    waitingPoses.set(++picks, { done, fail });
    post({ type: 'compress', id: picks, choice });
  });
const pick = (exts: string[]) =>
  new Promise<string | null>(done => {
    waitingPicks.set(++picks, done);
    post({ type: 'pick', id: picks, exts });
  });

const banner = h('div', { class: 'banner', role: 'alert', hidden: true });
let toastTimer = 0;
const toast = h('div', { class: 'toast', role: 'status', hidden: true });
function showError(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), 6000);
}

let onBusy: ((text: string) => void) | undefined;
let onCompare: ((changes: Record<string, Change> | null) => void) | undefined;
let onPeer: ((m: { view?: View; selection?: string[] }) => void) | undefined;
let onScene: ((nodes: SceneNode[], gui?: GuiInfo, effect?: ParticleInfo, flipbooks?: Record<string, Flipbook>) => void) | undefined;
let onProperties: ((s: Section[]) => void) | undefined;
let onReveal: ((ids: string[], under: Path, paths?: Path[]) => void) | undefined;
let onAtlas: ((a: Atlas) => void) | undefined;
let onSpine: ((s: SpineScene) => void) | undefined;
let onTiles: ((t: Tiles) => void) | undefined;
let onHulls: ((hulls: number[][], problem?: string) => void) | undefined;
let onSettings: ((f: SettingsForm) => void) | undefined;
let onMaterial: ((m: MaterialPreview, characters?: string, richText?: boolean) => void) | undefined;
let onFocus: ((key: string | undefined, lead: boolean, layout: string | undefined) => void) | undefined;
let onForget: ((changed: Changed) => void) | undefined;

function makeInspector(isScene: boolean, readonly: boolean) {
  return new Inspector(
    {
      edit: ops => {
        // Resources of a GUI get their name from the file, so ask for the file first.
        const [op] = ops;
        const list = isGui && op.op === 'add' && !op.path.length && (['textures', 'fonts', 'materials', 'particlefxs', 'resources', 'layers'] as const).find(l => l === op.name);
        post(list ? { type: 'addResource', list } : { type: 'edit', ops });
      },
      rename: (path, id) => post({ type: 'rename', path, id }),
      curve: (s, list, key, [first, ...others]) => post({ type: 'curve', path: s.path, list, key, ...first, ...(s.also && { also: s.also.map((path, i) => ({ path, ...others[i] })) }) }),
      script: (s, prop, [value, ...others]) => post({
        type: 'scriptProperty', path: s.path, componentId: s.script?.componentId, instance: s.script?.instance, prop: { id: prop.id, type: prop.type }, value,
        ...(s.also && { also: s.also.map((path, i) => ({ path, value: others[i] })) }),
      }),
      pick,
      open: resource => post({ type: 'open', resource }),
      listener,
    },
    isScene, readonly,
  );
}

let isGui = false;
const listener = new Listener(bytes, showError);

function startForm(readonly: boolean, ext: string) {
  const inspector = makeInspector(false, readonly);
  if (ext === 'font' || ext === 'material') {
    let el: HTMLElement;
    if (ext === 'font') {
      const view = new FontPreview({ text: layText, remember }, { ...state.preview } as FontState);
      onMaterial = (m, characters, richText) => view.update(m, characters ?? '', richText !== false);
      el = view.el;
    } else {
      const view = new MaterialView({ bytes, pick, remember }, { ...state.preview } as MaterialState);
      onMaterial = m => view.update(m);
      onForget = changed => view.forget(changed);
      el = view.el;
    }
    const side = h('div', { class: 'preview-side' }, inspector.el);
    app.replaceChildren(h('div', { class: 'form' }, banner, h('div', { class: 'preview-split' }, el, makeDivider(side), side)), toast);
  } else app.replaceChildren(h('div', { class: 'form' }, banner, inspector.el), toast);
  onProperties = s => {
    const first = !inspector.el.childElementCount;
    inspector.render(s);
    if (first && state.scroll) inspector.el.scrollTop = state.scroll;
  };
  // Comparing two versions: the other side goes to the same field.
  let changes: Record<string, Change> | null = null;
  let at: string | undefined;
  const step = (by: number) => {
    // An item that is new as a whole counts as one change.
    const keys = Object.keys(changes ?? {}).filter((k, _, all) => !all.some(o => o !== k && k.startsWith(o + '/') && changes![o] !== 'changed'));
    if (!keys.length) return;
    const i = at === undefined ? -1 : keys.indexOf(at);
    at = keys[i < 0 ? (by > 0 ? 0 : keys.length - 1) : (i + by + keys.length) % keys.length];
    inspector.reveal(at);
    post({ type: 'peer', selection: [at] });
  };
  const status = h('span', { role: 'status' });
  const note = h('p', { class: 'form-note', role: 'status', hidden: true });
  banner.after(note);
  onBusy = text => {
    note.textContent = text;
    note.hidden = !text;
  };
  const bar = h('div', { class: 'form-changes', hidden: true }, h('button', { title: 'Previous change', 'aria-label': 'Previous change', onclick: () => step(-1) }, '↑'), h('button', { title: 'Next change', 'aria-label': 'Next change', onclick: () => step(1) }, '↓'), status);
  banner.after(bar);
  onCompare = c => {
    changes = c;
    bar.hidden = !c;
    const all = Object.entries(c ?? {}).filter(([k], _, list) => !list.some(([o, how]) => o !== k && k.startsWith(o + '/') && how !== 'changed'));
    const count = (how: Change) => all.filter(e => e[1] === how).length;
    status.textContent = `${readonly ? 'Older version' : 'This version'}: ${(['changed', 'added', 'removed'] as const).filter(count).map(how => `${count(how)} ${how}`).join(', ') || 'No differences here'}`;
    inspector.setChanges(c);
  };
  onPeer = m => {
    at = m.selection?.[0];
    if (at !== undefined) inspector.reveal(at);
  };
  inspector.el.addEventListener('scroll', () => remember({ scroll: inspector.el.scrollTop }));
}

/** Handle between the view and the panel next to it. */
function makeDivider(side: HTMLElement) {
  const divider = h('div', { class: 'divider', role: 'separator', 'aria-orientation': 'vertical' });
  if (state.width) side.style.width = `${state.width}px`;
  divider.addEventListener('pointerdown', e => {
    divider.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => (side.style.width = `${Math.max(220, Math.min(innerWidth - 200, innerWidth - m.clientX))}px`);
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', () => {
      divider.removeEventListener('pointermove', move);
      remember({ width: side.offsetWidth });
    }, { once: true });
  });
  return divider;
}

function startAtlas(readonly: boolean) {
  const inspector = makeInspector(false, readonly);
  const view = new AtlasView({ post, bytes, remember, pack, profiles, compress }, inspector, readonly, state);
  const side = h('div', { class: 'side' }, view.preview, inspector.el);
  app.replaceChildren(h('div', { class: 'scene' }, h('div', { class: 'stage' }, banner, view.el), makeDivider(side), side), toast);
  onAtlas = a => view.update(a);
  onProperties = s => view.properties(s);
  onReveal = keys => view.revealNext(keys);
  onForget = changed => view.forget(changed);
  onCompare = c => view.setChanges(c);
  onPeer = m => m.selection && view.follow(m.selection);
  onFocus = key => view.follow(key ? [key] : []);
}

function startTiles(readonly: boolean, ext: string) {
  const inspector = makeInspector(false, readonly);
  const view = new TileView({ post, bytes, remember, error: showError }, ext !== 'tilesource', readonly, { ...state.tiles });
  const side = h('div', { class: 'side' }, view.side, inspector.el);
  app.replaceChildren(h('div', { class: 'scene' }, h('div', { class: 'stage' }, banner, view.el), makeDivider(side), side), toast);
  onTiles = t => view.update(t);
  onHulls = (hulls, problem) => view.setHulls(hulls, problem);
  onProperties = s => inspector.render(s);
  onForget = changed => view.forget(changed);
  onCompare = c => {
    view.setChanges(c);
    inspector.setChanges(c);
  };
  onPeer = m => m.selection?.[0] && view.reveal(m.selection[0]);
  onFocus = key => key && /^[cg]:/.test(key) && view.reveal(key);
}

function startSettings(readonly: boolean) {
  const view = new SettingsView({ post, pick, remember }, readonly, state);
  app.replaceChildren(h('div', { class: 'form' }, banner, view.el), toast);
  onSettings = f => view.update(f);
  onCompare = c => view.setChanges(c);
  onPeer = m => m.selection?.[0] && view.follow(m.selection[0]);
  onFocus = key => {
    if (key) view.reveal(key);
  };
}

function startSpine(readonly: boolean) {
  const inspector = makeInspector(false, readonly);
  const editor = new SpineEditor({ post, bytes, spine, program, remember }, readonly, state);
  const side = h('div', { class: 'side' }, editor.lists, inspector.el);
  app.replaceChildren(h('div', { class: 'scene' }, h('div', { class: 'stage' }, banner, editor.stage), makeDivider(side), side), toast);
  onSpine = s => editor.update(s);
  onProperties = s => inspector.render(s);
  onForget = changed => editor.forget(changed);
  onCompare = c => {
    editor.setChanges(c);
    inspector.setChanges(c);
  };
  onPeer = m => editor.follow(m);
}

function startScene(ext: string, embeddable: string[], readonly: boolean, snapping: Snapping) {
  isGui = ext === 'gui';
  let nodes: SceneNode[] = [];
  let selection: string[] = state.selection ?? [];
  let gui: GuiInfo | undefined;
  let changes: Record<string, Change> | null = null;
  let reveal: { ids: string[]; under: string; paths?: string[] } | undefined;
  const isEffect = ext === 'particlefx';
  const byKey = new Map<string, SceneNode>();
  const isCollection = ext === 'collection';

  const view = h('div', { class: 'viewport' });
  const inspector = makeInspector(true, readonly);
  const selected = () => selection.map(k => byKey.get(k)).filter(n => n !== undefined);
  const paths = () => selected().flatMap(n => (n.path ? [n.path] : []));

  let timer = 0;
  const moved = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => remember({ view: viewport.getView() }), 150);
    if (changes) post({ type: 'peer', view: viewport.getView() });
  };
  const spineProblem = (message: string | undefined) => {
    approximate.hidden = message === undefined;
    if (message !== undefined) approximate.title = `Spine is drawn without the plugin of the project, so details can differ from the game.\n${message}`;
  };
  const particleProblem = (message: string | undefined) => {
    unavailable.hidden = message === undefined;
    if (message !== undefined) unavailable.title = `Particles are calculated by the installed Defold, and that did not work.\n${message}`;
  };
  const textProblem = (message: string | undefined) => {
    plainText.hidden = message === undefined;
    if (message !== undefined) plainText.title = `Text is laid out by the installed Defold, and that did not work. Line breaks and effects can differ from the game.\n${message}`;
  };
  // Particles only: the moment on show, and a way to go to another one.
  const clock = h('span', { class: 'clock' });
  const slider = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: '0', 'aria-label': 'Time', title: 'Drag to stop the effect at a moment', oninput: () => {
    viewport.scrub(Number(slider.value));
    play.setAttribute('aria-pressed', 'false');
    showTime(Number(slider.value));
  } });
  const timeline = h('div', { class: 'group timeline', hidden: true }, slider, clock);
  let shownTime = 0;
  function showTime(seconds: number) {
    shownTime = seconds;
    if (timeline.hidden) return;
    slider.value = String(Math.min(Number(slider.max), seconds));
    const text = `${seconds.toFixed(2)} s`;
    if (clock.textContent !== text) clock.textContent = text;
  }
  const viewport = new Viewport(view, { bytes, texts, program, textProblem, particles, particleProblem, spine, spineProblem, moved, edit: ops => post({ type: 'edit', ops }), resizeEmitter: (path, size) => post({ type: 'resizeEmitter', path, size }), time: showTime, selectAll: (keys, additive) => select(additive ? [...new Set([...selection, ...keys])] : keys, false, true), select: (key, additive) => select(key ? [key] : [], additive, true) });
  viewport.readonly = readonly;
  viewport.trials = state.constants ?? {};
  viewport.poses = state.poses ?? {};
  const poses = new PosePanel(viewport.poses, (mesh, name) => {
    viewport.pose(mesh, name);
    play.hidden = !viewport.animated;
    // What was just chosen is to be seen moving.
    if (name && !viewport.isPlaying) play.click();
    remember({ poses: viewport.poses });
  });
  const trials = new TrialPanel(viewport, viewport.trials, constants => remember({ constants }));
  if (state.screen && isGui) viewport.setScreen(state.screen);
  if (state.view) viewport.setView(state.view);
  const outline = new Outline({
    expanded: list => remember({ expanded: list }),
    select: (key, additive) => select([key], additive),
    open: resource => post({ type: 'open', resource }),
    rename: (n, id) => post({ type: 'rename', path: n.path!, id }),
    reparent: (n, parent) => post({ type: 'reparent', path: n.path!, parent: parent?.path ?? null }),
    menu: (e, n) => {
      if (!selection.includes(n.key)) select([n.key], false);
      showMenu(e.clientX, e.clientY, nodeMenu(n));
    },
  });

  function select(keys: string[], additive: boolean, fromView = false) {
    if (additive) selection = keys[0] && selection.includes(keys[0]) ? selection.filter(k => k !== keys[0]) : [...selection, ...keys];
    else selection = keys;
    outline.update(nodes, selection, fromView);
    sync();
    if (changes) post({ type: 'peer', selection });
  }
  function sync() {
    remember({ selection });
    viewport.setSelection(selection);
    const list = selected();
    void trials.show(materialsOf(list));
    poses.show(list);
    const inside = list.length === 1 && !list[0].path ? list[0].inside : undefined;
    post({ type: 'select', paths: paths(), ...(inside && { inside }) });
    if (!paths().length && !inside && !(isGui && !selection.length)) onProperties!([]);
  }

  onProperties = sections => {
    const list = selected();
    const n = list[0];
    let note: HTMLElement | undefined;
    if (!list.length) {
      if (isGui && !selection.length) return inspector.render(sections);
      note = h('p', { class: 'hint' }, 'Select an object to see its properties.');
    }
    else if (list.length > 1) {
      const fixed = list.length - paths().length;
      note = h('p', { class: 'hint' }, !sections.length ? `${list.length} objects selected. They have no properties in common that can be changed here.`
        : `What you change here applies to ${fixed ? `${paths().length} of ${list.length} selected objects. The others belong to referenced files.` : `all ${list.length} selected objects.`}`);
    }
    else if (n.type === 'bone') {
      const id = JSON.stringify(n.key.slice(1));
      note = h('div', {},
        h('p', { class: 'hint' }, `The bone “${n.id}”. The game moves a node of its own with it, because “Spine Create Bones” is on:`),
        h('p', { class: 'hint' }, h('code', {}, `gui.get_node(${id})`)));
    }
    else if (n.error || !n.path)
      note = h('div', {},
        n.error ? h('p', { class: 'problem' }, n.error) : null,
        n.path ? null : h('p', { class: 'hint' }, sections.length
          ? `“${n.id}” belongs to a referenced file. Its script properties can be set for this copy only, everything else is changed in that file.`
          : `“${n.id}” belongs to a referenced file and cannot be changed here.`),
        n.path ? null : ownerButton(n));
    inspector.render(list.length > 1 ? (paths().length ? sections : []) : n && (n.path || n.inside) ? sections : [], note);
  };
  function ownerButton(n: SceneNode) {
    const owner = [...byKey.values()].filter(o => o.resource && o.kind !== 'component' && n.key.startsWith(o.key + '/')).sort((a, b) => b.key.length - a.key.length)[0];
    return owner ? h('button', { class: 'primary', onclick: () => post({ type: 'open', resource: owner.resource! }) }, `Open ${owner.resource!.replace(/^.*\//, '')}`) : null;
  }
  onForget = changed => {
    viewport.forget(changed);
    if (changed.any('material', 'vp', 'fp', 'glsl')) void trials.show(materialsOf(selected()), true);
  };
  onReveal = (ids, under, list) => (reveal = { ids, under: JSON.stringify(under), ...(list && { paths: list.map(p => JSON.stringify(p)) }) });
  onScene = (next, info, effect, flipbooks) => {
    nodes = next;
    gui = info;
    updateLayouts();
    updateScreen();
    byKey.clear();
    const walk = (list: SceneNode[]) => list.forEach(n => (byKey.set(n.key, n), walk(n.children)));
    walk(nodes);
    if (reveal) {
      const { ids, under, paths } = reveal;
      const found = [...byKey.values()].filter(n => n.path && (paths ? paths.includes(JSON.stringify(n.path)) : ids.includes(n.id) && JSON.stringify(n.path.slice(0, -2)) === under)).map(n => n.key);
      if (found.length) selection = found;
    }
    selection = selection.filter(k => byKey.has(k));
    outline.update(nodes, selection, !!reveal);
    reveal = undefined;
    viewport.setScene(nodes, gui, effect, flipbooks);
    play.hidden = !viewport.animated;
    timeline.hidden = !effect?.emitters.length;
    if (effect) {
      // A few rounds of what never ends.
      slider.max = String(effect.loops ? Math.min(MAX_SECONDS, effect.length * 3) : effect.length);
      showTime(shownTime);
    }
    sync();
  };

  onCompare = next => {
    const first = !changes && next;
    changes = next;
    viewport.setChanges(next);
    outline.setChanges(next);
    updateChanges();
    // The two sides differ in width, so both start from what the older one shows.
    if (first && readonly && viewport.getView()) post({ type: 'peer', view: viewport.getView() });
  };
  onPeer = m => {
    if (m.view) viewport.setView(m.view);
    if (!m.selection) return;
    selection = m.selection.filter(k => byKey.has(k));
    outline.update(nodes, selection, true);
    sync();
  };

  onFocus = (key, lead, layout) => {
    if (isGui && (layout ?? '') !== (gui?.layout ?? '')) show(layout ?? '');
    selection = key && byKey.has(key) ? [key] : [];
    outline.update(nodes, selection, true);
    sync();
    // Some room around it: the other version may be at another place.
    if (lead && selection.length) viewport.frame(3);
  };

  // ---- commands
  const remove = () => paths().length && post({ type: 'remove', paths: paths() });
  const duplicate = () => paths().length && post({ type: 'duplicate', paths: paths() });
  const add = (node: Extract<ToHost, { type: 'add' }>['node'], component?: string) => post({ type: 'add', node, component, path: paths()[0], at: viewport.center() });
  const hidden = new Set(state.hidden ?? []);
  const applyHidden = () => {
    viewport.setHidden(hidden);
    outline.setHidden(hidden);
    remember({ hidden: [...hidden] });
  };
  if (hidden.size) applyHidden();
  function toggleHidden() {
    const show = selection.every(k => hidden.has(k));
    for (const k of selection) show ? hidden.delete(k) : hidden.add(k);
    applyHidden();
  }
  const move = (by: -1 | 1) => paths().length === 1 && post({ type: 'move', path: paths()[0], by });
  function addMenu(): MenuItem[] {
    const items: MenuItem[] = [];
    if (isGui) {
      const node = (label: string, kind: Extract<ToHost, { type: 'addNode' }>['kind']) => ({ label, run: () => post({ type: 'addNode', kind, path: paths()[0], at: viewport.center() }) });
      const file = (label: string, list: Extract<ToHost, { type: 'addResource' }>['list']) => ({ label, run: () => post({ type: 'addResource', list }) });
      return [
        node('Box', 'box'), node('Text', 'text'), node('Pie', 'pie'), node('Template…', 'template'), node('Particle FX…', 'particlefx'), node('Spine…', 'spine'),
        { label: '', separator: true },
        file('Texture File…', 'textures'), file('Font File…', 'fonts'), file('Material File…', 'materials'), file('Layer', 'layers'),
      ];
    }
    if (isEffect) {
      const emitter = (label: string, shape: string) => ({ label: `${label} Emitter`, run: () => post({ type: 'addEmitter', shape: 'EMITTER_TYPE_' + shape, at: viewport.center() }) });
      const onto = selected()[0]?.path?.[0] === 'emitters';
      const modifier = (label: string) => ({ label: `${label} Modifier${onto ? '' : ' for All'}`, run: () => post({ type: 'addModifier', modifier: 'MODIFIER_TYPE_' + label.toUpperCase(), path: paths()[0] }) });
      return [
        emitter('Circle', 'CIRCLE'), emitter('2D Cone', '2DCONE'), emitter('Box', 'BOX'), emitter('Sphere', 'SPHERE'), emitter('Cone', 'CONE'),
        { label: '', separator: true },
        ...['Acceleration', 'Drag', 'Radial', 'Vortex'].map(modifier),
      ];
    }
    if (isCollection)
      items.push(
        { label: 'Game Object', run: () => add('go') },
        { label: 'Game Object File…', run: () => add('goFile') },
        { label: 'Collection File…', run: () => add('collectionFile') },
      );
    if (!isCollection || paths()[0]?.[0] === 'embedded_instances') {
      if (items.length) items.push({ label: '', separator: true });
      items.push({ label: 'Component File…', run: () => add('componentFile') });
      for (const t of embeddable) items.push({ label: t[0].toUpperCase() + t.slice(1), run: () => add('component', t) });
    }
    return items;
  }
  function nodeMenu(n: SceneNode): MenuItem[] {
    if (n.type === 'bone') return [{ label: 'Copy Id', run: () => void navigator.clipboard.writeText(n.key.slice(1)) }];
    const items: MenuItem[] = [];
    if (n.resource) items.push({ label: `Open ${n.resource.replace(/^.*\//, '')}`, run: () => post({ type: 'open', resource: n.resource! }) });
    items.push({ label: hidden.has(n.key) ? 'Show in Editor' : 'Hide in Editor', run: toggleHidden });
    if (hidden.size) items.push({ label: 'Show All Hidden', run: () => (hidden.clear(), applyHidden()) });
    if (!n.path || readonly) return items;
    if (n.inherited) return items;
    if (n.type === 'collisionobject' && !n.resource)
      for (const shape of ['box', 'sphere', 'capsule'] as const) items.push({ label: `Add ${shape} shape${shape === 'capsule' ? " (3D only)" : ""}`, run: () => post({ type: 'addShape', path: n.path!, shape }) });
    items.push(
      { label: 'Add…', run: () => { const r = addButton.getBoundingClientRect(); showMenu(r.left, r.bottom, addMenu()); } },
      ...(n.type === 'modifier' ? [] : [{ label: 'Rename', run: () => outline.startRename(n) }]),
      ...(isGui || isEffect ? [{ label: 'Move Up (drawn earlier)', run: () => move(-1) }, { label: 'Move Down (drawn later)', run: () => move(1) }] : []),
      { label: 'Duplicate', run: duplicate },
      { label: 'Copy', run: () => post({ type: 'copy', paths: paths() }) },
      { label: 'Paste', run: () => post({ type: 'paste', path: paths()[0] }) },
      { label: '', separator: true },
      { label: 'Delete', run: remove },
    );
    return items;
  }

  // ---- toolbar
  const tools = {} as Partial<Record<Tool, HTMLButtonElement>>;
  const setTool = (t: Tool) => {
    if (!tools[t]) return;
    viewport.setTool(t);
    for (const [k, b] of Object.entries(tools)) b.setAttribute('aria-pressed', String(k === t));
  };
  const toolButton = (t: Tool, label: string, title: string) => (tools[t] = h('button', { title, 'aria-pressed': t === 'translate', onclick: () => setTool(t) }, label));
  const addButton = h('button', { class: 'primary', title: 'Add an object or component', onclick: () => { const r = addButton.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, addMenu()); } }, '+ Add');
  const mode = h('button', { title: 'Switch between 2D and 3D view', onclick: () => (mode.textContent = viewport.toggle3d() ? '3D' : '2D') }, '2D');
  const approximate = h('span', { class: 'note', hidden: true }, 'Spine: approximate');
  const unavailable = h('span', { class: 'note', hidden: true }, 'Particles: not available');
  const plainText = h('span', { class: 'note', hidden: true }, 'Text: approximate');
  const play = h('button', { title: 'Play animations (P)', 'aria-pressed': 'false', hidden: true, onclick: () => play.setAttribute('aria-pressed', String(viewport.togglePlay())) }, 'Play');
  const grid = h('button', { title: 'Show grid', 'aria-pressed': 'true', onclick: () => { const on = viewport.toggleGrid(); grid.setAttribute('aria-pressed', String(on)); remember({ grid: on }); } }, 'Grid');
  const space = h('button', { onclick: () => snap({ local: !snapping.local }) });
  const step = (label: string, key: 'move' | 'rotate' | 'scale', unit: string, usual: string) => {
    const input = h('input', { type: 'text', inputMode: 'decimal', class: 'number', value: snapping[key] ? String(snapping[key]) : '', placeholder: usual, 'aria-label': `${label} step`, onchange: () => {
      const n = calculation(input.value)?.of(snapping[key] ?? (Number(usual) || 0));
      // An empty field goes back to the usual step.
      if (!input.value.trim()) snap({ [key]: undefined });
      else if (n && n > 0 && Number.isFinite(n)) snap({ [key]: n });
      input.value = snapping[key] ? String(snapping[key]) : '';
    } });
    return h('label', {}, h('span', {}, label), input, h('span', {}, unit));
  };
  const always = h('input', { type: 'checkbox', checked: !!snapping.always, onchange: () => snap({ always: always.checked }) });
  const snapBox = h('details', { class: 'snap' }, h('summary', { title: 'Steps of the handles' }, 'Snap'),
    h('div', {}, h('label', { class: 'check' }, always, 'Always snap'), h('p', { class: 'hint' }, 'Hold Shift for the opposite.'),
      step('Move', 'move', '', 'By zoom'), step('Rotate', 'rotate', '°', '15'), isEffect ? null : step('Scale', 'scale', '', '0.1')));
  addEventListener('pointerdown', e => snapBox.contains(e.target as Node) || (snapBox.open = false), true);
  function snap(change: Snapping, keep = true) {
    snapping = { ...snapping, ...change };
    viewport.setSnapping(snapping);
    space.textContent = snapping.local ? 'Local' : 'World';
    space.title = `Handles follow the axes of ${snapping.local ? 'the object' : 'the world'} (X)`;
    snapBox.classList.toggle('on', !!snapping.always);
    if (keep) post({ type: 'snapping', snapping });
  }
  snap({}, false);
  // Layouts of a GUI: values changed while one is shown apply to it only.
  const layoutBox = h('div', { class: 'group', hidden: true });
  const show = (name: string) => {
    remember({ layout: name });
    post({ type: 'layout', name, action: 'show' });
  };
  function updateLayouts() {
    if (!gui) return;
    const { layout, layouts, profiles } = gui;
    layoutBox.hidden = !layouts.length && !profiles.length;
    const picker = h('select', { 'aria-label': 'Layout', title: 'Layout to show and edit', onchange: () => {
      const [action, name] = [picker.value.slice(0, 1), picker.value.slice(1)];
      if (action === '+') {
        remember({ layout: name });
        post({ type: 'layout', name, action: 'add' });
      } else show(name);
    } }, h('option', { value: '=', selected: !layout }, 'Default layout'), ...layouts.map(l => h('option', { value: '=' + l, selected: l === layout }, l)), ...(readonly ? [] : profiles.map(p => h('option', { value: '+' + p }, `Add layout: ${p}`))));
    layoutBox.replaceChildren(picker, ...(layout && !readonly ? [h('button', { title: `Remove layout ${layout}`, 'aria-label': `Remove layout ${layout}`, onclick: () => post({ type: 'layout', name: layout, action: 'remove' }) }, '×')] : []));
  }
  // The GUI on other screens: what anchors and adjust modes do.
  const screenBox = h('div', { class: 'group', hidden: !isGui });
  let custom = false;
  function setScreen(size: [number, number] | undefined) {
    remember({ screen: size });
    viewport.setScreen(size);
    // The game picks the layout by the shape of the screen.
    if (gui?.layouts.length) {
      const layout = size ? layoutFor(gui, size) : '';
      if (layout !== gui.layout) show(layout);
    }
    updateScreen();
  }
  function updateScreen() {
    if (!gui) return;
    const now = state.screen;
    const list: [string, number, number][] = [
      ['Phone', 1080, 2340], ['Phone, landscape', 2340, 1080], ['Tablet', 1536, 2048], ['Tablet, landscape', 2048, 1536], ['Full HD', 1920, 1080], ['Ultrawide', 2560, 1080],
    ];
    const names = (w: number, hh: number) => now?.[0] === w && now[1] === hh;
    const own = !!now && (custom || !list.some(([, w, hh]) => names(w, hh)));
    const picker = h('select', { 'aria-label': 'Screen', title: 'Show the GUI on a screen of another size. To move nodes with the mouse, go back to the design size.', onchange: () => {
      custom = picker.value === 'custom';
      setScreen(picker.value === '' ? undefined : custom ? now ?? [...gui!.size] : (picker.value.split('x').map(Number) as [number, number]));
    } }, h('option', { value: '', selected: !now }, `Design size ${gui.size[0]} × ${gui.size[1]}`), ...list.map(([name, w, hh]) => h('option', { value: `${w}x${hh}`, selected: !own && names(w, hh) }, `${name} ${w} × ${hh}`)), h('option', { value: 'custom', selected: own }, 'Custom screen…'));
    const side = (i: 0 | 1, label: string) => {
      const input = h('input', { type: 'number', min: 1, max: 16384, class: 'screen-size', 'aria-label': label, title: label, value: String(now![i]), onchange: () => {
        const v = Math.round(Number(input.value));
        if (v >= 1 && v <= 16384) setScreen(i ? [now![0], v] : [v, now![1]]);
        else input.value = String(now![i]);
      } });
      return input;
    };
    screenBox.replaceChildren(picker, ...(own ? [side(0, 'Screen width'), side(1, 'Screen height')] : []));
  }
  // Comparing two versions of the file.
  const changesBox = h('div', { class: 'group changes', hidden: true });
  function updateChanges() {
    changesBox.hidden = !changes;
    if (!changes) return;
    const all = Object.entries(changes);
    const count = (c: Change) => all.filter(e => e[1] === c).length;
    const label = (['changed', 'added', 'removed'] as const).filter(count).map(c => `${count(c)} ${c}`).join(', ') || 'No differences here';
    const step = (by: number) => {
      const keys = [...byKey.keys()].filter(k => changes![k]);
      if (!keys.length) return;
      const at = keys.indexOf(selection[0]);
      select([keys[at < 0 ? (by > 0 ? 0 : keys.length - 1) : (at + by + keys.length) % keys.length]], false, true);
      viewport.frame();
    };
    changesBox.replaceChildren(h('button', { title: 'Previous change', 'aria-label': 'Previous change', onclick: () => step(-1) }, '↑'), h('button', { title: 'Next change', 'aria-label': 'Next change', onclick: () => step(1) }, '↓'), h('span', { role: 'status' }, `${readonly ? 'Older version' : 'This version'}: ${label}`));
  }
  if (isGui && state.layout) show(state.layout);
  view.append(
    h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Scene tools' },
      h('div', { class: 'group', hidden: readonly }, toolButton('translate', 'Move', 'Move (W)'), toolButton('rotate', 'Rotate', 'Rotate (E)'), !isEffect && toolButton('scale', 'Scale', 'Scale (R)'), toolButton('size', 'Size', isGui || isEffect ? 'Resize (T)' : 'Resize collision shapes (T). Alt keeps the other side of a box in place')),
      h('div', { class: 'group' }, h('button', { title: 'Frame selection (F)', onclick: () => viewport.frame() }, 'Frame'), grid, play, timeline, approximate, unavailable, plainText, isGui ? null : mode),
      h('div', { class: 'group', hidden: readonly }, space, snapBox), layoutBox, screenBox, changesBox),
  );
  if (state.grid === false) grid.setAttribute('aria-pressed', String(viewport.toggleGrid()));

  const side = h('div', { class: 'side' }, h('div', { class: 'side-head', hidden: readonly }, addButton), outline.el, inspector.el, poses.el, trials.el);
  if (state.expanded) outline.restore(state.expanded);
  app.replaceChildren(h('div', { class: 'scene' }, h('div', { class: 'stage' }, banner, view), makeDivider(side), side), toast);

  addEventListener('keydown', e => {
    if ((e.target as HTMLElement).closest('input, textarea, select, .menu')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'd') duplicate();
    else if (mod && key === 'c') post({ type: 'copy', paths: paths() });
    else if (mod && key === 'v') post({ type: 'paste', path: paths()[0] });
    else if ((isGui || isEffect) && e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) move(e.key === 'ArrowUp' ? -1 : 1);
    else if (mod || e.altKey) return;
    else if (e.key === 'Delete' || e.key === 'Backspace') remove();
    else if (key === 'w') setTool('translate');
    else if (key === 'e') setTool('rotate');
    else if (key === 'r') setTool('scale');
    else if (key === 'h' && selection.length) toggleHidden();
    else if (key === 't') setTool('size');
    else if (key === 'x' && !readonly) space.click();
    else if (key === 'p' && viewport.animated) play.click();
    else if (key === 'f') viewport.frame();
    else if (e.key === 'F2') { const n = selected()[0]; if (n?.path && !n.inherited && !readonly && n.type !== 'modifier') outline.startRename(n); }
    else if (e.key === 'Escape' && snapBox.open) snapBox.open = false;
    else if (e.key === 'Escape') select([], false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
}

const mergeBar = h('div', { class: 'merge', role: 'region', 'aria-label': 'Merge conflicts', hidden: true });
document.body.prepend(mergeBar);
let shownConflict: string | undefined;
/** One side of a merge: what this version did, and the choice between the two. */
function showMerge(m: MergeView) {
  const { conflicts, choices, side, at } = m;
  const index = conflicts.findIndex(c => c.id === at);
  const c = conflicts[index];
  const open = conflicts.filter(o => !choices[o.id]).length;
  const go = (by: number) => post({ type: 'mergeAt', id: conflicts[(index + by + conflicts.length) % conflicts.length].id });
  const mine = c && choices[c.id] === side;
  const what = (d: MergeView['conflicts'][number]['details'][number]) => {
    const value = d[side] === undefined ? 'deleted' : d[side] === '' ? 'empty' : d[side];
    return h('li', {}, d.label ? `${d.label}: ` : '', h('b', {}, value!), d.base !== undefined && d.base !== d[side] ? ` (was ${d.base || 'empty'})` : '');
  };
  document.body.classList.add('merging');
  mergeBar.hidden = false;
  mergeBar.className = `merge ${c && choices[c.id] ? (mine ? 'chosen' : 'dropped') : ''}`;
  mergeBar.replaceChildren(
    h('strong', { title: m.label }, m.label),
    h('div', { class: 'merge-head' },
      h('span', { role: 'status' }, conflicts.length ? (open ? `${open} of ${conflicts.length} to decide` : 'All decided') : 'Both versions fit together'),
      h('button', { class: open ? '' : 'primary', disabled: open > 0, title: 'Write the merged file. Changes that do not conflict are taken from both versions', onclick: () => post({ type: 'finishMerge' }) }, 'Finish Merge')),
    ...(c ? [
      h('div', { class: 'merge-head' },
        h('button', { title: 'Previous conflict', 'aria-label': 'Previous conflict', onclick: () => go(-1) }, '↑'),
        h('button', { title: 'Next conflict', 'aria-label': 'Next conflict', onclick: () => go(1) }, '↓'),
        h('button', { class: mine ? '' : 'primary', 'aria-pressed': String(!!mine), onclick: () => post({ type: 'choose', id: c.id, side }) }, mine ? '✓ Using This' : 'Use This'),
        open > 1 ? h('button', { title: 'Use this version for everything that is not decided yet', onclick: () => post({ type: 'choose', side }) }, `All ${open}`) : null),
      h('div', { class: 'merge-what' }, h('strong', {}, `${index + 1}. ${c.title}`), h('ul', {}, ...c.details.slice(0, 6).map(what), c.details.length > 6 ? h('li', {}, `and ${c.details.length - 6} more`) : null)),
    ] : []));
  // The key is missing until this side has its scene.
  const now = JSON.stringify([at, m.key, m.lead]);
  if (now !== shownConflict) {
    shownConflict = now;
    if (c) onFocus?.(m.key, !!m.lead, c.chain.find(l => l[0] === 'layouts')?.[1]);
  }
}

addEventListener('message', (e: MessageEvent<ToWebview>) => {
  const m = e.data;
  switch (m.type) {
    case 'init':
      if (m.archive && !document.querySelector('.archive')) {
        document.body.classList.add('barred');
        document.body.prepend(h('div', { class: 'archive', role: 'note' }, 'This file belongs to a library or to Defold. You can look around, but not change it.'));
      }
      return m.mode === 'scene' ? startScene(m.ext, m.embeddable, !!m.readonly, m.snapping ?? {}) : m.mode === 'atlas' ? startAtlas(!!m.readonly) : m.mode === 'spine' ? startSpine(!!m.readonly) : m.mode === 'tiles' ? startTiles(!!m.readonly, m.ext) : m.mode === 'settings' ? startSettings(!!m.readonly) : startForm(!!m.readonly, m.ext);
    case 'scene': return onScene?.(m.nodes, m.gui, m.particles, m.flipbooks);
    case 'atlas': return onAtlas?.(m.atlas);
    case 'material': return onMaterial?.(m.material, m.characters, m.richText);
    case 'settings': return onSettings?.(m.form);
    case 'busy': return onBusy?.(m.text);
    case 'spineScene': return onSpine?.(m.scene);
    case 'tiles': return onTiles?.(m.tiles);
    case 'hulls': return onHulls?.(m.hulls, m.problem);
    case 'compare': return onCompare?.(m.changes);
    case 'peer': return onPeer?.(m);
    case 'merge': return showMerge(m.merge);
    case 'properties': return onProperties?.(m.sections);
    case 'reveal': return onReveal?.(m.ids, m.under ?? [], m.paths);
    case 'forget': return onForget?.(new Changed(m.paths));
    case 'broken':
      banner.hidden = m.message === null;
      if (m.conflict) banner.replaceChildren('This file has merge conflicts. ', h('button', { class: 'primary', onclick: () => post({ type: 'resolveConflict' }) }, 'Resolve Visually'));
      else banner.textContent = m.message === null ? '' : m.title ? `${m.title} ${m.message}` : `The file has a syntax error, showing the last valid version. ${m.message}`;
      return;
    case 'error': return showError(m.message);
    case 'picked':
      waitingPicks.get(m.id)?.(m.value);
      waitingPicks.delete(m.id);
      return;
    case 'spine':
    case 'text':
    case 'texts':
    case 'program':
    case 'pack':
    case 'profiles':
    case 'compress':
    case 'particles': {
      const w = waitingPoses.get(m.id);
      waitingPoses.delete(m.id);
      if (m.data) w?.done(m.data);
      else w?.fail(new Error(m.error));
      return;
    }
    case 'bytes': {
      const finish = (data: Uint8Array | null) => {
        waitingBytes.get(m.path)?.forEach(done => done(data));
        waitingBytes.delete(m.path);
      };
      if (!m.uri) return finish(m.data ?? null);
      fetch(m.uri).then(async r => finish(r.ok ? new Uint8Array(await r.arrayBuffer()) : null)).catch(() => finish(null));
    }
  }
});
post({ type: 'ready' });
