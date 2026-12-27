# Roadmap

What is still missing for everyday work on Defold projects in VS Code. Order may change.

## 1. Scenes (done)
Known gaps:
- Materials are applied to sprites, tile maps, labels, GUI nodes, models, particles and Spine. Not to particles in a GUI, not to paged atlases, not to models with `gltf.material`, whose constants the engine fills from the file, and not when its constants wait for a script (all zero). The value of a constant that a script sets is not known, but values can be tried by hand. Animations of models move bones only, without blending from one to the next.
- Objects inside nested collections: only script properties can be set from outside, as in Defold. When such an object is renamed in its own file, what other files set for it stays under the old name.
- Collision shapes are resized with handles in the flat view only, and moved through their numbers.
- GUI components are drawn at the design size, in the default layout. Several GUIs in a collection are drawn in the order of the Defold editor, which mixes their nodes, not of the game, which draws one after the other; `gui.set_render_order` is ignored, because scripts are not taken into account (both decided on 2026-12-24). What a clipping node cuts stays together, which Defold does not promise. Material constants of their nodes are tried out in the `.gui`.
- Light components have no form; their files open as text. Lights only reach materials that read them, at most eight as in Defold. How a scaled object changes the range of its light is not taken into account.
- A `.mesh` whose vertices come from a script shows as an icon. Its own file has a form without a picture.
- Several objects: the atlas editor has its own way to change them together; lists and script messages are left out.

## 2. GUI editor
Done. Known gaps:
- Labels and GUI texts in scenes are drawn without markup and without their **Style**; only the font preview follows them. Waves and shakes stand still there. `font.runtime_generation` of Defold 1.14.0 is not read.
- On another screen size nodes cannot be moved with the mouse. The layout is chosen by the shape of the screen only, not by its density.
- Copied nodes do not take their layout overrides along.

## 2b. Comparing versions
Done for scenes and GUI: old on the left, new on the right, each with the files of its time, and merging object by object. Known gaps:
- A pure change of order is not marked.
- Merging: a renamed object counts as deleted and added. The merged result is shown only after Finish Merge. `.appmanifest` files are merged as text.

## 3. Assets
- Particle effects are done, with a time line and size handles. Not yet: every place in a scene that uses the same file plays in step, and an edit gives a new random pattern
- Atlas editor is done, with the packed pages. `.tpatlas` (TexturePacker) opens in it, too. The packed pages can be shown after the compression of a texture profile (BasisU, ASTC and uncompressed formats; compressors of extensions cannot be shown). Not yet: a visual view of a `.tpinfo` alone
- Tile sources and tile maps are done
- Done: font and material previews with Defold's own shader compiler and text layout, and the markup and styles of rich text

## 4. Project
- Setup page (done): Defold is downloaded and installed by hand, from its releases on GitHub. Versions that the extension downloaded up to 0.33 are still found, and not removed by themselves
- Done: `game.project` form, fetching libraries, new files and new projects from templates, checking libraries for newer versions
- References (done): paths in `.json` files are left alone on purpose, because configs differ between projects (decided on 2026-12-24). Not yet: names of renamed images in scripts and skeletons (they are listed), and glTF buffers next to the model
- Translations (done): a page for `.po`, JSON, Lua and CSV that only shows. Not yet: editing texts in it, whether a text fits its GUI node, texts written in code or a `.gui` without any translation, and texts found missing while the game runs
- Hot reload is done for games started here and on another device by its address. The device part is tested with engines on the same computer, not yet with a real phone. Engines of Defold 1.14 are found in the network. Not yet: debugging on a device (left to Defold Kit)
- Done: clean builds, builds for the browser (HTML5)
- Editor scripts are done: commands, dialogs, settings, changes to resources and the hooks for building and starting. Not yet: hooks for bundling (they come with bundling), `get_http_server_routes` and `get_language_servers`. Tried with the scripts of Druid and Monarch

- Fields and choices come from the installed Defold (done). The pictures do not follow by themselves: what a new field looks like has to be added. The fields of Spine and TexturePacker files are written down by hand

## 5. Code
Left to Defold Kit on purpose (decided on 2026-12-23): completion, debugging and profiling are not part of this extension.

## 6. Bundling, near the end
Bundles for Android, iOS, HTML5 and desktop.

## 7. Spine, near the end
Scenes, GUI and `.spinescene` files are shown with the project's own plugin. Known gaps:
- `.skel` files are read from Spine 4.2 only
- Not a gap: a GUI shows no two-color tint, because the Spine extension leaves it out there on purpose
- Without the project's plugin also no path constraints and physics
- Skins put together are only for looking: a Spine model holds one skin, scripts put others together
