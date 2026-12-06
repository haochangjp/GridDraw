// GDL (GridDraw 記述言語) コンパイラ（言語仕様書.md v2）
// 純粋な変換: source・pitch・unitPx・idFactory（決定的なら出力も決定的）から El[] を生成する。
// DOM 非依存。エラーは行番号付きで全件収集する（全か無か）。

import {
  defaultLineStyle,
  defaultShapeStyle,
  elementBBox,
  textLayoutBBox,
  type BBox,
  type El,
  type GridPt,
  type ShapeKind,
  type Style,
  type TextAlign,
  type TextEl,
  stripXmlInvalid,
  isValidTextSize,
  type TextSize,
  NAME_MAX,
} from "./model";
import { FONT_SIZE_MAX, FONT_SIZE_MIN } from "./config";

export type GdlError = { line: number; message: string };
export type GdlResult = { ok: true; elements: El[] } | { ok: false; errors: GdlError[] };

// 取り込み入口の判定（仕様 §6.1）: 先頭の空でない行が #griddraw で始まっていれば GDL として解釈する。
export function isGdlText(text: string): boolean {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== "");
  return !!first && first.trimStart().startsWith("#griddraw");
}

// ---- 語彙 ----

// 語彙表はプロトタイプを持たないオブジェクトにする。素のオブジェクトを `表[語]` で引くと
// constructor / toString / __proto__ などが「登録済みの語」として通ってしまうため
function table<T>(entries: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null), entries);
}

export const SHAPE_KIND_NAMES: Record<string, ShapeKind> = table({
  長方形: "polygon",
  楕円: "ellipse",
  円柱: "cylinder",
  左中括弧: "brace-left",
  右中括弧: "brace-right",
});

export const STROKE_NAMES: Record<string, string> = table({
  黒: "#111827",
  灰: "#6b7280",
  青: "#2563eb",
  赤: "#dc2626",
  緑: "#16a34a",
  橙: "#ea580c",
});

export const FILL_NAMES: Record<string, string> = table({
  白: "#ffffff",
  透明: "none",
  淡青: "#dbeafe",
  淡緑: "#dcfce7",
  淡黄: "#fef9c3",
  淡赤: "#fee2e2",
});

const RESERVED = new Set([
  "部品", "箱", "テキスト", "線", "組",
  "位置", "右", "左", "下", "上",
  "幅", "高",
  "色", "線細", "線中", "線太", "実線", "破線", "点線", "塗り",
  "文字小", "文字中", "文字大", "太字", "斜体", "寄せ左", "寄せ中", "寄せ右",
  "ラベル上", "ラベル下", "ラベル左", "ラベル右",
  "長方形", "楕円", "円柱", "左中括弧", "右中括弧",
]);

// 全角・半角のゆれの機械的正規化（文字列の外側のみ。言語仕様書 §2.2）
const NORMALIZE_MAP: Map<string, string> = new Map();
for (let i = 0; i <= 9; i++) NORMALIZE_MAP.set(String.fromCharCode(0xff10 + i), String(i));
for (const [k, v] of [
  ["（", "("], ["）", ")"], ["［", "["], ["］", "]"],
  ["，", ","], ["、", ","], ["｜", "|"], ["：", ":"],
  ["＋", "+"], ["－", "-"],
  ["×", "x"], ["✕", "x"], ["ｘ", "x"], ["Ｘ", "x"], ["＊", "x"],
  ["→", "->"], ["⇒", "->"], ["←", "<-"], ["⇐", "<-"], ["↔", "<->"], ["⇔", "<->"],
  ["　", " "],
] as const) {
  NORMALIZE_MAP.set(k, v);
}

type Tok = { v: string; s: boolean }; // s = 文字列リテラル

// 1 行を字句解析する。文字列の外側だけを正規化し、文字列外の // から行末までをコメントとして捨てる。
// unclosed: 文字列が行末まで閉じられていない（文字列は行をまたげない）
function lexLine(raw: string): { toks: Tok[]; unclosed: boolean } {
  const chars = Array.from(raw);
  const toks: Tok[] = [];
  let buf = "";
  let str: string | null = null; // '"' または '「'
  const flush = (): void => {
    if (buf) {
      toks.push({ v: buf, s: false });
      buf = "";
    }
  };
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (str) {
      if (c === "\\" && i + 1 < chars.length) {
        const n = chars[i + 1];
        if (n === "n") {
          buf += "\n";
          i++;
        } else if (n === '"') {
          buf += '"';
          i++;
        } else if (n === "\\") {
          buf += "\\";
          i++;
        } else {
          buf += c;
        }
      } else if ((str === '"' && c === '"') || (str === "「" && c === "」")) {
        toks.push({ v: buf, s: true });
        buf = "";
        str = null;
      } else {
        buf += c;
      }
      continue;
    }
    if (c === '"' || c === "「") {
      flush();
      str = c;
      continue;
    }
    if (c === "/" && chars[i + 1] === "/") break; // コメント（文字列の外側のみ）
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    buf += NORMALIZE_MAP.get(c) ?? c;
  }
  // 閉じていない文字列を「文字列でないトークン」として流すと、中身が修飾子などに化けて
  // 黙って別の意味になる（例: "色青 → 線色が青）。呼び出し側でエラーにする
  if (str) return { toks, unclosed: true };
  flush();
  return { toks, unclosed: false };
}

const UNCLOSED_MESSAGE = '文字列が閉じられていません（"…" または 「…」 のように同じ行で閉じてください）';

// 識別子: ひらがな・カタカナ（長音ー含む）・漢字・英字・数字・_。数字始まりは不可（§2.4）。
function isId(t: Tok | undefined): t is Tok {
  return !!t && !t.s && /^(?![\p{N}])[\p{L}\p{N}_]+$/u.test(t.v) && !RESERVED.has(t.v);
}

// 名前として使える文字列か（書き出し側が名前を決めるときに使う）
export function isGdlId(name: string): boolean {
  return isId({ v: name, s: false });
}

// 文字列の外側に書いた語が、取り込み時の字句解析でどう読まれるか（全角数字 → 半角 など。§2.2）。
// 書き出し側は、この変換後の形で名前の妥当性と重複を判定する（変換前は別でも、読むと同じ名前になるものがある）
export function normalizeGdlWord(word: string): string {
  return Array.from(word, (c) => NORMALIZE_MAP.get(c) ?? c).join("");
}

// 取り込んだ要素に GDL 上の名前を記録する。長すぎる名前は記録しない（保存データの検証上限。model.NAME_MAX）
function withName<T extends El>(el: T, name: string): T {
  if (el.type !== "line" && name.length <= NAME_MAX) el.name = name;
  return el;
}

// ---- 内部状態 ----

type Part = { kind: ShapeKind; w: number; h: number; style: Style };

type Mod = {
  stroke?: string;
  fill?: string;
  strokeWidth?: 1 | 2 | 3;
  dash?: Style["dash"];
  size?: TextSize;
  bold?: boolean;
  italic?: boolean;
  align?: TextAlign;
  labelPos?: "top" | "bottom" | "left" | "right";
  w?: number;
  h?: number;
};

type ModKind =
  | "stroke" | "fill" | "strokeWidth" | "dash"
  | "size" | "bold" | "italic" | "align" | "labelPos"
  | "w" | "h";

const MOD_KEYWORDS: Record<string, ModKind> = table({
  線細: "strokeWidth", 線中: "strokeWidth", 線太: "strokeWidth",
  実線: "dash", 破線: "dash", 点線: "dash",
  文字小: "size", 文字中: "size", 文字大: "size",
  太字: "bold", 斜体: "italic",
  寄せ左: "align", 寄せ中: "align", 寄せ右: "align",
  ラベル上: "labelPos", ラベル下: "labelPos", ラベル左: "labelPos", ラベル右: "labelPos",
});

const MOD_VALUES: Record<string, unknown> = table({
  線細: 1, 線中: 2, 線太: 3,
  実線: "solid", 破線: "dashed", 点線: "dotted",
  文字小: "S", 文字中: "M", 文字大: "L",
  寄せ左: "left", 寄せ中: "center", 寄せ右: "right",
  ラベル上: "top", ラベル下: "bottom", ラベル左: "left", ラベル右: "right",
});

// 修飾子トークンを解釈する。allowed に含まれないカテゴリはエラー。重複カテゴリもエラー（§2.6）。
function parseMod(t: Tok, allowed: ReadonlySet<ModKind>, mod: Mod, errors: GdlError[], line: number): void {
  if (t.s) {
    // 文字列は箱のラベルとテキストの内容だけ（§2.6）。"破線" のように引用符で囲んだ修飾子は受理しない
    errors.push({ line, message: `文字列「${t.v}」はここには書けません（文字列は箱のラベルとテキストの内容だけです）` });
    return;
  }
  const key = MOD_KEYWORDS[t.v];
  if (key !== undefined) {
    if (!allowed.has(key)) {
      errors.push({ line, message: `修飾子「${t.v}」はこの文では使えません` });
      return;
    }
    if (mod[key] !== undefined) {
      errors.push({ line, message: `修飾子のカテゴリ「${t.v}」が重複しています` });
      return;
    }
    if (key === "bold" || key === "italic") {
      mod[key] = true;
    } else {
      (mod as Record<string, unknown>)[key] = MOD_VALUES[t.v];
    }
    return;
  }
  const stroke = /^色(.+)$/.exec(t.v);
  if (stroke) {
    if (!allowed.has("stroke")) {
      errors.push({ line, message: `修飾子「色${stroke[1]}」はこの文では使えません` });
      return;
    }
    if (mod.stroke !== undefined) {
      errors.push({ line, message: "線色（色）が重複しています" });
      return;
    }
    const hex = STROKE_NAMES[stroke[1]];
    if (!hex) {
      errors.push({ line, message: `色名「${stroke[1]}」はありません（黒/灰/青/赤/緑/橙）` });
      return;
    }
    mod.stroke = hex;
    return;
  }
  const fill = /^塗り(.+)$/.exec(t.v);
  if (fill) {
    if (!allowed.has("fill")) {
      errors.push({ line, message: `修飾子「塗り${fill[1]}」はこの文では使えません` });
      return;
    }
    if (mod.fill !== undefined) {
      errors.push({ line, message: "塗り（塗り）が重複しています" });
      return;
    }
    const hex = FILL_NAMES[fill[1]];
    if (!hex) {
      errors.push({ line, message: `塗り名「${fill[1]}」はありません（白/透明/淡青/淡緑/淡黄/淡赤）` });
      return;
    }
    mod.fill = hex;
    return;
  }
  const fontSize = /^文字(\d+)$/.exec(t.v);
  if (fontSize) {
    // 文字N: 文字サイズを px で直接指定する（文字小/中/大 = 11/14/20 と同じカテゴリ）
    if (!allowed.has("size")) {
      errors.push({ line, message: `修飾子「${t.v}」はこの文では使えません` });
      return;
    }
    if (mod.size !== undefined) {
      errors.push({ line, message: `修飾子のカテゴリ「${t.v}」が重複しています` });
      return;
    }
    const n = safeInt(fontSize[1], "文字N", errors, line);
    if (n === null) return;
    if (!isValidTextSize(n)) {
      errors.push({ line, message: `文字N の N は ${FONT_SIZE_MIN}〜${FONT_SIZE_MAX} の整数（px）です` });
      return;
    }
    mod.size = n;
    return;
  }
  const width = /^幅(\d+)$/.exec(t.v);
  if (width) {
    if (!allowed.has("w")) {
      errors.push({ line, message: "幅n はこの文では使えません" });
      return;
    }
    const n = safeInt(width[1], "幅n", errors, line);
    if (n === null) return;
    if (n < 1) {
      errors.push({ line, message: "幅n の n は正整数です" });
      return;
    }
    if (mod.w !== undefined) {
      errors.push({ line, message: "幅（幅n）が重複しています" });
      return;
    }
    mod.w = n;
    return;
  }
  const height = /^高(\d+)$/.exec(t.v);
  if (height) {
    if (!allowed.has("h")) {
      errors.push({ line, message: "高n はこの文では使えません" });
      return;
    }
    const n = safeInt(height[1], "高n", errors, line);
    if (n === null) return;
    if (n < 1) {
      errors.push({ line, message: "高n の n は正整数です" });
      return;
    }
    if (mod.h !== undefined) {
      errors.push({ line, message: "高（高n）が重複しています" });
      return;
    }
    mod.h = n;
    return;
  }
  errors.push({ line, message: `不明なトークン「${t.v}」` });
}

// 整数リテラルの安全な解釈（言語仕様書 §9・MCodex レビュー）: safe integer でなければエラー。
function safeInt(s: string, what: string, errors: GdlError[], line: number): number | null {
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    errors.push({ line, message: `${what}の数値が大きすぎます（安全な整数の範囲で書いてください）` });
    return null;
  }
  return n;
}

// マス → pt の換算（×N）も safe integer を保つことを検証する（MCodex レビュー）。
function scaleToPt(n: number, N: number, what: string, errors: GdlError[], line: number): number | null {
  const v = n * N;
  if (!Number.isSafeInteger(v)) {
    errors.push({ line, message: `${what}の座標が大きすぎます（pt 換算で安全な整数の範囲を超えます）` });
    return null;
  }
  return v;
}

function sizeOf(t: Tok, errors: GdlError[], line: number): { w: number; h: number } | null {
  const m = /^(\d+)x(\d+)$/.exec(t.v);
  if (!m) return null;
  const w = safeInt(m[1], "幅", errors, line);
  const h = safeInt(m[2], "高", errors, line);
  if (w === null || h === null) return null;
  if (w < 1 || h < 1) return null;
  return { w, h };
}

// ---- 配置（§4） ----

type Placement = { x: number; y: number };

function bboxOfName(els: Map<string, El>, unitPx: number, name: string): BBox | null {
  const el = els.get(name);
  if (!el) return null;
  return elementBBox({ unitPx }, el);
}

// 配置トークンを解釈する。wPt/hPt は配置する要素自身のサイズ（pt。左/上で使う）。
function parsePlacement(
  t: Tok,
  N: number,
  wPt: number,
  hPt: number,
  els: Map<string, El>,
  unitPx: number,
  errors: GdlError[],
  line: number,
): Placement | null {
  const pos = /^位置\((\d+),(\d+)\)$/.exec(t.v);
  if (pos) {
    const x = safeInt(pos[1], "位置の x", errors, line);
    const y = safeInt(pos[2], "位置の y", errors, line);
    if (x === null || y === null) return null;
    const px = scaleToPt(x, N, "位置の x", errors, line);
    const py = scaleToPt(y, N, "位置の y", errors, line);
    if (px === null || py === null) return null;
    return { x: px, y: py };
  }
  const rel = /^(右|左|下|上)\((.+)\)(\+(\d+))?$/.exec(t.v);
  if (rel) {
    const dir = rel[1];
    const name = rel[2];
    const b = bboxOfName(els, unitPx, name);
    if (!b) {
      errors.push({ line, message: `配置の参照先「${name}」が見つかりません（前方参照は不可）` });
      return null;
    }
    let gap = 0;
    if (rel[4] !== undefined) {
      const n = safeInt(rel[4], "間隔 +n", errors, line);
      if (n === null) return null;
      if (n < 1) {
        errors.push({ line, message: "配置の間隔 +n は正整数です（+0 はエラー）" });
        return null;
      }
      const g = scaleToPt(n, N, "間隔 +n", errors, line);
      if (g === null) return null;
      gap = g;
    }
    switch (dir) {
      case "右":
        return { x: b.x1 + gap, y: b.y0 };
      case "左":
        return { x: b.x0 - gap - wPt, y: b.y0 };
      case "下":
        return { x: b.x0, y: b.y1 + gap };
      case "上":
        return { x: b.x0, y: b.y0 - gap - hPt };
    }
  }
  errors.push({ line, message: `配置を解釈できません: 「${t.v}」（位置(x,y) / 右(a) / 左(a) / 下(a) / 上(a) / +n 間隔）` });
  return null;
}

// ---- 自動配線（§3.5） ----

type Edge = "上" | "下" | "左" | "右";

// 中点の floor 計算。a+b が safe integer を超えても精度を失わず、負数も正確（MCodex レビュー）。
function safeMid(a: number, b: number): number {
  const qa = Math.floor(a / 2);
  const qb = Math.floor(b / 2);
  const ra = a - qa * 2; // 0 または 1（非負）
  const rb = b - qb * 2; // 0 または 1
  return qa + qb + Math.floor((ra + rb) / 2);
}

// 2 点の変位が大きい軸をオーバーフローせずに判定する（BigInt で比較。MCodex レビュー）。
function deltaAxis(p: GridPt, q: GridPt): "x" | "y" {
  const dx = BigInt(q.x) - BigInt(p.x);
  const dy = BigInt(q.y) - BigInt(p.y);
  const ax = dx < 0n ? -dx : dx;
  const ay = dy < 0n ? -dy : dy;
  return ax >= ay ? "x" : "y";
}

// 矩形中心の変位（2 倍）を BigInt で正確に求める。floor しない（仕様 §3.5 は
// 「S の中心から T の中心への変位」を規定しており、中心は .5 になり得る。MCodex レビュー）。
function centerDelta2(a: BBox, b: BBox): { dx2: bigint; dy2: bigint } {
  return {
    dx2: BigInt(b.x0) + BigInt(b.x1) - BigInt(a.x0) - BigInt(a.x1),
    dy2: BigInt(b.y0) + BigInt(b.y1) - BigInt(a.y0) - BigInt(a.y1),
  };
}

// 中心変位（2 倍）の絶対値が大きい軸。同値なら x（水平）優先。
function centerAxis(a: BBox, b: BBox): { axis: "x" | "y"; dx2: bigint; dy2: bigint } {
  const { dx2, dy2 } = centerDelta2(a, b);
  const ax = dx2 < 0n ? -dx2 : dx2;
  const ay = dy2 < 0n ? -dy2 : dy2;
  return { axis: ax >= ay ? "x" : "y", dx2, dy2 };
}

function edgeMid(b: BBox, edge: Edge): GridPt {
  const mx = safeMid(b.x0, b.x1);
  const my = safeMid(b.y0, b.y1);
  switch (edge) {
    case "上":
      return { x: mx, y: b.y0 };
    case "下":
      return { x: mx, y: b.y1 };
    case "左":
      return { x: b.x0, y: my };
    case "右":
      return { x: b.x1, y: my };
  }
}

// 正の長さの重なり（境界で接するだけの場合は重ならない。§3.5）
function overlaps(lo0: number, hi0: number, lo1: number, hi1: number): boolean {
  return Math.max(lo0, lo1) < Math.min(hi0, hi1);
}

// 2 点を一直線または L 字（変位の大きい軸から先。同値なら水平）で結ぶ。
function routeTwo(p: GridPt, q: GridPt): GridPt[] {
  if (p.x === q.x || p.y === q.y) return [p, q];
  return deltaAxis(p, q) === "x" ? [p, { x: q.x, y: p.y }, q] : [p, { x: p.x, y: q.y }, q];
}

function dedup(points: GridPt[]): GridPt[] {
  const out: GridPt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) out.push(p);
  }
  return out;
}

type RefEndpoint = { name: string; edge?: Edge };

function parseRefEndpoint(t: Tok): RefEndpoint | null {
  if (t.s) return null; // 文字列は端点にできない
  const m = /^(.+)\.(上|下|左|右)$/.exec(t.v);
  if (m) return { name: m[1], edge: m[2] as Edge };
  if (isId(t)) return { name: t.v };
  return null;
}

function isCoord(t: Tok): boolean {
  return !t.s && /^\(\d+,\d+\)$/.test(t.v);
}

function parseCoord(t: Tok, errors: GdlError[], line: number): GridPt | null {
  const m = /^\((\d+),(\d+)\)$/.exec(t.v);
  if (!m) return null;
  const x = safeInt(m[1], "座標の x", errors, line);
  const y = safeInt(m[2], "座標の y", errors, line);
  if (x === null || y === null) return null;
  return { x, y };
}

// S→T の経路を仕様 §3.5 の規則で決定的に求める。
function routeRefs(
  s: RefEndpoint,
  t: RefEndpoint,
  els: Map<string, El>,
  unitPx: number,
  errors: GdlError[],
  line: number,
): GridPt[] | null {
  const sb = bboxOfName(els, unitPx, s.name);
  const tb = bboxOfName(els, unitPx, t.name);
  if (!sb) {
    errors.push({ line, message: `線の端点「${s.name}」が見つかりません` });
    return null;
  }
  if (!tb) {
    errors.push({ line, message: `線の端点「${t.name}」が見つかりません` });
    return null;
  }
  let points: GridPt[];
  if (s.edge || t.edge) {
    // 辺の明示（片側・両側）。明示端点は辺の中点（floor）に固定（§3.5）。
    const pickEdge = (side: "s" | "t"): Edge | null => {
      const own = side === "s" ? s : t;
      if (own.edge) return own.edge;
      const b = side === "s" ? sb : tb;
      const o = side === "s" ? tb : sb;
      if (overlaps(b.y0, b.y1, o.y0, o.y1) && !overlaps(b.x0, b.x1, o.x0, o.x1)) {
        // 水平方向に面する辺
        return b.x1 <= o.x0 ? "右" : "左";
      }
      if (overlaps(b.x0, b.x1, o.x0, o.x1) && !overlaps(b.y0, b.y1, o.y0, o.y1)) {
        // 垂直方向に面する辺
        return b.y1 <= o.y0 ? "下" : "上";
      }
      // それ以外は規則3 と同じ中心変位の方向（floor せず BigInt で比較。MCodex レビュー）
      const { dx2, dy2 } = centerDelta2(b, o);
      if (dx2 === 0n && dy2 === 0n) return null;
      const ax = dx2 < 0n ? -dx2 : dx2;
      const ay = dy2 < 0n ? -dy2 : dy2;
      if (ax >= ay) return dx2 > 0n ? "右" : "左";
      return dy2 > 0n ? "下" : "上";
    };
    const se = pickEdge("s");
    const te = pickEdge("t");
    if (se === null || te === null) {
      errors.push({ line, message: "両要素の中心が一致するため辺を決められません" });
      return null;
    }
    points = routeTwo(edgeMid(sb, se), edgeMid(tb, te));
  } else {
    const yOverlap = overlaps(sb.y0, sb.y1, tb.y0, tb.y1);
    const xOverlap = overlaps(sb.x0, sb.x1, tb.x0, tb.x1);
    if (yOverlap && !xOverlap) {
      // 水平一直線（重なり区間の中央で端点を揃える）
      const y = safeMid(Math.max(sb.y0, tb.y0), Math.min(sb.y1, tb.y1));
      const sLeft = sb.x1 <= tb.x0;
      points = [
        { x: sLeft ? sb.x1 : sb.x0, y },
        { x: sLeft ? tb.x0 : tb.x1, y },
      ];
    } else if (xOverlap && !yOverlap) {
      // 垂直一直線
      const x = safeMid(Math.max(sb.x0, tb.x0), Math.min(sb.x1, tb.x1));
      const sAbove = sb.y1 <= tb.y0;
      points = [
        { x, y: sAbove ? sb.y1 : sb.y0 },
        { x, y: sAbove ? tb.y0 : tb.y1 },
      ];
    } else {
      // L 字（1回だけ曲がる）。中心変位の大きい軸から先。同値なら x（水平）優先。
      // 中心は floor せず、変位（2 倍）を BigInt で比較する（仕様 §3.5・MCodex レビュー）。
      const { axis, dx2, dy2 } = centerAxis(sb, tb);
      if (dx2 === 0n && dy2 === 0n) {
        errors.push({
          line,
          message: "両要素の中心が一致するため自動配線できません（辺を明示するか間隔を空けてください）",
        });
        return null;
      }
      if (axis === "x") {
        const sEdge: Edge = dx2 > 0n ? "右" : "左";
        const tEdge: Edge = dx2 > 0n ? "左" : "右";
        const p = edgeMid(sb, sEdge);
        const q = edgeMid(tb, tEdge);
        points = [p, { x: q.x, y: p.y }, q];
      } else {
        const sEdge: Edge = dy2 > 0n ? "下" : "上";
        const tEdge: Edge = dy2 > 0n ? "上" : "下";
        const p = edgeMid(sb, sEdge);
        const q = edgeMid(tb, tEdge);
        points = [p, { x: p.x, y: q.y }, q];
      }
    }
  }
  const deduped = dedup(points);
  if (deduped.length < 2) {
    errors.push({
      line,
      message: "始点と終点が同一座標になります（間隔0で隣接しています）。間隔を空けるか座標指定で書いてください",
    });
    return null;
  }
  return deduped;
}

// ---- コンパイラ本体 ----

// controller 側の ID 再採番（言語仕様書 §9）をテスト可能な純関数。
// 既存 Doc の id（used）と衝突する id を idFactory で再採番する。100 回で解消しなければ失敗。
export function fixIdCollisions(
  elements: El[],
  used: ReadonlySet<string>,
  idFactory: () => string,
): { ok: true; elements: El[] } | { ok: false } {
  const taken = new Set(used);
  let failed = false;
  const fresh = (): string | null => {
    for (let i = 0; i < 100; i++) {
      const id = idFactory();
      if (!taken.has(id)) return id;
    }
    return null; // 有限回で解消しなければエラー（§9）
  };
  const walk = (els: El[]): El[] | null =>
    els.map((e) => {
      if (failed) return e;
      let id = e.id;
      if (taken.has(id)) {
        const freshId = fresh();
        if (freshId === null) {
          failed = true;
          return e;
        }
        id = freshId;
      }
      taken.add(id);
      if (e.type === "group") {
        const children = walk(e.children);
        if (children === null) return e;
        return { ...e, id, children };
      }
      return { ...e, id };
    });
  const out = walk(elements);
  if (failed) return { ok: false };
  return { ok: true, elements: out! };
}

export function compileGdl(source: string, pitch: number, unitPx: number, idFactory: () => string): GdlResult {
  const errors: GdlError[] = [];
  if (!Number.isInteger(pitch) || pitch < 1 || pitch > 12) {
    errors.push({ line: 0, message: "pitch は 1〜12 の整数です" });
  }
  if (typeof unitPx !== "number" || !Number.isFinite(unitPx) || unitPx <= 0 || unitPx > 8) {
    errors.push({ line: 0, message: "unitPx は 0 より大きく 8 以下の有限な数です" });
  }
  if (errors.length) return { ok: false, errors };

  // XML で表現できない制御文字は捨てる（ラベルに残ると保存した SVG が開けなくなる）
  const lines = stripXmlInvalid(source.replace(/\r/g, "")).split("\n");
  const firstIdx = lines.findIndex((l) => l.trim() !== "");
  if (firstIdx < 0) {
    return { ok: false, errors: [{ line: 1, message: "ヘッダがありません（先頭の空でない行を #griddraw v1 にしてください）" }] };
  }
  const headerLex = lexLine(lines[firstIdx]);
  if (headerLex.unclosed) return { ok: false, errors: [{ line: firstIdx + 1, message: UNCLOSED_MESSAGE }] };
  const header = headerLex.toks;
  // ヘッダ専用の字句規則（§3.1・§11）: 「#griddraw」と「v1」の間の空白はあってもなくてもよい
  let vIdx = -1; // 方眼トークンの位置
  const headerOk =
    header.length >= 2 &&
    !header[0].s && header[0].v === "#griddraw" &&
    !header[1].s && header[1].v === "v1"
      ? ((vIdx = 2), true)
      : header.length >= 1 && !header[0].s && header[0].v === "#griddrawv1"
        ? ((vIdx = 1), true)
        : false;
  if (!headerOk) {
    return {
      ok: false,
      errors: [{ line: firstIdx + 1, message: "先頭の空でない行はヘッダ「#griddraw v1」である必要があります" }],
    };
  }
  let grid: number | null = null;
  if (header.length >= vIdx + 1) {
    const m = header[vIdx].s ? null : /^方眼(\d+)$/.exec(header[vIdx].v);
    if (!m) {
      return {
        ok: false,
        errors: [
          { line: firstIdx + 1, message: "「方眼N」は空白なしの連結 1 トークンです（例: 方眼4。「方眼 4」はエラー）" },
        ],
      };
    }
    const n = safeInt(m[1], "方眼N", errors, firstIdx + 1);
    if (n === null) return { ok: false, errors };
    if (n < 1 || n > 12) {
      return { ok: false, errors: [{ line: firstIdx + 1, message: "方眼N の N は 1〜12 の整数です" }] };
    }
    grid = n;
  }
  if (header.length > vIdx + 1) {
    return {
      ok: false,
      errors: [{ line: firstIdx + 1, message: `ヘッダに不明なトークンがあります: 「${header[vIdx + 1].v}」` }],
    };
  }
  const N = grid ?? pitch;

  const parts = new Map<string, Part>();
  // els は「ソース上の名前 → El」のシンボル表（箱・テキスト id・組）のみ。生成 id はここに入れない
  // （idFactory がソース名と同じ文字列を返しても名前解決を壊さない。MCodex レビュー）。
  const els = new Map<string, El>();
  const claimed = new Set<string>();
  // トップレベルは El の参照そのものを保持する（名前と生成 id のキー衝突を避ける。MCodex レビュー）
  const top: El[] = [];

  const defineName = (name: string, line: number): boolean => {
    if (parts.has(name) || els.has(name)) {
      errors.push({ line, message: `名前「${name}」は既に定義されています（名前空間は全体で一意）` });
      return false;
    }
    return true;
  };

  for (let li = 0; li < lines.length; li++) {
    if (li === firstIdx) continue;
    const lexed = lexLine(lines[li]);
    const line = li + 1;
    if (lexed.unclosed) {
      errors.push({ line, message: UNCLOSED_MESSAGE });
      continue;
    }
    const toks = lexed.toks;
    if (!toks.length) continue;
    const head = toks[0];
    if (head.s) {
      // "箱" a = … のように文頭キーワードを引用符で囲んだものは受理しない（§2.6）
      errors.push({ line, message: `文の先頭に文字列は書けません（「${head.v}」）。文は 部品 / 箱 / テキスト / 線 / 組 のいずれかで始めます` });
      continue;
    }

    if (head.v === "#griddraw") {
      errors.push({ line, message: "ヘッダは先頭の空でない行にのみ書けます" });
      continue;
    }

    if (head.v === "部品") {
      // 部品 <名前> = <図形> <幅x高> [スタイル]
      const name = toks[1];
      const eq = toks[2];
      const kindTok = toks[3];
      const sizeTok = toks[4];
      if (
        !isId(name) ||
        !eq || eq.s || eq.v !== "=" ||
        !kindTok || kindTok.s || !SHAPE_KIND_NAMES[kindTok.v] ||
        !sizeTok || sizeTok.s
      ) {
        errors.push({ line, message: "部品の形式: 部品 <名前> = <図形> <幅x高> [スタイル]" });
        continue;
      }
      const size = sizeOf(sizeTok, errors, line);
      if (!size) {
        errors.push({ line, message: `サイズ「${sizeTok.v}」は 幅x高（正整数）の形式です` });
        continue;
      }
      if (!defineName(name.v, line)) continue;
      const mod: Mod = {};
      const styleAllowed = new Set<ModKind>(["stroke", "fill", "strokeWidth", "dash"]);
      for (let i = 5; i < toks.length; i++) parseMod(toks[i], styleAllowed, mod, errors, line);
      const base = defaultShapeStyle();
      parts.set(name.v, {
        kind: SHAPE_KIND_NAMES[kindTok.v],
        w: size.w,
        h: size.h,
        style: {
          stroke: mod.stroke ?? base.stroke,
          strokeWidth: mod.strokeWidth ?? base.strokeWidth,
          dash: mod.dash ?? base.dash,
          fill: mod.fill ?? base.fill,
        },
      });
      continue;
    }

    if (head.v === "箱") {
      // 箱 <id> = <部品名 | 図形 幅x高> <配置> [ラベル/修飾子]
      const name = toks[1];
      const eq = toks[2];
      if (!isId(name) || !eq || eq.s || eq.v !== "=") {
        errors.push({ line, message: "箱の形式: 箱 <id> = <部品名または図形 幅x高> <配置> [ラベル] [修飾子]" });
        continue;
      }
      if (!defineName(name.v, line)) continue;
      let kind: ShapeKind;
      let wM: number;
      let hM: number;
      let style: Style;
      let directShape = false;
      let i: number;
      if (toks[3] && !toks[3].s && SHAPE_KIND_NAMES[toks[3].v]) {
        const sizeTok = toks[4];
        const size = sizeTok && !sizeTok.s ? sizeOf(sizeTok, errors, line) : null;
        if (!size) {
          errors.push({ line, message: `サイズ「${sizeTok?.v ?? "（なし）"}」は 幅x高（正整数）の形式です` });
          continue;
        }
        kind = SHAPE_KIND_NAMES[toks[3].v];
        wM = size.w;
        hM = size.h;
        style = defaultShapeStyle();
        directShape = true;
        i = 5;
      } else {
        const partTok = toks[3];
        const part = partTok && !partTok.s ? parts.get(partTok.v) : undefined;
        if (!part) {
          errors.push({ line, message: `部品「${partTok?.v ?? "（なし）"}」は定義されていません` });
          continue;
        }
        kind = part.kind;
        wM = part.w;
        hM = part.h;
        style = { ...part.style };
        i = 4;
      }
      const placementTok = toks[i];
      if (!placementTok || placementTok.s) {
        errors.push({ line, message: "配置が指定されていません（位置(x,y) / 右(a) など）" });
        continue;
      }
      i++;
      let labelTok: Tok | null = null;
      const mod: Mod = {};
      const modAllowed = new Set<ModKind>([
        "stroke", "fill", "strokeWidth", "dash", "size", "bold", "italic", "align", "labelPos", "w", "h",
      ]);
      for (; i < toks.length; i++) {
        const t = toks[i];
        if (t.s) {
          if (labelTok) {
            errors.push({ line, message: "文字列リテラルは 1 文に 1 つだけです" });
            continue;
          }
          labelTok = t;
          continue;
        }
        if (directShape && (/^幅\d+$/.test(t.v) || /^高\d+$/.test(t.v))) {
          errors.push({ line, message: "直接 図形 幅x高 と 幅n/高n の併用は重複カテゴリでエラーです" });
          continue;
        }
        parseMod(t, modAllowed, mod, errors, line);
      }
      const wPtRaw = scaleToPt(mod.w ?? wM, N, "箱の幅", errors, line);
      const hPtRaw = scaleToPt(mod.h ?? hM, N, "箱の高", errors, line);
      if (wPtRaw === null || hPtRaw === null) continue;
      const widthPt = wPtRaw;
      const heightPt = hPtRaw;
      const pos = parsePlacement(placementTok, N, widthPt, heightPt, els, unitPx, errors, line);
      if (!pos) continue;
      // 頂点加算の結果も safe integer を保つ（MCodex レビュー）
      if (
        !Number.isSafeInteger(pos.x) ||
        !Number.isSafeInteger(pos.y) ||
        !Number.isSafeInteger(pos.x + widthPt) ||
        !Number.isSafeInteger(pos.y + heightPt)
      ) {
        errors.push({ line, message: "箱の座標が大きすぎます（安全な整数の範囲を超えます）" });
        continue;
      }
      if (labelTok && labelTok.v.trim() === "") {
        errors.push({ line, message: "箱のラベルが空です（ラベルを付けない箱は文字列ごと省略してください）" });
        continue;
      }
      if (!labelTok && (mod.size !== undefined || mod.bold || mod.italic || mod.align !== undefined || mod.labelPos !== undefined)) {
        errors.push({ line, message: "ラベルの無い箱に文字スタイル・ラベル位置は付けられません" });
        continue;
      }
      const shapeEl: Extract<El, { type: "shape" }> = {
        id: idFactory(),
        type: "shape",
        points: [
          { x: pos.x, y: pos.y },
          { x: pos.x + widthPt, y: pos.y },
          { x: pos.x + widthPt, y: pos.y + heightPt },
          { x: pos.x, y: pos.y + heightPt },
        ],
        kind,
        style: {
          stroke: mod.stroke ?? style.stroke,
          strokeWidth: mod.strokeWidth ?? style.strokeWidth,
          dash: mod.dash ?? style.dash,
          fill: mod.fill ?? style.fill,
        },
      };
      if (labelTok) {
        shapeEl.label = {
          lines: labelTok.v.split("\n"),
          size: mod.size ?? "M",
          bold: mod.bold ?? false,
          italic: mod.italic ?? false,
          align: mod.align ?? "center",
        };
        // 二層契約（§9）: GDL 生成物は既定値も明示保存する
        shapeEl.labelPos = mod.labelPos ?? "center";
      }
      withName(shapeEl, name.v);
      els.set(name.v, shapeEl);
      top.push(shapeEl);
      continue;
    }

    if (head.v === "テキスト") {
      // テキスト [<id> =] <配置> <内容> [修飾子]
      let i = 1;
      let name: string | null = null;
      if (isId(toks[i]) && toks[i + 1] && !toks[i + 1].s && toks[i + 1].v === "=") {
        name = toks[i].v;
        i += 2;
      }
      const placementTok = toks[i];
      if (!placementTok || placementTok.s) {
        errors.push({ line, message: "テキストの形式: テキスト [id =] <配置> \"内容\" [修飾子]" });
        continue;
      }
      i++;
      let labelTok: Tok | null = null;
      const mod: Mod = {};
      const modAllowed = new Set<ModKind>(["stroke", "size", "bold", "italic", "align", "w"]);
      for (; i < toks.length; i++) {
        const t = toks[i];
        if (t.s) {
          if (labelTok) {
            errors.push({ line, message: "文字列リテラルは 1 文に 1 つだけです" });
            continue;
          }
          labelTok = t;
          continue;
        }
        parseMod(t, modAllowed, mod, errors, line);
      }
      if (!labelTok) {
        errors.push({ line, message: "テキストの内容文字列がありません（\"…\" または 「…」 が必須）" });
        continue;
      }
      if (labelTok.v.trim() === "") {
        errors.push({ line, message: "テキストの内容が空です（見えない要素になるため作成できません）" });
        continue;
      }
      if (name && !defineName(name, line)) continue;
      const wPtRaw = scaleToPt(mod.w ?? 8, N, "テキストの幅", errors, line);
      if (wPtRaw === null) continue;
      const widthPt = wPtRaw;
      const body = {
        lines: labelTok.v.split("\n"),
        size: mod.size ?? "M",
        bold: mod.bold ?? false,
        italic: mod.italic ?? false,
        align: mod.align ?? "left",
      };
      // 上/左 配置で使う自身の高さ（推定レイアウト BBox。§4）
      const heightPt = textLayoutBBox(
        { unitPx },
        { id: "", type: "text", pos: { x: 0, y: 0 }, body, width: widthPt, style: defaultLineStyle() } as TextEl,
      ).y1;
      const pos = parsePlacement(placementTok, N, widthPt, heightPt, els, unitPx, errors, line);
      if (!pos) continue;
      if (!Number.isSafeInteger(pos.x) || !Number.isSafeInteger(pos.y)) {
        errors.push({ line, message: "テキストの座標が大きすぎます（安全な整数の範囲を超えます）" });
        continue;
      }
      const el: Extract<El, { type: "text" }> = {
        id: idFactory(),
        type: "text",
        pos,
        body,
        width: widthPt,
        style: {
          stroke: mod.stroke ?? defaultLineStyle().stroke,
          strokeWidth: defaultLineStyle().strokeWidth,
          dash: "solid",
          fill: "none",
        },
      };
      // BBox 端点（pos + width / 推定高さ）まで safe integer を保つ（MCodex レビュー）
      const bb = textLayoutBBox({ unitPx }, el);
      if (![bb.x0, bb.y0, bb.x1, bb.y1].every((v) => Number.isSafeInteger(v))) {
        errors.push({ line, message: "テキストの座標が大きすぎます（安全な整数の範囲を超えます）" });
        continue;
      }
      if (name) {
        withName(el, name);
        els.set(name, el);
      }
      top.push(el); // id 無しテキストは参照不可（名前がない）だが、El はトップレベルに保持する
      continue;
    }

    if (head.v === "線") {
      // 線 <端点> <矢印> <端点> [(<矢印> <端点>)...] [スタイル] — 矢印は必須
      const ar1 = toks[2];
      if (!ar1 || ar1.s || !["->", "<-", "<->", "-"].includes(ar1.v)) {
        errors.push({ line, message: `矢印演算子は -> / <- / <-> / - のいずれかです（「${ar1?.v ?? ""}」）` });
        continue;
      }
      const endpoints: Tok[] = [];
      const arrows: string[] = [];
      let i = 1;
      let dangling = false; // 矢印で終わっている
      for (;;) {
        endpoints.push(toks[i]);
        const a = toks[i + 1];
        const av = a && !a.s && ["->", "<-", "<->", "-"].includes(a.v) ? a.v : null;
        if (!av) break;
        arrows.push(av);
        i += 2;
        if (i >= toks.length) {
          errors.push({ line, message: "線の最後に端点がありません" });
          dangling = true;
          break;
        }
      }
      if (dangling) continue; // 原因は 1 つだけ伝える（端点の数など派生したエラーを重ねない）
      const modStart = i + 1;
      if (endpoints.length < 2) {
        errors.push({ line, message: "線には端点が 2 つ以上必要です" });
        continue;
      }
      const refCount = endpoints.filter((t) => !!parseRefEndpoint(t)).length;
      const coordCount = endpoints.filter(isCoord).length;
      if (refCount + coordCount !== endpoints.length) {
        errors.push({ line, message: "線の端点を解釈できません（id 参照 / id.辺 / 座標 (x,y) のいずれか）" });
        continue;
      }
      if (refCount > 0 && coordCount > 0) {
        errors.push({ line, message: "参照端点と座標端点の混在はエラーです" });
        continue;
      }
      if (refCount > 0 && endpoints.length !== 2) {
        errors.push({ line, message: "参照端点は 2 つまでです（参照 3 点以上はエラー。座標折れ線を使ってください）" });
        continue;
      }
      const mod: Mod = {};
      const modAllowed = new Set<ModKind>(["stroke", "strokeWidth", "dash"]);
      for (let j = modStart; j < toks.length; j++) parseMod(toks[j], modAllowed, mod, errors, line);
      let points: GridPt[] | null = null;
      if (refCount > 0) {
        const s = parseRefEndpoint(endpoints[0])!;
        const t = parseRefEndpoint(endpoints[1])!;
        // 組は線の端点にできない（§3.5・§11）。黙って組の外接矩形に配線しない
        const groupEnd = [s, t].find((e) => els.get(e.name)?.type === "group");
        if (groupEnd) {
          errors.push({ line, message: `組「${groupEnd.name}」は線の端点にできません（組の中の箱やテキストを指定してください）` });
          continue;
        }
        points = routeRefs(s, t, els, unitPx, errors, line);
      } else {
        const pts: GridPt[] = [];
        let bad = false;
        for (const t of endpoints) {
          const p = parseCoord(t, errors, line);
          if (!p) {
            bad = true;
            break;
          }
          const px = scaleToPt(p.x, N, "座標の x", errors, line);
          const py = scaleToPt(p.y, N, "座標の y", errors, line);
          if (px === null || py === null) {
            bad = true;
            break;
          }
          pts.push({ x: px, y: py }); // 座標はマス（§2.3）
        }
        if (bad) {
          points = null;
        } else {
          let ok = true;
          for (let j = 1; j < pts.length; j++) {
            if (pts[j].x === pts[j - 1].x && pts[j].y === pts[j - 1].y) {
              errors.push({ line, message: "座標折れ線に連続する同一座標の頂点は書けません" });
              ok = false;
              break;
            }
          }
          points = ok ? pts : null;
        }
      }
      if (!points) continue;
      if (points.some((p) => !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y))) {
        errors.push({ line, message: "線の座標が大きすぎます（安全な整数の範囲を超えます）" });
        continue;
      }
      const el: Extract<El, { type: "line" }> = {
        id: idFactory(),
        type: "line",
        points,
        arrowStart: arrows[0] === "<-" || arrows[0] === "<->",
        arrowEnd: arrows[arrows.length - 1] === "->" || arrows[arrows.length - 1] === "<->",
        style: {
          stroke: mod.stroke ?? defaultLineStyle().stroke,
          strokeWidth: mod.strokeWidth ?? defaultLineStyle().strokeWidth,
          dash: mod.dash ?? defaultLineStyle().dash,
          fill: "none",
        },
      };
      top.push(el); // 線は参照不可（id 構文なし）だが、El はトップレベルに保持する
      continue;
    }

    if (head.v === "組") {
      // 組 <名前> = [id, id, ...]
      const name = toks[1];
      const eq = toks[2];
      const openTok = toks[3];
      if (!isId(name) || !eq || eq.s || eq.v !== "=" || !openTok || openTok.s) {
        errors.push({ line, message: "組の形式: 組 <名前> = [id, id, ...]" });
        continue;
      }
      if (!defineName(name.v, line)) continue;
      // リストは空白の有無に依存せず [ / ID / , / ID / ] を字句として認識する（MCodex レビュー）
      const listToks = toks.slice(3);
      if (listToks.length === 0) {
        errors.push({ line, message: "組のリストが空です（1 つ以上の要素を列挙）" });
        continue;
      }
      if (listToks.some((t) => t.s)) {
        errors.push({ line, message: "組のリストに文字列リテラルは書けません" });
        continue;
      }
      let listOk = true;
      for (let i = 0; i < listToks.length; i++) {
        if (!/^[\p{L}\p{N}_[,\]]+$/u.test(listToks[i].v)) {
          listOk = false;
          break;
        }
        // トークン境界に id が隣接する（カンマなしの連続）と不正（例: [a b]）
        if (i + 1 < listToks.length) {
          const nxt = listToks[i + 1].v;
          if (/[\p{L}\p{N}_]$/u.test(listToks[i].v) && /^[\p{L}\p{N}_]/u.test(nxt)) {
            listOk = false;
            break;
          }
        }
      }
      const joined = listToks.map((t) => t.v).join("");
      if (listOk && !/^\[[\p{L}\p{N}_]*(,[\p{L}\p{N}_]+)*\]$/u.test(joined)) listOk = false;
      if (!listOk) {
        errors.push({ line, message: "組のリストの形式は [id, id, ...] です（カンマ区切りで、余分な文字は書けません）" });
        continue;
      }
      const members = joined.slice(1, -1) === "" ? [] : joined.slice(1, -1).split(",");
      if (members.length < 1) {
        errors.push({ line, message: "組のリストが空です（1 つ以上の要素を列挙）" });
        continue;
      }
      let memberOk = true;
      const seen = new Set<string>();
      for (const m of members) {
        const tok: Tok = { v: m, s: false };
        if (!isId(tok)) {
          errors.push({ line, message: `組のメンバー「${m}」は識別子ではありません` });
          memberOk = false;
          continue;
        }
        if (seen.has(m)) {
          errors.push({ line, message: `組のメンバー「${m}」が重複しています` });
          memberOk = false;
        }
        seen.add(m);
        if (!els.has(m)) {
          errors.push({ line, message: `組のメンバー「${m}」は定義されていません（前方参照は不可。線は組に入れられません）` });
          memberOk = false;
        }
        if (claimed.has(m)) {
          errors.push({ line, message: `要素「${m}」は既に別の組に所属しています` });
          memberOk = false;
        }
      }
      if (!memberOk) continue;
      for (const m of members) claimed.add(m);
      const memberEls = members.map((m) => els.get(m)!);
      const el: Extract<El, { type: "group" }> = {
        id: idFactory(),
        type: "group",
        children: memberEls,
      };
      withName(el, name.v);
      els.set(name.v, el);
      // 子要素をトップレベルから取り除き、組をそのソース行位置（末尾）に挿入する
      for (const me of memberEls) {
        const idx = top.indexOf(me);
        if (idx >= 0) top.splice(idx, 1);
      }
      top.push(el);
      continue;
    }

    errors.push({ line, message: `不明な文です: 「${head.v}」` });
  }

  if (errors.length) return { ok: false, errors };
  // 線は常に背面（仕様 §3.6）: 線を配列の先頭側（背面）へ安定パーティションする。
  // 線同士・図形/テキスト/組同士の前後関係はソース行順のまま。線は組に入らないため
  // トップレベルの分割だけで完結する。これにより「箱→線」の記述順（前方参照不可）でも
  // 箱が線の手前に描かれ、透明アンカーを重ねるようなハックが不要になる。
  const lineEls = top.filter((e) => e.type === "line");
  const otherEls = top.filter((e) => e.type !== "line");
  return { ok: true, elements: [...lineEls, ...otherEls] };
}
