// 描線ドラフトの操作（設計書 §6.3）
// ドラフトは確定するまで文書に入らない。1 セルずつの純関数操作なのでテスト可能。

import type { GridPt } from "./model";

export type Dir = { dx: number; dy: number }; // 上下左右の単位ベクトル
export type Draft = { points: GridPt[] };

export type StepResult =
  | { kind: "moved"; draft: Draft } // 延長 or 後退して続行
  | { kind: "emptied" } // 後退で全て消えた（描線の取りやめ）
  | { kind: "closed"; polygon: GridPt[] }; // 始点に到達（polygon は閉点の重複を含まない）

// 1 ステップ分の描線。step は操作ピッチ（pt。既定 1）。
// - 直前セグメントと同方向 → 終点を伸ばす（セグメント統合）
// - 直前セグメントと逆方向 → 後退（消しゴム）。残りがピッチ以下なら頂点ごと消す（行き過ぎない）
// - それ以外 → 新しい頂点を追加
// - 終点が始点に一致 → 閉合
export function stepDraft(draft: Draft, dir: Dir, step = 1): StepResult {
  const pts = draft.points;
  const last = pts[pts.length - 1];
  const next = { x: last.x + dir.dx * step, y: last.y + dir.dy * step };

  if (pts.length >= 2) {
    const prev = pts[pts.length - 2];
    const sx = Math.sign(last.x - prev.x);
    const sy = Math.sign(last.y - prev.y);
    const backwards = dir.dx === -sx && dir.dy === -sy && (sx !== 0 || sy !== 0);

    if (backwards) {
      const segLen = Math.abs(last.x - prev.x) + Math.abs(last.y - prev.y);
      if (segLen <= step) {
        // 直前セグメントを使い切った → 頂点を除去
        const rest = pts.slice(0, -1);
        if (rest.length <= 1) return { kind: "emptied" };
        return { kind: "moved", draft: { points: rest } };
      }
      return { kind: "moved", draft: { points: [...pts.slice(0, -1), next] } };
    }

    const sameDir = dir.dx === sx && dir.dy === sy;
    const newPts = sameDir ? [...pts.slice(0, -1), next] : [...pts, next];
    return checkClose(newPts);
  }

  return checkClose([...pts, next]);
}

export type JumpResult =
  | { kind: "noop" }
  | { kind: "moved"; draft: Draft }
  | { kind: "closed"; polygon: GridPt[] };

// クリックした任意の格子点へ頂点を追加する（斜め線対応 — 設計書 §6.3）。
// 始点をクリックすると閉合。直前セグメントの延長上なら頂点を統合する。
export function jumpDraft(draft: Draft, p: GridPt): JumpResult {
  const pts = draft.points;
  const last = pts[pts.length - 1];
  if (p.x === last.x && p.y === last.y) return { kind: "noop" };

  const first = pts[0];
  if (p.x === first.x && p.y === first.y) {
    // 頂点 3 つ未満で始点へ戻るクリックは何もしない（面積 0 の退化を作らない）
    return pts.length >= 3 ? { kind: "closed", polygon: [...pts] } : { kind: "noop" };
  }

  if (pts.length >= 2) {
    const prev = pts[pts.length - 2];
    const collinear = (last.x - prev.x) * (p.y - prev.y) - (last.y - prev.y) * (p.x - prev.x) === 0;
    const forward = (last.x - prev.x) * (p.x - last.x) + (last.y - prev.y) * (p.y - last.y) > 0;
    if (collinear && forward) {
      return { kind: "moved", draft: { points: [...pts.slice(0, -1), p] } };
    }
  }
  return { kind: "moved", draft: { points: [...pts, p] } };
}

// 後退（描線中の Ctrl+Z）。直前セグメントが斜め（クリック頂点由来）の場合は
// step 刻みではベクトルを保てないため、頂点ごと戻す。
export function retractDraft(draft: Draft, step: number): StepResult {
  const pts = draft.points;
  if (pts.length < 2) return { kind: "emptied" };
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  const sx = Math.sign(last.x - prev.x);
  const sy = Math.sign(last.y - prev.y);
  if (sx !== 0 && sy !== 0) {
    const rest = pts.slice(0, -1);
    if (rest.length <= 1) return { kind: "emptied" };
    return { kind: "moved", draft: { points: rest } };
  }
  return stepDraft(draft, { dx: -sx, dy: -sy }, step);
}

function checkClose(pts: GridPt[]): StepResult {
  const first = pts[0];
  const last = pts[pts.length - 1];
  // 頂点 3 つ以上（= 配列長 4 以上）で終点が始点に一致したら閉合
  if (pts.length >= 4 && first.x === last.x && first.y === last.y) {
    return { kind: "closed", polygon: pts.slice(0, -1) };
  }
  return { kind: "moved", draft: { points: pts } };
}
