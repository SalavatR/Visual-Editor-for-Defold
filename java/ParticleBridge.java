import com.defold.libs.ParticleLibrary.*;
import com.dynamo.particle.proto.Particle;
import com.dynamo.proto.DdfMath;
import com.google.protobuf.TextFormat;
import com.sun.jna.Native;
import com.sun.jna.NativeLibrary;
import com.sun.jna.Pointer;
import com.sun.jna.Structure;
import com.sun.jna.ptr.IntByReference;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.nio.Buffer;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.IntBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Simulates particles with the engine's own library, which comes with the installed Defold editor.
 * Nothing of Defold is part of this program: its jar is on the class path.
 *
 * Argument: path of the particle library. Reads requests from stdin: id, output file, name of the
 * simulation, .particlefx text, animations of the emitters (each a length and bytes), particle
 * limit, frame to start at, number of frames, frames per second. Writes the frames to the file and
 * then a line "@id ok" or "@id error text". A simulation goes on where it was if the text is the same.
 */
public class ParticleBridge {
  /** The functions used here. Not the class in the jar: loading that one unpacks the whole editor. */
  static class Lib {
    static native Pointer Particle_NewPrototype(Buffer data, int size);
    static native void Particle_DeletePrototype(Pointer prototype);
    static native Pointer Particle_CreateContext(int emitters, int particles);
    static native void Particle_DestroyContext(Pointer context);
    static native Pointer Particle_CreateInstance(Pointer context, Pointer prototype, Pointer data);
    static native void Particle_DestroyInstance(Pointer context, Pointer instance);
    static native void Particle_StartInstance(Pointer context, Pointer instance);
    static native void Particle_ResetInstance(Pointer context, Pointer instance);
    static native boolean Particle_IsSleeping(Pointer context, Pointer instance);
    static native void Particle_Update(Pointer context, float dt, FetchResourcesCallback fetch);
    static native int Particle_GenerateVertexData(Pointer context, Pointer instance, int emitter, VertexAttributeInfos infos, Vector4 color, Buffer out, int size, IntByReference written);
    static native void Particle_SetTileSource(Pointer prototype, int emitter, Pointer source);
    static native int Particle_GetVertexBufferSize(int particles, int stride);
  }
  /** x y z w, u v, r g b a as bytes: what the standard particle material gets. */
  private static final int STRIDE = 28;
  private static final int POSITION = 2, TEXCOORD = 3, COLOR = 5, VEC2 = 2, VEC4 = 4, UNSIGNED_BYTE = 2, FLOAT = 7, WORLD = 1;

  /** Newer versions have fields that older ones lack. */
  private static void set(Object o, String field, Object value) throws IllegalAccessException {
    try {
      o.getClass().getField(field).set(o, value);
    } catch (NoSuchFieldException e) {
      // Not needed in this version.
    }
  }

  static class Animation {
    int playback, fps, count;
    boolean flipX, flipY;
    int width, height;
    FloatBuffer coords, dims;
    IntBuffer zeros, indices;

    Animation(DataInputStream in) throws Exception {
      count = in.readInt();
      playback = in.readInt();
      fps = in.readInt();
      flipX = in.readInt() != 0;
      flipY = in.readInt() != 0;
      if (count == 0) return;
      coords = direct(count * 8 * 4).asFloatBuffer();
      dims = direct(count * 2 * 4).asFloatBuffer();
      zeros = direct(count * 4).asIntBuffer();
      indices = direct(count * 4).asIntBuffer();
      for (int i = 0; i < count; i++) {
        float w = in.readFloat(), h = in.readFloat();
        if (i == 0) {
          width = Math.round(w);
          height = Math.round(h);
        }
        dims.put(w).put(h);
        indices.put(i);
        // Bottom left, top left, top right, bottom right. Frame i covers u from 2i to 2i + 1, so
        // that the page can tell which image it is without knowing how Defold packs them.
        float u = 2 * i;
        coords.put(new float[] { u, 1, u, 0, u + 1, 0, u + 1, 1 });
      }
      coords.rewind();
      dims.rewind();
      indices.rewind();
    }
  }

  private static ByteBuffer direct(int size) {
    return ByteBuffer.allocateDirect(size).order(ByteOrder.nativeOrder());
  }

  static class Simulation {
    final byte[] key;
    final Animation[] animations;
    Pointer context, prototype, instance;
    final ByteBuffer vertices;
    final VertexAttributeInfos infos;
    final Structure[] attributes;
    final FetchResourcesCallback fetch;
    int frame;

    Simulation(byte[] key, Particle.ParticleFX fx, byte[] spec, int limit) throws Exception {
      this.key = key;
      int emitters = fx.getEmittersCount();
      DataInputStream in = new DataInputStream(new ByteArrayInputStream(spec));
      animations = new Animation[emitters];
      for (int i = 0; i < emitters; i++) animations[i] = new Animation(in);

      VertexAttributeInfo first = new VertexAttributeInfo();
      attributes = first.toArray(3);
      int[][] layout = { { POSITION, FLOAT, VEC4, 4 }, { TEXCOORD, FLOAT, VEC2, 2 }, { COLOR, UNSIGNED_BYTE, VEC4, 4 } };
      int semantics = 0;
      for (int i = 0; i < 3; i++) {
        VertexAttributeInfo a = (VertexAttributeInfo) attributes[i];
        set(a, "nameHash", (long) (i + 1));
        set(a, "semanticType", layout[i][0]);
        set(a, "dataType", layout[i][1]);
        set(a, "vectorType", layout[i][2]);
        set(a, "stepFunction", 0);
        set(a, "coordinateSpace", WORLD);
        set(a, "valuePtr", Pointer.NULL);
        set(a, "valueVectorType", layout[i][2]);
        set(a, "elementCount", layout[i][3]);
        set(a, "normalize", i == 2);
        a.write();
        semantics |= 1 << layout[i][0];
      }
      infos = new VertexAttributeInfos();
      set(infos, "infos", attributes[0].getPointer());
      set(infos, "numInfos", 3);
      set(infos, "vertexStride", STRIDE);
      try {
        ((int[]) infos.getClass().getField("semanticFlags").get(infos))[0] = semantics;
      } catch (NoSuchFieldException e) {
        // Older version.
      }
      set(infos, "structSize", infos.size());

      fetch = (params, out) -> {
        try {
          Animation a = animations[params.emitterIndex];
          if (a.count == 0) return FetchResourcesResult.FETCH_RESOURCES_NOT_FOUND;
          AnimationData d = out.animationData;
          d.texture = new Pointer(params.emitterIndex + 1);
          d.texCoords = a.coords;
          d.texDims = a.dims;
          d.pageIndices = a.zeros;
          d.frameIndices = a.indices;
          d.playback = a.playback;
          d.tileWidth = a.width;
          d.tileHeight = a.height;
          d.startTile = 0;
          d.endTile = a.count;
          d.fps = a.fps;
          d.hFlip = a.flipX ? 1 : 0;
          d.vFlip = a.flipY ? 1 : 0;
          d.structSize = d.size();
          out.material = Pointer.NULL;
          return FetchResourcesResult.FETCH_RESOURCES_OK;
        } catch (Throwable e) {
          return FetchResourcesResult.FETCH_RESOURCES_NOT_FOUND;
        }
      };
      // The library keeps no reference to the data after reading it.
      byte[] data = withGlobalModifiers(fx).toByteArray();
      ByteBuffer buffer = direct(data.length);
      buffer.put(data).rewind();
      context = Lib.Particle_CreateContext(Math.max(1, emitters), limit);
      prototype = Lib.Particle_NewPrototype(buffer, data.length);
      if (prototype == null) {
        Lib.Particle_DestroyContext(context);
        throw new Exception("Defold cannot read this particle effect");
      }
      for (int i = 0; i < emitters; i++) Lib.Particle_SetTileSource(prototype, i, new Pointer(i + 1));
      instance = Lib.Particle_CreateInstance(context, prototype, Pointer.NULL);
      Lib.Particle_StartInstance(context, instance);
      vertices = direct(Math.max(STRIDE, Lib.Particle_GetVertexBufferSize(limit, STRIDE)));
    }
    void close() {
      Lib.Particle_DestroyInstance(context, instance);
      Lib.Particle_DestroyContext(context);
      Lib.Particle_DeletePrototype(prototype);
    }
    /** Back to the start with the same random numbers: a moment looks the same every time. */
    void rewind() {
      Lib.Particle_ResetInstance(context, instance);
      Lib.Particle_StartInstance(context, instance);
      frame = 0;
    }
    boolean over() {
      return Lib.Particle_IsSleeping(context, instance);
    }
    void step(float dt) {
      Lib.Particle_Update(context, dt, fetch);
      frame++;
    }
    void write(ByteArrayOutputStream out) {
      IntByReference written = new IntByReference(0);
      Vector4 white = new Vector4(1, 1, 1, 1);
      for (int e = 0; e < animations.length; e++) {
        vertices.clear();
        written.setValue(0);
        if (animations[e].count > 0) Lib.Particle_GenerateVertexData(context, instance, e, infos, white, vertices, vertices.capacity(), written);
        int particles = written.getValue() / (STRIDE * 6);
        ByteBuffer b = ByteBuffer.allocate(4 + particles * 84).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(particles);
        for (int p = 0; p < particles; p++) {
          int at = p * STRIDE * 6;
          // Two triangles: corners 0, 1, 2 and 2, 4, 0.
          for (int corner : new int[] { 0, 1, 2, 4 }) {
            int v = at + corner * STRIDE;
            b.putFloat(vertices.getFloat(v)).putFloat(vertices.getFloat(v + 4)).putFloat(vertices.getFloat(v + 8)).putFloat(vertices.getFloat(v + 16)).putFloat(vertices.getFloat(v + 20));
          }
          for (int c = 0; c < 4; c++) b.put(vertices.get(at + 24 + c));
        }
        out.write(b.array(), 0, b.capacity());
      }
    }
  }

  // ---- modifiers of the whole effect belong to every emitter, as in Defold's own build

  private static float[] multiply(float[] a, float[] b) {
    return new float[] {
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    };
  }
  static Particle.ParticleFX withGlobalModifiers(Particle.ParticleFX fx) {
    Particle.ParticleFX.Builder out = fx.toBuilder().clearModifiers();
    for (Particle.Emitter.Builder e : out.getEmittersBuilderList()) {
      // Values for custom materials, which are not shown here.
      e.clearAttributes();
      DdfMath.Quat r = e.getRotation();
      DdfMath.Point3 p = e.getPosition();
      float[] back = { -r.getX(), -r.getY(), -r.getZ(), r.getW() };
      float[] turn = { r.getX(), r.getY(), r.getZ(), r.getW() };
      for (Particle.Modifier m : fx.getModifiersList()) {
        DdfMath.Point3 mp = m.getPosition();
        DdfMath.Quat mr = m.getRotation();
        float[] at = multiply(multiply(back, new float[] { mp.getX() - p.getX(), mp.getY() - p.getY(), mp.getZ() - p.getZ(), 0 }), turn);
        float[] q = multiply(back, new float[] { mr.getX(), mr.getY(), mr.getZ(), mr.getW() });
        e.addModifiers(m.toBuilder()
          .setPosition(mp.toBuilder().setX(at[0]).setY(at[1]).setZ(at[2]))
          .setRotation(mr.toBuilder().setX(q[0]).setY(q[1]).setZ(q[2]).setW(q[3])));
      }
    }
    return out.build();
  }

  // ---- requests

  private static final Map<String, Simulation> simulations = new LinkedHashMap<>(16, 0.75f, true);

  private static byte[] run(String name, byte[] text, byte[] spec, int limit, int start, int frames, float fps) throws Exception {
    byte[] key = java.security.MessageDigest.getInstance("SHA-1").digest(ByteBuffer.allocate(text.length + spec.length + 8).put(text).put(spec).putInt(limit).putFloat(fps).array());
    Simulation s = simulations.get(name);
    if (s == null || !java.util.Arrays.equals(s.key, key)) {
      if (s != null) simulations.remove(name).close();
      Particle.ParticleFX.Builder fx = Particle.ParticleFX.newBuilder();
      TextFormat.Parser.newBuilder().setAllowUnknownFields(true).build().merge(new String(text, StandardCharsets.UTF_8), fx);
      s = new Simulation(key, fx.build(), spec, limit);
      simulations.put(name, s);
    }
    if (s.frame != start) {
      if (s.frame > start) s.rewind();
      // An effect that has ended starts over, as in the Defold editor.
      while (s.frame < start && !s.over()) s.step(1 / fps);
      if (s.frame < start) s.rewind();
    }
    int first = s.frame;
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    int count = 0;
    while (count < frames && !s.over()) {
      s.step(1 / fps);
      s.write(out);
      count++;
    }
    byte[] head = ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN).putInt(first).putInt(count).putInt(s.animations.length).putInt(s.over() ? 1 : 0).array();
    Iterator<Simulation> old = simulations.values().iterator();
    while (simulations.size() > 48) {
      old.next().close();
      old.remove();
      old = simulations.values().iterator();
    }
    byte[] all = new byte[16 + out.size()];
    System.arraycopy(head, 0, all, 0, 16);
    System.arraycopy(out.toByteArray(), 0, all, 16, out.size());
    return all;
  }

  private static byte[] block(DataInputStream in) throws Exception {
    byte[] data = new byte[in.readInt()];
    in.readFully(data);
    return data;
  }

  public static void main(String[] args) throws Exception {
    DataInputStream in = new DataInputStream(new java.io.BufferedInputStream(System.in));
    Throwable broken = null;
    try {
      Native.register(Lib.class, NativeLibrary.getInstance(args[0]));
    } catch (Throwable e) {
      broken = e;
    }
    while (true) {
      String id;
      try {
        id = new String(block(in), StandardCharsets.UTF_8);
      } catch (EOFException e) {
        System.exit(0);
        return;
      }
      Path out = Path.of(new String(block(in), StandardCharsets.UTF_8));
      String name = new String(block(in), StandardCharsets.UTF_8);
      byte[] text = block(in);
      byte[] spec = block(in);
      int limit = in.readInt(), start = in.readInt(), frames = in.readInt();
      float fps = in.readFloat();
      String result = "ok";
      try {
        if (broken != null) throw broken;
        Files.write(out, run(name, text, spec, limit, start, frames, fps));
      } catch (Throwable e) {
        result = "error " + String.valueOf(e.getMessage() != null ? e.getMessage() : e).replaceAll("\\s+", " ");
      }
      System.out.print("\n@" + id + " " + result + "\n");
      System.out.flush();
    }
  }
}
