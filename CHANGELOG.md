# Changelog

## Unreleased

- **Defold: Translations finds GUIs without the font of a language**: a GUI in a collection or game object that lists the font of one language has to list those of all others, or `gui.set_font` fails with "Font is not specified in scene". Needs the fonts of the languages in the settings. Fonts of templates count, too.

## 0.34.1

- **The Go extension is no longer offered for game objects**: VS Code takes every `.go` file for the Go language. In a workspace with a `game.project`, its recommendation of that extension is now ignored. It can still be installed from the Extensions view.

## 0.34.0

- **Defold is no longer downloaded by the extension**: **Defold: Setup** opens its releases on GitHub instead, and you install it yourself. It is noticed when you come back to VS Code. Versions that were downloaded before still work.

## 0.33.0

- **Defold Kit is recommended** for code completion and debugging, which this extension leaves to it. It is offered once, and **Defold: Setup** has a button to install it. Nothing is installed without your click.
- **Rich text in the font preview**: tags for colors, sizes, lines, outlines, shadows and gradients are followed, and **Style** shows the text in one of the styles of the font. A mistake in a tag is explained, and so is an outline or shadow that the font cannot draw. Needs Defold 1.14.
- **Texture compression in the atlas preview**: **Compression**, next to the packed pages, shows what a profile of a `.texture_profiles` file does to the texture and how much memory it takes. Choose the file, the profile, the platform and the format. It is worked out only when you ask for it.
- **Defold: Translations** shows all texts of the game in all languages: what is missing, what the source no longer has, lost placeholders, texts that the code asks for but no file has, and letters that a font lacks. Reads `.po`, JSON, Lua and CSV. A team can share its settings and marks in `translations.config.json`. **Set Up…** finds the settings of a project by itself, and creates the first files where there are none.
- **Spine nodes saved with a newer Spine extension** (seen with 4.10) are drawn in the GUI editor and can be edited. They showed as icons, because their scene, animation and skin are kept in another place of the file. Values are written where the file keeps them.
- **Bones of Spine nodes** with **Spine create bones** are listed in the outline of a GUI. Select one to see where it is and what it is called in scripts.
- The list of bones of a Spine scene has every bone below the one it hangs on. Some were indented below others.
- **Editor scripts**: the commands of `.editor_script` files in the project and its libraries run with **Defold: Editor Script Commands…** or from the menu of a file, with their dialogs and settings. `hooks.editor_script` is called when a build starts and ends and when the game starts and ends. Not supported yet: hooks for bundling, routes of the editor's HTTP server and language servers.
- **Build and Run in Browser (HTML5)**, and **Clean Build and Run**, which builds everything anew.
- **Devices are found by themselves**: **Build and Run on Phone or Another Device…** lists the debug builds of Defold 1.14 in your network. Typing an address still works.
- **Properties of several objects at once**: select objects, components, GUI nodes or emitters and change what they have in common. Values that differ show as **Mixed** and stay until you type a new one.
- **Calculate in number fields**: type `10*2` or `(64+8)/2`. `+=10`, `-=`, `*=` and `/=` start from the present value, of each selected object from its own.
- **Select with a frame**: drag over an empty place, with Shift or Cmd/Ctrl to add to the selection.
- **Local or world handles** (`X`), and **Snap** with your own steps for moving, rotating and scaling. Snapping can be always on; then Shift moves freely.
- **Files of libraries and of Defold** open in the visual editor, read-only, instead of as a copy of the text. **Defold: Open Library or Builtin File…** finds them.
- **Cameras** show what they see, and **sounds** can be listened to with their gain, pan and speed.
- **Meshes** (`.mesh`) are drawn, **cubemaps** have a form, and models use materials with cubemaps and with the light components of Defold 1.14. The preview of a material does, too.

## 0.32.0

- **Animations of sprites and GUI nodes** play in scenes and in the GUI editor with **Play** (`P`), with the speed, order and start they have in the game.
- `print("WARNING: text")` and `print("ERROR: text")` stand out in the Defold output like the warnings and errors of the engine, so a script can report a problem and go on.

## 0.31.0

- **The Defold output has colors made for it**: errors and warnings stand out as whole lines, and stack traces, places in scripts, `pprint` tables, hashes, URLs and vectors are easy to tell apart. The colors come from your theme.
- Places such as `main/hero.script:12` in the Defold output open the file at that line with Cmd/Ctrl + click.

## 0.30.2

- **Texts turned into 0** on systems set to Turkish or Azerbaijani: forms showed 0 for names and other texts, and renaming an object wrote `id: 0` into the file. The list of fields that was kept with this mistake is made again by itself. An `id: 0` that is already in a file has to be corrected by hand.
- When VS Code gives the page no WebGL, scenes say so instead of staying empty, and the outline and the properties still work.

## 0.30.1

- The extension has an icon, and links to its source and its issues.
- The README says how to install it from the Visual Studio Marketplace and from Open VSX.

## 0.30.0

- **Much less work in the background**: open scenes are no longer built again when a file changes that they do not use, such as a script, and not drawn again when nothing in them changed.
- When an image, font, model or shader changes, only that file is loaded again, not all the others of the scene as well.
- **Hot reload** finds out what an image is used in without reading the whole project each time.
- Removing or restoring a whole folder of images is shown in the open editors.
- Collections with many hundreds of sprites move and zoom faster: neighbors with the same image are drawn together.
- Scenes with large images take much less memory, about 300 MB for an atlas of 8192 × 8192: the page no longer keeps a second copy of what the graphics card has.
- A minute after the last visual editor is closed, the memory for its project is given back.
- Large scenes are built up to seven times faster after a change, and moving around in them takes about half the time per frame.
- Selecting in the outline of a scene with thousands of objects is instant.
- **Spine**: trying out many skins no longer fills the memory. Every combination was kept with its poses, about 20 MB for a large character.
- With several projects open, previews of one could get the answer meant for another.
- **Build and Run** pressed twice left a game behind that could not be stopped from VS Code, and **Stop** during a build did not keep the game from starting.
- Moving or renaming a file no longer saves unfinished changes in other files that an earlier move had touched.
- Text typed while Defold is working on a changed setting of an app manifest is kept.
- Helper programs that were stopped while they were starting stayed in memory until VS Code was closed.
- An interrupted first unpacking of the engine no longer keeps games from starting.

## 0.29.3

- The README has a section of its own for working with Git: comparing with the committed version and settling merge conflicts, with pictures.

## 0.29.2

- The README starts with how to set the extension up, and says which systems it was tested on: only macOS so far.
- From this version on, every version is a release on GitHub with its `.vsix` file to install.

## 0.29.1

- Comparisons and merges open in the whole width of the editor instead of splitting the window.
- Tile maps and sprites from tile sources have no thin lines at the edges of tiles any more.

## 0.29.0

- **Build and Run on Phone or Another Device…** restarts a debug build that runs there with your project, over the network. Saved files are loaded into it, and what it prints shows in the Defold output.
- **Tile sources** show the collision outline of every tile, calculated by your Defold from the collision image.
- Labels and GUI texts follow their arc when your Defold can do that (1.14.3 or newer). Selecting and clicking them goes by the arc.
- Several GUIs in one collection: what is deeper is drawn first, like in the Defold editor.
- **Merge Visually**: a node that one side added on top stays on top when the other side moved nodes. It could end up below them.
- A comparison keeps the focus when the file was opened just before. **Open as Text** and other commands could go to the other tab.

## 0.28.0

- **Forms follow your Defold**: the fields and choices come from the version that is installed and chosen for the project, so what a new version adds shows up without an update of this extension. A field that your version does not know is marked, and stays in the file until you remove it.
- **Merge Visually** also settles conflicts in `game.project` and its additional files, setting by setting and library by library, and in materials, fonts, sprites and all other files with a form.
- Spine models and Spine nodes of a GUI are drawn with the shaders and the tint of their material. Sprites whose material reads several textures are drawn with all of them. The constants of both can be tried out.
- Changing a node of a GUI template keeps overrides of fields that this Defold does not know.
- Several GUIs in one collection overlap in the same order as in the Defold editor.

## 0.27.0

- **Merge Visually** also settles conflicts in `.tpatlas`, `.tilemap` and `.tilesource`. Tiles next to each other that both sides changed are one choice; all other cells of both sides are kept.

## 0.26.0

- **Tile map editor** (`.tilemap`): brush of one or many tiles, eraser, rectangle and fill, tiles picked up from the map, mirrored and turned. One stroke is one undo step, and only the cells it touches change in the file.
- **Tile source editor** (`.tilesource`): the tiles with their collision groups, giving a group to many tiles at once, animations made from selected tiles and played.
- Comparing versions marks every tile that differs.
- A model that still uses a `.dae` file says that Defold no longer builds it.

## 0.25.0

- **New projects**: **Defold: New Defold Project…**, also in **File > New File…** and in the empty Explorer. It offers the templates, tutorials and samples of your Defold. The empty project comes from Defold itself, others are downloaded from GitHub when you choose them. Without Defold there is an empty project, too.

## 0.24.0

- **TexturePacker atlases** (`.tpatlas`) open in the atlas editor: every image cut out of its page, the pages themselves, animations with preview. Animations are made and changed here, images stay with TexturePacker. A page that does not fit its `.tpinfo` is reported.
- Images of a `.tpinfo` that names its pages by their full path are now found in scenes and GUI.
- **Add to “animation”** in the menu of images, for long atlases where dragging is a long way.
- The preview in the atlas editor is no longer cut off.
- The buttons to open and compare visually are there for `.appmanifest` files, too.

## 0.23.0

- **Spine: skins together.** Tick several skins of a `.spinescene` to see them worn at once. **Copy as Lua** gives the calls for a script.
- **Spine: bones.** The **Bones** button (`B`) shows the bones where the project's plugin puts them, with a list to find one by name.
- **Spine: `.skel`** files of Spine 4.2 are shown like `.spinejson`, everywhere.
- **Spine: second color** (tint black) of slots and animations.

## 0.22.1

- Fixed: the `.appmanifest` form did not open, because a file was missing in the package of 0.22.0.

## 0.22.0

- **`.appmanifest` form**: leave out parts of the engine and choose graphics, with the choices of the installed Defold version. Works with undo and comparing with git. Like in Defold, comments in the file are lost when a setting is changed; the form says so before.
- Settings files such as `game.project.release` or `test.project` open in the form of `game.project`.

## 0.21.0

- **`game.builds`**: named sets of settings files for the whole team. A set uses files and other sets, and can hold settings of its own, with environment variables. Choose one in **Defold: Setup**, above its name in the file, or with **Defold: Choose Build Settings**.
- Sets can be created from the `--settings` in a Makefile, and copied as arguments for Bob.

## 0.20.0

- **Several settings files in one build**, like `--settings` of Bob: choose files such as `game.project.release` in **Defold: Setup** and put them in order. Building, running, hot reload and fetching libraries use them. Sets you used before are one click away, also with **Defold: Choose Build Settings**.

## 0.19.0

- **Defold: Setup** opens in the first project: which Defold is used, whether the libraries are there, and what does not work without them.
- All installed versions of Defold are found, and each project can have its own. Open editors follow without a reload. The version is in the status bar.
- One switch opens the files of a project in the visual editors.
- If there is no Defold, the official release can be downloaded.
- Collections and game objects show the GUI of their components.

## 0.18.0

- Collision shapes have handles for their size (T).
- Renaming an image changes its name in sprites, GUI nodes and particles. Scripts and skeletons that still use the old name are listed.
- Particles in scenes and in the particle editor are drawn with the shaders of their material, and its constants can be tried out.
- Comparing forms with git marks the changed fields and steps through them.

## 0.17.0

- **Animations of models** play in scenes: select a model and choose one under **Try animation**. Nothing is written to files.
- `.model` files open with a preview: the model with its materials, its animations, a time line and different speeds.
- `default_animation` of a model suggests the names that exist.

## 0.16.0

- **Materials on models**: models are drawn with the shaders, constants and images of your materials, separately for every material of the model. Skinned models are shown in the pose of the file.
- **Try material constants**: select an object with a material of its own and play with the constants below its properties, as numbers or colors. Nothing is written to files. Materials that show nothing until a script sets their constants come to life with the first value.

## 0.15.0

- **Check for Updates** in `game.project`: shows which libraries have a newer version and updates the address with one click. New major versions are marked and left out of “Update … Libraries”. Works with GitHub, GitLab, Bitbucket and Gitea, private repositories included. Nothing is asked before you press the button.

## 0.14.0

- **Merge Visually**: a file with merge conflicts opens as two pictures, the current branch on the left and the incoming change on the right. You decide object by object; everything that does not conflict is merged by itself, down to single properties. Works for collections, game objects, GUIs, atlases, particle effects and Spine scenes.
- **Exact comparison with git**: an older version is shown with the images, templates, materials and other files of its own time.

## 0.13.0

- **Nested collections**: select an object inside a collection that the open one uses, at any depth, and set its script properties for that copy only. The change is stored in the open file, and objects with such changes stand out in the outline.
- A script below a referenced `.go` shows the properties of that object too, not only the object itself.

## 0.12.0

- **Text as in the game**: GUI texts and labels are laid out by the installed Defold and drawn with the shaders of their material, with outline, shadow and line breaks. Vector and bitmap fonts work too.
- **Materials in scenes**: sprites, tile maps and GUI nodes are drawn with the shaders of your materials. **Play** runs shaders that have a `time` constant.
- **Screen sizes**: choose a phone, a tablet or any other size in the toolbar of a GUI to see what anchors, adjust modes and layouts do there.
- Tint and sharp (nearest) filtering of materials and of `game.project` are respected.

## 0.11.0

- **Packed atlas**: “Packed” (`V`) shows the texture as the installed Defold packs it: real size, number of pages, how much of it is used, and the outline of every image. Click an image on the page to edit it.
- **Particle time line**: drag to stop an effect at a moment. The same moment always looks the same, and changes show up at once.
- **Emitter size**: the Size tool (`T`) has handles for the size of emitters.

## 0.10.0

- **Font preview**: a `.font` shows your own text, laid out by the installed Defold and drawn with the shaders of its material. It lists characters the font does not have.
- **Material preview**: a `.material` is drawn on a quad, floor, cube or sphere with its real shaders. Shader mistakes show up while you type, with the file and line. Images and constants can be tried out without changing the file.

## 0.9.0

- **Project settings**: `game.project` opens as a form, with the descriptions, defaults and choices of the installed Defold and of your extensions. Search, a filter for what the file sets, and visual comparison with git.
- **Fetch Libraries** downloads the dependencies with Defold's own tools. The form shows which ones are missing.
- **New Defold File…** in the Explorer creates a resource from the templates of Defold and of extensions.
- Tokens in library URLs are no longer written to the output.

## 0.8.0

- **Spine scenes**: `.spinescene` opens in the visual editor, with its animations and skins, a timeline, events and playback speed. Images missing from the atlas are listed.
- `.spinemodel` files open in the resource editor.
- Playing a scene always starts at the beginning of its animations.

## 0.7.0

- **Hot reload**: while a game started with **Build and Run** is running, saved files are built and loaded into it. Turn it off with `visualEditorForDefold.reloadOnSave` and use the **Hot Reload** command instead.
- Build errors show in the Problems panel, with their line.
- Builds after the first one are faster, as the builder stays loaded for three minutes.
- **Stop Game** command.
- Fixed: a library was not fetched before a build when others were already there.
- Fixed: hidden folders such as `.deps` were taken for a part of the project when building.

## 0.6.0

- **Find References in Project**: where a file, or anything in a folder, is used. Right-click it in the Explorer.
- References follow when files and folders are renamed or moved in the Explorer, in resources, scripts, shaders and `game.project`. VS Code asks first and can show a preview; undo takes back the move together with the changes.
- **Check for Broken References**: missing files, and animations that are not in their atlas or skeleton.
- Folders listed in `.defignore` are left out of the project.

## 0.5.0

- Particle effects are played in scenes, GUI and their own editor (P), simulated by the particle library of the installed Defold.
- Visual editor for `.particlefx` files: emitters and modifiers in the outline and in the view, curves with points and tangents, spread, comparison with Git.
- Fixed: images with additive, multiply or screen blending were drawn wrongly where nothing lies behind them.

## 0.4.0

- Visual editor for `.atlas` files: thumbnails, filter, animation preview with playback (P), a pivot handle, drag and drop of frames, editing several items at once, comparison with Git.
- Fixed: sprites from an atlas with a vertical pivot other than 0.5 were drawn at the wrong height in scenes.
- Fixed: images from libraries and builtins, and Spine poses calculated by the project's extension, did not reach the page in VS Code.

## 0.3.0

- Spine skeletons are drawn in scenes and GUI, with animation playback (P). They are posed by the Spine extension that `game.project` depends on.
- Fixed: files of a library could come from a former version left in `.internal/lib`.
- Animation and skin names are suggested in the properties; wrong names are reported.
- Fixed: a thin dark line around images with transparent borders.

## 0.2.0

- Visual editor for `.gui` files, with templates, layouts, layers and clipping.
- Visual comparison with the committed version.
- Labels are drawn with the project font.
- Objects can be hidden in the editor (H).
- Hidden tabs are unloaded and restored.
- Fixed: editing a file with mixed line endings rewrote every line.

## 0.1.0

First version: scene editor for `.collection` and `.go`, forms for other resources, build and run.
