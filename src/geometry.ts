// 幾何判定（設計書 §6.4）
// 座標はすべて整数なので、誤差なしの厳密判定ができる。

import type { GridPt } from "./model";

export function cross(o: GridPt, a: GridPt, b: GridPt): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

// 前提: a, b, p は一直線上。p が線分 ab 上（端点含む）にあるか
function onSegment(a: GridPt, b: GridPt, p: GridPt): boolean {
  return (
    Math.min(a.x, b.x) <= p.x &&
    p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y &&
    p.y <= Math.max(a.y, b.y)
  );
}

// 線分 p1p2 と p3p4 が交差または接触（端点・重なり含む）するか
export function segmentsTouch(p1: GridPt, p2: GridPt, p3: GridPt, p4: GridPt): boolean {
  const d1 = cross(p3, p4, p1);
  const d2 = cross(p3, p4, p2);
  const d3 = cross(p1, p2, p3);
  const d4 = cross(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  if (d1 === 0 && onSegment(p3, p4, p1)) return true;
  if (d2 === 0 && onSegment(p3, p4, p2)) return true;
  if (d3 === 0 && onSegment(p1, p2, p3)) return true;
  if (d4 === 0 && onSegment(p1, p2, p4)) return true;
  return false;
}

// 符号付き面積の 2 倍（シューレース公式）
export function polygonArea2(pts: GridPt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s;
}

export type PolygonCheck =
  | { ok: true }
  | { ok: false; reason: "few-vertices" | "duplicate-vertex" | "zero-area" | "spike" | "self-intersection" };

// 単純多角形判定（設計書 §6.4 の図形化条件）
// pts は閉じるための重複点を含まない頂点列。
export function isSimplePolygon(pts: GridPt[]): PolygonCheck {
  const n = pts.length;
  if (n < 3) return { ok: false, reason: "few-vertices" };

  const seen = new Set<string>();
  for (const p of pts) {
    const key = `${p.x},${p.y}`;
    if (seen.has(key)) return { ok: false, reason: "duplicate-vertex" };
    seen.add(key);
  }

  if (polygonArea2(pts) === 0) return { ok: false, reason: "zero-area" };

  // スパイク: 連続する辺が折り返して重なる（u→v→w で v が 180° 折返し）
  for (let i = 0; i < n; i++) {
    const u = pts[(i + n - 1) % n];
    const v = pts[i];
    const w = pts[(i + 1) % n];
    if (cross(u, v, w) === 0) {
      const dot = (v.x - u.x) * (w.x - v.x) + (v.y - u.y) * (w.y - v.y);
      if (dot < 0) return { ok: false, reason: "spike" };
    }
  }

  // 隣接しない辺どうしの交差・接触・重なり
  // 全ペア判定は O(n²) だが、辺ごとの bbox が重ならないペアは
  // 交差し得ないことを O(1) で判定して飛ばす（広がった多角形ほど効く）
  const segBoxes = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    return {
      x0: Math.min(p.x, q.x),
      y0: Math.min(p.y, q.y),
      x1: Math.max(p.x, q.x),
      y1: Math.max(p.y, q.y),
    };
  });
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) continue;
      const a = segBoxes[i];
      const b = segBoxes[j];
      if (a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0) continue;
      if (segmentsTouch(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) {
        return { ok: false, reason: "self-intersection" };
      }
    }
  }

  return { ok: true };
}
