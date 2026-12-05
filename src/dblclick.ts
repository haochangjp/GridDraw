// ダブルクリック先の判定（controller の onDblClick から切り出した純粋ロジック）。
// DOM や controller に依存しないため、Node 環境のテストから直接検証できる。

import type { El } from "./model";

export type DblClickTarget =
  | { kind: "overlay" } // 頂点・辺ハンドル等の選択用 UI 上 → 無視する
  | { kind: "element"; id: string; el: El } // 文書内の要素 → ラベル/テキスト編集
  | { kind: "orphan" } // data-id はあるが文書に存在しない（描画の遅れ等）→ 無視
  | { kind: "blank" }; // 空き地 → その位置にテキスト作成

// closest は target が SVG 要素以外（textContent 等）でも呼べるようオプショナルに扱う
export function resolveDblClickTarget(target: Element, findEl: (id: string) => El | null): DblClickTarget {
  // オーバーレイ（頂点・辺ハンドル等の選択用 UI）へのダブルクリックは無視する。
  // 空き地扱いにしてしまうと、図形の角や辺をダブルクリックしたときに
  // 誤ってテキストがその場所に生成されてしまうため
  if (target.closest?.("#overlay")) return { kind: "overlay" };
  const inner = target.closest?.("[data-id]"); // ダブルクリックは最内要素（グループ内も直接）
  if (!inner) return { kind: "blank" };
  const id = inner.getAttribute("data-id")!;
  const el = findEl(id);
  return el ? { kind: "element", id, el } : { kind: "orphan" };
}
