import com.dynamo.bob.pipeline.AtlasUtil;
import com.dynamo.bob.textureset.TextureSetGenerator.TextureSetResult;
import com.dynamo.gamesys.proto.AtlasProto.Atlas;
import com.dynamo.gamesys.proto.AtlasProto.AtlasImage;
import com.dynamo.gamesys.proto.TextureSetProto.SpriteGeometry;
import com.dynamo.gamesys.proto.TextureSetProto.TextureSet;
import com.google.protobuf.TextFormat;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageOutputStream;

/**
 * Packs an atlas with the packer of the installed Defold, the way a build does.
 *
 * Request: id, result file, atlas text, number of images, and for each its path in the project and
 * the file to read. The result has the pages as PNG, and the outline of every image on them.
 */
public class AtlasBridge {
    private static String text(DataInputStream in) throws Exception {
        byte[] data = new byte[in.readInt()];
        in.readFully(data);
        return new String(data, StandardCharsets.UTF_8);
    }
    private static void put(DataOutputStream out, byte[] data) throws Exception {
        out.writeInt(data.length);
        out.write(data);
    }

    public static void main(String[] args) throws Exception {
        // Images go through memory: no files of our own in the system's temporary folder.
        ImageIO.setUseCache(false);
        DataInputStream in = new DataInputStream(new java.io.BufferedInputStream(System.in));
        while (true) {
            String id;
            try {
                id = text(in);
            } catch (EOFException e) {
                System.exit(0);
                return;
            }
            String file = text(in);
            String atlas = text(in);
            Map<String, String> files = new HashMap<>();
            for (int n = in.readInt(); n > 0; n--) files.put(text(in), text(in));
            String result = "ok";
            try {
                Files.write(Path.of(file), pack(atlas, files));
            } catch (OutOfMemoryError e) {
                result = "error The images are too large to pack here";
            } catch (Throwable e) {
                result = "error " + String.valueOf(e.getMessage() != null ? e.getMessage() : e).replaceAll("\\s+", " ");
            }
            System.out.print("\n@" + id + " " + result + "\n");
            System.out.flush();
        }
    }

    private static byte[] png(BufferedImage image) throws Exception {
        ImageWriter writer = ImageIO.getImageWritersByFormatName("png").next();
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ImageOutputStream stream = ImageIO.createImageOutputStream(bytes)) {
            ImageWriteParam p = writer.getDefaultWriteParam();
            // Only needed for a moment: fast rather than small.
            p.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
            p.setCompressionQuality(0.9f);
            writer.setOutput(stream);
            writer.write(null, new IIOImage(image, null, null), p);
        } finally {
            writer.dispose();
        }
        return bytes.toByteArray();
    }

    private static byte[] pack(String text, Map<String, String> files) throws Exception {
        Atlas.Builder builder = Atlas.newBuilder();
        // The project may be made for a newer version of Defold.
        TextFormat.Parser.newBuilder().setAllowUnknownFields(true).build().merge(text, builder);
        Atlas atlas = builder.build();
        TextureSetResult packed = AtlasUtil.generateTextureSet(atlas, files::get);
        TextureSet set = packed.builder.setTexture("").buildPartial();
        // The outlines come in this order.
        AtlasUtil.PathTransformer name = path -> {
            try {
                return AtlasUtil.replaceStrings(atlas.getRenamePatterns(), path.replaceAll("^.*/", "").replaceAll("\\.[^.]*$", ""));
            } catch (Exception e) {
                return path;
            }
        };
        List<AtlasImage> images = AtlasUtil.collectImages(null, atlas, name);

        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(packed.images.size());
        for (BufferedImage page : packed.images) {
            out.writeInt(page.getWidth());
            out.writeInt(page.getHeight());
            put(out, png(page));
        }
        int count = Math.min(images.size(), set.getGeometriesCount());
        out.writeInt(count);
        for (int i = 0; i < count; i++) {
            SpriteGeometry g = set.getGeometries(i);
            put(out, images.get(i).getImage().getBytes(StandardCharsets.UTF_8));
            out.writeInt(i < set.getPageIndicesCount() ? set.getPageIndices(i) : 0);
            out.writeInt(g.getRotated() ? 1 : 0);
            out.writeInt(g.getUvsCount());
            for (float uv : g.getUvsList()) out.writeFloat(uv);
        }
        return bytes.toByteArray();
    }
}
