// テキストの行頭記法（設計書 §6.8）: 見出しと箇条書き。
// 図形ラベル・単独テキストの本文は素の文字列（行の配列）のまま持ち、表示のときだけ解釈する。
//   # 大見出し      … 基本サイズより 2 段階大きい太字
//   ## 小見出し     … 基本サイズより 1 段階大きい太字
//   - 箇条書き      … 行頭を「・」にし、折り返した行は文字の開始位置に揃える
//     - 入れ子      … 行頭の空白 2 つごとに 1 段深くする
//   \# や \-        … 記法にせず、そのまま表示する
// 1 行の中で大きさを変える記法は持たない（行単位。編集は素のテキスト入力のまま、折り返しと行の高さも単純に保つ）。

import { fontPx, lineHeight, stepFontPx } from "./config";
import { wrapLine } from "./textwrap";
import type { TextBody } from "./model";

export type RichLine =
  | { kind: "plain"; text: string }
  | { kind: "heading"; level: 1 | 2; text: string }
  | { kind: "bullet"; depth: number; text: string };

export const BULLET_MARK = "・";
const BULLET_DEPTH_MAX = 8;

// 行頭の空白の幅（半角空白 = 1、タブ・全角空白 = 2）
function leadingWidth(s: string): number {
  let w = 0;
  for (const c of s) w += c === " " ? 1 : 2;
  return w;
}

export function parseRichLine(line: string): RichLine {
  const heading = /^(#{1,2})[ \t　]+(.*)$/.exec(line);
  if (heading) return { kind: "heading", level: heading[1].length as 1 | 2, text: heading[2] };
  const bullet = /^([ \t　]*)-[ \t　]+(.*)$/.exec(line);
  if (bullet) {
    return { kind: "bullet", depth: Math.min(BULLET_DEPTH_MAX, Math.floor(leadingWidth(bullet[1]) / 2)), text: bullet[2] };
  }
  // 「\# 」「\- 」は記法にしない（バックスラッシュを外してそのまま表示）
  const escaped = /^([ \t　]*)\\([#-].*)$/.exec(line);
  if (escaped) return { kind: "plain", text: escaped[1] + escaped[2] };
  return { kind: "plain", text: line };
}

// 表示上の 1 行（折り返し後）
export type RichRow = {
  text: string;
  px: number; // フォントサイズ
  bold: boolean;
  lh: number; // 行送り（px）
  bullet: boolean; // 箇条書きの行（寄せに関係なくブロックの左端から indent の位置に置く）
  indent: number; // 文字の開始位置（ブロック左端からの px）。箇条書き以外は 0
  mark: { text: string; x: number } | null; // 箇条書きの最初の行だけ: 行頭記号とその位置（ブロック左端からの px）
};

export type RichMeasure = (text: string, px: number, bold: boolean) => number;

// 本文を表示行へ展開する。maxWidthPx で折り返し、箇条書きはぶら下げインデントにする
export function layoutRich(body: Pick<TextBody, "lines" | "size" | "bold">, maxWidthPx: number, measure: RichMeasure): RichRow[] {
  const base = fontPx(body.size);
  const baseBold = body.bold === true;
  const rows: RichRow[] = [];
  // body.lines の要素に改行が含まれていても行として扱う（GDL の \n など）
  for (const source of body.lines.flatMap((l) => l.replace(/\r/g, "").split("\n"))) {
    const line = parseRichLine(source);
    if (line.kind === "heading") {
      const px = line.level === 1 ? stepFontPx(stepFontPx(base, 1), 1) : stepFontPx(base, 1);
      for (const text of wrapLine(line.text, maxWidthPx, (s) => measure(s, px, true))) {
        rows.push({ text, px, bold: true, lh: lineHeight(px), bullet: false, indent: 0, mark: null });
      }
    } else if (line.kind === "bullet") {
      const markX = line.depth * base * 1.2;
      const indent = markX + base * 1.1; // 「・」は全角 1 文字ぶん＋少しの間隔
      const wrapped = wrapLine(line.text, Math.max(base, maxWidthPx - indent), (s) => measure(s, base, baseBold));
      wrapped.forEach((text, i) => {
        rows.push({
          text,
          px: base,
          bold: baseBold,
          lh: lineHeight(base),
          bullet: true,
          indent,
          mark: i === 0 ? { text: BULLET_MARK, x: markX } : null,
        });
      });
    } else {
      for (const text of wrapLine(line.text, maxWidthPx, (s) => measure(s, base, baseBold))) {
        rows.push({ text, px: base, bold: baseBold, lh: lineHeight(base), bullet: false, indent: 0, mark: null });
      }
    }
  }
  return rows;
}

export function richHeight(rows: readonly RichRow[]): number {
  return rows.reduce((sum, r) => sum + r.lh, 0);
}
