import com.defold.extension.pipeline.texture.TextureCompression;
import com.defold.extension.pipeline.texture.TextureCompressorASTC;
import com.defold.extension.pipeline.texture.TextureCompressorBasisU;
import com.defold.extension.pipeline.texture.TextureCompressorUncompressed;
import com.dynamo.bob.pipeline.AtlasUtil;
import com.dynamo.bob.pipeline.TexcLibraryJni;
import com.dynamo.bob.pipeline.TextureGenerator;
import com.dynamo.bob.textureset.TextureSetGenerator.TextureSetResult;
import com.dynamo.bob.util.TextureUtil;
import com.dynamo.gamesys.proto.AtlasProto.Atlas;
import com.dynamo.gamesys.proto.AtlasProto.AtlasImage;
import com.dynamo.gamesys.proto.TextureSetProto.SpriteGeometry;
import com.dynamo.gamesys.proto.TextureSetProto.TextureSet;
import com.dynamo.graphics.proto.Graphics.PlatformProfile;
import com.dynamo.graphics.proto.Graphics.TextureFormatAlternative;
import com.dynamo.graphics.proto.Graphics.TextureImage;
import com.dynamo.graphics.proto.Graphics.TextureProfile;
import com.dynamo.graphics.proto.Graphics.TextureProfiles;
import com.google.protobuf.TextFormat;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageOutputStream;

/**
 * Packs an atlas with the packer of the installed Defold, the way a build does, and shows what is
 * left of its pages after the compression of a texture profile.
 *
 * Request: id, result file, "pack", atlas text, number of images, and for each its path in the project
 * and the file to read. The result has the pages as PNG, and the outline of every image on them.
 * Or: id, result file, "compress", texture profiles, name of the profile, number of its platform and of
 * the format there, number of pages, and their pictures. The result has, for each page, the size of
 * the texture, its bytes with all mipmaps, and the picture that is seen in the end.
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
            // Everything is read before anything can fail: the next request starts right after it.
            boolean packs = text(in).equals("pack");
            String source = text(in), profile = packs ? "" : text(in);
            int platform = packs ? 0 : in.readInt(), format = packs ? 0 : in.readInt();
            Map<String, String> files = new HashMap<>();
            List<byte[]> pages = new ArrayList<>();
            for (int n = in.readInt(); n > 0; n--) {
                if (packs) files.put(text(in), text(in));
                else pages.add(in.readNBytes(in.readInt()));
            }
            String result = "ok";
            try {
                Files.write(Path.of(file), packs ? pack(source, files) : compress(source, profile, platform, format, pages));
            } catch (OutOfMemoryError e) {
                result = "error The images are too large for this";
            } catch (LinkageError e) {
                result = "error The installed Defold is too old for this";
            } catch (Throwable e) {
                result = "error " + String.valueOf(e.getMessage() != null ? e.getMessage() : e).replaceAll("\\s+", " ");
            }
            System.out.print("\n@" + id + " " + result + "\n");
            System.out.flush();
        }
    }

    private static byte[] compress(String text, String name, int platform, int format, List<byte[]> pages) throws Exception {
        if (!registered) {
            TextureCompression.registerCompressor(new TextureCompressorUncompressed());
            TextureCompression.registerCompressor(new TextureCompressorBasisU());
            TextureCompression.registerCompressor(new TextureCompressorASTC());
            registered = true;
        }
        // Somebody works on this computer.
        TextureGenerator.maxThreads = Math.max(1, Runtime.getRuntime().availableProcessors() / 2);
        TextureProfiles.Builder all = TextureProfiles.newBuilder();
        TextFormat.Parser.newBuilder().setAllowUnknownFields(true).build().merge(text, all);
        TextureProfile whole = all.getProfilesList().stream().filter(p -> p.getName().equals(name)).findFirst().orElseThrow(() -> new Exception("There is no profile " + name));
        PlatformProfile target = whole.getPlatforms(platform);
        TextureFormatAlternative wanted = target.getFormats(format);
        // A build would silently take another one.
        if (!wanted.getCompressor().isEmpty() && TextureCompression.getCompressor(wanted.getCompressor()) == null)
            throw new Exception("The compressor " + wanted.getCompressor() + " is not part of Defold and cannot be shown");
        TextureProfile profile = whole.toBuilder().clearPlatforms().addPlatforms(target.toBuilder().clearFormats().addFormats(wanted)).build();

        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(pages.size());
        for (byte[] page : pages) {
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(page));
            if (image == null) throw new Exception("The picture of the page cannot be read");
            TextureGenerator.GenerateResult made = TextureUtil.createMultiPageTexture(List.of(image), TextureImage.Type.TYPE_2D, profile, true);
            TextureImage.Image texture = made.textureImage.getAlternatives(0);
            int size = 0;
            for (byte[] level : made.imageDatas) size += level.length;
            out.writeInt(texture.getWidth());
            out.writeInt(texture.getHeight());
            out.writeInt(size);
            put(out, png(picture(texture, made.imageDatas.get(0), target.getPremultiplyAlpha())));
        }
        return bytes.toByteArray();
    }
    private static boolean registered;

    /** Textures are upside down. The colors of most are multiplied with their opacity, which a PNG is not. */
    private static BufferedImage picture(TextureImage.Image texture, byte[] data, boolean multiplied) throws Exception {
        int w = texture.getWidth(), h = texture.getHeight();
        byte[] rgba = pixels(texture, data, w, h);
        int[] argb = new int[w * h];
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            int i = (y * w + x) * 4, a = rgba[i + 3] & 255;
            int color = a << 24;
            for (int c = 0; c < 3; c++) {
                int v = rgba[i + c] & 255;
                if (multiplied && a > 0) v = Math.min(255, (v * 255 + a / 2) / a);
                color |= v << 16 - 8 * c;
            }
            argb[(h - 1 - y) * w + x] = color;
        }
        BufferedImage image = new BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB);
        image.setRGB(0, 0, w, h, argb, 0, w);
        return image;
    }
    /** The largest mipmap as R, G, B, A. */
    private static byte[] pixels(TextureImage.Image texture, byte[] data, int w, int h) throws Exception {
        String format = texture.getFormat().name().replace("TEXTURE_FORMAT_", "");
        Matcher astc = Pattern.compile("RGBA_ASTC_(\\d+)X(\\d+)", Pattern.CASE_INSENSITIVE).matcher(format);
        if (astc.matches()) return Astc.decode(data, Integer.parseInt(astc.group(1)), Integer.parseInt(astc.group(2)), w, h);
        if (texture.getCompressionType() == TextureImage.CompressionType.COMPRESSION_TYPE_BASIS_UASTC) return basis(data, w, h, !format.contains("RGBA"));
        byte[] out = new byte[w * h * 4];
        int step = switch (format) {
            case "LUMINANCE" -> 1;
            case "LUMINANCE_ALPHA", "RGB_16BPP", "RGBA_16BPP" -> 2;
            case "RGB" -> 3;
            case "RGBA" -> 4;
            default -> 0;
        };
        if (step == 0 || data.length < w * h * step || texture.getCompressionType() != TextureImage.CompressionType.COMPRESSION_TYPE_DEFAULT)
            throw new Exception("Textures in the format " + format + " cannot be shown");
        for (int i = 0; i < w * h; i++) {
            int[] p = new int[4];
            for (int k = 0; k < step; k++) p[k] = data[i * step + k] & 255;
            int word = p[1] << 8 | p[0];
            int[] c = switch (format) {
                case "LUMINANCE" -> new int[]{p[0], p[0], p[0], 255};
                case "LUMINANCE_ALPHA" -> new int[]{p[0], p[0], p[0], p[1]};
                case "RGB_16BPP" -> new int[]{(word >> 11) * 255 / 31, (word >> 5 & 63) * 255 / 63, (word & 31) * 255 / 31, 255};
                case "RGBA_16BPP" -> new int[]{(word >> 12) * 17, (word >> 8 & 15) * 17, (word >> 4 & 15) * 17, (word & 15) * 17};
                case "RGB" -> new int[]{p[0], p[1], p[2], 255};
                default -> p;
            };
            for (int k = 0; k < 4; k++) out[i * 4 + k] = (byte) c[k];
        }
        return out;
    }
    /** Defold can only read KTX2 files, and those hold the same blocks as the .basis files that it writes. */
    private static byte[] basis(byte[] file, int w, int h, boolean opaque) throws Exception {
        ByteBuffer in = ByteBuffer.wrap(file).order(ByteOrder.LITTLE_ENDIAN);
        // Byte 20 tells the kind of blocks, and at 65 is where the pictures are described.
        if (file.length < 100 || file[0] != 's' || file[1] != 'B' || file[20] != 1) throw new Exception("This kind of BasisU texture cannot be shown");
        int about = in.getInt(65), from = in.getInt(about + 13), length = in.getInt(about + 17);
        int describe = 4 + 24 + 16, start = 80 + 24, at = (start + describe + 15) / 16 * 16;
        ByteBuffer out = ByteBuffer.allocate(at + length).order(ByteOrder.LITTLE_ENDIAN);
        out.put(new byte[]{(byte) 0xab, 'K', 'T', 'X', ' ', '2', '0', (byte) 0xbb, '\r', '\n', 0x1a, '\n'});
        for (int v : new int[]{0, 1, w, h, 0, 0, 1, 1, 0, start, describe, 0, 0}) out.putInt(v);
        out.putLong(0).putLong(0).putLong(at).putLong(length).putLong(length);
        out.putInt(describe).putInt(0).putShort((short) 2).putShort((short) 40);
        out.put((byte) 166).put((byte) 1).put((byte) 1).put((byte) 0).put((byte) 3).put((byte) 3).put(new byte[2]).put((byte) 16).put(new byte[7]);
        out.putShort((short) 0).put((byte) 127).put((byte) (opaque ? 0 : 3)).putInt(0).putInt(0).putInt(-1);
        out.position(at).put(file, from, length);
        try (TexcLibraryJni.Ktx2Texture texture = TexcLibraryJni.LoadKtx2(out.array())) {
            byte[] p = texture.decodeMip(0);
            int step = p.length / (w * h);
            if (step == 4) return p;
            byte[] full = new byte[w * h * 4];
            for (int i = 0; i < w * h; i++) for (int k = 0; k < 4; k++) full[i * 4 + k] = k < step ? p[i * step + k] : (byte) 255;
            return full;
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
