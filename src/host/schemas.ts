import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, delimiter, join } from 'node:path';
import { isSchema, Schema } from '../core/schema';
import type { DefoldInstall } from './defold';

/** Raise when `SchemaBridge` prints something else than before. */
const FORMAT = 1;
const running = new Map<string, Promise<Schema | undefined>>();

/**
 * The fields that the installed Defold knows. Asked once for every version and then kept in a file.
 * Without an answer the list that comes with the extension is used.
 */
export function installedSchema(defold: DefoldInstall | undefined, storage: string, classes: string): Promise<Schema | undefined> {
  if (!defold) return Promise.resolve(undefined);
  let found = running.get(defold.jar);
  if (!found) running.set(defold.jar, (found = load(defold, storage, classes).catch(() => undefined)));
  return found;
}

async function load(defold: DefoldInstall, storage: string, classes: string): Promise<Schema | undefined> {
  const file = join(storage, `fields-${FORMAT}-${basename(defold.jar, '.jar')}.json`);
  const read = (text: string): Schema | undefined => {
    try {
      const data: unknown = JSON.parse(text);
      return isSchema(data) ? data : undefined;
    } catch {
      return undefined;
    }
  };
  const kept = read(await readFile(file, 'utf8').catch(() => ''));
  if (kept) return kept;
  const text = await new Promise<string>((done, fail) => {
    const args = ['-Xmx256m', '-XX:+UseSerialGC', '-XX:TieredStopAtLevel=1', '-Djava.awt.headless=true', '-cp', [classes, defold.jar].join(delimiter), 'SchemaBridge'];
    execFile(defold.java, args, { maxBuffer: 1 << 26, timeout: 60000, windowsHide: true }, (e, out) => (e ? fail(e) : done(out)));
  });
  const data = read(text);
  if (!data) return undefined;
  await mkdir(storage, { recursive: true });
  // Another window may ask for the same version at the same time.
  await writeFile(`${file}.${process.pid}`, text).then(() => rename(`${file}.${process.pid}`, file)).catch(() => {});
  return data;
}
