// The form for .appmanifest files, from what the Defold editor says about them.
import type { FieldView, Section } from './properties';

export interface ManifestForm {
  fields: { id: string; label: string; help: string; kind: 'bool' | 'choice'; value: string; options: [string, string][] }[];
  /** The file, changed if a setting was. */
  text: string;
}

const PARTLY = '';
export function manifestSections(form: ManifestForm): Section[] {
  const view = (f: ManifestForm['fields'][number]): FieldView => {
    const base = { name: f.id, label: f.label.replace(/^Graphics \((.*)\)$/, '$1'), set: false, ...(f.help && { help: f.help.replace(/\*\*|`/g, '') }) };
    if (f.kind === 'bool' && f.value !== PARTLY) return { ...base, kind: 'bool', value: f.value === 'true', def: false };
    // Set for some platforms only, or in another way than the form would do it.
    const mixed: [string, string][] = f.value === PARTLY ? [[PARTLY, 'Different between platforms']] : [];
    return { ...base, kind: 'enum', value: f.value, def: f.value, options: [...mixed, ...(f.kind === 'bool' ? ([['true', 'Yes'], ['false', 'No']] as [string, string][]) : f.options)] };
  };
  const graphics = (f: { id: string }) => f.id.startsWith('graphics');
  const section = (title: string, list: ManifestForm['fields']): Section => ({ title, path: [], fields: list.map(view) });
  return [section('Parts of the engine', form.fields.filter(f => !graphics(f))), section('Graphics', form.fields.filter(graphics))].filter(s => s.fields.length);
}

/** Changing a setting writes the whole file anew, as the Defold editor does. */
export const hasComments = (text: string) => /^\s*#/m.test(text) || /\s#[^\n]*$/m.test(text);
