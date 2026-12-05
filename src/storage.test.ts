// IndexedDB フォールバック復元の回帰テスト（storage.ts §7.5）。
// fake-indexeddb で実ブラウザ相当の IndexedDB API を使い、kvGetAll が
// キーと値の組を正しく返し、最新セッションが復元できることを検証する。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDoc } from "./model";
import { AUTOSAVE_PREFIX, AUTOSAVE_SLOTS_MAX, AUTOSAVE_SLOTS_MIN } from "./config";
import type { Session } from "./storage";

// localStorage は storage.ts の import 時評価（storageReadable）で触られるため、
// 動的 import の前に最小実装をグローバルへ置く
const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    get length() {
      return memory.size;
    },
    clear() {
      memory.clear();
    },
    getItem(key: string): string | null {
      return memory.has(key) ? (memory.get(key) as string) : null;
    },
    key(index: number): string | null {
      return [...memory.keys()][index] ?? null;
    },
    removeItem(key: string) {
      memory.delete(key);
    },
    setItem(key: string, value: string) {
      memory.set(key, String(value));
    },
  },
});

const { kvGetAll, kvQueued, kvSetQueued } = await import("./kvstore");
const { isAutosaveDegraded, loadSession, loadSessionFromIndexedDb, saveSessionNow } = await import("./storage");

function session(docId: string, at: number): Session {
  return {
    doc: { ...newDoc(), id: docId },
    view: { pan: { x: 0, y: 0 }, zoom: 1, cursor: { x: 5, y: 5 } },
    at,
  };
}

beforeEach(async () => {
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase("griddraw");
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
});

describe("IndexedDB フォールバック復元（storage.ts §7.5）", () => {
  it("kvGetAll は key と value の組を返す", async () => {
    await kvSetQueued(AUTOSAVE_PREFIX + "k1", 42);
    await kvSetQueued(AUTOSAVE_PREFIX + "k2", 43);
    await kvSetQueued("other", 44);
    expect(await kvGetAll(AUTOSAVE_PREFIX)).toEqual([
      { key: AUTOSAVE_PREFIX + "k1", value: 42 },
      { key: AUTOSAVE_PREFIX + "k2", value: 43 },
    ]);
  });

  it("IndexedDB に退避したセッションのうち最新のものを復元する", async () => {
    await kvSetQueued(AUTOSAVE_PREFIX + "docA", session("docA", 100));
    await kvSetQueued(AUTOSAVE_PREFIX + "docB", session("docB", 200));
    const restored = await loadSessionFromIndexedDb();
    expect(restored).not.toBeNull();
    expect(restored!.doc.id).toBe("docB");
    expect(restored!.at).toBe(200);
  });

  it("接頭辞が一致しないキーは復元対象にしない", async () => {
    await kvSetQueued("griddraw.other." + "x", session("docX", 300));
    expect(await loadSessionFromIndexedDb()).toBeNull();
  });
});

describe("古い自動保存スロットの整理（§7.5）", () => {
  const src = (docId: string) => ({ doc: { ...newDoc(), id: docId }, pan: { x: 0, y: 0 }, zoom: 1, cursor: { x: 0, y: 0 } });
  const localSlots = () => [...memory.keys()].filter((k) => k.startsWith(AUTOSAVE_PREFIX));
  const flushIdb = () => kvQueued(async () => {});
  const saveAt = (docId: string, at: number) => {
    vi.spyOn(Date, "now").mockReturnValue(at);
    saveSessionNow(src(docId));
  };

  beforeEach(() => memory.clear());
  afterEach(() => vi.restoreAllMocks());

  it("文書を開くたびに増えるスロットを、新しい順に上限件数だけ残す", async () => {
    const total = AUTOSAVE_SLOTS_MAX + 5;
    for (let i = 0; i < total; i++) saveAt(`p1-${i}`, 1000 + i);
    await flushIdb();
    const kept = Array.from({ length: AUTOSAVE_SLOTS_MAX }, (_, k) => AUTOSAVE_PREFIX + `p1-${total - 1 - k}`).sort();
    expect(localSlots().sort()).toEqual(kept);
    expect((await kvGetAll(AUTOSAVE_PREFIX)).map((r) => r.key).sort()).toEqual(kept);
    expect(loadSession()?.doc.id).toBe(`p1-${total - 1}`);
    expect((await loadSessionFromIndexedDb())?.doc.id).toBe(`p1-${total - 1}`);
  });

  it("同じ文書の保存を繰り返してもスロットは増えず、他のスロットも消さない", async () => {
    saveAt("p2-other", 10);
    for (let i = 0; i < 50; i++) saveAt("p2-doc", 100 + i);
    await flushIdb();
    expect(localSlots().sort()).toEqual([AUTOSAVE_PREFIX + "p2-doc", AUTOSAVE_PREFIX + "p2-other"]);
  });

  it("編集中の文書のスロットは、時刻が最古でも残す", async () => {
    for (let i = 0; i < AUTOSAVE_SLOTS_MAX + 3; i++) {
      memory.set(AUTOSAVE_PREFIX + `p3-old-${i}`, JSON.stringify(session(`p3-old-${i}`, 5000 + i)));
    }
    saveAt("p3-current", 1);
    expect(localSlots()).toContain(AUTOSAVE_PREFIX + "p3-current");
    expect(localSlots()).toHaveLength(AUTOSAVE_SLOTS_MAX);
  });

  it("容量超過のときは古いスロットを減らして保存し直し、退避状態にしない", () => {
    for (let i = 0; i < 10; i++) saveAt(`p4-${i}`, 100 + i);
    // 「スロットが 5 個以上あると満杯」を模した localStorage
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    const real = original.value as Storage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        get length() {
          return real.length;
        },
        key: (i: number) => real.key(i),
        getItem: (k: string) => real.getItem(k),
        removeItem: (k: string) => real.removeItem(k),
        setItem(k: string, v: string) {
          if (!memory.has(k) && localSlots().length >= 5) throw new DOMException("full", "QuotaExceededError");
          real.setItem(k, v);
        },
      },
    });
    try {
      saveAt("p4-new", 999);
      expect(isAutosaveDegraded()).toBe(false);
      expect(localSlots()).toContain(AUTOSAVE_PREFIX + "p4-new");
      expect(localSlots()).toHaveLength(AUTOSAVE_SLOTS_MIN);
    } finally {
      Object.defineProperty(globalThis, "localStorage", original);
    }
  });
});
