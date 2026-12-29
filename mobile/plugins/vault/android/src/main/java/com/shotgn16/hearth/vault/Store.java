package com.shotgn16.hearth.vault;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Hearth's database on this phone, in encrypted pieces (AES-256-GCM). Only changed pieces are written.
 *
 * Every save makes a new numbered index ("m12") naming the pieces it needs ("c3-12" is piece 3, written by save 12).
 * The previous save stays complete until the one after it, so losing power half-way always leaves a good copy.
 * (Plain Java with nothing from Android, so it can be tested on a computer. The iPhone's Store.swift is the same.)
 */
final class Store {

    private final File dir;
    private final byte[] key;
    private long save = 0;             // the save in use: 0 = nothing saved yet
    private int size = 0;
    private long[] pieces = new long[0];   // which save wrote each piece

    Store(File dir, byte[] dataKey) throws IOException {
        this.dir = dir;
        this.key = derive(dataKey, "hearth:store:v1");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("The phone's storage isn't available.");
        open();
    }

    static byte[] derive(byte[] key, String label) {
        try {
            Mac m = Mac.getInstance("HmacSHA256");
            m.init(new SecretKeySpec(key, "HmacSHA256"));
            return m.doFinal(label.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    static byte[] seal(byte[] key, String name, byte[] data) throws GeneralSecurityException {
        byte[] iv = new byte[12];
        new SecureRandom().nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));      // a piece can't be passed off as another one
        byte[] sealed = c.doFinal(data);
        byte[] out = Arrays.copyOf(iv, 12 + sealed.length);
        System.arraycopy(sealed, 0, out, 12, sealed.length);
        return out;
    }

    static byte[] unseal(byte[] key, String name, byte[] data) throws GeneralSecurityException {
        if (data.length < 28) throw new GeneralSecurityException("too short");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, data, 0, 12));
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return c.doFinal(data, 12, data.length - 12);
    }

    int size() {
        return size;
    }

    int count() {
        return pieces.length;
    }

    private static String piece(int i, long save) {
        return "c" + i + "-" + save;
    }

    private long[] saves() {
        String[] names = dir.list((d, n) -> n.matches("m\\d+"));
        long[] out = names == null ? new long[0] : Arrays.stream(names).mapToLong((n) -> Long.parseLong(n.substring(1))).toArray();
        Arrays.sort(out);
        return out;
    }

    /** Use the newest save that is complete. */
    private void open() throws IOException {
        long[] all = saves();
        for (int k = all.length - 1; k >= 0; k--) {
            if (load(all[k])) return;
        }
        if (all.length > 0) throw new IOException("The saved data can't be opened. Restore your latest backup.");
    }

    private boolean load(long number) {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(unseal(key, "m" + number, read(new File(dir, "m" + number)))))) {
            int total = in.readInt();
            long[] p = new long[in.readInt()];
            for (int i = 0; i < p.length; i++) {
                p[i] = in.readLong();
                unseal(key, piece(i, p[i]), read(new File(dir, piece(i, p[i]))));
            }
            save = number;
            size = total;
            pieces = p;
            return true;
        } catch (IOException | GeneralSecurityException e) {
            return false;
        }
    }

    byte[] read(int i) throws IOException {
        try {
            return unseal(key, piece(i, pieces[i]), read(new File(dir, piece(i, pieces[i]))));
        } catch (GeneralSecurityException e) {
            throw new IOException("The saved data can't be opened. Restore your latest backup.");
        }
    }

    /** Save the changed pieces of a database that is now newSize bytes long, in `count` pieces. */
    void commit(int newSize, int count, Map<Integer, byte[]> changed) throws IOException {
        long number = save + 1;
        long[] next = Arrays.copyOf(pieces, count);
        try {
            for (Map.Entry<Integer, byte[]> e : changed.entrySet()) {
                next[e.getKey()] = number;
                write(new File(dir, piece(e.getKey(), number)), seal(key, piece(e.getKey(), number), e.getValue()));
            }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (DataOutputStream out = new DataOutputStream(bytes)) {
                out.writeInt(newSize);
                out.writeInt(count);
                for (long p : next) {
                    if (p == 0) throw new IOException("Part of the data is missing.");
                    out.writeLong(p);
                }
            }
            File tmp = new File(dir, "saving");
            write(tmp, seal(key, "m" + number, bytes.toByteArray()));
            if (!tmp.renameTo(new File(dir, "m" + number))) throw new IOException("The phone's storage refused the change.");
        } catch (GeneralSecurityException e) {
            throw new IOException(e);
        }
        long[] previous = pieces;
        long before = save;
        save = number;
        size = newSize;
        pieces = next;
        tidy(before, previous);
    }

    /** Remove everything that neither this save nor the one before it needs. */
    private void tidy(long before, long[] previous) {
        Set<String> keep = new HashSet<>();
        keep.add("m" + save);
        keep.add("m" + before);
        for (int i = 0; i < pieces.length; i++) keep.add(piece(i, pieces[i]));
        for (int i = 0; i < previous.length; i++) keep.add(piece(i, previous[i]));
        String[] names = dir.list();
        if (names == null) return;
        for (String n : names) if (n.matches("(m\\d+|c\\d+-\\d+|saving)") && !keep.contains(n)) new File(dir, n).delete();
    }

    static byte[] read(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int off = 0;
            int n;
            while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n;
            if (off != b.length) throw new IOException("The file is incomplete.");
            return b;
        }
    }

    static void write(File f, byte[] data) throws IOException {
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(data);
            out.getFD().sync();
        }
    }
}
