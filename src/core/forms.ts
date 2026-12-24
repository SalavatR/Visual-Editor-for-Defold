// Names the fields of a form in a way that holds between two versions of a file, for comparing them.
import type { FieldView, Section } from './properties';
import type { SceneNode } from './scene';

/** Goes through a form. Items of a list are known by their name, not by their place, which moves when others come or go. */
export function markForm(sections: Section[]): SceneNode[] {
  const out: SceneNode[] = [];
  const node = (key: string, id: string, value: unknown) =>
    out.push({ key, id, kind: 'component', type: 'field', t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, sig: JSON.stringify(value) ?? '', children: [] });
  const text = (f: FieldView) => (f.kind === 'string' || f.kind === 'text' || f.kind === 'resource' || f.kind === 'enum' ? String(f.value) : '');
  const section = (s: Section, key: string) => {
    s.mark = key;
    const names = new Map<string, number>();
    for (const f of s.fields) {
      const at = `${key}/${f.name}`;
      f.mark = at;
      if (f.kind === 'message') section(f.section, at);
      else if (f.kind === 'messages') {
        for (const item of f.items) {
          const name = ['id', 'name', 'sampler', 'image', 'input', 'key'].flatMap(k => item.fields.filter(i => i.name === k).map(text)).find(Boolean) ?? '';
          const nth = names.get(`${f.name} ${name}`) ?? 0;
          names.set(`${f.name} ${name}`, nth + 1);
          const own = `${at}/${JSON.stringify(name)}${nth ? `#${nth}` : ''}`;
          node(own, item.title, item.rest ?? '');
          section(item, own);
        }
      } else node(at, f.label, f.kind === 'list' ? f.items : f.kind === 'curve' ? [f.points, f.spread] : f.value);
    }
    for (const p of s.script?.props ?? []) node(`${key}/~${p.id}`, p.id, p.override ?? p.value);
  };
  sections.forEach((s, i) => section(s, i ? s.title : ''));
  return out;
}

/** The changes at a place of the form, or below it. */
export const changesUnder = <T>(changes: Record<string, T> | null, mark: string | undefined): boolean => !!changes && mark !== undefined && Object.keys(changes).some(k => k === mark || k.startsWith(mark + '/'));
