import { describe, expect, it } from "vitest";
import { applyDashStyle, labelEditorGeometry, resolveAnchorX, resolveFontPx, resolveLineHeight } from "./view";
import type { ShapeEl } from "./model";

const RECT: ShapeEl = {
  id: "s1",
  type: "shape",
  points: [
    { x: 10, y: 10 },
    { x: 40, y: 10 },
    { x: 40, y: 26 },
    { x: 10, y: 26 },
  ],
  style: { stroke: "#111827", strokeWidth: 1, dash: "solid", fill: "#ffffff" },
};

describe("テキスト描画の解決関数", () => {
  it("サイズごとのフォントサイズと行高を返す", () => {
    expect(resolveFontPx("S")).toBe(11);
    expect(resolveFontPx("M")).toBe(14);
    expect(resolveFontPx("L")).toBe(20);
    expect(resolveLineHeight("S")).toBe(16);
    expect(resolveLineHeight("M")).toBe(20);
    expect(resolveLineHeight("L")).toBe(29);
  });

  it("帯の左右と寄せから SVG のアンカー位置を返す", () => {
    expect(resolveAnchorX("left", 10, 90)).toEqual({ anchor: "start", x: 10 });
    expect(resolveAnchorX("center", 10, 90)).toEqual({ anchor: "middle", x: 50 });
    expect(resolveAnchorX("right", 10, 90)).toEqual({ anchor: "end", x: 90 });
  });

  it("線種をSVG属性へ変換し、点線だけ丸い線端にする", () => {
    const attrs = new Map<string, string>();
    const node = {
      setAttribute: (key: string, value: string) => attrs.set(key, value),
      removeAttribute: (key: string) => attrs.delete(key),
    } as unknown as SVGElement;
    applyDashStyle(node, "dotted");
    expect(attrs.get("stroke-dasharray")).toBe("1 5");
    expect(attrs.get("stroke-linecap")).toBe("round");
    applyDashStyle(node, "solid");
    expect(attrs.has("stroke-dasharray")).toBe(false);
    expect(attrs.has("stroke-linecap")).toBe(false);
  });
});

describe("labelEditorGeometry（ラベル無し図形のダブルクリック回帰）", () => {
  it("ラベルの無い図形でも例外を投げず、空ラベルと同じ位置・幅を返す", () => {
    const noLabel = labelEditorGeometry(RECT, 2);
    const emptyLabel = labelEditorGeometry({ ...RECT, label: { lines: [], size: "M" } }, 2);
    expect(noLabel).toEqual(emptyLabel);
    expect(noLabel).toEqual({ x: 20, top: 36, width: 60, align: "center" });
  });

  it("labelPos に応じて図形の外側に配置する", () => {
    const top = labelEditorGeometry({ ...RECT, labelPos: "top" }, 2);
    expect(top).toEqual({ x: 20, top: 14, width: 60, align: "center" });
  });
});
