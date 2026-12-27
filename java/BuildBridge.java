import com.dynamo.bob.Bob;
import com.dynamo.bob.CompileExceptionError;
import com.dynamo.bob.IProgress;
import com.dynamo.bob.IResourceScanner;
import com.dynamo.bob.MultipleCompileException;
import com.dynamo.bob.Progress;
import com.dynamo.bob.Project;
import com.dynamo.bob.TaskResult;
import com.dynamo.bob.archive.EngineVersion;
import com.dynamo.bob.fs.DefaultFileSystem;
import com.dynamo.bob.fs.FileSystemMountPoint;
import com.dynamo.bob.util.Library;
import com.dynamo.bob.fs.DefaultResource;
import com.dynamo.bob.fs.IMountPoint;
import com.dynamo.bob.fs.IResource;
import com.dynamo.bob.util.BobTempDirectory;
import java.io.DataInputStream;
import java.io.File;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Builds the content of a project again while the game runs. It stays loaded between builds,
 * because most of the time of a small build goes into starting Bob.
 *
 * Request: id, result file, project folder, output folder, binary folder, platform, files to build (one on a line, or none for all), `resolve` to
 * fetch libraries first, `engine` to build one with the native extensions of the project,
 * `fetch` to do nothing but get the libraries, `web` to make a bundle for the browser in the binary folder.
 * The result file has a line `error TAB path TAB line TAB message` for every error and `changed TAB path`
 * for every output with other content than before.
 */
public class BuildBridge {
    /**
     * Lists every folder once in a build; Bob goes through the whole project a dozen times.
     * Hidden folders and build output are no part of a project, as in the Defold editor.
     */
    static class ProjectFiles extends DefaultFileSystem {
        final Set<String> changed = Collections.synchronizedSet(new LinkedHashSet<>());
        private final Map<String, String[][]> folders = new ConcurrentHashMap<>();

        /** Notes which outputs get another content. */
        class Output extends DefaultResource {
            Output(String path) {
                super(ProjectFiles.this, path);
            }
            private void note(byte[] content) throws java.io.IOException {
                if (path.startsWith(buildDirectory + "/") && !(isFile() && Arrays.equals(getContent(), content))) changed.add(path.substring(buildDirectory.length()));
            }
            @Override
            public void setContent(byte[] content) throws java.io.IOException {
                note(content);
                super.setContent(content);
            }
            @Override
            public void setContent(java.io.InputStream stream) throws java.io.IOException {
                setContent(stream.readAllBytes());
            }
        }
        @Override
        public IResource get(String path) {
            IResource r = super.get(path);
            return r.getClass() == DefaultResource.class ? new Output(r.getPath()) : r;
        }

        /** Names of the folders and of the files in a folder; null for anything else. */
        private String[][] list(String path) {
            return folders.computeIfAbsent(path, p -> {
                List<String> dirs = new ArrayList<>();
                List<String> files = new ArrayList<>();
                try (DirectoryStream<Path> children = Files.newDirectoryStream(Path.of(rootDirectory, p))) {
                    for (Path c : children) {
                        String name = c.getFileName().toString();
                        if (!Files.isDirectory(c)) files.add(name);
                        else if (!name.startsWith(".") && !name.equals("node_modules") && !(p.isEmpty() && name.equals("build"))) dirs.add(name);
                    }
                } catch (java.nio.file.NotDirectoryException e) {
                    return new String[][] {null};
                } catch (java.io.IOException e) {
                    return new String[0][];
                }
                return new String[][] {dirs.toArray(new String[0]), files.toArray(new String[0])};
            });
        }
        private void visit(String path, IWalker walker, Collection<String> results) {
            String[][] list = list(path);
            if (list.length == 0) return;
            if (list.length == 1) {
                walker.handleFile(path, results);
                return;
            }
            if (!walker.handleDirectory(path, results)) return;
            String prefix = path.isEmpty() ? "" : path + "/";
            for (String name : list[1]) walker.handleFile(prefix + name, results);
            for (String name : list[0]) visit(prefix + name, walker, results);
        }
        /** Before 1.14.3 Bob mounts the folder of a settings file with a full path, and then finds the whole project twice. */
        boolean mounting;
        @Override
        public void addMountPoint(IMountPoint mount) throws java.io.IOException {
            if (!(mounting && mount instanceof FileSystemMountPoint)) super.addMountPoint(mount);
        }
        @Override
        public void walk(String path, IWalker walker, Collection<String> results) {
            visit(path.replace('\\', '/').replaceAll("^(\\./|/)+|/+$", "").replaceAll("^\\.$", ""), walker, results);
            for (IMountPoint m : mountPoints) m.walk(path, walker, results);
        }
    }

    static class Content extends Project {
        private final ProjectFiles files;
        private final boolean engine;
        Content(ProjectFiles files, String root, String output, boolean engine) throws Exception {
            super(BuildBridge.class.getClassLoader(), files, root, output, new BobTempDirectory());
            this.files = files;
            this.engine = engine;
        }
        @Override
        public void mount(IResourceScanner scanner, List<Library.Result> libraries) throws java.io.IOException, CompileExceptionError {
            files.mounting = true;
            try {
                super.mount(scanner, libraries);
            } finally {
                files.mounting = false;
            }
        }
        /** They are read by their full path, as the program does not run in the project, but as inputs they need the one inside it. */
        @Override
        public List<IResource> getPropertyFilesAsResources() {
            List<IResource> out = new ArrayList<>();
            for (String file : getPropertyFiles()) out.add(getResource(file.substring(getRootDirectory().length() + 1).replace('\\', '/')));
            return out;
        }
        @Override
        public void buildEngine(IProgress progress, String[] architectures, Map<String, String> options) throws CompileExceptionError, MultipleCompileException {
            // A running game keeps its engine: nothing is sent to the build server.
            if (engine) super.buildEngine(progress, architectures, options);
            else progress.close();
        }
    }

    static String text(DataInputStream in) throws Exception {
        return new String(in.readNBytes(in.readInt()), StandardCharsets.UTF_8);
    }

    static void report(List<String> out, IResource resource, int line, String message) {
        String path = resource == null ? "" : "/" + resource.getPath();
        out.add("error\t" + path + "\t" + line + "\t" + String.valueOf(message).replaceAll("\\s+", " ").trim());
    }
    static void report(List<String> out, Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof MultipleCompileException) {
                for (MultipleCompileException.Info i : ((MultipleCompileException) t).issues) report(out, i.getResource(), i.getLineNumber(), i.getMessage());
                return;
            }
            if (t instanceof CompileExceptionError && !(t.getCause() instanceof MultipleCompileException)) {
                CompileExceptionError c = (CompileExceptionError) t;
                report(out, c.getResource(), c.getLineNumber(), c.getMessage());
                return;
            }
        }
        report(out, null, 0, e.toString());
    }

    static List<String> build(String root, String output, String binaries, String platform, List<String> inputs, List<String> settings, boolean resolve, boolean engine, boolean fetchOnly, boolean web) throws Exception {
        List<String> errors = new ArrayList<>();
        ProjectFiles files = new ProjectFiles();
        Project project = new Content(files, root, output, engine);
        try {
            var setup = Bob.class.getDeclaredMethod("setupProject", Project.class, boolean.class, IProgress.class);
            setup.setAccessible(true);
            for (String file : settings) project.addPropertyFile(root + "/" + file);
            // Without inputs everything is built.
            if (!inputs.isEmpty()) project.setInputs(inputs);
            try {
                setup.invoke(null, project, resolve, Progress.discarding());
            } catch (java.lang.reflect.InvocationTargetException e) {
                throw (Exception) e.getCause();
            }
            if (fetchOnly) return errors;
            // The same options as the full build, or everything would be built again.
            project.setOption("defoldsdk", EngineVersion.sha1);
            project.setOption("root", root);
            project.setOption("output", output);
            project.setOption("binary-output", binaries);
            project.setOption("platform", platform);
            project.setOption("variant", "debug");
            project.setOption("architectures", String.join(",", project.getPlatform().getArchitectures().getDefaultArchitectures()));
            project.setOption("liveupdate", "false");
            if (web) {
                project.setOption("archive", "true");
                project.setOption("bundle-output", binaries);
                project.setOption("architectures", "wasm-web");
            }
            for (TaskResult r : project.build(Progress.discarding(), web ? new String[] {"build", "bundle"} : new String[] {"build"}))
                if (!r.isOk()) report(errors, r.getTask().input(0), r.getLineNumber(), r.getMessage() == null || r.getMessage().isEmpty() ? String.valueOf(r.getException()) : r.getMessage());
        } catch (CompileExceptionError | MultipleCompileException e) {
            report(errors, e);
        } finally {
            project.dispose();
        }
        for (String path : files.changed) errors.add("changed\t" + path);
        return errors;
    }

    public static void main(String[] args) throws Exception {
        PrintStream answers = System.out;
        // Bob writes its log to the same place.
        System.setOut(System.err);
        System.setProperty("java.awt.headless", "true");
        System.setProperty("file.encoding", "UTF-8");
        DataInputStream in = new DataInputStream(System.in);
        while (true) {
            String id;
            try {
                id = text(in);
            } catch (java.io.EOFException e) {
                return;
            }
            Path out = Path.of(text(in));
            String[] a = {text(in), text(in), text(in), text(in)};
            String inputs = text(in);
            String settings = text(in);
            boolean resolve = text(in).equals("resolve");
            String mode = text(in);
            boolean web = mode.equals("web");
            boolean engine = web || mode.equals("engine");
            try {
                Bob.init();
                Files.write(out, build(a[0], a[1], a[2], a[3], inputs.isEmpty() ? List.of() : Arrays.asList(inputs.split("\n")), settings.isEmpty() ? List.of() : Arrays.asList(settings.split("\n")), resolve, engine, mode.equals("fetch"), web), StandardCharsets.UTF_8);
                answers.println("@" + id + " ok");
            } catch (Throwable e) {
                answers.println("@" + id + " error " + String.valueOf(e).replaceAll("\\s+", " "));
                e.printStackTrace();
            }
            answers.flush();
        }
    }
}
