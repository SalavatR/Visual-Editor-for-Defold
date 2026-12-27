import com.google.protobuf.Descriptors.*;
import com.google.protobuf.Message;
import java.util.*;

/**
 * Prints the fields and values of every resource format that this Defold knows, as JSON.
 *
 * With the editor's jar on the class path: java SchemaBridge > resources/schema.json
 */
public class SchemaBridge {
    static final Map<String, Descriptor> messages = new TreeMap<>();
    static final Map<String, EnumDescriptor> enums = new TreeMap<>();

    static String q(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 32) b.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
            else b.append(c);
        }
        return b.append('"').toString();
    }
    static void add(Descriptor d) {
        if (messages.putIfAbsent(d.getFullName(), d) != null) return;
        for (FieldDescriptor f : d.getFields()) {
            if (f.getJavaType() == FieldDescriptor.JavaType.MESSAGE) add(f.getMessageType());
            if (f.getJavaType() == FieldDescriptor.JavaType.ENUM) enums.put(f.getEnumType().getFullName(), f.getEnumType());
        }
        for (Descriptor n : d.getNestedTypes()) add(n);
    }
    static String option(Message options, String name) {
        for (Map.Entry<FieldDescriptor, Object> e : options.getAllFields().entrySet())
            if (e.getKey().getName().equals(name)) return String.valueOf(e.getValue());
        return null;
    }
    public static void main(String[] a) throws Exception {
        // Versions differ in which formats they have, so look at what is there.
        List<String> names = new ArrayList<>();
        for (String path : System.getProperty("java.class.path").split(java.io.File.pathSeparator)) {
            if (!path.endsWith(".jar")) continue;
            try (java.util.zip.ZipFile zip = new java.util.zip.ZipFile(path)) {
                zip.stream().map(e -> e.getName()).filter(n -> n.matches("com/dynamo/[a-z/]*proto/[A-Za-z]+\\.class")).forEach(n -> names.add(n.substring(0, n.length() - 6).replace('/', '.')));
            }
        }
        Collections.sort(names);
        for (String name : names) {
            try {
                FileDescriptor fd = (FileDescriptor) Class.forName(name).getMethod("getDescriptor").invoke(null);
                for (Descriptor d : fd.getMessageTypes()) add(d);
            } catch (ReflectiveOperationException | LinkageError | ClassCastException e) {
                // Not a format.
            }
        }
        StringBuilder out = new StringBuilder("{\n\"messages\": {\n");
        String sep = "";
        for (Descriptor d : messages.values()) {
            out.append(sep).append(q(d.getFullName())).append(": [");
            sep = ",\n";
            String s2 = "";
            for (FieldDescriptor f : d.getFields()) {
                out.append(s2).append("\n  {\"name\":").append(q(f.getName())).append(",\"num\":").append(f.getNumber())
                   .append(",\"type\":").append(q(f.getType().name().toLowerCase(Locale.ROOT)));
                s2 = ",";
                if (f.isRepeated()) out.append(",\"repeated\":true");
                if (f.isRequired()) out.append(",\"required\":true");
                if (f.getJavaType() == FieldDescriptor.JavaType.MESSAGE) out.append(",\"ref\":").append(q(f.getMessageType().getFullName()));
                else if (f.getJavaType() == FieldDescriptor.JavaType.ENUM) {
                    out.append(",\"ref\":").append(q(f.getEnumType().getFullName()));
                    if (!f.isRepeated()) out.append(",\"default\":").append(q(((EnumValueDescriptor) f.getDefaultValue()).getName()));
                } else if (!f.isRepeated()) {
                    Object v = f.getDefaultValue();
                    if (v instanceof Boolean || v instanceof Integer || v instanceof Long) out.append(",\"default\":").append(v);
                    else if (v instanceof Float || v instanceof Double) {
                        double x = ((Number) v).doubleValue();
                        if (Double.isInfinite(x) || Double.isNaN(x)) x = 0;
                        out.append(",\"default\":").append(v instanceof Float ? Float.toString((float) x) : Double.toString(x));
                    } else if (v instanceof String) out.append(",\"default\":").append(q((String) v));
                }
                if ("true".equals(option(f.getOptions(), "resource"))) out.append(",\"resource\":true");
                if ("true".equals(option(f.getOptions(), "runtime_only"))) out.append(",\"runtime\":true");
                out.append("}");
            }
            out.append("]");
        }
        out.append("\n},\n\"enums\": {\n");
        sep = "";
        for (EnumDescriptor e : enums.values()) {
            out.append(sep).append(q(e.getFullName())).append(": [");
            sep = ",\n";
            String s2 = "";
            for (EnumValueDescriptor v : e.getValues()) {
                String dn = option(v.getOptions(), "displayName");
                out.append(s2).append("[").append(q(v.getName())).append(",").append(q(dn == null ? v.getName() : dn)).append("]");
                s2 = ",";
            }
            out.append("]");
        }
        out.append("\n}\n}\n");
        System.out.write(out.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        System.out.flush();
    }
}
