import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.function.Function;
import java.util.stream.Stream;
import java.util.zip.CRC32;
import java.util.zip.DeflaterInputStream;
import java.util.zip.InflaterInputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;
import org.luaj.vm2.Globals;
import org.luaj.vm2.LuaError;
import org.luaj.vm2.LuaString;
import org.luaj.vm2.LuaTable;
import org.luaj.vm2.LuaValue;
import org.luaj.vm2.Varargs;
import org.luaj.vm2.lib.VarArgFunction;
import org.luaj.vm2.lib.jse.JsePlatform;

/**
 * Runs editor scripts with the Lua engine that the Defold editor uses. It runs in the folder of the project.
 *
 * It first reads two texts: the program editor.lua and a JSON text with facts. After that, texts come in, each one a request;
 * a text with `?` in front goes out for a question, whose answer is the next text that comes in, and one with `=` for the result.
 */
public class ScriptBridge {
    static DataInputStream in;
    static DataOutputStream out;

    static LuaString read() throws java.io.IOException {
        return LuaString.valueOf(in.readNBytes(in.readInt()));
    }
    static void write(char kind, LuaString text) throws java.io.IOException {
        out.writeInt(text.m_length + 1);
        out.writeByte(kind);
        out.write(text.m_bytes, text.m_offset, text.m_length);
        out.flush();
    }

    interface Body {
        Varargs run(Varargs a) throws Exception;
    }
    static LuaValue function(Body body) {
        return new VarArgFunction() {
            @Override
            public Varargs invoke(Varargs a) {
                try {
                    return body.run(a);
                } catch (LuaError e) {
                    throw e;
                } catch (FileAlreadyExistsException e) {
                    throw new LuaError("This is already there: " + e.getMessage());
                } catch (Exception e) {
                    throw new LuaError(String.valueOf(e.getMessage() == null ? e : e.getMessage()));
                }
            }
        };
    }
    static byte[] bytes(LuaValue v) {
        LuaString s = v.checkstring();
        byte[] b = new byte[s.m_length];
        s.copyInto(0, b, 0, b.length);
        return b;
    }
    static Path path(LuaValue v) {
        return Path.of(v.checkjstring()).toAbsolutePath().normalize();
    }

    static void pack(LuaValue output, LuaTable list) throws Exception {
        Path target = path(output);
        if (target.getParent() != null) Files.createDirectories(target.getParent());
        try (ZipOutputStream zip = new ZipOutputStream(Files.newOutputStream(target))) {
            for (int i = 1; i <= list.length(); i++) {
                LuaValue e = list.get(i);
                Path from = path(e.get("from"));
                String to = e.get("to").checkjstring().replace('\\', '/');
                boolean stored = e.get("stored").toboolean();
                zip.setLevel(e.get("level").checkint());
                List<Path> files;
                try (Stream<Path> walk = Files.walk(from)) {
                    files = walk.filter(p -> Files.isRegularFile(p) && !p.equals(target)).sorted().toList();
                }
                for (Path file : files) {
                    String inside = from.relativize(file).toString().replace(File.separatorChar, '/');
                    String name = Path.of(to).resolve(inside).normalize().toString().replace(File.separatorChar, '/');
                    ZipEntry entry = new ZipEntry(name);
                    entry.setTime(Files.getLastModifiedTime(file).toMillis());
                    if (stored) {
                        CRC32 crc = new CRC32();
                        byte[] buffer = new byte[1 << 16];
                        try (InputStream s = Files.newInputStream(file)) {
                            for (int n; (n = s.read(buffer)) > 0; ) crc.update(buffer, 0, n);
                        }
                        entry.setMethod(ZipEntry.STORED);
                        entry.setSize(Files.size(file));
                        entry.setCrc(crc.getValue());
                    }
                    zip.putNextEntry(entry);
                    Files.copy(file, zip);
                    zip.closeEntry();
                }
            }
        }
    }

    static void unpack(LuaValue archive, LuaValue to, String conflict, LuaValue paths) throws Exception {
        Path target = path(to);
        try (ZipFile zip = new ZipFile(path(archive).toFile())) {
            List<ZipEntry> chosen = new ArrayList<>();
            for (ZipEntry e : (Iterable<ZipEntry>) () -> (java.util.Iterator<ZipEntry>) zip.entries().asIterator()) {
                boolean wanted = paths.isnil();
                for (int i = 1; !wanted && i <= paths.length(); i++) {
                    String p = paths.get(i).checkjstring();
                    wanted = e.getName().equals(p) || e.getName().startsWith(p + "/");
                }
                if (wanted && !e.isDirectory()) chosen.add(e);
            }
            for (ZipEntry e : chosen) {
                Path file = target.resolve(e.getName()).normalize();
                if (!file.startsWith(target)) throw new LuaError("The archive has a file outside of its folder: " + e.getName());
                if (conflict.equals("error") && Files.exists(file)) throw new FileAlreadyExistsException(file.toString());
            }
            for (ZipEntry e : chosen) {
                Path file = target.resolve(e.getName()).normalize();
                if (conflict.equals("skip") && Files.exists(file)) continue;
                Files.createDirectories(file.getParent());
                try (InputStream s = zip.getInputStream(e)) {
                    Files.copy(s, file, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
    }

    static BufferedImage image(LuaValue v) {
        return (BufferedImage) v.checkuserdata(BufferedImage.class);
    }

    static LuaTable natives(LuaValue info) {
        LuaTable t = new LuaTable();
        t.set("info", info);
        t.set("host", function(a -> {
            write('?', a.checkstring(1));
            return read();
        }));
        t.set("wrap", function(a -> LuaValue.userdataOf(a.checktable(1), a.checktable(2))));
        t.set("unwrap", function(a -> (LuaValue) a.arg(1).checkuserdata(LuaTable.class)));
        t.set("base64", function(a -> LuaString.valueOf(Base64.getEncoder().encode(bytes(a.arg(1))))));
        t.set("unbase64", function(a -> LuaString.valueOf(Base64.getDecoder().decode(bytes(a.arg(1))))));
        t.set("deflate", function(a -> LuaString.valueOf(new DeflaterInputStream(new ByteArrayInputStream(bytes(a.arg(1)))).readAllBytes())));
        t.set("inflate", function(a -> LuaString.valueOf(new InflaterInputStream(new ByteArrayInputStream(bytes(a.arg(1)))).readAllBytes())));
        t.set("zip_pack", function(a -> {
            pack(a.arg(1), a.checktable(2));
            return LuaValue.NONE;
        }));
        t.set("zip_unpack", function(a -> {
            unpack(a.arg(1), a.arg(2), a.checkjstring(3), a.arg(4));
            return LuaValue.NONE;
        }));
        t.set("image_load", function(a -> {
            BufferedImage i = javax.imageio.ImageIO.read(path(a.arg(1)).toFile());
            if (i == null) throw new LuaError("This is not an image that can be read: " + a.checkjstring(1));
            return LuaValue.userdataOf(i);
        }));
        t.set("image_size", function(a -> LuaValue.varargsOf(LuaValue.valueOf(image(a.arg(1)).getWidth()), LuaValue.valueOf(image(a.arg(1)).getHeight()))));
        t.set("image_pixel", function(a -> {
            int c = image(a.arg(1)).getRGB(a.checkint(2) - 1, a.checkint(3) - 1);
            Function<Integer, LuaValue> part = shift -> LuaValue.valueOf(((c >> shift) & 255) / 255.0);
            return LuaValue.varargsOf(new LuaValue[] {part.apply(16), part.apply(8), part.apply(0), part.apply(24)});
        }));
        return t;
    }

    public static void main(String[] args) throws Exception {
        in = new DataInputStream(System.in);
        out = new DataOutputStream(new java.io.BufferedOutputStream(System.out));
        // What scripts print goes where people see it, and never between the answers.
        PrintStream print = new PrintStream(System.err, true, StandardCharsets.UTF_8);
        System.setOut(print);
        System.setErr(print);
        System.setIn(InputStream.nullInputStream());
        Globals globals = JsePlatform.standardGlobals();
        globals.set("luajava", LuaValue.NIL);
        // A script must not end the program for the others.
        globals.get("os").set("exit", function(a -> {
            throw new LuaError("os.exit cannot be used in editor scripts");
        }));
        LuaString program = read();
        LuaValue call = globals.load(new ByteArrayInputStream(bytes(program)), "@editor.lua", "t", globals).call(natives(read()));
        while (true) {
            LuaString request;
            try {
                request = read();
            } catch (java.io.EOFException e) {
                return;
            }
            write('=', call.call(request).checkstring());
        }
    }
}
