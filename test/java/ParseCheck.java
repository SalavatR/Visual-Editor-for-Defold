import com.google.protobuf.Descriptors.*;
import com.google.protobuf.DynamicMessage;
import com.google.protobuf.TextFormat;
import java.nio.file.*;
import java.util.*;

/** Reads texts with the formats of the Defold on the class path. Arguments: a folder with files named `type@anything`. */
public class ParseCheck {
    static final Map<String, Descriptor> types = new HashMap<>();
    static void add(Descriptor d) {
        if (types.putIfAbsent(d.getFullName(), d) == null) for (Descriptor n : d.getNestedTypes()) add(n);
    }
    public static void main(String[] a) throws Exception {
        String jar = System.getProperty("java.class.path");
        try (java.util.zip.ZipFile zip = new java.util.zip.ZipFile(jar)) {
            for (var e : Collections.list(zip.entries())) {
                if (!e.getName().matches("com/dynamo/[a-z/]*proto/[A-Za-z]+\\.class")) continue;
                try {
                    Object fd = Class.forName(e.getName().replace('/', '.').replaceAll("\\.class$", "")).getMethod("getDescriptor").invoke(null);
                    for (Descriptor d : ((FileDescriptor) fd).getMessageTypes()) add(d);
                } catch (ReflectiveOperationException | LinkageError | ClassCastException x) { }
            }
        }
        int ok = 0;
        try (DirectoryStream<Path> files = Files.newDirectoryStream(Path.of(a[0]))) {
            for (Path p : files) {
                String name = p.getFileName().toString();
                DynamicMessage.Builder b = DynamicMessage.newBuilder(types.get(name.substring(0, name.indexOf('@'))));
                try {
                    TextFormat.merge(Files.readString(p), b);
                    if (!b.isInitialized()) throw new Exception("missing " + b.getInitializationErrorString());
                    ok++;
                } catch (Exception x) {
                    System.out.println("FAILED " + name + ": " + x.getMessage());
                }
            }
        }
        System.out.println("read " + ok);
    }
}
