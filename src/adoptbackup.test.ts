// adoptBackupSession の競合ガード回帰テスト（§7.5）。
// IndexedDB からの復元待機中に、doc を未変更のまま状態だけ変える操作
// （描線開始・テキスト編集開始・ジェスチャ開始等）が始まった場合、
// 後から届いたバックアップで上書きしないことを検証する。
import { describe, expect, it, vi } from "vitest";
import type { Session } from "./storage";
import type { App as AppType } from "./controller";

vi.mock("./storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./storage")>();
  return { ...actual, loadSessionFromIndexedDb: vi.fn() };
});

// モジュール評価順を制御するため、グローバル準備後に動的 import する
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
Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
Object.defineProperty(globalThis, "requestAnimationFrame", {
  configurable: true,
  value: () => 0, // view.render は DOM を必要とするため、このテストでは実行しない
});

const { App } = await import("./controller");
const { loadSessionFromIndexedDb } = await import("./storage");
const { newDoc } = await import("./model");

const loadMock = vi.mocked(loadSessionFromIndexedDb);

const backup: Session = {
  doc: { ...newDoc(), id: "backupDoc" },
  view: { pan: { x: 1, y: 1 }, zoom: 1, cursor: { x: 0, y: 0 } },
  at: 500,
};

type AppInternals = {
  svg: { getBoundingClientRect(): DOMRect };
  adoptBackupSession(): Promise<void>;
  startDraw(dir: { dx: number; dy: number }, cells: number): void;
};

function makeApp(): { app: AppType; internals: AppInternals } {
  const app = new App();
  const internals = app as unknown as AppInternals;
  internals.svg = {
    getBoundingClientRect: () => ({ width: 800, height: 600 }) as DOMRect,
  };
  return { app, internals };
}

describe("adoptBackupSession の競合ガード", () => {
  it("復元待機中に操作が無ければバックアップを採用する", async () => {
    loadMock.mockReturnValueOnce(Promise.resolve(backup));
    const { app, internals } = makeApp();
    const before = app.doc;
    await internals.adoptBackupSession();
    expect(app.doc).not.toBe(before);
    expect(app.doc.id).toBe("backupDoc");
    expect(app.pan).toEqual({ x: 1, y: 1 });
  });

  it("復元待機中に描線を開始したらバックアップを採用しない", async () => {
    let resolveLoad!: (s: Session) => void;
    loadMock.mockReturnValueOnce(
      new Promise<Session>((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const { app, internals } = makeApp();
    const before = app.doc;
    const adopting = internals.adoptBackupSession();
    // 待機中に描線開始（mode/draft は変わるが doc・dirty は未変更）
    internals.startDraw({ dx: 0, dy: -1 }, 1);
    expect(app.mode).toBe("draw");
    resolveLoad(backup);
    await adopting;
    expect(app.doc).toBe(before); // 上書きされない
    expect(app.mode).toBe("draw"); // 描線モードが維持される
  });

  it("復元待機中にジェスチャを開始したらバックアップを採用しない", async () => {
    let resolveLoad!: (s: Session) => void;
    loadMock.mockReturnValueOnce(
      new Promise<Session>((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const { app, internals } = makeApp();
    const before = app.doc;
    const adopting = internals.adoptBackupSession();
    const pointer = {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    } as unknown as PointerEvent;
    // ラバーバンド開始（gesture は変わるが doc・dirty は未変更）
    (app as unknown as { beginBandGesture(e: PointerEvent, additive: boolean): void }).beginBandGesture(
      pointer,
      false,
    );
    expect((app as unknown as { gestureActive(): boolean }).gestureActive()).toBe(true);
    resolveLoad(backup);
    await adopting;
    expect(app.doc).toBe(before);
    expect((app as unknown as { gestureActive(): boolean }).gestureActive()).toBe(true);
  });
});
