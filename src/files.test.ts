// 保存先ハンドルを文書 id ごとに持つことの回帰テスト（設計書 §7.1）。
// 全タブ共通の 1 個だった頃は、別タブで開いたファイルや Undo で戻した前の文書が
// 無関係なファイルへ確認なしで上書きされた。
import { beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";

// fake-indexeddb は structured clone できる値なら何でも保存できる。name だけ持つ代用ハンドルで足りる
const fakeHandle = (name: string) => ({ name }) as unknown as FileSystemFileHandle;

beforeEach(() => {
  vi.resetModules(); // files.ts のモジュール内状態（メモリ上の対応表）を「別タブ/再読み込み」として作り直す
});

describe("保存先は文書 id ごと", () => {
  it("開いたファイルはその文書だけの保存先になる", async () => {
    const files = await import("./files");
    await files.adoptHandle("doc-a", fakeHandle("a.svg"));
    await files.adoptHandle("doc-b", fakeHandle("b.svg"));
    expect(files.currentFileName("doc-a")).toBe("a.svg");
    expect(files.currentFileName("doc-b")).toBe("b.svg");
    expect(files.currentFileName("doc-new")).toBeNull(); // 新規文書は保存先なし
  });

  it("再読み込み後も文書ごとに復元され、他の文書の保存先を掴まない", async () => {
    const tab1 = await import("./files");
    await tab1.adoptHandle("doc-a2", fakeHandle("a2.svg"));
    vi.resetModules();
    const tab2 = await import("./files");
    await tab2.adoptHandle("doc-b2", fakeHandle("b2.svg")); // 後から別タブが確定しても…
    vi.resetModules();
    const reloaded = await import("./files");
    expect(reloaded.currentFileName("doc-a2")).toBeNull(); // 復元前
    await reloaded.restoreFileHandles();
    expect(reloaded.currentFileName("doc-a2")).toBe("a2.svg"); // …doc-a2 は a2.svg のまま
    expect(reloaded.currentFileName("doc-b2")).toBe("b2.svg");
    expect(reloaded.currentFileName("doc-other")).toBeNull();
  });

  it("復元完了前にこのタブで確定した保存先は巻き戻さない", async () => {
    const before = await import("./files");
    await before.adoptHandle("doc-c", fakeHandle("old.svg"));
    vi.resetModules();
    const files = await import("./files");
    await files.adoptHandle("doc-c", fakeHandle("new.svg"));
    await files.restoreFileHandles();
    expect(files.currentFileName("doc-c")).toBe("new.svg");
  });

  it("永続化は新しい順に上限件数まで", async () => {
    const files = await import("./files");
    for (let i = 0; i < 25; i++) await files.adoptHandle(`many-${i}`, fakeHandle(`f${i}.svg`));
    vi.resetModules();
    const reloaded = await import("./files");
    await reloaded.restoreFileHandles();
    expect(reloaded.currentFileName("many-24")).toBe("f24.svg");
    const kept = Array.from({ length: 25 }, (_, i) => reloaded.currentFileName(`many-${i}`)).filter(Boolean);
    expect(kept.length).toBeLessThanOrEqual(20);
  });
});
