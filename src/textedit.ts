// テキスト編集オーバーレイ（設計書 §6.8）
// SVG テキストは直接編集できないため、編集時のみ HTML textarea を重ねて表示する。
// 日本語 IME 対応のためにも HTML 入力要素が必須。確定/取消の判定は isComposing を確認する。

import { FONT_FAMILY, fontPx, lineHeight } from "./config";
import type { TextAlign, TextSize } from "./model";

export type TextEditorHandles = { commit: () => void; cancel: () => void };

type Opts = {
  left: number;
  top: number;
  width: number;
  value: string;
  scale?: number; // ズーム倍率。SVG 側の文字の見た目と一致させる
  size: TextSize;
  bold?: boolean;
  italic?: boolean;
  align: TextAlign;
  onCommit: (value: string) => void;
  onCancel: () => void;
};

let current: HTMLTextAreaElement | null = null;

export function openTextEditor(opts: Opts): TextEditorHandles {
  closeEditor();
  const ta = document.createElement("textarea");
  current = ta;
  ta.className = "text-editor";
  ta.value = opts.value;
  ta.style.left = `${Math.round(opts.left)}px`;
  ta.style.top = `${Math.round(opts.top)}px`;
  ta.style.width = `${Math.round(Math.max(opts.width, 120))}px`;
  const scale = opts.scale ?? 1;
  const fs = fontPx(opts.size);
  ta.style.fontFamily = FONT_FAMILY;
  ta.style.fontSize = `${fs * scale}px`;
  ta.style.lineHeight = `${lineHeight(fs) * scale}px`;
  ta.style.fontWeight = opts.bold ? "700" : "400";
  ta.style.fontStyle = opts.italic ? "italic" : "normal";
  ta.style.textAlign = opts.align;
  ta.spellcheck = false;

  const grow = () => {
    ta.rows = Math.max(1, ta.value.split("\n").length);
  };
  grow();
  ta.addEventListener("input", grow);

  const commit = () => {
    if (current !== ta) return;
    const value = ta.value;
    closeEditor();
    opts.onCommit(value);
  };
  const cancel = () => {
    if (current !== ta) return;
    closeEditor();
    opts.onCancel();
  };

  ta.addEventListener("keydown", (e) => {
    e.stopPropagation(); // アプリ側のショートカットを全停止（設計書 §6.1）
    if (e.isComposing) return; // IME 変換中の Enter / Esc は IME のもの
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });

  document.getElementById("canvas-wrap")!.appendChild(ta);
  ta.focus();
  ta.select();
  return { commit, cancel };
}

function closeEditor(): void {
  current?.remove();
  current = null;
}
