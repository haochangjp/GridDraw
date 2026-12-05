// 保存の完了待ち中に行った編集を「保存済み」扱いにしないことの回帰テスト（設計書 §7.5）。
// 保存は権限確認・ピッカー・書き込みを await するため、その間の編集はファイルに入らない。
import { describe, expect, it, vi } from "vitest";
import type { App as AppType } from "./controller";
import type { Doc } from "./model";
import type { SaveResult } from "./files";

vi.mock("./files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./files")>();
  return { ...actual, saveSvgFile: vi.fn() };
});
vi.mock("./io", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./io")>();
  return { ...actual, exportSvg: vi.fn(() => "<svg/>") }; // 実体は DOM を必要とする
});

const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    get length() {
      return memory.size;
    },
    getItem: (key: string) => memory.get(key) ?? null,
    key: (index: number) => [...memory.keys()][index] ?? null,
    removeItem: (key: string) => void memory.delete(key),
    setItem: (key: string, value: string) => void memory.set(key, String(value)),
  },
});
Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 0 });

const { App } = await import("./controller");
const { saveSvgFile } = await import("./files");
const saveMock = vi.mocked(saveSvgFile);

type Internals = { dirty: boolean; commit(doc: Doc): void; statusActive(): string };

function makeDirtyApp(): { app: AppType; internals: Internals } {
  const app = new App();
  const internals = app as unknown as Internals;
  internals.commit({ ...app.doc });
  expect(internals.dirty).toBe(true);
  return { app, internals };
}

function deferredSave(): (r: SaveResult) => void {
  let resolve!: (r: SaveResult) => void;
  saveMock.mockReturnValueOnce(new Promise<SaveResult>((r) => (resolve = r)));
  return resolve;
}

describe("保存完了時のダーティ解除", () => {
  it("保存中に編集が無ければ保存済みになる", async () => {
    const { app, internals } = makeDirtyApp();
    const finish = deferredSave();
    const saving = app.saveFile(false);
    finish({ name: "a.svg" });
    await saving;
    expect(internals.dirty).toBe(false);
    expect(internals.statusActive()).toBe("保存しました: a.svg");
  });

  it("保存の完了待ち中に編集したら未保存のままにし、その旨を伝える", async () => {
    const { app, internals } = makeDirtyApp();
    const finish = deferredSave();
    const saving = app.saveFile(false);
    internals.commit({ ...app.doc }); // 権限確認や書き込みを待つ間の編集
    finish({ name: "a.svg" });
    await saving;
    expect(internals.dirty).toBe(true);
    expect(internals.statusActive()).toContain("保存中に行った変更は含まれていません");
  });

  it("保存をキャンセルしたら未保存のまま", async () => {
    const { app, internals } = makeDirtyApp();
    const finish = deferredSave();
    const saving = app.saveFile(false);
    finish(null);
    await saving;
    expect(internals.dirty).toBe(true);
  });
});
