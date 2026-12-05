// アプリ全体の定数

// macOS は Ctrl+矢印を「スペース切替」に割り当てており OS がキーを奪うため、
// ショートカットの主キーは macOS では Command（⌘）、それ以外は Ctrl を使う。
// アプリ側の判定（e.ctrlKey || e.metaKey）は両対応なので、ここは表示文言だけを切り替える。
export function isMac(): boolean {
  // Node 20 以前には navigator が無い（単体テストの実行環境）。その場合は Mac 以外として扱う。
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /Mac/i.test(platform);
}

// ショートカット表記に使う修飾キー名（ヘルプ・ヒント・ツールチップ）
export const MOD_LABEL = isMac() ? "⌘" : "Ctrl";

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;

// 矢印キー連続移動を 1 トランザクションに統合する猶予時間（設計書 §6.11）
export const MOVE_TXN_MS = 1000;

export const STATUS_MS = 3000;

export const AUTOSAVE_KEY = "griddraw.autosave.v1";
// 文書 id ごとの自動保存スロットの接頭辞（旧形式の AUTOSAVE_KEY は読み込み互換のため残す）
export const AUTOSAVE_PREFIX = "griddraw.autosave.v1.";
export const HELP_OPEN_KEY = "griddraw.help.open.v1";
export const ARROW_DEFAULT_KEY = "griddraw.arrowdefault.v1";
export const PNG_BACKGROUND_KEY = "griddraw.pngbg.v1";
export const AUTOSAVE_DEBOUNCE_MS = 500;
// 残しておく自動保存スロットの数（新しい順、編集中の文書を含む）。「開く」「新規」のたびに増えるため上限を設ける
export const AUTOSAVE_SLOTS_MAX = 20;
// localStorage が容量超過になったときに、ここまで減らして保存を再試行する
export const AUTOSAVE_SLOTS_MIN = 3;

// テキスト描画（SVG 側と textarea 側で揃える）
// 文字サイズは px の整数で持つ。小/中/大（S/M/L）は従来データと GDL の「文字小/中/大」のための別名
export const FONT_SIZES = { S: 11, M: 14, L: 20 } as const;
// スタイルバーの A− / A＋ で移動する段階（px）
export const FONT_SIZE_STEPS = [10, 12, 14, 16, 20, 24, 32] as const;
export const FONT_SIZE_MIN = 6;
export const FONT_SIZE_MAX = 96;

// 文字サイズ（別名または px 数値）を px に解決する
export function fontPx(size: "S" | "M" | "L" | number): number {
  return typeof size === "number" ? size : FONT_SIZES[size];
}

// 1 段階大きい（dir=1）/ 小さい（dir=-1）サイズ。段階に載っていない値（小=11 など）からは隣の段階へ移る。
// 端では動かない（最小段階より小さい値・最大段階より大きい値は、反対方向にだけ動ける）
export function stepFontPx(px: number, dir: 1 | -1): number {
  if (dir === 1) return FONT_SIZE_STEPS.find((s) => s > px) ?? px;
  return [...FONT_SIZE_STEPS].reverse().find((s) => s < px) ?? px;
}
export function lineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.45);
}

// 旧定数は外部からの参照を壊さないために残す。テキスト描画では TextBody.size を使う。
export const FONT_SIZE = FONT_SIZES.M;
export const LINE_H = lineHeight(FONT_SIZE);
export const FONT_FAMILY = `system-ui, "Yu Gothic UI", sans-serif`;
export const TEXT_WIDTH_DEFAULT = 64; // 単独テキストの折り返し幅（pt）

export const STROKE_COLORS = ["#111827", "#6b7280", "#2563eb", "#dc2626", "#16a34a", "#ea580c"] as const;
export const FILL_COLORS = ["#ffffff", "none", "#dbeafe", "#dcfce7", "#fef9c3", "#fee2e2"] as const;

export const COLORS = {
  stroke: "#111827",
  selection: "#2563eb",
  cursor: "#2563eb",
  close: "#16a34a",
} as const;
