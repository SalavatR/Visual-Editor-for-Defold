// The properties that several selected objects have in common, as one form.
import type { FieldView, Section } from './properties';

type Script = NonNullable<Section['script']>['props'][number];
const same = (list: unknown[]) => list.every(v => JSON.stringify(v) === JSON.stringify(list[0]));

function field(all: FieldView[]): FieldView | undefined {
  const [f] = all;
  if (!all.every(o => o.kind === f.kind && o.color === f.color)) return undefined;
  const flags = { set: all.some(o => o.set), overridden: all.some(o => o.overridden) || undefined, mark: undefined };
  switch (f.kind) {
    case 'number': case 'int': {
      const each = all.map(o => (o as typeof f).value);
      return { ...f, ...flags, each, ...(!same(each) && { mixed: true }) };
    }
    case 'bool': case 'text':
      return { ...f, ...flags, ...(!same(all.map(o => (o as typeof f).value)) && { mixed: true }) } as FieldView;
    case 'string': case 'resource': case 'enum': {
      const mixed = !same(all.map(o => (o as typeof f).value)) && { mixed: true };
      // Only what every one of them accepts can be offered.
      const shared = <T>(lists: (T[] | undefined)[]) => lists[0]?.filter(v => lists.every(l => l?.some(o => JSON.stringify(o) === JSON.stringify(v))));
      if (f.kind === 'enum') return { ...f, ...flags, ...mixed, options: shared(all.map(o => (o as typeof f).options))! };
      if (f.kind === 'resource') return { ...f, ...flags, ...mixed, exts: shared(all.map(o => (o as typeof f).exts))! };
      return { ...f, ...flags, ...mixed, suggestions: shared(all.map(o => (o as typeof f).suggestions)) };
    }
    case 'vector': case 'rotation': {
      const each = all.map(o => (o as typeof f).value);
      return { ...f, ...flags, each, ...(!same(each) && { mixed: f.value.map((_, i) => !same(each.map(v => v[i]))) }) } as FieldView;
    }
    case 'curve': {
      const list = all as (typeof f)[];
      // One curve for all, or one number each. A mixture has nothing that a single field could show.
      if (!same(list.map(o => o.points)) && list.some(o => o.points.length > 1)) return undefined;
      return { ...f, ...flags, each: list.map(({ points, spread }) => ({ points, spread })), ...(!same(list.map(o => o.points)) && { mixed: true }), ...(!same(list.map(o => o.spread)) && { mixedSpread: true }) };
    }
    default:
      return undefined;
  }
}

function property(all: Script[]): Script {
  const each = all.map(p => p.override ?? p.value);
  const { mixed: _, ...p } = all[0];
  return { ...p, override: all.some(o => o.override !== undefined) ? each[0] : undefined, each, ...(!same(each) && { mixed: true }) };
}

/** `lists`: the sections of every object, in the order of the selection. */
export function common(lists: Section[][]): Section[] {
  const [first = [], ...rest] = lists;
  return first.flatMap((s, i): Section[] => {
    // The first is the object itself, the others are told apart by their titles.
    const others = rest.map(l => (i ? l.slice(1).find(o => o.title === s.title && !!o.script === !!s.script) : l[0]));
    if (others.includes(undefined)) return [];
    const all = [s, ...(others as Section[])];
    const also = all.slice(1).map(o => o.path);
    const title = i ? s.title : `${lists.length} objects`;
    if (s.script) {
      const props = s.script.props.flatMap(p => {
        const found = all.map(o => o.script!.props.find(q => q.id === p.id && q.type === p.type));
        return found.includes(undefined) ? [] : [property(found as Script[])];
      });
      return props.length ? [{ ...s, also, script: { ...s.script, props } }] : [];
    }
    // Every object needs an id of its own.
    const fields = s.fields.filter(f => f.name !== 'id').flatMap(f => {
      const found = all.map(o => o.fields.find(q => q.name === f.name));
      return found.includes(undefined) ? [] : field(found as FieldView[]) ?? [];
    });
    return fields.length ? [{ title, path: s.path, also, fields }] : [];
  });
}
