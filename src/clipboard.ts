// アプリ内クリップボード（設計書 §6.5, §7.4）
// コピーはメモリ上の JSON。タブをまたぐ貼り付けのため localStorage にも書く。
// ペースト位置は元位置 +(1,1) セルで、連続ペーストごとに累積する。

import type { El } from "./model";

const KEY = "griddraw.clipboard.v1";

type Payload = { t: number; elements: El[] };

let mem: (Payload & { pasteCount: number }) | null = null;

export function copyToClipboard(elements: El[]): void {
  mem = { t: Date.now(), elements: structuredClone(elements), pasteCount: 0 };
  try {
    localStorage.setItem(KEY, JSON.stringify({ t: mem.t, elements: mem.elements }));
  } catch {
    // 容量超過などは無視（メモリ内クリップボードは生きている）
  }
}

function adoptNewerFromStorage(): void {
  // 他のタブでコピーされた方が新しければそちらを採用する
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const stored = JSON.parse(raw) as Payload;
      if (Array.isArray(stored?.elements) && stored.elements.length && (!mem || stored.t > mem.t)) {
        mem = { ...stored, pasteCount: 0 };
      }
    }
  } catch {
    // 壊れた保存内容は無視
  }
}

// アプリ内でコピー/切り取りした時刻（他のタブの分も含む）。何も無ければ 0。
// OS クリップボードの内容とどちらが新しいかの判定に使う
export function clipboardTime(): number {
  adoptNewerFromStorage();
  return mem && mem.elements.length ? mem.t : 0;
}

// 貼り付け内容と累積オフセット（セル数）を返す。空なら null。
export function takePaste(): { elements: El[]; offset: number } | null {
  adoptNewerFromStorage();
  if (!mem || !mem.elements.length) return null;
  mem.pasteCount += 1;
  return { elements: structuredClone(mem.elements), offset: mem.pasteCount };
}
