import com.dynamo.bob.tile.ConvexHull;
import com.dynamo.bob.tile.TileSetUtil;
import java.awt.image.BufferedImage;
import javax.imageio.ImageIO;
import com.dynamo.bob.font.BMFont;
import com.dynamo.bob.font.FontRenderer;
import com.dynamo.bob.font.FontStyles;
import com.dynamo.bob.font.Fontc;
import com.dynamo.bob.pipeline.ShaderProgramBuilderEditor;
import com.dynamo.bob.pipeline.Shaderc;
import com.dynamo.bob.util.MurmurHash;
import com.dynamo.font.proto.GlyphBankProto.GlyphBank;
import com.dynamo.graphics.proto.Graphics.ShaderDesc;
import com.dynamo.render.proto.Font.CompiledStyle;
import com.dynamo.render.proto.Font.FontDesc;
import com.dynamo.render.proto.Font.FontTextureFormat;
import com.google.protobuf.TextFormat;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import java.util.stream.IntStream;

/**
 * Prepares previews with the tools of the installed Defold: shaders for WebGL, and text the way
 * the engine lays it out.
 *
 * Request: id, result file, then `shader`, path, source, `vp` or `fp`, number of atlas pages,
 * or `text`, font file path, font description, font file, image path, image, text, width, scale,
 * twelve floats for the colors of face, outline and shadow, name of the style that the text starts
 * with, 1 if the text has markup, and 1 if the shaders draw gradients,
 * or `texts`, font file path, font description, font file, image path, image, number of texts, and
 * for each: text, width, height, leading, tracking, font size, 1 to break lines, horizontal and
 * vertical alignment, and the colors.
 */
public class PreviewBridge {
    private static byte[] block(DataInputStream in) throws Exception {
        byte[] data = new byte[in.readInt()];
        in.readFully(data);
        return data;
    }
    private static String text(DataInputStream in) throws Exception {
        return new String(block(in), StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws Exception {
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
            String out = text(in);
            String result = "ok";
            // Read all of a request first, so that a failure leaves the stream at the next one.
            String kind = text(in);
            boolean shader = kind.equals("shader");
            String path = text(in);
            String source = text(in);
            try {
                if (shader) {
                    boolean vertex = text(in).equals("vp");
                    int pages = in.readInt();
                    Files.write(Path.of(out), shader(path, source, vertex, pages));
                } else if (kind.equals("hulls")) {
                    byte[] image = block(in);
                    int[] tile = {in.readInt(), in.readInt(), in.readInt(), in.readInt()};
                    Files.write(Path.of(out), hulls(path, image, tile[0], tile[1], tile[2], tile[3]));
                } else {
                    byte[] font = block(in);
                    String imagePath = text(in);
                    byte[] image = block(in);
                    if (kind.equals("texts")) {
                        Item[] items = new Item[in.readInt()];
                        for (int i = 0; i < items.length; i++) items[i] = new Item(in);
                        Files.write(Path.of(out), layoutAll(path, source, font, imagePath, image, items));
                    } else {
                        String text = text(in);
                        float width = in.readFloat();
                        float scale = in.readFloat();
                        float[][] colors = colors(in);
                        String style = text(in);
                        boolean markup = in.readInt() == 1, effects = in.readInt() == 1;
                        Files.write(Path.of(out), layout(path, source, font, imagePath, image, text, width, scale, colors, style, markup, effects));
                    }
                }
            } catch (Throwable e) {
                Throwable cause = e instanceof InvocationTargetException && e.getCause() != null ? e.getCause() : e;
                String message = cause.getMessage();
                // Compilers answer with several lines; they go through the one line of the answer.
                result = "error " + (message == null ? cause.toString() : message).trim().replace("\r", "").replace('\n', (char) 0x1e);
            }
            java.io.PrintStream print = new java.io.PrintStream(System.out, true, StandardCharsets.UTF_8);
            print.print("\n@" + id + " " + result + "\n");
            print.flush();
        }
    }

    private static byte[] shader(String path, String source, boolean vertex, int pages) throws Exception {
        return ShaderProgramBuilderEditor.buildGLSLVariantTextureArray(path, source,
            vertex ? ShaderDesc.ShaderType.SHADER_TYPE_VERTEX : ShaderDesc.ShaderType.SHADER_TYPE_FRAGMENT, ShaderDesc.Language.LANGUAGE_GLES_SM300, pages,
            Shaderc.ShaderPrecision.SHADER_PRECISION_HIGHP, Shaderc.ShaderPrecision.SHADER_PRECISION_HIGHP).source.getBytes(StandardCharsets.UTF_8);
    }

    /** What the builder makes of the description; older versions take it as it is. */
    private static FontDesc effective(FontDesc desc) throws Exception {
        try {
            Method m = Class.forName("com.dynamo.bob.pipeline.FontBuilder").getDeclaredMethod("getEffectiveFontDesc", FontDesc.class);
            m.setAccessible(true);
            return (FontDesc) m.invoke(null, desc);
        } catch (NoSuchMethodException e) {
            return desc;
        }
    }
    /** Older versions have this for the whole project only. */
    private static boolean runtime(FontDesc desc) {
        var field = desc.getDescriptorForType().findFieldByName("runtime");
        return field != null && (Boolean) desc.getField(field);
    }
    private static boolean knowsVectors() {
        try {
            FontRenderer.Params.class.getField("vector");
            return true;
        } catch (NoSuchFieldException e) {
            return false;
        }
    }
    private static byte[] bytes(ByteBuffer b) {
        if (b == null) return new byte[0];
        ByteBuffer copy = b.duplicate();
        copy.rewind();
        byte[] data = new byte[copy.remaining()];
        copy.get(data);
        return data;
    }
    private static Fontc.EditorFontMap compile(FontDesc desc, byte[] font, String imagePath, byte[] image) throws Exception {
        return new Fontc().compileForEditor(new ByteArrayInputStream(font), desc, image.length > 0 ? imagePath : null, image.length > 0 ? new ByteArrayInputStream(image) : null);
    }

    private static float[][] colors(DataInputStream in) throws Exception {
        float[][] colors = new float[3][4];
        for (float[] c : colors) for (int i = 0; i < 4; i++) c[i] = in.readFloat();
        return colors;
    }

    /** The collision outline of every tile: how many tiles, and for each how many points and x, y of each from its bottom left. */
    private static byte[] hulls(String path, byte[] file, int width, int height, int margin, int spacing) throws Exception {
        BufferedImage read = ImageIO.read(new ByteArrayInputStream(file));
        if (read == null) throw new Exception(path + " is not an image");
        BufferedImage image = new BufferedImage(read.getWidth(), read.getHeight(), BufferedImage.TYPE_4BYTE_ABGR);
        java.awt.Graphics2D g = image.createGraphics();
        g.setComposite(java.awt.AlphaComposite.Src);
        g.drawImage(read, 0, 0, null);
        g.dispose();
        TileSetUtil.ConvexHulls all = TileSetUtil.calculateConvexHulls(image.getAlphaRaster(), 16, image.getWidth(), image.getHeight(), width, height, margin, spacing);
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(result);
        out.writeInt(all.hulls.length);
        for (ConvexHull hull : all.hulls) {
            out.writeInt(hull.getCount());
            for (int i = 0; i < hull.getCount() * 2; i++) out.writeFloat(all.points[hull.getIndex() * 2 + i]);
        }
        return result.toByteArray();
    }

    /** One text of a scene, in the box of its node. */
    private static class Item {
        final String text;
        final float width, height, leading, tracking, size, arcRadius, arcAngle;
        final boolean lineBreak;
        final int align, vertical;
        final float[][] colors;

        Item(DataInputStream in) throws Exception {
            text = text(in);
            width = in.readFloat();
            height = in.readFloat();
            leading = in.readFloat();
            tracking = in.readFloat();
            size = in.readFloat();
            arcRadius = in.readFloat();
            arcAngle = in.readFloat();
            lineBreak = in.readInt() == 1;
            align = in.readInt();
            vertical = in.readInt();
            colors = colors(in);
        }
    }

    /** Text along an arc came with Defold 1.14.3. */
    private static final boolean ARCS = knowsArcs();

    private static boolean knowsArcs() {
        try {
            FontRenderer.Properties.class.getField("arcAngle");
            return true;
        } catch (NoSuchFieldException e) {
            return false;
        }
    }
    /** Rich text came with Defold 1.14. */
    private static final boolean MARKUP = knowsMarkup();

    private static boolean knowsMarkup() {
        try {
            FontRenderer.class.getMethod("setMarkup", String.class);
            FontRenderer.Properties.class.getField("useGpuEffects");
            return true;
        } catch (ReflectiveOperationException e) {
            return false;
        }
    }
    /** Sets the arc, and the width that the text takes on it. */
    private static void bend(FontRenderer renderer, FontRenderer.Properties q, Item item, String text) throws Exception {
        Class<?> c = FontRenderer.Properties.class;
        c.getField("arcRadius").setFloat(q, item.arcRadius);
        c.getField("arcAngle").setFloat(q, item.arcAngle);
        renderer.setProperties(q);
        FontRenderer.Layout size = renderer.measure(text, item.lineBreak, item.width, item.leading, item.tracking);
        q.width = FontRenderer.Layout.class.getField("layoutWidth").getFloat(size);
    }
    /** Left, bottom, right and top of a text on an arc. */
    private static float[] arcBounds(FontRenderer renderer) throws Exception {
        Object arc = FontRenderer.class.getMethod("getArc").invoke(renderer);
        if (arc == null) return null;
        List<?> min = (List<?>) arc.getClass().getField("min").get(arc);
        List<?> max = (List<?>) arc.getClass().getField("max").get(arc);
        return new float[] {(Float) min.get(0), (Float) min.get(1), (Float) max.get(0), (Float) max.get(1)};
    }

    /** A font that is ready to lay out text. */
    private static class Font {
        FontDesc desc;
        GlyphBank bank;
        boolean vector;
        /** Null when every glyph of the font file can be used. */
        Set<Integer> known;
        FontRenderer.Params p;
        FontRenderer renderer;
    }
    /** The last fonts: preparing one takes much longer than using it. */
    private static final LinkedHashMap<String, Font> FONTS = new LinkedHashMap<>(16, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(java.util.Map.Entry<String, Font> e) {
            if (size() <= 6) return false;
            e.getValue().renderer.close();
            return true;
        }
    };

    private static Font open(String path, String description, byte[] font, String imagePath, byte[] image) throws Exception {
        FontDesc.Builder builder = FontDesc.newBuilder();
        // The project may be made for a newer version of Defold.
        TextFormat.Parser.newBuilder().setAllowUnknownFields(true).build().merge(description, builder);
        boolean bitmap = path.toLowerCase().endsWith(".fnt");
        if (bitmap && builder.getSize() == 0) {
            BMFont bm = new BMFont();
            bm.parse(new ByteArrayInputStream(font));
            builder.setSize(Math.max(1, Math.round(Math.abs(bm.size))));
        }
        Font f = new Font();
        FontDesc desc = f.desc = effective(builder.build());
        Fontc.EditorFontMap map = compile(desc, font, imagePath, image);
        GlyphBank bank = f.bank = map.glyphBank;
        boolean vector = f.vector = knowsVectors() && !bitmap && desc.getVectorFontMode().name().equals("VECTOR_FONT_MODE_VECTOR");
        if (!runtime(desc) || bitmap) {
            f.known = new HashSet<>();
            for (var g : bank.getGlyphsList()) f.known.add((int) g.getCharacter());
        }

        FontRenderer.Params p = f.p = new FontRenderer.Params();
        p.size = desc.getSize();
        p.cacheWidth = map.fontMap.getCacheWidth();
        p.cacheHeight = map.fontMap.getCacheHeight();
        p.cacheCellPadding = (int) bank.getGlyphPadding();
        p.sdfSpread = Fontc.GetFontMapSdfSpread(desc);
        p.sdfOutline = Fontc.GetFontMapSdfOutline(desc);
        p.sdfShadow = Fontc.GetFontMapSdfShadow(desc);
        p.outlineWidth = desc.getOutlineWidth();
        p.shadowBlur = desc.getShadowBlur();
        p.shadowX = desc.getShadowX();
        p.shadowY = desc.getShadowY();
        p.layerMask = map.fontMap.getLayerMask();
        p.outputBitmap = !bitmap && desc.getOutputFormat() == FontTextureFormat.TYPE_BITMAP;
        p.antialias = desc.getAntialias() != 0;
        p.hasOutline = desc.getOutlineWidth() > 0 && desc.getOutlineAlpha() > 0;
        p.hasShadow = (p.layerMask & 4) != 0 || (!vector && desc.getShadowBlur() > 0);
        if (vector) p.vector = true;

        if (bitmap) {
            FontRenderer.GlyphBankGlyph[] glyphs = bank.getGlyphsList().stream().map(g -> new FontRenderer.GlyphBankGlyph((int) g.getCharacter(), (float) g.getWidth(), (float) g.getAdvance(),
                (float) g.getLeftBearing(), (float) g.getAscent(), (float) g.getDescent(), (int) g.getGlyphDataOffset(), (int) g.getGlyphDataSize())).toArray(FontRenderer.GlyphBankGlyph[]::new);
            f.renderer = new FontRenderer(path, new FontRenderer.GlyphBank(glyphs, bank.getGlyphData().toByteArray(), (int) bank.getGlyphPadding(), (int) bank.getGlyphChannels(), bank.getMaxAscent(), bank.getMaxDescent()), p);
        } else f.renderer = new FontRenderer(path, font, p);
        for (CompiledStyle s : FontStyles.compileStyles(desc)) f.renderer.setStyle(s.getNameHash(), FontStyles.toNativeStyle(s));
        return f;
    }
    /** What the font can show of a text. The rest goes to `missing`. */
    private static String filter(String text, Set<Integer> known, StringBuilder missing) {
        StringBuilder shown = new StringBuilder();
        text.codePoints().forEach(c -> {
            if (c == '\n' || c == '\r' || c == 0x200b || known.contains(c)) shown.appendCodePoint(c);
            else if (missing.indexOf(Character.toString(c)) < 0) missing.appendCodePoint(c);
        });
        return shown.toString();
    }
    private static FontRenderer.Properties properties(FontDesc desc, float[][] colors) {
        FontRenderer.Properties q = new FontRenderer.Properties();
        q.baseStyle = MurmurHash.hash64("default");
        q.useBaseStyle = true;
        q.faceColor = colors[0].clone();
        for (int i = 0; i < 4; i++) q.faceColor[i] *= desc.getAlpha();
        q.outlineColor = colors[1];
        q.shadowColor = colors[2];
        q.baseShadowAlpha = desc.getShadowAlpha();
        return q;
    }
    private static byte[] vertices(FontRenderer renderer, FontRenderer.VertexBufferRequirements need) {
        if (need.byteCount == 0) return new byte[0];
        ByteBuffer b = ByteBuffer.allocateDirect(need.byteCount).order(ByteOrder.nativeOrder());
        renderer.getVertices(new float[] {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}, b, need);
        return bytes(b);
    }
    private static void textures(DataOutputStream out, FontRenderer renderer, boolean vector) throws Exception {
        FontRenderer.Texture atlas = renderer.generateTexture(0);
        FontRenderer.Texture[] vectors = vector ? renderer.getVectorTextures(0) : new FontRenderer.Texture[0];
        out.writeInt(1 + vectors.length);
        for (int i = 0; i <= vectors.length; i++) {
            FontRenderer.Texture t = i == 0 ? atlas : vectors[i - 1];
            byte[] pixels = bytes(t.pixels);
            int height = t.height;
            // Most of the atlas is empty.
            if (i == 0 && t.height > 0 && pixels.length % t.height == 0) {
                int row = pixels.length / t.height;
                int end = pixels.length;
                while (end > 0 && pixels[end - 1] == 0) end--;
                height = row > 0 ? (end + row - 1) / row : 0;
                pixels = Arrays.copyOf(pixels, height * row);
            }
            for (int n : new int[] {t.x, t.y, t.width, height, t.channels, pixels.length}) out.writeInt(n);
            out.write(pixels);
        }
    }

    /** Every text of a scene that uses one font. They share a glyph atlas, as in the game. */
    private static byte[] layoutAll(String path, String description, byte[] font, String imagePath, byte[] image, Item[] items) throws Exception {
        String key = String.join("\n", path, description, imagePath, font.length + " " + Arrays.hashCode(font), image.length + " " + Arrays.hashCode(image));
        Font f = FONTS.get(key);
        if (f == null) FONTS.put(key, f = open(path, description, font, imagePath, image));
        FontRenderer renderer = f.renderer;
        StringBuilder missing = new StringBuilder();
        FontRenderer.Properties[] looks = new FontRenderer.Properties[items.length];
        String[] texts = new String[items.length];
        FontRenderer.VertexBufferRequirements[] needs = new FontRenderer.VertexBufferRequirements[items.length];
        renderer.beginBatch();
        // First all glyphs, so that the atlas does not change any more while the texts are laid out.
        for (int i = 0; i < items.length; i++) {
            Item item = items[i];
            FontRenderer.Properties q = looks[i] = properties(f.desc, item.colors);
            q.lineBreak = item.lineBreak;
            q.width = item.width;
            q.height = item.height;
            q.leading = item.leading;
            q.tracking = item.tracking;
            q.align = item.align;
            q.verticalAlign = item.vertical;
            q.sdfScale = 1;
            if (f.vector) q.fontSize = item.size;
            texts[i] = f.known == null ? item.text : filter(item.text, f.known, missing);
            if (ARCS && item.arcAngle > 0) bend(renderer, q, item, texts[i]);
            renderer.setProperties(q);
            renderer.setText(texts[i]);
            renderer.generateTexture(0);
            needs[i] = renderer.getVertexBufferRequirements();
        }
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(result);
        for (int n : new int[] {f.vector ? 1 : 0, f.p.cacheWidth, f.p.cacheHeight, items.length}) out.writeInt(n);
        byte[] m = missing.toString().getBytes(StandardCharsets.UTF_8);
        out.writeInt(m.length);
        out.write(m);
        for (int i = 0; i < items.length; i++) {
            renderer.setProperties(looks[i]);
            renderer.setText(texts[i]);
            byte[] v = vertices(renderer, needs[i]);
            float[] arc = ARCS && items[i].arcAngle > 0 ? arcBounds(renderer) : null;
            out.writeInt(needs[i].vertexCount);
            out.writeInt(v.length);
            out.write(v);
            out.writeInt(arc == null ? 0 : 1);
            if (arc != null) for (float n : arc) out.writeFloat(n);
        }
        textures(out, renderer, f.vector);
        return result.toByteArray();
    }

    /** One text of the font preview, with the numbers shown below it. */
    private static byte[] layout(String path, String description, byte[] font, String imagePath, byte[] image, String text, float width, float scale, float[][] colors, String style, boolean markup, boolean effects) throws Exception {
        Font f = open(path, description, font, imagePath, image);
        FontDesc desc = f.desc;
        Set<Integer> known = f.known;
        if (known == null) {
            // Fonts made while the game runs have every glyph of the file.
            known = new HashSet<>();
            for (var g : compile(desc.toBuilder().setAllChars(false).setCharacters(text.isEmpty() ? " " : text).build(), font, imagePath, image).glyphBank.getGlyphsList()) known.add((int) g.getCharacter());
        }
        StringBuilder missing = new StringBuilder();
        String shown = null, problem = "";
        if (markup && MARKUP) {
            FontRenderer.MarkupParseResult parsed = FontRenderer.parseMarkup(text);
            if (parsed.error == null) {
                filter(new String(parsed.document.text, 0, parsed.document.text.length), known, missing);
                shown = missing.length() == 0 ? text : FontRenderer.filterMarkup(text, IntStream.concat(IntStream.of('\n', '\r', 0x200b), known.stream().mapToInt(c -> c)).distinct().toArray());
                // The game leaves them out, too.
                String look = desc.getStylesList().stream().filter(d -> d.getName().equals(style)).map(d -> d.getMarkup()).findFirst().orElse("");
                for (String layer : new String[] {"outline", "shadow"})
                    if ((f.p.layerMask & (layer.equals("outline") ? 2 : 4)) == 0 && (look.contains("<" + layer) || Arrays.stream(parsed.document.nodes).anyMatch(n -> layer.equals(n.tag))))
                        problem += (problem.isEmpty() ? "" : "\n") + "<" + layer + "> is not drawn, because " + (path.toLowerCase().endsWith(".fnt") ? "bitmap fonts from .fnt files do not support it." : "this font has no " + layer + ". It needs the render mode Multi Layer, and " + (layer.equals("outline") ? "an outline width and alpha." : "a shadow alpha."));
            } else problem = parsed.error.message;
        }
        // Without markup, and with a mistake in it, the text is shown as it is written.
        boolean plain = shown == null;
        if (plain) shown = filter(text, known, missing);
        try (FontRenderer renderer = f.renderer) {
            FontRenderer.Properties q = properties(desc, colors);
            q.lineBreak = width > 0;
            q.width = width > 0 ? width : Float.MAX_VALUE;
            q.leading = 1;
            q.sdfScale = scale;
            q.baseStyle = MurmurHash.hash64(style);
            if (MARKUP) q.useGpuEffects = effects;
            renderer.setProperties(q);
            FontRenderer.Layout size = plain ? renderer.measure(shown, q.lineBreak, q.width, 1, 0) : renderer.measureMarkup(shown, q.lineBreak, q.width, 1, 0);
            q.height = size.maxAscent;
            renderer.setProperties(q);
            renderer.beginBatch();
            if (plain) renderer.setText(shown);
            else renderer.setMarkup(shown);
            renderer.generateTexture(0);
            FontRenderer.VertexBufferRequirements need = renderer.getVertexBufferRequirements();
            byte[] v = vertices(renderer, need);

            ByteArrayOutputStream result = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(result);
            for (float n : new float[] {size.width, size.height, size.maxAscent, size.maxDescent, desc.getSize()}) out.writeFloat(n);
            for (int i : new int[] {size.lineCount, f.bank.getGlyphsCount(), f.vector ? 1 : 0, f.p.cacheWidth, f.p.cacheHeight, need.vertexCount, need.byteCount}) out.writeInt(i);
            byte[] m = missing.toString().getBytes(StandardCharsets.UTF_8);
            out.writeInt(m.length);
            out.write(m);
            out.write(v);
            textures(out, renderer, f.vector);
            // Gradients, for the shaders.
            FontRenderer.Texture gradients = MARKUP && effects ? renderer.getEffectTexture() : null;
            byte[] pixels = gradients == null ? new byte[0] : bytes(gradients.pixels);
            for (int n : pixels.length == 0 ? new int[] {0, 0, 0, 0, 4, 0} : new int[] {0, 0, gradients.width, gradients.height, gradients.channels, pixels.length}) out.writeInt(n);
            out.write(pixels);
            byte[] p = problem.getBytes(StandardCharsets.UTF_8);
            out.writeInt(p.length);
            out.write(p);
            List<String> styles = MARKUP ? FontStyles.compileStyles(desc).stream().map(CompiledStyle::getName).toList() : List.of();
            out.writeInt(styles.size());
            for (String s : styles) {
                byte[] name = s.getBytes(StandardCharsets.UTF_8);
                out.writeInt(name.length);
                out.write(name);
            }
            return result.toByteArray();
        }
    }
}
