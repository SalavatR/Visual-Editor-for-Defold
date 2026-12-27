import { applyOps, Path } from '../core/edit';
import { common } from '../core/common';
import { componentTarget, describe, describeInside } from '../core/properties';
import * as atlas from '../core/atlas';
import * as tp from '../core/tpatlas';
import { buildTpAtlas } from '../core/tpatlas';
import { addTileAnimation, buildTileMap, buildTileSource, HullJob, hullJob, paint, readHulls, setGroup, showLayer } from '../core/tiles';
import { flipbooksOf } from '../core/flipbook';
import { buildGui, describeGuiNode, flatten } from '../core/gui';
import * as gui from '../core/guiOps';
import { buildMaterial, MaterialPreview, FontJob, fontJob, richText, SceneText, ShaderJob, textJob, TextJob } from '../core/material';
import type { Snapping, SpineRequest, ToHost, ToWebview } from '../core/protocol';
import { PackJob, readPacked } from '../core/packed';
import { CompressJob, listProfiles } from '../core/textures';
import * as fx from '../core/particles';
import { pagePath, Resources } from '../core/resources';
import { buildScene, SceneNode, Inside, componentNode } from '../core/scene';
import { buildModel } from '../core/models';
import { buildSpineScene } from '../core/spineScene';
import type { LibraryVersion } from '../core/libraries';
import { markForm } from '../core/forms';
import { hasComments, ManifestForm, manifestSections } from '../core/appManifest';
import { SettingsForm, describeSettings, setSetting, settingNodes } from '../core/settings';
import * as ops from '../core/sceneOps';
import { COMPONENT_EXTS, EMBEDDABLE, extsFor, ROOT_TYPES } from '../core/schema';
import { all, Message, parse, str } from '../core/textproto';

export interface SessionHost {
  getText(): string;
  /** Must resolve after the document holds the new text. */
  setText(text: string): Promise<void>;
  post(message: ToWebview): void;
  pickResource(exts: string[]): Promise<string | undefined>;
  /** Several files at once, without those in `except`. */
  pickResources(exts: string[], except: string[]): Promise<string[]>;
  openResource(path: string): void;
  /** URI the webview can load a project file from, if it exists on disk. */
  resourceUri(path: string): string | undefined;
  /** For game.project. */
  settings?: { meta(): Promise<string[]>; fetched(urls: string[]): Promise<Record<string, boolean>>; fetch(): Promise<void>; versions(urls: string[]): Promise<Record<string, LibraryVersion>>; openPage(url: string): void };
  spine?(request: SpineRequest): Promise<Uint8Array>;
  /** Defold's own tools for previews of materials and fonts. */
  preview?: { shader(job: ShaderJob): Promise<string>; text(job: TextJob): Promise<Uint8Array>; texts(job: FontJob, items: SceneText[]): Promise<Uint8Array>; hulls(job: HullJob): Promise<Uint8Array> };
  /** Packs an atlas like a build does. */
  pack?(job: PackJob): Promise<Uint8Array>;
  /** Shows what a texture profile does to the pages of an atlas. */
  compress?(job: CompressJob): Promise<Uint8Array>;
  /** The app manifest form of the Defold editor, after a change if one is given. */
  manifest?(text: string, change?: { id: string; value: string }): Promise<ManifestForm>;
  particles?(run: fx.ParticleRun): Promise<Uint8Array>;
  /** Remembered for the project, not in its files. */
  snapping?: { get(): Snapping | undefined; set(s: Snapping): void };
}

let clipboard: ops.Clip = [];
let guiClipboard: gui.GuiClip = [];
let fxClipboard: fx.ParticleClip = [];
let sessions = 0;

/** One open visual editor. Knows nothing about VS Code, so it also runs in tests. */
export class EditorSession {
  private rootType: string;
  private root: Message = parse('');
  selection: Path[] = [];
  private inside?: Inside;
  private queue: Promise<unknown> = Promise.resolve();
  private refreshing = 0;
  private broken = false;
  private layout = '';
  private hidden = false;
  private number = ++sessions;
  /** The last scene sent to the view. */
  nodes: SceneNode[] = [];
  onScene?: () => void;

  constructor(private host: SessionHost, private res: Resources, private resource: string, private ext: string, private readonly: boolean | 'archive' = false) {
    this.rootType = ROOT_TYPES[ext];
  }

  private get isScene() {
    return this.ext === 'collection' || this.ext === 'go' || this.isGui || this.isParticles;
  }
  private get isGui() {
    return this.ext === 'gui';
  }

  private get isParticles() {
    return this.ext === 'particlefx';
  }
  private get isAtlas() {
    return this.ext === 'atlas' || this.isPacker;
  }
  /** Packed by TexturePacker. */
  private get isPacker() {
    return this.ext === 'tpatlas';
  }
  private get isTileMap() {
    return this.ext === 'tilemap' || this.ext === 'tilegrid';
  }
  private get isTiles() {
    return this.isTileMap || this.ext === 'tilesource';
  }
  private get isSettings() {
    return this.ext === 'project';
  }
  private get isManifest() {
    return this.ext === 'appmanifest';
  }
  private get isSpine() {
    return this.ext === 'spinescene';
  }
  private get isModel() {
    return this.ext === 'model';
  }

  /** A hidden view is unloaded: it asks for everything again when it comes back. */
  setVisible(visible: boolean) {
    this.hidden = !visible;
  }
  post(message: ToWebview) {
    this.host.post(message);
  }

  handle(message: ToHost): Promise<void> {
    // Large images must not hold up editing.
    if (message.type === 'bytes') return this.sendBytes(message.path);
    if (message.type === 'spine') return this.answer('spine', message.id, async () => this.host.spine?.(message.request));
    if (message.type === 'text') return this.answer('text', message.id, async () => this.host.preview?.text(await textJob(this.res, this.root, message.request)));
    if (message.type === 'texts') return this.answer('texts', message.id, async () => this.host.preview?.texts(await fontJob(this.res, await this.res.message(message.font)), message.items));
    if (message.type === 'program') return this.answer('program', message.id, async () => {
      const { preview } = this.host;
      if (!preview) return;
      const material = await buildMaterial(this.res, await this.res.message(message.material), j => preview.shader(j));
      const error = material.vertex.error ?? material.fragment.error;
      if (error) throw new Error(error);
      return new TextEncoder().encode(JSON.stringify(material));
    });
    if (message.type === 'pack') return this.answer('pack', message.id, async () => this.host.pack?.(atlas.packJob(this.root)));
    if (message.type === 'profiles') return this.answer('profiles', message.id, async () => new TextEncoder().encode(JSON.stringify(await listProfiles(this.res, this.resource))));
    if (message.type === 'compress') return this.answer('compress', message.id, async () => {
      const { file, ...choice } = message.choice;
      const text = await this.res.source.readText(file);
      if (text === undefined) throw new Error(`File not found: ${file}`);
      return this.host.compress?.({ ...choice, text, pages: await this.pages() });
    });
    if (message.type === 'particles') return this.answer('particles', message.id, () => this.simulate(message));
    // One at a time: paths in a message refer to the text its predecessor left behind.
    const run = this.queue.then(() => this.process(message)).catch(e => this.host.post({ type: 'error', message: e instanceof Error ? e.message : String(e) }));
    this.queue = run;
    return run;
  }

  /** The page has to get its content again, even if that is the same. `paths`: the files that changed, if it is known. */
  forget(paths?: string[]) {
    this.owed = true;
    this.host.post({ type: 'forget', ...(paths && { paths }) });
  }
  /** What the page shows, unless something newer is owed to it. */
  private sent?: object;
  private owed = true;
  /** For the page, drawing a large scene again is much more work than finding out that it is the same. */
  private shows(built: object): boolean {
    if (!this.owed && this.sent && JSON.stringify(this.sent) === JSON.stringify(built)) return true;
    this.sent = built;
    this.owed = false;
    return false;
  }

  /** Call after the document or anything it references has changed. `quiet`: only another file did, so there may be nothing new. */
  async refresh(quiet = false): Promise<void> {
    if (this.hidden) return;
    if (!quiet) this.owed = true;
    const ticket = ++this.refreshing;
    if (this.isSettings) return this.refreshSettings(ticket);
    if (this.isManifest) return this.refreshManifest(ticket);
    try {
      this.root = parse(this.host.getText().replace(/\r\n/g, '\n'));
      if (this.broken) this.host.post({ type: 'broken', message: null });
      this.broken = false;
    } catch (e) {
      this.broken = true;
      this.host.post({ type: 'broken', message: (e as Error).message, ...(/^<{7} /m.test(this.host.getText()) && { conflict: true }) });
      return;
    }
    if (this.isScene) {
      if (this.layout && !all(this.root, 'layouts').some(l => str(l.msg, 'name') === this.layout)) this.layout = '';
      const scene = this.isGui ? await buildGui(this.res, this.root, this.resource, this.layout) : this.isParticles ? await fx.buildParticles(this.res, this.root, this.resource) : { nodes: await buildScene(this.res, this.root, this.ext, this.resource) };
      const flipbooks = await flipbooksOf(this.res, scene.nodes);
      const built = { ...scene, ...(flipbooks && { flipbooks }) };
      if (ticket !== this.refreshing) return;
      if (this.shows(built)) return void (await this.sendProperties());
      this.nodes = built.nodes;
      this.host.post({ type: 'scene', ...built });
      this.onScene?.();
    } else if (this.isAtlas) {
      const built = await (this.isPacker ? buildTpAtlas : atlas.buildAtlas)(this.res, this.root, p => this.host.resourceUri(p));
      if (ticket !== this.refreshing) return;
      if (this.shows(built.atlas)) return void (await this.sendProperties());
      this.sprites = built.atlas.images;
      this.nodes = built.nodes;
      this.host.post({ type: 'atlas', atlas: built.atlas });
      this.onScene?.();
    } else if (this.isSpine || this.isModel) {
      const build = async () => {
        if (this.isSpine) return buildSpineScene(this.res, this.root);
        const nodes = [await componentNode(this.res, 'model', this.root)];
        return { nodes, scene: await buildModel(this.res, this.root, nodes) };
      };
      const built = await build();
      if (ticket !== this.refreshing) return;
      this.nodes = built.nodes;
      this.host.post({ type: 'spineScene', scene: built.scene });
      this.nodes = [...built.nodes, ...(await this.sendProperties())];
      this.onScene?.();
    } else if (this.isTiles) {
      const { painted } = this;
      const built = await (this.isTileMap ? buildTileMap : buildTileSource)(this.res, this.root);
      if (ticket !== this.refreshing) return;
      this.host.post({ type: 'tiles', tiles: { ...built.tiles, painted } });
      this.nodes = [...(await this.sendProperties()), ...built.nodes];
      this.onScene?.();
      if (!this.isTileMap) await this.sendHulls(ticket);
    } else {
      const marks = await this.sendProperties();
      if (ticket !== this.refreshing) return;
      this.nodes = marks;
      this.onScene?.();
      if (this.ext === 'material' || this.ext === 'font') await this.sendMaterial(ticket);
    }
  }

  private async sendHulls(ticket: number) {
    let hulls: number[][] = [];
    let problem: string | undefined;
    try {
      const job = await hullJob(this.res, this.root);
      if (job && this.host.preview) hulls = readHulls(await this.host.preview.hulls(job));
    } catch (e) {
      problem = `No collision outlines: ${(e as Error).message}`;
    }
    if (ticket === this.refreshing) this.host.post({ type: 'hulls', hulls, ...(problem && { problem }) });
  }
  /** What a preview needs: the shaders, compiled for the webview. */
  private async sendMaterial(ticket: number) {
    const { preview } = this.host;
    if (!preview) return;
    const font = this.ext === 'font';
    const path = font ? str(this.root, 'material') : '';
    const failed = (e: unknown): MaterialPreview => ({ vertex: { path, error: (e as Error).message }, fragment: { path }, constants: [], samplers: [], attributes: [], pages: 0, world: true });
    const material = await (async () => buildMaterial(this.res, font ? await this.res.message(path) : this.root, j => preview.shader(j)))().catch(failed);
    const rich = font && (await richText(this.res));
    if (ticket === this.refreshing) this.host.post({ type: 'material', material, ...(font && { characters: str(this.root, 'characters'), richText: rich }) });
  }

  private versions: Record<string, LibraryVersion> = {};
  private checking = false;
  private async checkVersions() {
    if (this.checking || !this.host.settings) return;
    this.checking = true;
    void this.refresh();
    try {
      const found = await this.host.settings.versions(dependencies(describeSettings(this.host.getText(), [])));
      this.versions = found;
      // Once updated, the new address is known to be the latest.
      for (const v of Object.values(found)) if (v.next) this.versions[v.next] ??= { current: v.latest, latest: v.latest, page: v.page };
    } finally {
      this.checking = false;
    }
    return this.refresh();
  }

  private async refreshSettings(ticket: number) {
    const metas = (await this.host.settings?.meta()) ?? [];
    const text = this.host.getText();
    const form = describeSettings(text, metas);
    const settings = form.groups.flatMap(g => g.categories).flatMap(c => c.settings);
    if (!metas.length) form.problems.push('Defold was not found, so the settings are shown without descriptions and defaults.');
    form.fetched = (await this.host.settings?.fetched(dependencies(form))) ?? {};
    form.versions = this.versions;
    form.checking = this.checking;
    await Promise.all(settings.map(async s => {
      if (s.type !== 'resource' || !s.value || s.problem) return;
      const { source } = this.res;
      if ((await (source.readHead ? source.readHead(s.value as string, 1) : source.readBytes(s.value as string))) === undefined) s.problem = 'This file does not exist.';
    }));
    if (ticket !== this.refreshing) return;
    this.nodes = settingNodes(form);
    const conflict = /^<{7} /m.test(text);
    if (conflict) form.problems = [];
    if (conflict) this.host.post({ type: 'broken', message: 'Both versions are in the file.', conflict });
    else if (this.broken) this.host.post({ type: 'broken', message: null });
    this.broken = conflict;
    this.host.post({ type: 'settings', form });
    this.onScene?.();
  }

  private manifestForm?: { of: string; form: ManifestForm };
  private async refreshManifest(ticket: number) {
    const text = this.host.getText();
    const send = (message: string | null) => {
      this.broken = message !== null;
      this.host.post({ type: 'broken', message, title: 'Defold cannot show this app manifest.' });
    };
    try {
      if (this.manifestForm?.of !== text) {
        if (!this.host.manifest) throw new Error('Defold was not found');
        this.host.post({ type: 'busy', text: this.manifestForm ? '' : 'Asking Defold what this app manifest sets…' });
        const form = await this.host.manifest(text);
        if (ticket !== this.refreshing) return;
        this.manifestForm = { of: text, form };
      }
      const sections = manifestSections(this.manifestForm.form);
      send(null);
      this.nodes = markForm(sections);
      this.host.post({ type: 'properties', sections });
      this.host.post({ type: 'busy', text: hasComments(text) ? 'Defold writes this file anew when a setting is changed. Its comments get lost then.' : '' });
      this.onScene?.();
    } catch (e) {
      if (ticket !== this.refreshing) return;
      this.host.post({ type: 'busy', text: '' });
      send((e as Error).message);
    }
  }
  private async editManifest(text: string, id: string, value: string): Promise<void> {
    const form = await this.host.manifest!(text, { id, value });
    // Defold takes a while. What was typed in the text meanwhile must not get lost.
    const now = this.host.getText();
    if (now !== text) return this.editManifest(now, id, value);
    // Lines end as they did.
    const next = text.includes('\r\n') ? form.text.replace(/\r?\n/g, '\r\n') : form.text;
    this.manifestForm = { of: next, form };
    return this.change(next);
  }

  /** For a form, also returns its fields as something to compare. */
  private async sendProperties(): Promise<SceneNode[]> {
    if (this.isAtlas) {
      const [path = []] = this.selection;
      const same = this.selection.every(p => p.length === path.length && p[p.length - 2] === path[path.length - 2]);
      // Images and frames of TexturePacker are only names: nothing can be set for them here.
      const sections = same && !(this.isPacker && (path[0] === 'sprites' || path.length === 4)) ? await describe(this.res, this.root, this.rootType, path) : [];
      if (this.isPacker) for (const s of sections) s.fields = s.fields.filter(f => f.name !== 'images' && f.name !== 'animations');
      const n = this.selection.length;
      if (n > 1 && sections[0]) {
        // What is set here goes to all of them, so leave out what has to differ.
        sections[0].title = `${n} ${path[path.length - 2]}`;
        sections[0].fields = sections[0].fields.filter(f => f.name !== 'image' && f.name !== 'id');
      }
      this.host.post({ type: 'properties', sections });
      return [];
    }
    if (this.isGui && this.selection.length) {
      const flat = new Map((await this.flat(this.root)).map(n => [n.id, n]));
      const nodes = this.selection.flatMap(p => flat.get(String(p[1])) ?? []);
      const each = await Promise.all(nodes.map(async n => [await describeGuiNode(this.res, this.root, n, this.layout)]));
      this.host.post({ type: 'properties', sections: each.length > 1 ? common(each) : each[0] ?? [] });
      return [];
    }
    const path = this.isScene && !this.isGui ? this.selection : [[]];
    const sections = this.inside ? await describeInside(this.res, this.root, this.rootType, this.inside) : path.length === 1 ? await describe(this.res, this.root, this.rootType, path[0]) : common(await Promise.all(path.map(p => describe(this.res, this.root, this.rootType, p))));
    // Hundreds of entries that belong to tiles are shown on the tiles.
    if (this.isTiles) for (const s of sections) s.fields = s.fields.filter(f => !f.name.startsWith('convex_hull'));
    const marks = this.isScene ? [] : markForm(sections);
    this.host.post({ type: 'properties', sections });
    return marks;
  }

  private flat(root: Message) {
    return flatten(this.res, root, this.layout, this.resource);
  }

  private async change(text: string) {
    if (text !== this.host.getText()) await this.host.setText(text);
  }

  private async process(m: ToHost): Promise<void> {
    const text = this.host.getText();
    const type = this.rootType;
    const looks = ['ready', 'select', 'open', 'copy', 'snapping'].includes(m.type) || (m.type === 'layout' && m.action === 'show');
    if (this.readonly && !looks) throw new Error(this.readonly === 'archive' ? 'This file belongs to a library or to Defold and cannot be changed' : 'This is an older version of the file and cannot be changed');
    if (this.broken && !looks) throw new Error('Fix the syntax error in the file first');
    if (this.isGui && (await this.processGui(m, text))) return;
    if (this.isAtlas && (await this.processAtlas(m, text))) return;
    if (this.isParticles && (await this.processParticles(m, text))) return;
    switch (m.type) {
      case 'ready':
        this.host.post({ type: 'init', mode: this.isScene ? 'scene' : this.isAtlas ? 'atlas' : this.isSpine || this.isModel ? 'spine' : this.isTiles ? 'tiles' : this.isSettings ? 'settings' : 'form', ext: this.ext, embeddable: Object.keys(EMBEDDABLE), snapping: this.host.snapping?.get(), ...(this.readonly === 'archive' && { archive: true }), ...(this.readonly && { readonly: true }) });
        return this.refresh();
      case 'snapping':
        return this.host.snapping?.set(m.snapping);
      case 'select':
        this.selection = m.paths;
        this.inside = m.inside;
        return void (await this.sendProperties());
      case 'edit':
        if (this.isManifest) {
          for (const op of m.ops) if (op.op === 'set') await this.editManifest(this.host.getText(), op.names[0], String(op.value));
          return;
        }
        return this.change(applyOps(text, type, m.ops));
      case 'rename': {
        const next = ops.rename(text, type, m.path, m.id);
        this.host.post({ type: 'reveal', ids: [m.id], under: m.path.slice(0, -2) });
        return this.change(next);
      }
      case 'remove':
        return this.change(ops.remove(text, type, m.paths));
      case 'reparent':
        return this.change(ops.reparent(text, type, m.path, m.parent));
      case 'copy':
        clipboard = ops.copy(text, type, m.paths);
        return;
      case 'duplicate': {
        // Copies stay next to the originals: same component list, or top level for objects.
        const clip = ops.copy(text, type, m.paths);
        const at = m.paths[0]?.indexOf('@') ?? -1;
        return this.insert(ops.paste(text, type, at < 0 ? null : m.paths[0].slice(0, at + 1), clip), at < 0 ? [] : m.paths[0].slice(0, at + 1));
      }
      case 'paste': {
        const components = /components$/.test(clipboard[0]?.field ?? '');
        const target = components ? componentTarget(this.root, type, m.path) : null;
        if (clipboard.length && components && !target) throw new Error('Select an embedded game object to paste components into');
        return this.insert(ops.paste(text, type, target ?? null, clipboard), target ?? []);
      }
      case 'add': {
        const isComponent = m.node === 'component' || m.node === 'componentFile';
        const target = isComponent ? componentTarget(this.root, type, m.path) : m.path && /^(embedded_)?instances$/.test(String(m.path[0])) ? m.path.slice(0, 2) : null;
        if (isComponent && !target) throw new Error('Select an embedded game object first. Components of a referenced .go are edited in that file');
        let node: ops.NewNode;
        if (m.node === 'go') node = { what: 'go' };
        else if (m.node === 'component') node = { what: 'component', type: m.component ?? '' };
        else {
          const exts = m.node === 'goFile' ? ['go'] : m.node === 'collectionFile' ? ['collection'] : COMPONENT_EXTS;
          const resource = await this.host.pickResource(exts);
          if (!resource) return;
          node = { what: m.node, resource };
        }
        const added = ops.add(this.host.getText(), type, target ?? null, node, target && !isComponent ? undefined : m.at);
        return this.insert({ text: added.text, ids: [added.id] }, isComponent ? target ?? [] : []);
      }
      case 'paint':
        this.painted = m.id;
        return this.change(paint(text, m.layer, m.cells));
      case 'showLayer':
        return this.change(showLayer(text, m.layer, m.visible));
      case 'tileGroup':
        return this.change(setGroup(text, m.tiles, m.group));
      case 'tileAnimation':
        return this.change(addTileAnimation(text, m.from, m.to));
      case 'scriptProperty':
        return this.change([m, ...(m.also ?? [])].reduce((t, o) => ops.setScriptProperty(t, type, o.path, m.componentId, m.prop, o.value, m.instance), text));
      case 'addShape':
        return this.change(ops.addShape(text, type, m.path, m.shape));
      case 'setting': {
        const meta = await this.host.settings?.meta();
        return this.change(setSetting(this.host.getText(), m.category, m.key, m.value, meta));
      }
      case 'fetchLibraries':
        await this.host.settings?.fetch();
        return this.refresh();
      case 'checkLibraries':
        return this.checkVersions();
      case 'libraryPage': {
        const page = this.versions[m.url]?.page;
        return page ? this.host.settings?.openPage(page) : undefined;
      }
      case 'pick':
        this.host.post({ type: 'picked', id: m.id, value: (await this.host.pickResource(m.exts)) ?? null });
        return;
      case 'open':
        return this.host.openResource(m.resource);
    }
  }

  /** Returns false for messages that mean the same in every editor. */
  private async processGui(m: ToHost, text: string): Promise<boolean> {
    const target = (path?: Path) => (path?.[0] === 'node' ? String(path[1]) : null);
    switch (m.type) {
      case 'edit': {
        const nodes = await this.flat(parse(text.replace(/\r\n/g, '\n')));
        await this.change(gui.edit(this.host.getText(), this.layout, nodes, m.ops));
        return true;
      }
      case 'rename':
        await this.insert({ text: gui.rename(text, String(m.path[1]), m.id), ids: [m.id] }, []);
        return true;
      case 'remove':
        await this.change(gui.remove(text, m.paths));
        return true;
      case 'reparent':
        await this.change(gui.reparent(text, String(m.path[1]), target(m.parent ?? undefined)));
        return true;
      case 'move':
        await this.change(gui.moveBy(text, String(m.path[1]), m.by));
        return true;
      case 'copy':
        guiClipboard = gui.copy(text, m.paths);
        return true;
      case 'duplicate':
        await this.insert(gui.paste(text, gui.copy(text, m.paths)), []);
        return true;
      case 'paste':
        await this.insert(gui.paste(text, guiClipboard, target(m.path)), []);
        return true;
      case 'addNode': {
        const exts = { template: ['gui'], particlefx: ['particlefx'], spine: ['spinescene'] }[m.kind as string];
        const resource = exts && (await this.host.pickResource(exts));
        if (exts && !resource) return true;
        const added = gui.add(this.host.getText(), m.kind, resource, target(m.path), m.at);
        await this.insert({ text: added.text, ids: [added.id] }, []);
        return true;
      }
      case 'addResource': {
        if (m.list === 'layers') {
          await this.change(gui.addLayer(text));
          return true;
        }
        const list = m.list;
        const field = { textures: 'texture', fonts: 'font', materials: 'material', particlefxs: 'particlefx', resources: 'spine_scene' }[list];
        const resource = await this.host.pickResource(extsFor('', field));
        if (resource) await this.change(gui.addResource(this.host.getText(), list, resource).text);
        return true;
      }
      case 'layout':
        this.layout = m.action === 'remove' ? '' : m.name;
        if (m.action === 'add') await this.change(gui.addLayout(text, m.name));
        else if (m.action === 'remove') await this.change(gui.removeLayout(text, m.name));
        await this.refresh();
        return true;
      default:
        return false;
    }
  }

  private async processParticles(m: ToHost, text: string): Promise<boolean> {
    const insert = async (r: fx.Added) => {
      this.host.post({ type: 'reveal', ids: [], paths: r.paths });
      await this.change(r.text);
      return true;
    };
    switch (m.type) {
      case 'addEmitter':
        return insert(fx.addEmitter(text, m.shape, m.at));
      case 'addModifier':
        return insert(fx.addModifier(text, fx.modifierOwner(m.path), m.modifier));
      case 'resizeEmitter':
        await this.change(fx.resizeEmitter(text, m.path, m.size));
        return true;
      case 'curve':
        await this.change([m, ...(m.also ?? [])].reduce((t, o) => fx.setCurve(t, o.path, m.list, m.key, o.points, o.spread), text));
        return true;
      case 'rename':
        return insert({ text: fx.renameEmitter(text, m.path, m.id), paths: [m.path] });
      case 'remove':
        await this.change(fx.removeItems(text, m.paths));
        return true;
      case 'copy':
        fxClipboard = fx.copyItems(text, m.paths);
        return true;
      case 'duplicate':
        return insert(fx.pasteItems(text, fx.copyItems(text, m.paths), m.paths[0]));
      case 'paste':
        return insert(fx.pasteItems(text, fxClipboard, m.path));
      case 'move':
        return insert(fx.moveItem(text, m.path, m.by));
      case 'reparent':
        return insert(fx.moveModifier(text, m.path, m.parent));
      default:
        return false;
    }
  }

  /** The last stroke whose tiles are in the text. */
  private painted = 0;
  private sprites: atlas.AtlasImage[] = [];
  private async processPacker(m: ToHost, text: string): Promise<boolean> {
    const insert = (r: { text: string; keys: string[] }) => this.insert({ text: r.text, ids: r.keys }, []);
    const names = (from: atlas.FrameSource[]) => from.map(f => {
      const name = typeof f === 'string' ? f : f[0] === 'sprites' ? this.sprites[Number(f[1])]?.sprite?.source : tp.frameNames(text, f)[Number(f[3])];
      if (name === undefined) throw new Error('This image is no longer in the atlas');
      return name;
    });
    switch (m.type) {
      case 'remove':
        await this.change(tp.removeItems(text, m.paths));
        return true;
      case 'addAnimation': {
        const r = tp.addAnimation(text, names(m.from), this.sprites.map(s => s.name));
        await insert({ text: r.text, keys: [r.key] });
        return true;
      }
      case 'addFrames':
        if (m.from?.length) await insert(tp.addFrames(text, m.path, names(m.from), m.at));
        return true;
      case 'moveFrames':
        await insert(tp.moveFrames(text, m.path, m.indices, m.at));
        return true;
      case 'addImages':
        throw new Error('Images are added in TexturePacker');
      default:
        return false;
    }
  }

  private async processAtlas(m: ToHost, text: string): Promise<boolean> {
    if (this.isPacker && (await this.processPacker(m, text))) return true;
    const files = ['png', 'jpg', 'jpeg'];
    const insert = (r: { text: string; keys: string[] }) => this.insert({ text: r.text, ids: r.keys }, []);
    switch (m.type) {
      case 'edit':
        await this.change(applyOps(text, this.rootType, m.ops.flatMap(op => (op.op === 'set' && this.selection.length > 1 && op.path.join() === this.selection[0].join() ? this.selection.map(path => ({ ...op, path })) : [op]))));
        return true;
      case 'remove':
        await this.change(atlas.removeItems(text, m.paths));
        return true;
      case 'addImages': {
        const picked = await this.host.pickResources(files, all(this.root, 'images').map(f => str(f.msg, 'image')));
        if (!picked.length) return true;
        const r = atlas.addImages(this.host.getText(), picked);
        await insert(r);
        if (r.skipped.length) throw new Error(`Not added, because the atlas already has images with the same name: ${r.skipped.slice(0, 5).join(', ')}${r.skipped.length > 5 ? ` and ${r.skipped.length - 5} more` : ''}`);
        return true;
      }
      case 'addAnimation': {
        const r = atlas.addAnimation(text, m.from);
        await insert({ text: r.text, keys: [r.key] });
        return true;
      }
      case 'addFrames': {
        const from = m.from ?? (await this.host.pickResources(files, []));
        if (from.length) await insert(atlas.addFrames(this.host.getText(), m.path, from, m.at));
        return true;
      }
      case 'moveFrames':
        await insert(atlas.moveFrames(text, m.path, m.indices, m.at));
        return true;
      default:
        return false;
    }
  }

  private async sendBytes(path: string) {
    this.res.note(path);
    const uri = this.host.resourceUri(path);
    this.host.post({ type: 'bytes', path, ...(uri ? { uri } : { data: await this.res.source.readBytes(path).catch(() => undefined) }) });
  }

  /** Pictures of the pages of this atlas. */
  private async pages(): Promise<Uint8Array[]> {
    if (!this.isPacker) {
      const packed = await this.host.pack?.(atlas.packJob(this.root));
      if (!packed) throw new Error('not available');
      return readPacked(packed).pages.map(p => p.png);
    }
    const file = str(this.root, 'file');
    return Promise.all(all(await this.res.message(file), 'pages').map(async p => {
      const path = pagePath(file, str(p.msg, 'name'));
      const data = await this.res.source.readBytes(path);
      if (!data) throw new Error(`File not found: ${path}`);
      return data;
    }));
  }
  private async answer(type: 'spine' | 'particles' | 'text' | 'texts' | 'program' | 'pack' | 'profiles' | 'compress', id: number, make: () => Promise<Uint8Array | undefined>) {
    try {
      const data = await make();
      if (!data) throw new Error('not available');
      this.host.post({ type, id, data });
    } catch (e) {
      this.host.post({ type, id, error: (e as Error).message });
    }
  }
  private async simulate(r: fx.ParticleRequest) {
    const root = r.path === this.resource ? this.root : await this.res.message(r.path);
    const [{ animations }, limit] = await Promise.all([fx.readParticles(this.res, root, r.path), fx.particleLimit(this.res)]);
    // Effects are shared within a view, but two views must not disturb each other.
    return this.host.particles?.({ name: `${this.number}:${r.path}`, text: root.src, animations, limit, start: r.start, frames: r.frames, fps: fx.FPS });
  }

  private async insert(result: { text: string; ids: string[] }, under: Path) {
    this.host.post({ type: 'reveal', ids: result.ids, under });
    await this.change(result.text);
  }
}

const dependencies = (form: SettingsForm): string[] => form.groups.flatMap(g => g.categories).flatMap(c => c.settings).filter(s => s.category === 'project' && s.key === 'dependencies').flatMap(s => s.value ?? []);
