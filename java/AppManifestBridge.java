import clojure.java.api.Clojure;
import clojure.lang.Compiler;
import clojure.lang.IFn;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Reads and changes app manifests with the code of the Defold editor: see app-manifest.clj. */
public class AppManifestBridge {
    static String text(DataInputStream in) throws Exception {
        return new String(in.readNBytes(in.readInt()), StandardCharsets.UTF_8);
    }

    static IFn load() throws Exception {
        // Parts of the editor want JavaFX while they are loaded. No window is opened.
        CountDownLatch started = new CountDownLatch(1);
        Class.forName("javafx.application.Platform").getMethod("startup", Runnable.class).invoke(null, (Runnable) started::countDown);
        started.await(20, TimeUnit.SECONDS);
        // Has to be there before its compiler.
        Clojure.var("clojure.core", "require");
        try (InputStreamReader code = new InputStreamReader(java.util.Objects.requireNonNull(AppManifestBridge.class.getResourceAsStream("/app-manifest.clj"), "app-manifest.clj is missing in the extension"), StandardCharsets.UTF_8)) {
            Compiler.load(code, "app-manifest.clj", "app-manifest.clj");
        }
        return Clojure.var("defold-studio.app-manifest", "run");
    }

    public static void main(String[] args) throws Exception {
        PrintStream print = new PrintStream(System.out, true, StandardCharsets.UTF_8);
        // The editor logs to the same place as the answers.
        System.setOut(new PrintStream(PrintStream.nullOutputStream()));
        DataInputStream in = new DataInputStream(new java.io.BufferedInputStream(System.in));
        IFn run = null;
        // It can be loaded only once: later requests tell what went wrong then.
        Throwable failure = null;
        while (true) {
            String id;
            try {
                id = text(in);
            } catch (EOFException e) {
                System.exit(0);
                return;
            }
            String out = text(in);
            String manifest = text(in);
            String key = text(in);
            String value = text(in);
            String result = "ok";
            try {
                if (failure != null) throw failure;
                if (run == null) {
                    try {
                        run = load();
                    } catch (Throwable e) {
                        throw failure = e;
                    }
                }
                Files.writeString(Path.of(out), (String) run.invoke(manifest, key, value));
            } catch (Throwable e) {
                Throwable cause = e;
                while (cause.getCause() != null) cause = cause.getCause();
                result = "error " + (cause.getMessage() == null ? cause.toString() : cause.getMessage()).replaceAll("\\s+", " ").trim();
            }
            print.print("\n@" + id + " " + result + "\n");
            print.flush();
        }
    }
}
