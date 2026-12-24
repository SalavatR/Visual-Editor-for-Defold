import java.io.DataInputStream;
import java.io.EOFException;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Poses skeletons with the Spine plugin that the project itself depends on, the way the Defold
 * editor does. Nothing of Spine is part of this program: the plugin's jar is on the class path.
 *
 * Reads requests from stdin: id, output file, skeleton path, skeleton, atlas, skin, animation
 * (each a length and bytes), frames per second and number of frames. Writes the poses to the file and then a line
 * "@id ok" or "@id error text". Other lines are log output of the plugin.
 */
public class SpineBridge {
  private static byte[] block(DataInputStream in) throws Exception {
    byte[] data = new byte[in.readInt()];
    in.readFully(data);
    return data;
  }
  private static String text(DataInputStream in) throws Exception {
    return new String(block(in), StandardCharsets.UTF_8);
  }

  public static void main(String[] args) throws Exception {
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
      String path = text(in);
      byte[] skeleton = block(in);
      byte[] atlas = block(in);
      String skin = text(in);
      String animation = text(in);
      float fps = in.readFloat();
      int frames = in.readInt();
      String result = "ok";
      try {
        Files.write(Path.of(out), pose(path, skeleton, atlas, skin, animation, fps, frames));
      } catch (Throwable e) {
        Throwable cause = e instanceof InvocationTargetException && e.getCause() != null ? e.getCause() : e;
        result = "error " + String.valueOf(cause).replaceAll("\\s+", " ");
      }
      System.out.print("\n@" + id + " " + result + "\n");
      System.out.flush();
    }
  }

  private static byte[] pose(String path, byte[] skeleton, byte[] atlas, String skin, String animation, float fps, int frames) throws Exception {
    Class<?> spine = Class.forName("com.dynamo.bob.pipeline.Spine");
    Class<?> pointer = Class.forName("com.dynamo.bob.pipeline.Spine$SpinePointer");
    Class<?> desc = Class.forName("com.dynamo.bob.pipeline.Spine$DrawDesc");
    Method update = spine.getMethod("SPINE_UpdateVertices", pointer, float.class, float[].class, float[].class, int.class);
    Method vertices = spine.getMethod("SPINE_GetVertexBufferByteBuffer", pointer);
    Method indices = spine.getMethod("SPINE_GetIndexBufferByteBuffer", pointer);
    Method descs = spine.getMethod("SPINE_GetDrawDescs", pointer);
    Field[] fields = { desc.getField("m_IndexStart"), desc.getField("m_IndexCount"), desc.getField("m_BlendMode") };
    int size = (Integer) spine.getMethod("SPINE_GetVertexSize").invoke(null);
    // Older versions of the plugin have no second color.
    boolean dark = java.util.Arrays.stream(Class.forName("com.dynamo.bob.pipeline.Spine$SpineVertex").getFields()).anyMatch(f -> f.getName().equals("dark_r"));
    float[] identity = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };
    float[] white = { 1, 1, 1, 1 };

    Object handle = spine.getMethod("SPINE_LoadFileFromBuffer", byte[].class, String.class, byte[].class, String.class).invoke(null, skeleton, path, atlas, "atlas");
    try {
      if (!skin.isEmpty()) spine.getMethod("SPINE_SetSkin", pointer, String.class).invoke(null, handle, skin);
      if (!animation.isEmpty()) spine.getMethod("SPINE_SetAnimation", pointer, String.class).invoke(null, handle, animation);
      java.io.ByteArrayOutputStream all = new java.io.ByteArrayOutputStream();
      all.write(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putInt(frames).putFloat(fps).array());
      for (int f = 0; f < frames; f++) {
        update.invoke(null, handle, f == 0 ? 0f : 1f / fps, identity, white, 1);
        ByteBuffer v = (ByteBuffer) vertices.invoke(null, handle);
        ByteBuffer i = (ByteBuffer) indices.invoke(null, handle);
        Object[] d = (Object[]) descs.invoke(null, handle);
        int nv = v.capacity() / size;
        int ni = i.capacity() / 4;
        ByteBuffer b = ByteBuffer.allocate(12 + nv * 44 + ni * 4 + d.length * 12).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(nv).putInt(ni).putInt(d.length);
        // x, y, z, u, v, r, g, b, a, then the dark color if there is one.
        for (int k = 0; k < nv; k++) for (int c = 0; c < 12; c++) if (c != 2) b.putFloat(c < 9 || dark ? v.getFloat(k * size + c * 4) : 0f);
        for (int k = 0; k < ni; k++) b.putInt(i.getInt(k * 4));
        for (Object o : d) for (Field field : fields) b.putInt(field.getInt(o));
        all.write(b.array());
      }
      return all.toByteArray();
    } finally {
      // Older versions only clean up through the finalizer.
      if (handle instanceof AutoCloseable) ((AutoCloseable) handle).close();
    }
  }
}
