import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { compareVersion, Library, LibraryVersion, parseLibrary } from '../core/libraries';
import { hideSecrets } from './build';

const TIMEOUT = 20000;

/** What an address carries to be let in. It is only ever sent to the host in that address. */
function access(address: string): { token?: string; basic?: string } {
  const url = new URL(address);
  const token = url.searchParams.get('private_token') ?? undefined;
  const [user, password] = [url.username, url.password].map(decodeURIComponent);
  const basic = user || password ? `${user}:${password}` : token && `oauth2:${token}`;
  return { token, basic: basic && Buffer.from(basic).toString('base64') };
}

/** Asks git, which knows the sign-ins of the user. Never prompts. */
function gitTags(library: Library, basic: string | undefined, git: string): Promise<Map<string, string>> {
  // Through the environment, because arguments can be seen by other programs.
  const config: [string, string][] = [['http.followRedirects', basic ? 'false' : 'initial'], ['credential.interactive', 'false']];
  if (basic) config.push([`http.${new URL(library.repository).origin}/.extraHeader`, `Authorization: Basic ${basic}`]);
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: 'https:http', LC_ALL: 'C', GIT_CONFIG_COUNT: String(config.length) };
  config.forEach(([k, v], i) => Object.assign(env, { [`GIT_CONFIG_KEY_${i}`]: k, [`GIT_CONFIG_VALUE_${i}`]: v }));
  return new Promise((done, fail) => execFile(git, ['ls-remote', '--tags', '--', library.repository + '.git'], { env, cwd: tmpdir(), timeout: TIMEOUT, maxBuffer: 1 << 25, windowsHide: true }, (e, out, err) => {
    if (e) return fail(new Error((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'Git is not installed' : e.killed ? 'No answer in time' : reason(err)));
    const tags = new Map<string, string>();
    for (const line of out.split('\n')) {
      // `^{}` is the commit behind a tag that has a text of its own; it comes second.
      const m = /^([0-9a-f]+)\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line);
      if (m) tags.set(m[2], m[1]);
    }
    done(tags);
  }));
}
function reason(err: string): string {
  if (/Authentication failed|could not read (Username|Password)|unable to get password|terminal prompts disabled|\b40[13]\b/i.test(err)) return 'Access denied or no such repository';
  if (/not found|\b404\b/i.test(err)) return 'No such repository';
  if (/Could not resolve|Failed to connect|Couldn't connect|timed out/i.test(err)) return 'The server cannot be reached';
  return hideSecrets(err.trim().split('\n').at(-1) ?? '').replace(/^fatal:\s*/, '').slice(0, 200) || 'Git failed';
}
/** A token that may download an archive may also ask GitLab for tags, but not always use git. */
async function gitlabTags(library: Library, token: string): Promise<Map<string, string>> {
  const url = new URL(library.repository);
  const answer = await fetch(`${url.origin}/api/v4/projects/${encodeURIComponent(decodeURIComponent(url.pathname.slice(1)))}/repository/tags?per_page=100`, { headers: { 'PRIVATE-TOKEN': token }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
  if (!answer.ok) throw new Error(String(answer.status));
  return new Map(((await answer.json()) as { name: string; commit: { id: string } }[]).map(t => [t.name, t.commit.id]));
}

async function check(address: string, git: string): Promise<LibraryVersion> {
  // Defold fills in __NAME__ from the environment.
  const full = address.replace(/__(\w+?)__/g, (all, name: string) => process.env[name] ?? all);
  const library = parseLibrary(full);
  if (!library) return { error: 'This address does not tell which version it is' };
  const { token, basic } = access(full);
  try {
    const own = token && full.includes('/-/archive/') ? await gitlabTags(library, token).catch(() => undefined) : undefined;
    const found = compareVersion(library, own ?? (await gitTags(library, basic, git)));
    // The new address keeps the names, not what they stand for.
    return found.next ? { ...found, next: parseLibrary(address)?.withTag?.(found.latest!) } : found;
  } catch (e) {
    return { page: library.page, error: (e as Error).message };
  }
}

/** Looks for newer versions of libraries, a few at a time. */
export async function checkLibraries(addresses: string[], git = 'git'): Promise<Record<string, LibraryVersion>> {
  const out: Record<string, LibraryVersion> = {};
  const next = [...new Set(addresses)].values();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (const address of next) out[address] = await check(address, git);
  }));
  return out;
}
