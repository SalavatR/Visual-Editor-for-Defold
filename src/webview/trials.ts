import type { SceneNode } from '../core/scene';
import { h } from './dom';
import type { Use } from './shade';

/** Values to try out, by material and constant. */
export type Trials = Record<string, Record<string, number[]>>;
type Constant = { name: string; value: number[] };
interface Scene {
  constants(material: string, use: Use): Promise<{ list: Constant[]; problem?: string }>;
  tryConstant(material: string, name: string, value: number[] | undefined): void;
}
const AXES = ['x', 'y', 'z', 'w'];
const round = (v: number) => String(Number(v.toFixed(4)));
const hex = (v: number[]) => '#' + v.slice(0, 3).map(c => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');

/** Materials with shaders of their own, in what is selected. */
export function materialsOf(nodes: SceneNode[]): { material: string; use: Use }[] {
  const found = new Map<string, Use>();
  const walk = (n: SceneNode) => {
    const v = n.visual;
    const looks = !v ? [] : v.kind === 'particles' ? v.particles.emitters.map(e => e.look) : v.kind === 'model' ? v.materials.map(m => m.look) : 'look' in v ? [v.look] : [];
    for (const l of looks) if (l && (l.custom || l.waits)) found.set(l.material, v!.kind === 'model' ? 'model' : v!.kind === 'particles' || v!.kind === 'emitter' ? 'particles' : v!.kind === 'spine' || (v!.kind === 'gui' && v!.spine) ? 'spine' : v!.kind === 'sprite' && v!.more ? 'sprite' : 'node');
    n.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...found].map(([material, use]) => ({ material, use }));
}

/** Lets the user play with the constants of materials. The files do not change. */
export class TrialPanel {
  readonly el = h('details', { class: 'trials scene-trials', hidden: true });
  private body = h('div', {});
  private shown = '';
  private last: { material: string; use: Use }[] = [];
  private ticket = 0;
  private unfolded = new Set<string>();

  constructor(private scene: Scene, private trials: Trials, private keep: (t: Trials) => void) {
    this.el.append(h('summary', { title: 'For every object with this material, only in this editor. In the game scripts set these values.' }, 'Try material constants'), this.body);
  }

  /** `again`: the materials themselves may have changed. */
  async show(materials: { material: string; use: Use }[], again = false) {
    const key = materials.map(m => m.material + m.use).join('\n');
    if (key === this.shown && !again) return;
    const ticket = ++this.ticket;
    const lists = await Promise.all(materials.slice(0, 4).map(async m => ({ ...m, ...(await this.scene.constants(m.material, m.use)) })));
    if (ticket !== this.ticket) return;
    // Do not take the field away while someone types.
    if (key === this.shown && this.body.contains(document.activeElement)) return;
    this.shown = key;
    this.last = materials;
    const some = lists.filter(l => l.list.length);
    this.el.hidden = !some.length;
    this.body.replaceChildren(...some.map(l => this.material(l.material, l.list, l.problem)));
  }

  private material(material: string, constants: Constant[], problem?: string) {
    const reset = h('button', { title: 'Back to the values of the material', onclick: () => {
      for (const c of constants) this.set(material, c.name, undefined);
      void this.show(this.last, true);
    } }, 'Reset');
    // The button has the focus now, which must not keep the old fields.
    reset.addEventListener('mousedown', e => e.preventDefault());
    return h('section', {}, h('div', { class: 'trial-head' }, h('strong', { title: material }, material.replace(/^.*\//, '')), reset), problem ? h('p', { class: 'hint' }, `Shown without its shaders. ${problem}.`.replace('..', '.')) : null, ...(problem ? [] : constants).map(c => {
      const value = [...(this.trials[material]?.[c.name] ?? c.value)];
      const count = Math.ceil(value.length / 4);
      const row = (i: number) => {
        const at = i * 4;
        const label = count > 1 ? String(i + 1) : c.name;
        const change = (n: number, v: number) => {
          value[at + n] = v;
          this.set(material, c.name, value);
        };
        const color = h('input', { type: 'color', value: hex(value.slice(at, at + 3)), title: 'x, y and z as a color', 'aria-label': `${c.name} ${label} as a color`, oninput: () => {
          [1, 3, 5].forEach((p, n) => {
            change(n, Number((parseInt(color.value.slice(p, p + 2), 16) / 255).toFixed(4)));
            numbers[n].value = round(value[at + n]);
          });
        } });
        const numbers = AXES.map((axis, n) => {
          const i = h('input', { type: 'number', step: '0.05', value: round(value[at + n] ?? 0), title: axis, 'aria-label': `${c.name} ${count > 1 ? label + ' ' : ''}${axis}`, oninput: () => {
            if (!Number.isFinite(i.valueAsNumber)) return;
            change(n, i.valueAsNumber);
            color.value = hex(value.slice(at, at + 3));
          } });
          return i;
        });
        color.hidden = /size|pos|offset|scale|factor|dir|range|speed/i.test(c.name);
        return h('div', { class: count > 1 ? 'trial' : 'trial named' }, h('span', { title: label }, label), ...(color.hidden ? [h('span', {})] : [color]), ...numbers);
      };
      if (count === 1) return row(0);
      const id = `${material}#${c.name}`;
      const list = h('details', { open: this.unfolded.has(id) }, h('summary', {}, `${c.name} (${count})`), ...Array.from({ length: count }, (_, i) => row(i)));
      list.addEventListener('toggle', () => (list.open ? this.unfolded.add(id) : this.unfolded.delete(id)));
      return list;
    }));
  }

  private set(material: string, name: string, value: number[] | undefined) {
    const own = (this.trials[material] ??= {});
    if (value) own[name] = [...value];
    else delete own[name];
    if (!Object.keys(own).length) delete this.trials[material];
    this.keep(this.trials);
    this.scene.tryConstant(material, name, value && [...value]);
  }
}
