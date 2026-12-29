import type { Flipbook } from './flipbook';
import type { Op, Path } from './edit';
import type { Inside, SceneNode } from './scene';
import type { Section } from './properties';
import type { Atlas } from './atlas';
import type { MaterialPreview, SceneText, TextRequest } from './material';
import type { SettingsForm } from './settings';
import type { SpineScene } from './spineScene';
import type { Tiles } from './tiles';
import type { Change } from './compare';
import type { GuiInfo } from './gui';
import type { CurvePoint, ParticleInfo, ParticleRequest } from './particles';
import type { GuiKind, ResourceList } from './guiOps';
import type { Conflict, Side } from './merge';
import type { CompressChoice } from './textures';
import type { NewNode, ShapeKind } from './sceneOps';

/** Camera of the flat view. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** How the handles of a scene move things. Kept for the whole project. */
export interface Snapping {
  /** Snap without holding Shift; then Shift moves freely. */
  always?: boolean;
  /** Without it the step follows the zoom. */
  move?: number;
  /** Degrees. */
  rotate?: number;
  scale?: number;
  /** Along the axes of the object instead of those of the world. */
  local?: boolean;
}

export type ToHost =
  | { type: 'ready' }
  | { type: 'select'; paths: Path[]; inside?: Inside }
  | { type: 'edit'; ops: Op[] }
  | { type: 'snapping'; snapping: Snapping }
  | { type: 'rename'; path: Path; id: string }
  | { type: 'remove'; paths: Path[] }
  | { type: 'duplicate'; paths: Path[] }
  | { type: 'copy'; paths: Path[] }
  | { type: 'paste'; path?: Path }
  | { type: 'reparent'; path: Path; parent: Path | null }
  | { type: 'add'; node: NewNode['what']; component?: string; path?: Path; at?: number[] }
  | { type: 'scriptProperty'; path: Path; componentId?: string; instance?: string; prop: { id: string; type: string }; value: string | null; also?: { path: Path; value: string | null }[] }
  | { type: 'addShape'; path: Path; shape: ShapeKind }
  /** GUI only. */
  | { type: 'addNode'; kind: GuiKind; path?: Path; at?: number[] }
  | { type: 'addResource'; list: ResourceList | 'layers' }
  | { type: 'move'; path: Path; by: -1 | 1 }
  | { type: 'layout'; name: string; action: 'show' | 'add' | 'remove' }
  /** The view moved or the selection changed; the other side of a comparison follows. */
  | { type: 'peer'; view?: View; selection?: string[] }
  /** Merging: go to a conflict, decide one (or all that are open), and write the result. */
  | { type: 'mergeAt'; id: string }
  | { type: 'choose'; id?: string; side: Side }
  | { type: 'finishMerge' }
  /** The file has conflict marks: show both versions. */
  | { type: 'resolveConflict' }
  /** Atlas only. Without `from` the host asks for files. */
  | { type: 'addImages' }
  | { type: 'pack' | 'profiles'; id: number }
  | { type: 'compress'; id: number; choice: CompressChoice }
  | { type: 'addAnimation'; from: Path[] }
  | { type: 'addFrames'; path: Path; from?: Path[]; at?: number }
  | { type: 'moveFrames'; path: Path; indices: number[]; at: number }
  /** Particle effects only. */
  | { type: 'addEmitter'; shape: string; at?: number[] }
  | { type: 'resizeEmitter'; path: Path; size: Partial<Record<'X' | 'Y' | 'Z', number>> }
  | { type: 'addModifier'; modifier: string; path?: Path }
  | { type: 'curve'; path: Path; list: string; key: string; points?: CurvePoint[]; spread?: number; also?: { path: Path; points?: CurvePoint[]; spread?: number }[] }
  /** game.project only. A null value goes back to the default. */
  | { type: 'setting'; category: string; key: string; value: string | string[] | null }
  | { type: 'fetchLibraries' }
  | { type: 'checkLibraries' }
  /** Opens the page with the versions of a library. */
  | { type: 'libraryPage'; url: string }
  /** Tiles for a layer: x, y, tile and flags of each cell. */
  | { type: 'paint'; id: number; layer: number; cells: number[] }
  | { type: 'showLayer'; layer: number; visible: boolean }
  | { type: 'tileGroup'; tiles: number[]; group: string }
  | { type: 'tileAnimation'; from: number; to: number }
  | { type: 'pick'; id: number; exts: string[] }
  | { type: 'open'; resource: string }
  | { type: 'bytes'; path: string }
  | { type: 'spine'; id: number; request: SpineRequest }
  /** Text in the font on screen. */
  | { type: 'text'; id: number; request: TextRequest }
  /** All texts of the scene in one font. */
  | { type: 'texts'; id: number; font: string; items: SceneText[] }
  /** The shaders of a material, as JSON. */
  | { type: 'program'; id: number; material: string }
  | ({ type: 'particles' } & ParticleRequest);

/** Poses to calculate with the Spine plugin of the project. */
export interface SpineRequest {
  /** Path of the skeleton. */
  json: string;
  /** Names of the images it uses. */
  names: string[];
  skin: string;
  /** The skeleton with marks for its bones. */
  marks?: boolean;
  animation: string;
  fps: number;
  frames: number;
}

export interface MergeView {
  side: Side;
  /** Where this version comes from. */
  label: string;
  conflicts: Conflict[];
  choices: Record<string, Side>;
  at?: string;
  /** The object of the current conflict in this view. */
  key?: string;
  /** This view moves to it, and the other one follows. */
  lead?: boolean;
}

export type ToWebview =
  | { type: 'init'; mode: 'scene' | 'atlas' | 'spine' | 'tiles' | 'settings' | 'form'; ext: string; embeddable: string[]; readonly?: boolean; /** From a library or from Defold. */ archive?: boolean; snapping?: Snapping }
  /** `flipbooks`: the animations that sprites and GUI nodes name. */
  | { type: 'scene'; nodes: SceneNode[]; gui?: GuiInfo; particles?: ParticleInfo; flipbooks?: Record<string, Flipbook> }
  | { type: 'atlas'; atlas: Atlas }
  | { type: 'spineScene'; scene: SpineScene }
  | { type: 'tiles'; tiles: Tiles }
  /** Collision outlines of a tile source, once Defold has worked them out. */
  | { type: 'hulls'; hulls: number[][]; problem?: string }
  | { type: 'settings'; form: SettingsForm }
  /** A line above a form; empty to take it away. */
  | { type: 'busy'; text: string }
  /** For a material, and for a font with its own material and the characters it has. */
  | { type: 'material'; material: MaterialPreview; characters?: string; richText?: boolean }
  /** This editor shows one side of a comparison; null when the other side is gone. */
  | { type: 'compare'; changes: Record<string, Change> | null }
  | { type: 'peer'; view?: View; selection?: string[] }
  | { type: 'merge'; merge: MergeView }
  | { type: 'properties'; sections: Section[] }
  /** The file cannot be parsed; the last good state stays on screen. */
  | { type: 'broken'; message: string | null; title?: string; conflict?: boolean }
  | { type: 'error'; message: string }
  /** Select nodes by id once the next scene arrives. */
  | { type: 'reveal'; ids: string[]; under?: Path; paths?: Path[] }
  | { type: 'picked'; id: number; value: string | null }
  /** Referenced images or models changed on disk: these, or without a list maybe all. */
  | { type: 'forget'; paths?: string[] }
  /** Files on disk come as a URI to fetch, those inside archives as data. */
  | { type: 'bytes'; path: string; uri?: string; data?: Uint8Array }
  | { type: 'spine' | 'particles' | 'text' | 'texts' | 'program' | 'pack' | 'profiles' | 'compress'; id: number; data?: Uint8Array; error?: string };

/** What happens in a dialog of an editor script. */
export type DialogEvent = { closed: true } | { handler: string; value?: string | number | boolean | null };

/** The page with all translations. */
export type FromTranslations = { type: 'ready' } | { type: 'refresh' } | { type: 'settings' } | { type: 'share' } | { type: 'setup'; do: SetupAction } | { type: 'data'; choice?: { file: string; fields: string[] } } | { type: 'open'; path: string; offset: number } | { type: 'openFile'; path: string } | { type: 'open'; path: string; line: number; column: number } | { type: 'fine'; id: string; on: boolean };
export type SetupAction =
  | { do: 'open' | 'close' | 'save' | 'addFiles' }
  | { do: 'set'; settings: Partial<import('./translationConfig').TranslationSettings> }
  | { do: 'data'; file: string; fields: string[] }
  | ({ do: 'create' } & import('./translationSetup').Start);
export type ToTranslations = { type: 'setup'; state?: import('../host/translationSetup').SetupState } | { type: 'busy' } | { type: 'report'; report: import('../host/translations').Report } | { type: 'fine'; ids: string[]; /** Kept in the file of the project. */ shared: boolean };
