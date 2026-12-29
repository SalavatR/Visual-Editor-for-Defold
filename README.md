# Visual Editor for Defold

Visual editors for [Defold](https://defold.com) projects, for people who like to work in VS Code and compatible editors.

*A community project, not affiliated with the Defold Foundation.*

## Getting started

**Supported systems:** so far tested only on macOS. There is code for Windows and Linux, but it is hardly tried there, so expect problems.

**No picture on Linux?** If a scene stays empty, or says that WebGL 2 is not available, start VS Code with `code --ozone-platform=x11`. This has helped on KDE.

1. Install the extension: open the Extensions view, search for **Visual Editor for Defold** and press **Install**. VS Code gets it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=SalavatR.visual-editor-for-defold); Cursor, Windsurf, VSCodium and other compatible editors get it from [Open VSX](https://open-vsx.org/extension/SalavatR/visual-editor-for-defold). Or download the `.vsix` file of a [release](https://github.com/SalavatR/Visual-Editor-for-Defold/releases) and run **Extensions: Install from VSIX…** in the Command Palette.
2. Open a folder that contains `game.project`. The first time, **Defold: Setup** opens. You get back to it with that command, or by clicking the Defold version in the status bar.
3. Choose the Defold for this project. All installed versions are listed. If there is none, **Defold Releases on GitHub** opens the page of the latest release. On macOS, open the `.dmg` file and drag Defold into Applications. On Windows and Linux, unpack the file and select the Defold folder with **Choose Another…**; in your home folder it is found by itself.
4. If the setup page says that libraries are missing, press **Fetch Libraries**.
5. Tick **Open the files of this project in the visual editors**, or press **Open Visual Editor** in the title of an editor.
6. For code completion and debugging, install [Defold Kit](https://marketplace.visualstudio.com/items?itemName=astronachos.defold) by astronachos. It is offered once, and the setup page has a button for it. The visual editors work without it.

![Setup page](screenshots/23-setup.webp)

Without Defold you can edit scenes, GUI and atlases, compare, merge and find references. Building, particles, exact texts and Spine poses, previews of fonts and materials, builtin resources and descriptions of settings come from it, and it brings the Java that they need.

## About

This extension is a companion to the official Defold editor. It works on the same project files, so you can use both side by side and switch whenever you like. If you are new to Defold, start with the official editor: it is complete, and the manuals are written for it.

This is an early version, and [ROADMAP.md](ROADMAP.md) lists what is missing. If something looks different here than in the Defold editor, trust the Defold editor.

Much of what you see here is the work of the Defold team: builds, particles, text layout, project templates and descriptions of settings all come from Defold. Thank you for making it and for sharing its source.

![A collection with tile maps, particles, a Spine skeleton and a GUI](screenshots/01-scene-2d.webp)

## Working with Git

See what changed in a scene or a GUI as a picture instead of a text diff, and settle merge conflicts object by object.

| Compare with the committed version | Merge two branches |
| --- | --- |
| ![Comparing a GUI with Git](screenshots/29-compare-git.webp) | ![Merging two versions of a GUI](screenshots/28-merge.webp) |

**Compare Visually with Git** shows the committed version on the left and the current one on the right.
- Added, removed and changed objects are marked, both views move together, and the arrows step through the changes.
- The button also switches an open text comparison to the visual one.
- The older version is shown with the images, templates and materials it had then. Files that git does not know are taken from disk.
- Works for `.collection`, `.go`, `.gui`, `.atlas`, `.tpatlas`, `.tilemap`, `.tilesource` and `.particlefx`. Forms, such as a material or a tile source, mark the changed fields in the same way.

**Merge Visually** shows your branch on the left and the incoming change on the right.
- Start it with the button in the editor title, the menu of the file under Merge Changes, or **Resolve Visually** in a file with conflict marks.
- Choose a side for every object in conflict, then press **Finish Merge**: other changes of both sides are kept.
- The result can be undone, and it is up to you to save and stage it.
- If one side deleted the whole file, decide that in Source Control.
- Works for `.collection`, `.go`, `.gui`, `.atlas`, `.tpatlas`, `.particlefx`, `.spinescene`, `.tilemap`, `.tilesource`, `game.project` and all files with a form except `.appmanifest`.

## What works

**Scene editor** for `.collection` and `.go`
- 2D and 3D view with sprites, atlases, TexturePacker atlases (`.tpatlas`), tile maps, labels, collision shapes, glTF models and meshes. Cameras show the space they see, and a selected light how far it reaches. Other components show as icons.
- Sprites, tile maps, models, particles in scenes and GUI nodes use the shaders of your materials, and text is laid out by the installed Defold. **Play** runs shaders with a constant called `time`. A material whose constants are all zero waits for a script to set them, so what uses it is drawn the standard way until you try some values.
- GUI components are drawn in front of the objects, with the outline of the screen. Click one to select its object; its nodes are changed in the `.gui` itself. A GUI that a script fills at run time shows as an icon.
- **Try material constants**: with an object selected whose material has shaders of its own, open this below the properties and change the constants as numbers or colors. The values hold for every object with that material, only in this editor, and are never written to files.
- **Play** (`P`) also runs the animations of sprites and GUI nodes, frame by frame as in the game. An animation that plays once stays at its end; stop and play to see it again.
- **Try animation**: with a model selected, choose one of its animations and it starts to play, together with everything else that **Play** (`P`) moves. The choice holds for every object with that mesh, only in this editor. A model with a default animation shows it without that, others stand in the pose of their file.
- What Defold calculated is kept on disk, so a file you open again needs no Java.
- If Defold is not found, the toolbar says **Text: approximate** and the text is drawn by the browser.
- Move, rotate and scale with handles, along the axes of the world or of the object (X). Hold Shift to snap; **Snap** sets the steps, or keeps snapping on. The Size tool (T) has handles for collision shapes: they grow around their middle, and with Alt the other side of a box stays in place.
- Select several objects with a frame, and change the properties they have in common together. Values that differ show as **Mixed**.
- Number fields calculate: `10*2`, `(64+8)/2`. `+=10`, `-=`, `*=` and `/=` start from the present value, so `+=10` moves every selected object by 10 from where it is.
- Listen to a sound component with its gain, pan and speed.
- Models are lit by the light components of the scene when their material reads them, and otherwise by the standard light of Defold's editor. Light files themselves are edited as text.
- Outline with filter, multi-selection, rename, duplicate, copy and paste between files, and drag and drop to change the parent.
- Spine skeletons drawn in scenes and GUI with their skin and default animation. **Play** runs the animations; nothing is redrawn while they are stopped.
  - Poses come from the Spine extension in the dependencies of your `game.project`, the same plugin and version that the Defold editor uses. It runs in a helper process with Defold's own Java, which ends after 20 seconds without work.
  - Without it (libraries not fetched, Defold not found, or an old version of the extension such as 4.5) the toolbar says **Spine: approximate** and a simpler calculation is used. Hover it for the reason.
  - In a GUI, the bones of nodes with **Spine create bones** are in the outline, with the ids that scripts use for them.
- **Spine scenes** (`.spinescene`, with `.spinejson` or `.skel` of Spine 4.2): choose an animation and a skin, or tick several skins to see them together, show the bones, play them at any speed, drag the timeline or go frame by frame with `,` and `.`. Events are marked on the timeline. What you choose here is not written to the file.
- Properties for every built-in component type, Spine models, and `go.property()` values from scripts, including per-instance overrides.
- Script properties of objects inside nested collections, set for one copy and stored in the open file. Click a collection, then click again to reach the object inside.
- Resources from fetched libraries and Defold's builtins. Their files open read-only; **Defold: Open Library or Builtin File…** finds one by name.

| 3D view with animated models | Handles of a collision shape |
| --- | --- |
| ![3D view with animated models](screenshots/02-scene-3d.webp) | ![Handles of a collision shape](screenshots/04-collision-shapes.webp) |

| Script properties inside a nested collection | Spine scene with its bones | Spine scene with its animations |
| --- | --- | --- |
| ![Script properties inside a nested collection](screenshots/03-nested-overrides.webp) | ![Spine scene with its bones](screenshots/14-spine-bones.webp) | ![Spine scene with its animations](screenshots/15-spine-animation.webp) |

**GUI editor** for `.gui`
- Boxes, text, pies and templates drawn with the project's own textures and fonts, in the order Defold draws them: layers, clipping (also inverted), inherited alpha, nine-slice.
- Move, rotate, scale and resize with handles. Add, rename, duplicate, copy between files, reorder.
- Nodes that come from a template can be changed in place. Only the difference is stored, as an override, and can be reset value by value.
- Layouts: pick one in the toolbar, and what you change applies to that layout only.
- See the GUI on a phone, a tablet or a screen of any size: nodes follow their anchors and adjust modes, and the layout is chosen by the shape of the screen. To move nodes with the mouse, go back to the design size.
- Renaming a texture, font, layer or material updates the nodes that use it.

| GUI editor | The same GUI on another screen |
| --- | --- |
| ![GUI editor](screenshots/05-gui.webp) | ![The same GUI on another screen](screenshots/06-gui-screens.webp) |

**New projects** from Defold's own templates, tutorials and samples: run **Defold: New Defold Project…** or use the button in an empty Explorer.

![New project](screenshots/25-new-project.webp)

**Tile maps and tile sources**
- `.tilemap`: paint with one or many tiles (B), erase (E), fill a rectangle (R) or connected cells (F). Hold Shift and drag to pick tiles up from the map. X and Y mirror the brush, Z turns it. The right mouse button moves the map, Cmd or Ctrl with the wheel zooms.
- `.tilesource`: drag over tiles, or hold Shift for all tiles in between, then make an animation from them or give them a collision group. Animations play in the side panel.

| Painting a tile map | Tile source with collision outlines and groups |
| --- | --- |
| ![Painting a tile map](screenshots/11-tilemap.webp) | ![Tile source with collision outlines and groups](screenshots/10-tilesource.webp) |

**Atlas editor** for `.atlas` files, and for `.tpatlas` files of the TexturePacker extension, where images come from the `.tpinfo` and only animations are made here

- All images and animations at a glance, with a filter, sizes and problems such as missing files or repeated names.
- Add several images at once, make an animation from the selection, drag images and frames into place (or Alt+←/→).
- Play animations (P) and drag the pivot; hold Shift to snap it.
- Set a property of several selected images or animations together.
- **Packed** (V) shows the texture as Defold packs it: its real size, the pages, how much is used and where every image is. It is packed only while you look at it.
- **Compression**, in the packed view, shows the texture after the compression of a texture profile, and its size in memory. It starts with the profile that a build takes for this atlas; you can choose any other `.texture_profiles` file, profile, platform or format of the project, and **Original** switches back to compare. Large pages can take several seconds, so nothing is compressed until you ask, and after a change you press **Compress Again**.

| Atlas editor | The atlas as Defold packs it | TexturePacker atlas |
| --- | --- | --- |
| ![Atlas editor](screenshots/07-atlas.webp) | ![The atlas as Defold packs it](screenshots/08-atlas-packed.webp) | ![TexturePacker atlas](screenshots/09-texturepacker.webp) |

**Particle editor** for `.particlefx` files

- Press Play (P) to see the effect, here and in the scenes and GUI that use it. Defold's own particle library calculates it, so Defold has to be installed. Nothing runs while it is stopped.
- Emitters and modifiers in the outline and in the view: add, move, rotate, reorder (Alt+↑/↓), duplicate, copy between files. Drag a modifier onto another emitter to move it. H hides an emitter while you work on the rest.
- Every value over time as a curve: drag points and tangents, double-click to add or remove a point.
- Drag the time line to stop the effect at a moment. The Size tool (T) has handles for the size of an emitter.

| Particle editor | Curves of a particle emitter |
| --- | --- |
| ![Particle editor](screenshots/12-particles.webp) | ![Curves of a particle emitter](screenshots/13-particle-curves.webp) |

**References**

- Right-click a file or folder and choose **Find References in Project**.
- Rename or move files and folders in the Explorer: everything that names them is updated, including `require` and `game.project`. VS Code asks first and offers a preview, and undo takes it all back.
- An image in an atlas is played by its file name. Rename the file, and sprites, GUI nodes and particles use the new name. If scripts or skeletons still have the old one, you get a list of the places to change by hand.
- **Defold: Check for Broken References** lists missing files and animations.
- Limits: names that scripts put together from pieces, paths in `.json` and other data files, and moves outside VS Code (terminal, Git) are not followed.

The project is read when you ask, nothing is indexed in the background.

![Where a file is used](screenshots/22-references.webp)

**Translations**: **Defold: Translations** shows all texts of the game in all languages, and what is wrong with them.

- **Set Up…** goes through all of it with you: the translation files, the source language, the functions that take texts, data files and fonts. It suggests what it finds in the project and shows what comes of it before you save. A project without translations gets its first files there, as JSON, CSV, Lua or `.po`, with an example for the code.
- Reads gettext (`.po` with `.pot`), JSON, Lua tables and CSV or TSV, with a file for each language or all languages in one. Files are found by the language in their name or folder, such as `locale/ru/messages.po` or `lang/en.json`. Name others in the setting **Translations: Files**.
- Lists missing translations, texts that the source no longer has, and lost placeholders such as `%d` or `<color=…>`. Translations that equal the source or are much longer are listed apart, because they can be right: mark them as fine.
- Texts that the code asks for and no file has are underlined in the code while the page is open. Functions of gettext, Defold Lang and i18n are known; add your own in **Translations: Functions**.
- Texts that come from a variable cannot be checked and are listed. If they come from a data file, click **Data Files…**: it lists the places in `.json` and `.lua` files that hold translated texts, such as `quests.*.title`, with examples and with what is not translated there. Choose those that count.
- Letters that a font does not have are found, with a list for each language. Say which language has which font in **Translations: Fonts**, also with fonts that a script adds with `font.add_font`. Without it, only letters that no `.font` of the project has are listed.
- With these fonts set, **GUI without font** lists the GUIs in collections and game objects that have the font of one language but not those of all others. There `gui.set_font` stops with "Font is not specified in scene". Fonts of templates count, too.
- **Settings** → **Share with the Team** puts the settings and what is marked as fine into `translations.config.json` next to `game.project`. Commit it, and all see the same. What stands there counts more than the settings of VS Code. Without it, marks stay on your computer. A build script can read the file, too: a data file may have several entries in `texts`, and properties of your own in them are kept.
- Click a translation to open it in its file. The page only shows texts, it does not change them.

**Model preview** for `.model`: the model with its materials from all sides, a list of its animations with a time line (`P` plays, `,` and `.` step), and its properties. Names and lengths are those the game uses, also for an `.animationset`.

![Model preview](screenshots/16-model.webp)

**Resource forms** for `.material`, `.font`, `.input_binding` and other text resources.

![Form for input bindings](screenshots/21-resource-form.webp)

**App manifests**: `.appmanifest` files have the form of the installed Defold, with the choices of that version. Settings files such as `game.project.release` open in the same form as `game.project`.

![App manifest](screenshots/20-app-manifest.webp)

**Project settings** for `game.project`

- Every setting with its description, default and choices. They come from the Defold version you have installed and from the extensions of the project.
- Only the line you change is rewritten. As in Defold, a value equal to the default is left out of the file.
- Libraries: add or remove URLs, see which are not there yet, and press **Fetch Libraries**. **Check for Updates** asks the servers of your libraries for their versions with your own Git sign-ins, or with the token in the address, which only goes to that server. It is not known in advance whether a newer library works with your version of Defold, so read its notes (↗).

![Project settings](screenshots/19-project-settings.webp)

**Previews of fonts and materials**

- `.font`: type any text and see it as in the game, with outline and shadow. Characters that are missing from the font are listed. With Defold 1.14 tags such as `<color=#ff8800>`, `<size=1.5em>`, `<ul>` or `<gradient top=#ffcc00 bottom=#ff0000>` work as in the game, **Style** shows the text in a style of the font, and a mistake in a tag is explained. Moving effects stand still.
- `.material`: the real shaders on a quad, floor, cube or sphere. Saving or typing in a `.vp`, `.fp` or `.glsl` updates the picture; mistakes are shown with their file and line.
- Values that scripts set in the game can be tried out under **Try other constants**. The file does not change.

| Font preview | Material preview |
| --- | --- |
| ![Font preview](screenshots/18-font.webp) | ![Material preview](screenshots/17-material.webp) |

**New files**: right-click a folder and choose **New Defold File…**

| New Defold file | All commands |
| --- | --- |
| ![New Defold file](screenshots/26-new-file.webp) | ![All commands](screenshots/27-commands.webp) |

**Build and run** with the Defold version you have installed. Errors show in the Problems panel, and the Defold output colors what the game prints. Start a text with `WARNING:` or `ERROR:`, as in `print("ERROR: no ammo")`, to make it stand out there without stopping the script. Cmd/Ctrl + click a place such as `main/hero.script:12` there to open it.

![Build errors](screenshots/31-build-errors.webp)

| Warnings and errors from `print` | An error of the engine and a `pprint` table | A place opened from the output |
| --- | --- | --- |
| ![Prints that stand out in the Defold output](screenshots/33-log-prints.webp) | ![An error with its stack trace](screenshots/34-log-errors.webp) | ![The line that a click in the output opened](screenshots/35-log-link.webp) |

**On a phone**: start a debug build of the game there (or the Defold dev app) in the same network, then run **Defold: Build and Run on Phone or Another Device…**. Games made with Defold 1.14 or newer appear in the list by themselves; for others, enter the address. The game restarts with your project and takes saved files like one on this computer. Built files are only given to that device. The system may ask whether VS Code may accept connections: allow it.

![Run on a phone](screenshots/32-run-on-phone.webp)

**In a browser**: **Defold: Build and Run in Browser (HTML5)** builds for the web and opens the page. Only this computer can reach it. Hot reload does not work there.

**Clean build**: **Defold: Clean Build and Run** throws away what was built before and builds everything anew.

**Editor scripts**: **Defold: Editor Script Commands…** lists the commands that `.editor_script` files of the project and its libraries offer for the open file and what is selected in it. Right-click a file or folder in the Explorer to run them for that one. What they print goes to the Defold output, and changes that they do not save can be undone. They run with the Lua of the installed Defold and may start programs and change files, as in the Defold editor. A mistake in `on_build_started` of `hooks.editor_script` stops the build. Not supported yet: hooks for bundling, routes of the editor's HTTP server and language servers.

**Hot reload**: while the game runs, every saved file is built and loaded into it, also images saved by other programs. A change in an image, shader or GUI template reaches the atlas, material or GUI that uses it.

- Scripts keep their state and get `on_reload(self)`. A changed collection creates its objects anew.
- `game.project`, native code and files loaded with `sys.load_resource` need a new start.
- Set `visualEditorForDefold.reloadOnSave` to `false` to reload only with **Defold: Hot Reload**.

![Hot reload](screenshots/30-hot-reload.webp)

Files are edited in place: only the values you change are rewritten, so diffs stay small. Undo, save and source control work as for any text file, and both the text and the visual editor can be open at once.

## Working in the editors

| Key | Action |
| --- | --- |
| W, E, R, T | Move, rotate, scale, resize (GUI) |
| H | Hide in the editor only |
| P | Play or stop animations and moving shaders |
| B | Spine scene: show or hide the bones |
| , and . | Spine scene: one frame back or forward |
| Alt + Up, Down | Change the drawing order (GUI) |
| F | Frame the selection |
| X | Handles along the axes of the world or of the object |
| Shift + drag a handle | Snap, or move freely when **Always snap** is on |
| Drag over an empty place | Select with a frame, with Shift or Cmd/Ctrl to add |
| Right or middle drag, Space + drag | Pan (right drag orbits in 3D) |
| Alt + drag | Orbit in 3D |
| F2, Delete, Cmd/Ctrl + D, C, V | Rename, delete, duplicate, copy, paste |

Click an object to select it and click again to reach its component. In a GUI, click again to reach the inside of a template, or a node below.

Tabs you cannot see are unloaded to save memory, and come back with the same view and selection.

**Building** runs Defold's own `bob`. If the project uses native extensions, bob uploads their source to the build server set in the project, `build.defold.com` by default, just like the Defold Editor does. Output goes to `build/defold-studio`.

**Several settings files** can be applied on top of `game.project`, as with `--settings` of Bob: choose and order them in **Defold: Setup**. Later files win. The choice is kept for each project on your computer, not in the project.

To share them with your team, name them in `game.builds` next to `game.project`:

```ini
[web]
use = game.project.web

[web debug]
use = web, game.project.web.debug
project.revision = ${REVISION:-dev}
```

`use` lists files and other sets, applied from left to right. A key with a dot is a setting of the set itself and is applied after them; `${NAME}` is an environment variable and `${NAME:-value}` has a value for when it is not set. **Save as Set** and **Create Sets from the Makefile** in the setup write this file for you. Bob does not know it: **Copy for Bob** gives the same settings as `--settings` arguments.

![Sets of settings files](screenshots/24-build-sets.webp)

## Development

```
npm install
npm test                # format layer and scene operations
npm run check           # types
npm run verify          # types, tests and the package: run it before a push
npm run test:defold     # settings, libraries, templates and app manifests with the installed Defold
npm run test:vscode     # inside the installed VS Code, with a throwaway profile (Node 20.10+); set MEASURE=<scene file> to also report idle CPU
npm run harness -- path/to/file.collection    # the editor in a browser, on an in-memory copy
npm run corpus -- path/to/project             # read-only check of the format layer on a real project
npm run corpus:gui -- path/to/project         # the same for loading and editing .gui files
npm run corpus:spine -- path/to/project       # poses every animation of every Spine skeleton
npm run compare:spine -- path/to/project      # own Spine calculation against the project's plugin
npm run build:java                            # after changing a file in java/; needs JDK 25
npm run check:java                            # whether resources/java is what java/ gives
npm run package                               # makes the .vsix file; needs Node 22
```

`src/core` has no dependency on VS Code or the DOM. `src/host` is the Node side, `src/webview` the UI. `resources/schema.json` is generated from Defold's protobuf descriptors with `java/SchemaBridge.java`. The extension runs the same program with the Defold that is installed, so new fields show up without an update; the file is used when there is no Defold.

### Releasing

On `master`, with everything committed:

```
npm version minor       # or patch, or a version such as 1.2.3
git push --follow-tags
```

The first command runs `npm run verify`, gives the changes under **Unreleased** in `CHANGELOG.md` the new version, and makes the commit and the tag. The second one starts the release: `.github/workflows/release.yml` tests it, makes the GitHub release and publishes the same `.vsix` file to both registries. It needs, once:

- **Visual Studio Marketplace**: the publisher `SalavatR` with a Trusted Publishing policy for this repository and the workflow `release.yml`, without an environment. There is no token to store.
- **Open VSX**: the namespace `SalavatR`, and an access token in the repository secret `OVSX_PAT`.

If one registry fails, run the failed jobs again: a version that is already published is skipped.

The icon is drawn in `resources/icon.svg`; after a change run `rsvg-convert -w 256 -h 256 resources/icon.svg -o resources/icon.png`.

## Pictures

The pictures show a demo project made from the Platformer Game template of Defold, with graphics by [Kenney](https://kenney.nl). The dragon was drawn for this project.

## Licenses

This extension is under the [MIT license](LICENSE). The software of others in it is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
