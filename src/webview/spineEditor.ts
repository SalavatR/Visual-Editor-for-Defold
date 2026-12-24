import type { Changed } from '../core/paths';
import type { Change } from '../core/compare';
import type { SpineRequest, ToHost, View } from '../core/protocol';
import type { AnimationInfo } from '../core/spine';
import { mixName } from '../core/spineMix';
import type { SpineScene } from '../core/spineScene';
import { h } from './dom';
import { materialsOf, TrialPanel, Trials } from './trials';
import { Viewport } from './viewport';

interface Host {
  post(m: ToHost): void;
  bytes(path: string): Promise<Uint8Array | null>;
  spine(request: SpineRequest): Promise<Uint8Array>;
  program(material: string): Promise<Uint8Array>;
  remember(s: SpineState): void;
}
export interface SpineState {
  view?: View;
  grid?: boolean;
  animation?: string;
  skins?: string[];
  bones?: boolean;
  flat?: boolean;
  constants?: Trials;
}
const FRAME = 1 / 30;
const seconds = (t: number) => t.toFixed(2);

interface Item {
  name: string;
  note: string;
  depth?: number;
}
/** A list to choose one name from, or several when `mix` is given, with a filter when it is long. */
class Names {
  private items: Item[] = [];
  private values: string[] = [];
  private filter = h('input', { type: 'search', placeholder: 'Filter', hidden: true, oninput: () => this.render() });
  private box: HTMLElement;
  private heading = h('div', { class: 'names-head' });
  readonly el: HTMLElement;

  constructor(private title: string, public empty: string, private choose: (name: string) => void, private mix?: (names: string[]) => void) {
    this.box = h('div', { class: 'names-list', role: 'listbox', tabIndex: 0, 'aria-label': title, onkeydown: (e: KeyboardEvent) => this.key(e) });
    this.filter.setAttribute('aria-label', `Filter ${title.toLowerCase()}`);
    this.el = h('div', { class: 'names' }, this.heading, this.filter, this.box);
  }
  set(items: Item[], ...values: string[]) {
    this.items = items;
    this.values = values;
    this.heading.textContent = `${this.title} (${items.filter(i => i.name).length})`;
    this.filter.hidden = items.length < 13;
    this.render();
  }
  private get visible() {
    const f = this.filter.hidden ? '' : this.filter.value.toLowerCase();
    return this.items.filter(i => i.name.toLowerCase().includes(f));
  }
  private render() {
    this.box.replaceChildren(...this.visible.map(i =>
      h('div', { class: 'row' + (this.values.includes(i.name) ? ' selected' : ''), role: 'option', 'aria-selected': this.values.includes(i.name), title: i.name, style: i.depth ? `padding-left:${10 + Math.min(i.depth, 12) * 10}px` : '', onclick: () => this.choose(i.name) },
        this.mix ? h('input', { type: 'checkbox', checked: this.values.includes(i.name), title: 'Put together with the others that are ticked', 'aria-label': `Add ${i.name}`, onclick: (e: Event) => (e.stopPropagation(), this.tick(i.name)) }) : null,
        h('span', { class: 'name' }, i.name || this.empty), h('span', { class: 'kind' }, i.note))));
    this.box.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }
  /** Later ones go over earlier ones. The last one stays. */
  private tick(name: string) {
    const rest = this.values.filter(v => v !== name);
    this.mix!(rest.length === this.values.length ? [...rest, name] : rest.length ? rest : [name]);
  }
  private key(e: KeyboardEvent) {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    const list = this.visible;
    const next = list[Math.max(0, Math.min(list.length - 1, list.findIndex(i => i.name === this.values.at(-1)) + by))];
    if (next && next.name !== this.values.at(-1)) this.choose(next.name);
  }
}

/** Plays the skeleton of a `.spinescene`: nothing here is written to the file. */
export class SpineEditor {
  readonly stage: HTMLElement;
  readonly lists: HTMLElement;
  private view = h('div', { class: 'viewport' });
  private viewport: Viewport;
  private scene?: SpineScene;
  private animation?: string;
  private worn?: string[];
  private bone?: string;
  private changes: Record<string, Change> | null = null;
  private animations = new Names('Animations', 'Setup pose', name => this.show(name, this.worn!));
  private skins = new Names('Skins', '', name => this.show(this.animation!, [name]), names => this.show(this.animation!, names));
  private mixed = h('div', { class: 'mixed', hidden: true }, h('span', {}), h('button', { title: 'Copy the calls that put these skins together in a script', onclick: () => void this.copyLua() }, 'Copy as Lua'));
  private bones = new Names('Bones', '', name => {
    this.bone = this.bone === name ? undefined : name;
    this.viewport.selectBone(this.bone);
    this.listBones();
  });
  private withBones = h('button', { title: 'Show bones (B)', 'aria-pressed': 'false', onclick: () => this.toggleBones() }, 'Bones');
  private trials: TrialPanel;
  private solid = h('button', { title: 'Switch between 2D and 3D view', hidden: true, onclick: () => this.host.remember({ flat: !this.turn() }) }, '2D');
  private summary = h('p', { class: 'hint' });
  private problems = h('div', {});
  private approximate = h('span', { class: 'note', hidden: true }, 'Spine: approximate');
  private difference = h('span', { class: 'note', hidden: true, role: 'status' });
  private play = h('button', { class: 'play', title: 'Play or pause (P)', onclick: () => this.toggle() }, 'Play');
  private slider = h('input', { type: 'range', min: '0', step: 'any', 'aria-label': 'Time', oninput: () => this.seek(Number(this.slider.value)) });
  private marks = h('div', { class: 'marks' });
  private clock = h('span', { class: 'clock' });
  private speed = h('select', { 'aria-label': 'Speed', title: 'Speed', onchange: () => (this.viewport.speed = Number(this.speed.value)) },
    ...[0.1, 0.25, 0.5, 1, 2].map(s => h('option', { value: String(s), selected: s === 1 }, `${s}×`)));
  private timeline = h('div', { class: 'timeline', hidden: true }, this.play, h('div', { class: 'track' }, this.slider, this.marks), this.clock, this.speed);

  constructor(private host: Host, private readonly: boolean, private state: SpineState) {
    let timer = 0;
    this.viewport = new Viewport(this.view, {
      bytes: host.bytes, spine: host.spine, program: host.program,
      spineProblem: message => {
        this.approximate.hidden = message === undefined;
        if (message !== undefined) this.approximate.title = `Spine is drawn without the plugin of the project, so details can differ from the game.\n${message}`;
      },
      moved: () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => host.remember({ view: this.viewport.getView() }), 150);
        if (this.changes) host.post({ type: 'peer', view: this.viewport.getView() });
      },
      time: t => this.showTime(t),
      select() {}, edit() {}, particles: () => Promise.reject(new Error('No particles here')), particleProblem() {},
    });
    this.viewport.readonly = true;
    this.viewport.hold = true;
    this.viewport.trials = state.constants ?? {};
    this.trials = new TrialPanel(this.viewport, this.viewport.trials, constants => host.remember({ constants }));
    if (state.view) this.viewport.setView(state.view);
    const grid = h('button', { title: 'Show grid', 'aria-pressed': 'true', onclick: () => {
      const on = this.viewport.toggleGrid();
      grid.setAttribute('aria-pressed', String(on));
      host.remember({ grid: on });
    } }, 'Grid');
    if (state.grid === false) grid.setAttribute('aria-pressed', String(this.viewport.toggleGrid()));
    this.view.append(h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Preview tools' },
      h('div', { class: 'group' }, h('button', { title: 'Show all (F)', onclick: () => this.viewport.frame() }, 'Frame'), grid, this.withBones, this.solid, this.approximate, this.difference)));
    this.stage = h('div', { class: 'spine-stage' }, this.view, this.timeline);
    this.lists = h('div', { class: 'spine-lists' }, this.problems, this.animations.el, this.skins.el, this.mixed, this.bones.el, this.summary, this.trials.el);
    this.withBones.setAttribute('aria-pressed', String(!!state.bones));
    this.slider.addEventListener('keydown', e => {
      const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (!by) return;
      e.preventDefault();
      this.step(by);
    });
    addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input:not([type="range"]), textarea, select')) return;
      const key = e.key.toLowerCase();
      if (key === 'p' && !this.timeline.hidden) this.toggle();
      else if (key === 'f') this.viewport.frame();
      else if (key === 'b' && !this.withBones.hidden) this.toggleBones();
      else if (key === ',' || key === '.') this.step(key === '.' ? 1 : -1);
      else return;
      e.preventDefault();
    });
  }

  private toggleBones() {
    this.state.bones = !this.state.bones;
    this.withBones.setAttribute('aria-pressed', String(this.state.bones));
    this.host.remember({ bones: this.state.bones });
    this.show(this.animation!, this.worn!, false);
  }
  private listBones() {
    this.bones.el.hidden = !this.state.bones || !this.scene?.tree?.length || !!this.scene.node;
    this.bones.set((this.scene?.tree ?? []).map(b => ({ ...b, note: '' })), ...(this.bone ? [this.bone] : []));
  }
  private async copyLua() {
    const empty = this.scene?.empty;
    const q = JSON.stringify;
    const lines = [
      'local url = "#spinemodel"', ...(empty ? [] : ['-- "empty" has to be a skin without images: add one in Spine']), `local skin = ${q(empty ?? 'empty')}`, 'spine.clear_skin(url, skin)',
      ...this.worn!.map(s => `spine.add_skin(url, skin, ${q(s)})`), 'spine.set_skin(url, skin)',
    ];
    await navigator.clipboard.writeText(lines.join('\n') + '\n');
    const button = this.mixed.querySelector('button')!;
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy as Lua'), 1500);
  }

  private get current(): AnimationInfo | undefined {
    return this.scene?.animations.find(a => a.name === this.animation);
  }

  private turn() {
    const on = this.viewport.toggle3d();
    this.solid.textContent = on ? '3D' : '2D';
    return on;
  }

  update(scene: SpineScene) {
    // A model is looked at from all sides, unless the user chose otherwise.
    if (!this.scene && scene.node && !this.state.flat && !this.state.view) this.turn();
    this.scene = scene;
    this.solid.hidden = !scene.node;
    this.withBones.hidden = !!scene.node;
    if (scene.node) {
      this.animations.empty = 'Pose of the file';
      this.animations.el.hidden = !scene.animations.length;
      void this.trials.show(materialsOf([scene.node]), true);
    }
    // A choice stays as long as the skeleton still has it.
    const animation = this.animation ?? this.state.animation;
    const skins = (this.worn ?? this.state.skins ?? []).filter(s => scene.skins.includes(s));
    const known = animation === '' || scene.animations.some(a => a.name === animation);
    this.problems.replaceChildren(
      ...scene.problems.map(p => h('p', { class: 'problem' }, p)),
      ...(scene.missing.length ? [h('details', { class: 'problem' }, h('summary', {}, `${scene.missing.length} ${scene.missing.length === 1 ? 'image is' : 'images are'} not in the atlas`), h('ul', {}, ...scene.missing.map(m => h('li', {}, m))))] : []));
    this.summary.textContent = scene.node ? (scene.bones ? `${scene.bones} bones` : '') : scene.bones ? `${scene.bones} ${scene.bones === 1 ? 'bone' : 'bones'}, ${scene.slots} ${scene.slots === 1 ? 'slot' : 'slots'}${scene.version ? `, exported from Spine ${scene.version}` : ''}` : '';
    const start = scene.node?.visual?.kind === 'model' ? scene.node.visual.animation : '';
    this.show(known ? animation! : scene.animations.some(a => a.name === start) ? start : (scene.animations.find(a => /^idle/i.test(a.name)) ?? scene.animations[0])?.name ?? '', skins.length ? skins : [scene.skin], false);
  }

  /** `chosen` is false when only the files have changed. */
  private show(animation: string, skins: string[], chosen = true) {
    const { scene } = this;
    if (!scene) return;
    if (animation !== this.animation) this.viewport.rewind();
    this.animation = animation;
    this.worn = skins;
    this.animations.set([{ name: '', note: '' }, ...scene.animations.map(a => ({ name: a.name, note: a.duration ? `${seconds(a.duration)} s` : 'one pose' }))], animation);
    this.skins.set(scene.skins.map(name => ({ name, note: '' })), ...skins);
    this.mixed.hidden = skins.length < 2;
    this.mixed.firstElementChild!.textContent = skins.join(' + ');
    this.listBones();
    this.skins.el.hidden = scene.skins.length < 2;
    const length = this.current?.duration ?? 0;
    this.timeline.hidden = !length;
    if (!length) this.setPlaying(false);
    this.slider.max = String(length);
    this.marks.replaceChildren(...(length ? this.current!.events : []).map(e =>
      h('button', { class: 'mark', title: `${e.name}, ${seconds(e.time)} s`, 'aria-label': `Go to event ${e.name}`, style: `left:${(e.time / length) * 100}%`, onclick: () => this.seek(e.time) })));
    const model = scene.node?.visual;
    if (model?.kind === 'model') this.viewport.poses[model.mesh] = animation;
    this.viewport.setScene(scene.node ? [{ ...scene.node, sig: JSON.stringify([scene.node.sig, animation]) }] : scene.bones ? [{
      key: '/spine', id: 'spine', kind: 'component', type: 'spinemodel', t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, children: [],
      visual: { kind: 'spine', spine: { json: scene.json, frames: scene.frames, animation, skin: mixName(skins) || 'default', ...(this.state.bones && { marks: true }) } },
    }] : []);
    this.showTime(this.viewport.time);
    if (!chosen) return;
    this.host.remember({ animation, skins });
    if (this.changes) this.host.post({ type: 'peer', selection: [animation, ...skins] });
  }

  private setPlaying(on: boolean) {
    if (on !== this.viewport.isPlaying) this.viewport.togglePlay();
    this.play.textContent = on ? 'Pause' : 'Play';
  }
  private toggle() {
    if (!this.current?.duration) return;
    this.setPlaying(!this.viewport.isPlaying);
  }
  private seek(time: number) {
    this.setPlaying(false);
    this.viewport.seek(time);
  }
  private step(by: number) {
    const length = this.current?.duration;
    if (length) this.seek(Math.max(0, Math.min(length, this.viewport.time + by * FRAME)));
  }
  private showTime(t: number) {
    const length = this.current?.duration ?? 0;
    this.slider.value = String(t);
    this.clock.textContent = `${seconds(t)} / ${seconds(length)} s`;
  }

  forget(changed: Changed) {
    this.viewport.forget(changed);
  }
  setChanges(changes: Record<string, Change> | null) {
    const first = !this.changes && changes;
    this.changes = changes;
    this.difference.hidden = !changes;
    this.difference.textContent = `${this.readonly ? 'Older version' : 'This version'}: ${changes && Object.keys(changes).length ? 'the differences are marked in the properties' : 'no differences here'}`;
    if (first && this.readonly && this.viewport.getView()) this.host.post({ type: 'peer', view: this.viewport.getView() });
  }
  follow(m: { view?: View; selection?: string[] }) {
    if (m.view) this.viewport.setView(m.view);
    const [animation, ...skins] = m.selection ?? [];
    if (animation === undefined || !this.scene) return;
    // The other version may lack one of them.
    this.show(animation === '' || this.scene.animations.some(a => a.name === animation) ? animation : this.animation!, skins.length && skins.every(s => this.scene!.skins.includes(s)) ? skins : this.worn!, false);
  }
}
