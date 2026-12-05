// 複数選択での文字スタイル一括適用の回帰テスト（設計書 §6.7）。
// 線やラベルの無い図形が混ざった選択でも、文字を持つ要素すべて（グループの中も含む）に適用する。
import { describe, expect, it } from "vitest";
import type { App as AppType } from "./controller";
import type { Doc, El, ShapeEl, TextBody, TextEl } from "./model";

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
const { leafElsDeep, textBodiesDeep } = await import("./model");
const config = await import("./config");

const style = { stroke: "#111827", strokeWidth: 2 as const, dash: "solid" as const, fill: "none" };
const box = (id: string, x: number, label?: Partial<TextBody>): ShapeEl => ({
  id,
  type: "shape",
  points: [{ x, y: 0 }, { x: x + 32, y: 0 }, { x: x + 32, y: 32 }, { x, y: 32 }],
  style,
  ...(label ? { label: { lines: [id], size: "M", ...label } } : {}),
});
const text = (id: string, body?: Partial<TextBody>): TextEl => ({
  id,
  type: "text",
  pos: { x: 0, y: 80 },
  body: { lines: [id], size: "M", ...body },
  style,
});
const line: El = { id: "ln", type: "line", points: [{ x: 0, y: 64 }, { x: 64, y: 64 }], arrowStart: false, arrowEnd: true, style };

function makeApp(elements: El[], selection: string[]): AppType {
  const app = new App();
  (app as unknown as { commit(doc: Doc): void }).commit({ ...app.doc, elements });
  app.selection = selection;
  return app;
}
const sizes = (app: AppType) => textBodiesDeep(app.doc.elements).map((b) => b.size);

describe("複数選択での文字スタイル", () => {
  const mixed = (): El[] => [
    box("a", 0, {}),
    box("nolabel", 40),
    line,
    text("t"),
    { id: "g", type: "group", children: [box("inG", 80, {}), text("tInG"), box("nolabelInG", 120)] },
    box("unselected", 160, {}),
  ];
  const all = ["a", "nolabel", "ln", "t", "g"];

  it("線・ラベルなし図形・グループが混ざっていても、選択中の文字すべてのサイズを変える", () => {
    const app = makeApp(mixed(), all);
    const before = app.doc;
    app.setTextStyle("size", "L");
    expect(sizes(app)).toEqual(["L", "L", "L", "L", "M"]); // 最後は選択していない箱
    // 文字を持たない要素はオブジェクトごと変えない
    expect(app.doc.elements[1]).toBe(before.elements[1]);
    expect(app.doc.elements[2]).toBe(before.elements[2]);
    const g = app.doc.elements[4] as { children: El[] };
    expect(g.children[2]).toBe((before.elements[4] as { children: El[] }).children[2]);
  });

  it("1 回の操作は Undo 1 回で戻る", () => {
    const app = makeApp(mixed(), all);
    app.setTextStyle("size", "S");
    expect(sizes(app)).toEqual(["S", "S", "S", "S", "M"]);
    app.undo();
    expect(sizes(app)).toEqual(["M", "M", "M", "M", "M"]);
  });

  it("太字は混在なら全部に付け、全部付いていれば外す（要素ごとに反転させない）", () => {
    const app = makeApp([box("a", 0, { bold: true }), text("t"), line], ["a", "t", "ln"]);
    const bolds = () => textBodiesDeep(app.doc.elements).map((b) => b.bold === true);
    app.setTextStyle("bold", "toggle");
    expect(bolds()).toEqual([true, true]);
    app.setTextStyle("bold", "toggle");
    expect(bolds()).toEqual([false, false]);
  });

  it("寄せも一括で変わる", () => {
    const app = makeApp(mixed(), all);
    app.setTextStyle("align", "right");
    expect(textBodiesDeep(app.doc.elements).map((b) => b.align)).toEqual(["right", "right", "right", "right", undefined]);
  });

  it("文字を持つ要素が無ければ何もしない（履歴も積まない）", () => {
    const app = makeApp([box("nolabel", 0), line], ["nolabel", "ln"]);
    const before = app.doc;
    app.setTextStyle("size", "L");
    expect(app.doc).toBe(before);
  });
});

describe("複数選択での線幅・線種・塗り・線色", () => {
  const mixed = (): El[] => [
    box("a", 0, {}),
    line,
    text("t"),
    { id: "g", type: "group", children: [box("inG", 80), text("tInG"), { ...line, id: "lnInG" } as El] },
    box("unselected", 160),
  ];
  const all = ["a", "ln", "t", "g"];
  const styles = (app: AppType) => Object.fromEntries(leafElsDeep(app.doc.elements).map((e) => [e.id, e.style]));

  it("塗りは、線やテキストが混ざっていても選択中の図形すべて（グループの中も）に適用する", () => {
    const app = makeApp(mixed(), all);
    const before = app.doc;
    app.setElementStyle("fill", "#dbeafe");
    const st = styles(app);
    expect([st.a.fill, st.inG.fill]).toEqual(["#dbeafe", "#dbeafe"]);
    expect([st.ln.fill, st.t.fill, st.tInG.fill, st.lnInG.fill, st.unselected.fill]).toEqual(["none", "none", "none", "none", "none"]);
    expect(app.doc.elements[1]).toBe(before.elements[1]); // 線は変えない
    expect(app.doc.elements[2]).toBe(before.elements[2]); // テキストも変えない
  });

  it("線幅・線種は、テキストが混ざっていても選択中の線と図形すべてに適用する", () => {
    const app = makeApp(mixed(), all);
    app.setElementStyle("strokeWidth", "3");
    app.setElementStyle("dash", "dashed");
    const st = styles(app);
    for (const id of ["a", "ln", "inG", "lnInG"]) expect([st[id].strokeWidth, st[id].dash]).toEqual([3, "dashed"]);
    for (const id of ["t", "tInG", "unselected"]) expect([st[id].strokeWidth, st[id].dash]).toEqual([2, "solid"]);
  });

  it("線色はグループの中も含めて全部に適用し、Undo 1 回で戻る", () => {
    const app = makeApp(mixed(), all);
    app.setElementStyle("stroke", "#dc2626");
    const st = styles(app);
    for (const id of ["a", "ln", "t", "inG", "tInG", "lnInG"]) expect(st[id].stroke).toBe("#dc2626");
    expect(st.unselected.stroke).toBe("#111827");
    app.undo();
    expect(Object.values(styles(app)).every((s) => s.stroke === "#111827")).toBe(true);
  });

  it("グループだけを選択していても、中の要素に適用する", () => {
    const app = makeApp(mixed(), ["g"]);
    app.setElementStyle("fill", "#fee2e2");
    expect(styles(app).inG.fill).toBe("#fee2e2");
    expect(styles(app).a.fill).toBe("none");
  });

  it("対象が無ければ何もしない（履歴も積まない）", () => {
    const app = makeApp([text("t"), line], ["t", "ln"]);
    const before = app.doc;
    app.setElementStyle("fill", "#dbeafe");
    expect(app.doc).toBe(before);
  });
});

describe("文字サイズの段階（A− / A＋）", () => {
  const { fontPx, stepFontPx, FONT_SIZE_STEPS } = config;
  const px = (app: AppType) => textBodiesDeep(app.doc.elements).map((b) => fontPx(b.size));

  it("段階は 10 / 12 / 14 / 16 / 20 / 24 / 32。小（11）からは隣の段階へ移る", () => {
    expect([...FONT_SIZE_STEPS]).toEqual([10, 12, 14, 16, 20, 24, 32]);
    expect(stepFontPx(11, 1)).toBe(12);
    expect(stepFontPx(11, -1)).toBe(10);
    expect(stepFontPx(14, 1)).toBe(16);
    expect(stepFontPx(32, 1)).toBe(32); // 端では動かない
    expect(stepFontPx(10, -1)).toBe(10);
    expect(stepFontPx(48, -1)).toBe(32); // 段階より大きい値は下方向にだけ動ける
  });

  it("A＋ / A− は各文字をそれぞれ 1 段階動かす（大小の差を保つ）", () => {
    const app = makeApp([box("a", 0, { size: "S" }), text("t", { size: "M" }), text("big", { size: "L" }), line], ["a", "t", "big", "ln"]);
    expect(px(app)).toEqual([11, 14, 20]);
    app.setTextStyle("size", "up");
    expect(px(app)).toEqual([12, 16, 24]);
    app.setTextStyle("size", "up");
    expect(px(app)).toEqual([14, 20, 32]);
    app.setTextStyle("size", "down");
    expect(px(app)).toEqual([12, 16, 24]);
    app.undo();
    expect(px(app)).toEqual([14, 20, 32]);
  });

  it("従来の 小/中/大 のデータはそのまま読み込め、px の数値と混在できる", async () => {
    const { migrateDoc, newDoc } = await import("./model");
    const data = { ...newDoc(), elements: [text("old", { size: "L" }), text("new", { size: 24 }), box("b", 0, { size: "S" })] };
    const doc = migrateDoc(JSON.parse(JSON.stringify(data)));
    expect(doc).not.toBeNull();
    expect(textBodiesDeep(doc!.elements).map((b) => fontPx(b.size))).toEqual([20, 24, 11]);
    for (const bad of [5, 97, 14.5, "XL", null]) {
      expect(migrateDoc(JSON.parse(JSON.stringify({ ...newDoc(), elements: [text("x", { size: bad as never })] })))).toBeNull();
    }
  });
});
