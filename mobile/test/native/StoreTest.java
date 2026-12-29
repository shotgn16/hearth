package com.shotgn16.hearth.vault;

import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Random;

/** The phone's encrypted storage, on a computer: java StoreTest (see run.sh). */
public final class StoreTest {

    static int failures = 0;

    static void ok(boolean good, String what) {
        System.out.println((good ? "  ✓ " : "  ✗ ") + what);
        if (!good) failures++;
    }

    static byte[] all(Store s) throws Exception {
        byte[] out = new byte[s.size()];
        for (int i = 0, at = 0; i < s.count(); i++) {
            byte[] p = s.read(i);
            System.arraycopy(p, 0, out, at, p.length);
            at += p.length;
        }
        return out;
    }

    static final int PIECE = 65536;

    static void save(Store s, byte[] was, byte[] now) throws Exception {
        Map<Integer, byte[]> changed = new HashMap<>();
        int n = (now.length + PIECE - 1) / PIECE;
        for (int i = 0; i < n; i++) {
            byte[] a = Arrays.copyOfRange(now, i * PIECE, Math.min(now.length, (i + 1) * PIECE));
            byte[] b = i * PIECE < was.length ? Arrays.copyOfRange(was, i * PIECE, Math.min(was.length, (i + 1) * PIECE)) : null;
            if (!Arrays.equals(a, b)) changed.put(i, a);
        }
        s.commit(now.length, n, changed);
    }

    public static void main(String[] a) throws Exception {
        File dir = Files.createTempDirectory("vault").toFile();
        byte[] key = new byte[32];
        Random rnd = new Random(7);
        rnd.nextBytes(key);
        Store s = new Store(dir, key);
        byte[] now = new byte[0];
        for (int round = 0; round < 200; round++) {       // grows, shrinks and changes
            byte[] next = Arrays.copyOf(now, 4096 * (1 + rnd.nextInt(120)));
            for (int k = 0; k < 5; k++) next[rnd.nextInt(next.length)] = (byte) rnd.nextInt();
            System.arraycopy("ZEBRA-MARKER".getBytes(), 0, next, 100, 12);
            save(s, now, next);
            now = next;
            if (round % 20 == 0) s = new Store(dir, key);
        }
        ok(Arrays.equals(all(new Store(dir, key)), now), "200 saves come back exactly");
        boolean readable = false;
        for (File f : dir.listFiles()) if (new String(Files.readAllBytes(f.toPath()), "ISO-8859-1").contains("ZEBRA")) readable = true;
        ok(!readable, "nothing readable in the files");
        ok(dir.list().length < 25, "old pieces are tidied away (" + dir.list().length + " files)");

        byte[] before = now;
        byte[] after = now.clone();
        after[5] ^= 1;
        after[after.length - 1] ^= 1;
        save(s, before, after);
        long newest = Arrays.stream(dir.list()).filter((n) -> n.startsWith("m")).mapToLong((n) -> Long.parseLong(n.substring(1))).max().getAsLong();
        byte[] index = Files.readAllBytes(new File(dir, "m" + newest).toPath());
        Files.write(new File(dir, "m" + newest).toPath(), Arrays.copyOf(index, index.length / 2));
        ok(Arrays.equals(all(new Store(dir, key)), before), "a half-written index falls back to the save before it");
        Files.write(new File(dir, "m" + newest).toPath(), index);
        new File(dir, "c0-" + newest).renameTo(new File(dir, "gone"));
        ok(Arrays.equals(all(new Store(dir, key)), before), "so does a missing piece");
        new File(dir, "gone").renameTo(new File(dir, "c0-" + newest));
        ok(Arrays.equals(all(new Store(dir, key)), after), "a complete save is used");

        byte[] other = key.clone();
        other[0] ^= 1;
        boolean refused = false;
        try { new Store(dir, other); } catch (java.io.IOException e) { refused = true; }
        ok(refused, "another key can't open it");
        for (File f : dir.listFiles()) { byte[] b = Files.readAllBytes(f.toPath()); b[b.length / 2] ^= 1; Files.write(f.toPath(), b); }
        refused = false;
        try { new Store(dir, key); } catch (java.io.IOException e) { refused = true; }
        ok(refused, "tampering is noticed");
        System.exit(failures == 0 ? 0 : 1);
    }
}
