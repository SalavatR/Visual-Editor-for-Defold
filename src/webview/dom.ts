type Child = Node | string | null | undefined | false;
/** Creates an element. Text always goes in as text nodes, so file contents cannot inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || (v === false && !k.startsWith('aria-'))) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k in el && k !== 'list' && k !== 'role') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true && !k.startsWith('aria-') ? '' : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

export interface MenuItem {
  label: string;
  run?: () => void;
  separator?: boolean;
}
export function showMenu(x: number, y: number, items: MenuItem[]) {
  document.querySelector('.menu')?.remove();
  const close = () => {
    menu.remove();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', close);
  };
  const outside = (e: Event) => !menu.contains(e.target as Node) && close();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const i of items)
    menu.append(i.separator ? h('hr') : h('button', { role: 'menuitem', onclick: () => (close(), i.run?.()) }, i.label));
  menu.addEventListener('keydown', e => {
    const buttons = [...menu.querySelectorAll('button')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') buttons[(at + 1) % buttons.length].focus();
    else if (e.key === 'ArrowUp') buttons[(at - 1 + buttons.length) % buttons.length].focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.body.append(menu);
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
  menu.querySelector('button')?.focus();
  addEventListener('pointerdown', outside, true);
  addEventListener('blur', close);
}
