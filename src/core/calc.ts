// What can be typed into a number field: a number, a calculation, or a change such as `+=10`.

/** The new value for one that is there now; undefined when the text cannot be read. */
export interface Calculation {
  /** Starts from the present value. */
  relative: boolean;
  of(now: number): number;
}

export function calculation(text: string): Calculation | undefined {
  const m = /^\s*([-+*/])=(.*)$/s.exec(text);
  const value = evaluate(m ? m[2] : text);
  if (value === undefined || (m?.[1] === '/' && value === 0)) return undefined;
  // Without the last digits, so that 0.1 + 0.2 is 0.3.
  const tidy = (n: number) => Number(n.toPrecision(12)) + 0;
  if (!m) return { relative: false, of: () => tidy(value) };
  const change = { '+': (n: number) => n + value, '-': (n: number) => n - value, '*': (n: number) => n * value, '/': (n: number) => n / value }[m[1] as '+' | '-' | '*' | '/'];
  return { relative: true, of: now => tidy(change(now)) };
}

function evaluate(text: string): number | undefined {
  const parts = text.replace(/,/g, '.').match(/(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|[-+*/()]|\S/gi) ?? [];
  let at = 0;
  // Each gives NaN for what it cannot read, and that stays so to the end.
  const sum = (): number => {
    let v = product();
    while (parts[at] === '+' || parts[at] === '-') v = parts[at++] === '+' ? v + product() : v - product();
    return v;
  };
  const product = (): number => {
    let v = factor();
    while (parts[at] === '*' || parts[at] === '/') v = parts[at++] === '*' ? v * factor() : v / factor();
    return v;
  };
  const factor = (): number => {
    const part = parts[at++];
    if (part === '-') return -factor();
    if (part === '+') return factor();
    if (part === '(') {
      const v = sum();
      return parts[at++] === ')' ? v : NaN;
    }
    return part && /^[\d.]/.test(part) ? Number(part) : NaN;
  };
  const v = sum();
  return at === parts.length && Number.isFinite(v) ? v : undefined;
}
