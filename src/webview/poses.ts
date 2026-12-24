import type { SceneNode } from '../core/scene';
import { h } from './dom';

/** The animation chosen for a model, by its mesh. An empty name is the pose of the file. */
export type Poses = Record<string, string>;

/** Lets the user choose what models play. The files do not change. */
export class PosePanel {
  readonly el = h('div', { class: 'poses', hidden: true });
  private shown = '';

  constructor(private poses: Poses, private choose: (mesh: string, name: string) => void) {}

  show(nodes: SceneNode[]) {
    const found = new Map<string, Extract<SceneNode['visual'], { kind: 'model' }>>();
    const walk = (n: SceneNode) => {
      if (n.visual?.kind === 'model' && n.visual.clips?.length) found.set(n.visual.mesh, n.visual);
      n.children.forEach(walk);
    };
    nodes.forEach(walk);
    const models = [...found].slice(0, 6);
    const key = JSON.stringify(models.map(([mesh, v]) => [mesh, v!.animation, v!.clips]));
    if (key === this.shown) return;
    this.shown = key;
    this.el.hidden = !models.length;
    this.el.replaceChildren(...models.map(([mesh, v]) => {
      const now = this.poses[mesh] ?? v!.animation;
      const file = mesh.replace(/^.*\//, '');
      const select = h('select', { 'aria-label': `Animation of ${file}`, onchange: () => this.choose(mesh, select.value) },
        h('option', { value: '', selected: !now }, 'Pose of the file'),
        ...v!.clips!.map(c => h('option', { value: c.name, selected: c.name === now }, `${c.name} (${c.duration.toFixed(2)} s)`)));
      return h('label', { title: `For every object with ${mesh}, only in this editor. In the game scripts start animations.` }, h('span', {}, models.length > 1 ? file : 'Try animation'), select);
    }));
  }
}
