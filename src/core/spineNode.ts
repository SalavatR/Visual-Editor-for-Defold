// The fields of a Spine node in a GUI. Older versions of the Spine extension keep them in fields of the node,
// newer ones in a list of properties by name. The rest of the editor only knows the fields.
import { applyOp, applyOps, Op, Path, Value } from './edit';
import { all, bool, encodeString, get, Message, parse, str } from './textproto';

const LIST = 'custom_properties';
const KINDS: Record<string, 'string' | 'boolean'> = { spine_scene: 'string', spine_default_animation: 'string', spine_skin: 'string', spine_create_bones: 'boolean' };
export const isSpineField = (name: string) => Object.hasOwn(KINDS, name);

const listed = (m: Message | undefined) => all(m, LIST).map((f, index) => ({ f, index, name: str(f.msg, 'id') })).filter(p => isSpineField(p.name));
/** Which of the fields are in the list of the node. */
export const listedFields = (m: Message | undefined): string[] => listed(m).map(p => p.name);

/** The node with these properties as fields. They win over fields of the same name. */
export function plainNode(m: Message): Message {
  const props = listed(m);
  if (!props.length) return m;
  const names = new Set(props.map(p => p.name));
  const taken = new Set(props.map(p => p.f));
  const kept = m.fields.filter(f => !names.has(f.name) && !taken.has(f)).map(f => m.src.slice(f.start, f.end));
  return parse([...kept, ...props.map(({ f, name }) => `${name}: ${KINDS[name] === 'boolean' ? bool(f.msg, 'boolean') : encodeString(str(f.msg, 'string'))}`)].join('\n'));
}

/** Whether nodes of this file keep the fields in the list. */
export const listsFields = (root: Message): boolean =>
  [root, ...all(root, 'layouts').map(l => l.msg)].some(owner => all(owner, 'nodes').some(n => listed(n.msg).length > 0));

export const property = (name: string, value: Value) =>
  `id: ${encodeString(name)}\ntype: TYPE_${KINDS[name].toUpperCase()}\n${KINDS[name]}: ${KINDS[name] === 'boolean' ? !!value : encodeString(String(value))}\n`;

/** Writes a field of the node at `path` into its list; null takes it out. */
export function setListed(text: string, type: string, path: Path, node: Message, name: string, value: Value | null): string {
  const old = listed(node).filter(p => p.name === name);
  if (value !== null && old.length) return applyOp(text, type, { op: 'set', path: [...path, LIST, old[old.length - 1].index], names: [KINDS[name]], value });
  // Without its field, or the value of that would come back.
  const ops: Op[] = old.reverse().map(p => ({ op: 'remove', path: [...path, LIST, p.index] }));
  all(node, name).forEach((_, i, list) => ops.push({ op: 'remove', path: [...path, name, list.length - 1 - i] }));
  if (value !== null) ops.push({ op: 'add', path, name: LIST, body: property(name, value) });
  return applyOps(text, type, ops);
}
/** Whether a field of this node belongs in the list. */
export const goesToList = (node: Message | undefined, name: string, file: Message) => {
  const own = listed(node);
  return isSpineField(name) && (own.some(p => p.name === name) || (!get(node, name) && (own.length > 0 || listsFields(file))));
};
