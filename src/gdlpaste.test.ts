// GDL の貼り付けとアプリ内コピーの新旧判定の回帰テスト（言語仕様書 §6.1）。
// アプリ内の Ctrl+C は OS クリップボードを書き換えないため、一度貼った GDL が OS 側に残る。
// 以前は Ctrl+V が常に GDL を優先し、コピーした要素が貼れなくなっていた。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App as AppType } from "./controller";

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

let osClipboard = "";
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    clipboard: {
      readText: async () => osClipboard,
      writeText: async (text: string) => {
        osClipboard = text;
      },
    },
  },
});

// 時刻は呼ぶたびに進める（同一ミリ秒内の操作で新旧が付かなくなるのを避ける）
let clock = 1000;
vi.spyOn(Date, "now").mockImplementation(() => (clock += 10));

const { App } = await import("./controller");

type Internals = { paste(): Promise<void>; copySelection(): void; cutSelection(): void; copyGdlToClipboard(): Promise<void> };

const GDL2 = '#griddraw v1\n箱 a = 長方形 4x4 位置(2,2) "A"\n箱 b = 長方形 4x4 位置(10,2) "B"';
const GDL3 = GDL2 + '\n箱 c = 長方形 4x4 位置(18,2) "C"';

function makeApp(): { app: AppType; internals: Internals; count: () => number } {
  const app = new App();
  return { app, internals: app as unknown as Internals, count: () => app.doc.elements.length };
}

beforeEach(() => {
  memory.clear();
  osClipboard = "";
});

describe("GDL の貼り付けとアプリ内コピー", () => {
  it("GDL を貼った後にアプリ内でコピーしたら、次の貼り付けはコピーした要素になる", async () => {
    const { app, internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    expect(count()).toBe(2);

    app.selection = [app.doc.elements[0].id];
    internals.copySelection();
    await internals.paste();
    expect(count()).toBe(3); // GDL（2 要素）ではなく、コピーした 1 要素
    await internals.paste();
    expect(count()).toBe(4); // 連続貼り付けも内部クリップボードのまま
  });

  it("切り取りも同じ扱い", async () => {
    const { app, internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    app.selection = [app.doc.elements[0].id];
    internals.cutSelection();
    expect(count()).toBe(1);
    await internals.paste();
    expect(count()).toBe(2);
  });

  it("OS クリップボードの GDL が別のテキストに変われば、再び GDL として取り込む", async () => {
    const { app, internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    app.selection = [app.doc.elements[0].id];
    internals.copySelection();
    await internals.paste();
    expect(count()).toBe(3);

    osClipboard = GDL3;
    await internals.paste();
    expect(count()).toBe(6);
    await internals.paste(); // その後アプリ内コピーをしていないので、同じ GDL をもう一度取り込める
    expect(count()).toBe(9);
  });

  it("アプリ内コピーをしていなければ、同じ GDL を続けて取り込める", async () => {
    const { internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    await internals.paste();
    expect(count()).toBe(4);
  });

  it("先にアプリ内コピーがあっても、その後にコピーした GDL は取り込む", async () => {
    const { app, internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    app.selection = [app.doc.elements[0].id];
    internals.copySelection(); // これは GDL3 をコピーするより前
    osClipboard = GDL3;
    await internals.paste();
    expect(count()).toBe(5);
  });

  it("GDL でないテキストのときは従来どおり内部クリップボードを貼る", async () => {
    const { app, internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    app.selection = [app.doc.elements[0].id];
    internals.copySelection();
    osClipboard = "ただのテキスト";
    await internals.paste();
    expect(count()).toBe(3);
  });

  it("GDL でコピーし直したら、以前のアプリ内コピーより GDL を優先して貼り付ける", async () => {
    const { app, internals, count } = makeApp();
    await internals.copyGdlToClipboard(); // 空の図では何もコピーしない
    expect(osClipboard).toBe("");

    osClipboard = GDL2;
    await internals.paste();
    app.selection = [];
    await internals.copyGdlToClipboard();
    const exported = osClipboard;
    expect(exported).toContain("箱 a = 長方形 4x4 位置(2,2)");

    // 書き出した GDL を貼り付け、アプリ内コピーをしてから、同じ内容をもう一度 GDL でコピーする
    await internals.paste();
    expect(count()).toBe(4);
    app.selection = [app.doc.elements[0].id];
    internals.copySelection();
    app.selection = app.doc.elements.slice(0, 2).map((e) => e.id);
    await internals.copyGdlToClipboard();
    expect(osClipboard).toBe(exported);
    await internals.paste();
    expect(count()).toBe(6); // アプリ内コピーの 1 要素ではなく、GDL の 2 要素
  });

  it("GDL でコピーした後にアプリ内でコピーしたら、次の貼り付けはアプリ内でコピーした要素になる", async () => {
    const { app, internals, count } = makeApp();
    osClipboard = GDL2;
    await internals.paste();
    app.selection = [];
    await internals.copyGdlToClipboard(); // 取り込んだものと同じ内容でも、初めて見る内容でも同じ扱い
    app.selection = [app.doc.elements[0].id];
    internals.copySelection();
    await internals.paste();
    expect(count()).toBe(3); // GDL（2 要素）ではなく、最後にコピーした 1 要素
  });
});
