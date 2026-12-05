import { describe, expect, it } from "vitest";
import { resolveDblClickTarget } from "./dblclick";
import type { El, ShapeEl } from "./model";

// closest の祖先探索だけを模したフェイク要素（Node 環境で DOM 不要）
type FakeNode = { tag: string; attrs: Record<string, string>; parent: FakeNode | null };
function fake(tag: string, attrs: Record<string, string> = {}, parent: FakeNode | null = null): FakeNode {
  return { tag, attrs, parent };
}
const toElement = (node: FakeNode): Element =>
  ({
    closest(selector: string): Element | null {
      for (let cur: FakeNode | null = node; cur; cur = cur.parent) {
        const match = selector.startsWith("[")
          ? selector.slice(1, -1) in cur.attrs
          : cur.tag === selector;
        if (match) return toElement(cur);
      }
      return null;
    },
    getAttribute(name: string): string | null {
      return node.attrs[name] ?? null;
    },
  }) as unknown as Element;

const shape: ShapeEl = {
  id: "s1",
  type: "shape",
  points: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ],
  style: { stroke: "#111827", strokeWidth: 1, dash: "solid", fill: "#ffffff" },
};
const els: El[] = [shape];
const findEl = (id: string): El | null => els.find((e) => e.id === id) ?? null;

describe("resolveDblClickTarget（ダブルクリック先の判定）", () => {
  it("オーバーレイ上のハンドルは無視する", () => {
    const handle = fake("rect", { "data-handle": "v:0" }, fake("#overlay"));
    expect(resolveDblClickTarget(toElement(handle), findEl)).toEqual({ kind: "overlay" });
  });

  it("図形本体はラベル編集対象として返す（グループ内の最内要素も直接）", () => {
    const g = fake("g", { "data-id": "s1" });
    const body = fake("polygon", {}, g);
    expect(resolveDblClickTarget(toElement(body), findEl)).toEqual({ kind: "element", id: "s1", el: shape });
  });

  it("data-id が文書に存在しない場合は orphan として無視する", () => {
    const ghost = fake("g", { "data-id": "gone" });
    expect(resolveDblClickTarget(toElement(ghost), findEl)).toEqual({ kind: "orphan" });
  });

  it("data-id の無い空き地は blank を返す（その位置へのテキスト作成）", () => {
    const canvas = fake("svg", {}, fake("#canvas"));
    const blank = fake("rect", {}, canvas);
    expect(resolveDblClickTarget(toElement(blank), findEl)).toEqual({ kind: "blank" });
  });
});
