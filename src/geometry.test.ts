import { describe, expect, it } from "vitest";
import { isSimplePolygon, polygonArea2 } from "./geometry";
import type { GridPt } from "./model";

const p = (x: number, y: number) => ({ x, y });

describe("isSimplePolygon（設計書 §6.4 の図形化条件）", () => {
  it("長方形は有効", () => {
    expect(isSimplePolygon([p(0, 0), p(4, 0), p(4, 3), p(0, 3)])).toEqual({ ok: true });
  });

  it("L字（直交多角形）は有効", () => {
    expect(isSimplePolygon([p(0, 0), p(4, 0), p(4, 2), p(2, 2), p(2, 4), p(0, 4)])).toEqual({
      ok: true,
    });
  });

  it("三角形（斜め辺あり）は有効", () => {
    expect(isSimplePolygon([p(0, 0), p(4, 0), p(0, 3)])).toEqual({ ok: true });
  });

  it("一直線上の余分な頂点は許容する", () => {
    expect(isSimplePolygon([p(0, 0), p(2, 0), p(4, 0), p(4, 3), p(0, 3)])).toEqual({ ok: true });
  });

  it("頂点数 2 以下は無効", () => {
    expect(isSimplePolygon([p(0, 0), p(4, 0)])).toEqual({ ok: false, reason: "few-vertices" });
  });

  it("辺が交差する（8の字）は無効", () => {
    expect(isSimplePolygon([p(0, 0), p(6, 0), p(0, 3), p(4, 3)])).toEqual({
      ok: false,
      reason: "self-intersection",
    });
  });

  it("左右対称の8の字は符号付き面積 0 として弾かれる", () => {
    expect(isSimplePolygon([p(0, 0), p(4, 0), p(0, 3), p(4, 3)])).toEqual({
      ok: false,
      reason: "zero-area",
    });
  });

  it("頂点の重複は無効", () => {
    expect(isSimplePolygon([p(0, 0), p(2, 0), p(2, 2), p(2, 0)])).toEqual({
      ok: false,
      reason: "duplicate-vertex",
    });
  });

  it("面積 0（全点が一直線）は無効", () => {
    expect(isSimplePolygon([p(0, 0), p(1, 0), p(2, 0)])).toEqual({ ok: false, reason: "zero-area" });
  });

  it("スパイク（辺の折り返し重なり）は無効", () => {
    expect(isSimplePolygon([p(0, 0), p(4, 0), p(2, 0), p(2, 3)])).toEqual({
      ok: false,
      reason: "spike",
    });
  });

  it("頂点が他の辺に接触する形は無効", () => {
    // 辺 (4,4)-(2,0) の端点 (2,0) が底辺 (0,0)-(4,0) の上に乗る
    expect(isSimplePolygon([p(0, 0), p(4, 0), p(4, 4), p(2, 0), p(0, 4)])).toEqual({
      ok: false,
      reason: "self-intersection",
    });
  });

  it("底辺の上を折り返して戻る形（辺の重なり）は無効", () => {
    expect(isSimplePolygon([p(0, 0), p(6, 0), p(6, 4), p(3, 4), p(3, 0)])).toEqual({
      ok: false,
      reason: "spike",
    });
  });

  it("広がった多角形でも（bbox 事前判定の経路で）正しく通る", () => {
    // 各辺が互いに離れている約 4000 頂点の長方形周回（頂点の重複なし）
    const pts: GridPt[] = [];
    const n = 1000;
    const s = 4;
    for (let i = 0; i < n; i++) pts.push(p(i * s, 0));
    for (let i = 1; i < n; i++) pts.push(p((n - 1) * s, i * s));
    for (let i = 1; i < n; i++) pts.push(p((n - 1 - i) * s, (n - 1) * s));
    for (let i = 1; i < n - 1; i++) pts.push(p(0, (n - 1 - i) * s));
    expect(pts.length).toBe(3996);
    expect(isSimplePolygon(pts)).toEqual({ ok: true });
  });

  it("一方の辺の bbox が他方を含むペアの交差も検出される（事前判定の飛ばし漏れがない）", () => {
    // 長い対角線 (0,0)-(50,50) と (60,0)-(0,60) が中央で交差する面積 0 でない 8 の字
    expect(
      isSimplePolygon([
        p(0, 0), p(50, 50), p(60, 0), p(0, 60),
      ]),
    ).toEqual({ ok: false, reason: "self-intersection" });
  });
});

describe("polygonArea2", () => {
  it("長方形の面積（2倍値）", () => {
    expect(Math.abs(polygonArea2([p(0, 0), p(4, 0), p(4, 3), p(0, 3)]))).toBe(24);
  });
});
