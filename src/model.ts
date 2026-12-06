// 文書モデル（設計書 §5）
// すべての座標は pt 単位の整数。pitch の倍数であることは必須でない（GDL の自動配線や
// テキスト BBox 基準の配置は非整列座標を生み得る。最初の操作で格子に吸着される）。
// doc.id は自動保存スロットの分離（§7.5）に使う。他ツールでは無視される追加フィールド。

import { isSimplePolygon } from "./geometry"; // geometry からは型のみ逆参照のため循環しない
import { FONT_SIZE_MAX, FONT_SIZE_MIN, TEXT_WIDTH_DEFAULT } from "./config";
import { layoutRich, richHeight } from "./richtext";

export type GridPt = { x: number; y: number };
export type StrokeWidth = 1 | 2 | 3;
export type DashStyle = "solid" | "dashed" | "dotted";
// 文字サイズ: px の整数（FONT_SIZE_MIN〜MAX）。"S" / "M" / "L" は従来形式の別名（11 / 14 / 20px）で、そのまま有効
export type TextSize = "S" | "M" | "L" | number;

export function isValidTextSize(size: unknown): size is TextSize {
  if (size === "S" || size === "M" || size === "L") return true;
  return typeof size === "number" && Number.isInteger(size) && size >= FONT_SIZE_MIN && size <= FONT_SIZE_MAX;
}
export type TextAlign = "left" | "center" | "right";

export type Style = {
  stroke: string;
  strokeWidth: StrokeWidth;
  dash: DashStyle;
  fill: string; // 図形の塗り。"none" で透明
};

export type TextBody = {
  lines: string[];
  size: TextSize;
  bold?: boolean;
  italic?: boolean;
  align?: TextAlign;
};

// 図形ラベルの配置。中央は図形内、上下左右は図形の外側に隣接して配置する
export type LabelPos = "center" | "top" | "bottom" | "left" | "right";

export type LineEl = {
  id: string;
  type: "line";
  points: GridPt[]; // 2点以上の折れ線
  arrowStart: boolean;
  arrowEnd: boolean;
  style: Style;
};

export type ArrowState = { arrowStart: boolean; arrowEnd: boolean };

export const DEFAULT_ARROW: ArrowState = { arrowStart: false, arrowEnd: true };

// 矢印端の巡回順: 終端 → 両端 → なし → 始端 → 終端
export function cycleArrow(current: ArrowState): ArrowState {
  if (!current.arrowStart && current.arrowEnd) return { arrowStart: true, arrowEnd: true };
  if (current.arrowStart && current.arrowEnd) return { arrowStart: false, arrowEnd: false };
  if (!current.arrowStart && !current.arrowEnd) return { arrowStart: true, arrowEnd: false };
  return { arrowStart: false, arrowEnd: true };
}

export type ShapeEl = {
  id: string;
  type: "shape";
  points: GridPt[]; // 3点以上の単純多角形（自己交差なし。閉じるための重複点は持たない）
  // 省略時は従来の自由多角形。box figure は bbox の4隅を points に持つ
  kind?: ShapeKind;
  label?: TextBody;
  labelPos?: LabelPos; // 省略時は center
  name?: string; // GDL 上の名前（取り込み時に記録し、GDL 書き出しで再利用する。表示には使わない）
  style: Style;
};

export type ShapeKind = "polygon" | "ellipse" | "cylinder" | "brace-left" | "brace-right";

export const SHAPE_KINDS: readonly ShapeKind[] = ["polygon", "ellipse", "cylinder", "brace-left", "brace-right"];

export type TextEl = {
  id: string;
  type: "text";
  pos: GridPt;
  body: TextBody;
  width?: number; // 折り返し幅（pt）。省略時は既定幅
  name?: string; // GDL 上の名前（ShapeEl.name と同じ）
  style: Style;
};

export type GroupEl = {
  id: string;
  type: "group";
  children: El[];
  name?: string; // GDL 上の名前（ShapeEl.name と同じ）
};

export type El = LineEl | ShapeEl | TextEl | GroupEl;

// 座標系は二層構造（設計書 §4）:
// - 基本単位「pt」: すべての座標はこの整数。1pt = unitPx ピクセル（既定 2px）
// - ピッチ pitch: 操作（描線・移動・クリック吸着）が働く間隔。1〜12pt で可変（既定 8pt）
// ピッチを変えても既存要素の座標は変わらない。操作の粒度だけが変わる。
export type Doc = {
  version: 2;
  id: string; // 文書を識別する id。自動保存スロットの分離に使う（§7.5）
  unitPx: number; // 1pt の表示ピクセル（既定 2）
  pitch: number; // 操作間隔（pt、1〜12）
  elements: El[]; // 配列順 = Z順（末尾が最前面）
};

export const UNIT_PX_DEFAULT = 2;
export const PITCH_DEFAULT = 8; // 旧仕様の 1 セル（16px）と同じ見た目
export const PITCH_MIN = 1;
export const PITCH_MAX = 12;

export function clampPitch(p: unknown): number {
  const n = typeof p === "number" && Number.isFinite(p) ? Math.round(p) : PITCH_DEFAULT;
  return Math.min(PITCH_MAX, Math.max(PITCH_MIN, n));
}

export const DEFAULT_STROKE = "#111827";
export const DEFAULT_FILL = "#ffffff";

export function newId(): string {
  return "e" + Math.random().toString(36).slice(2, 10);
}

export function newDoc(): Doc {
  return { version: 2, id: newId(), unitPx: UNIT_PX_DEFAULT, pitch: PITCH_DEFAULT, elements: [] };
}

function scaleEl(el: El, f: number): El {
  switch (el.type) {
    case "line":
    case "shape":
      return { ...el, points: el.points.map((p) => ({ x: p.x * f, y: p.y * f })) } as El;
    case "text":
      return { ...el, pos: { x: el.pos.x * f, y: el.pos.y * f } };
    case "group":
      return { ...el, children: el.children.map((c) => scaleEl(c, f)) };
  }
}

// ---- テキストの無害化 ----

// XML 1.0 で表現できない文字。SVG に書き出すと整形式でなくなり、保存したファイルを開けなくなる
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function stripXmlInvalid(s: string): string {
  return s.replace(XML_INVALID, "");
}

function sanitizeElText(e: El): El {
  switch (e.type) {
    case "shape":
      return e.label ? { ...e, label: { ...e.label, lines: e.label.lines.map(stripXmlInvalid) } } : e;
    case "text":
      return { ...e, body: { ...e.body, lines: e.body.lines.map(stripXmlInvalid) } };
    case "group":
      return { ...e, children: e.children.map(sanitizeElText) };
    default:
      return e;
  }
}

// 文書内の全テキストから XML で表現できない文字を取り除く（純関数）
export function sanitizeDocText(doc: Doc): Doc {
  return { ...doc, elements: doc.elements.map(sanitizeElText) };
}

// ---- 読み込みデータの検証（外部ファイル由来の JSON を信用しない）----

// 子の無いグループを取り除く。旧版が残した空グループで文書全体が読めなくなるのを救済する
function pruneEmptyGroups(values: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const v of values) {
    const g = v as { type?: unknown; children?: unknown } | null;
    if (g && typeof g === "object" && g.type === "group" && Array.isArray(g.children)) {
      const children = pruneEmptyGroups(g.children);
      if (children.length) out.push({ ...g, children });
    } else {
      out.push(v);
    }
  }
  return out;
}

function isInt(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n);
}

function isValidPt(p: unknown): boolean {
  const t = p as GridPt;
  return !!t && isInt(t.x) && isInt(t.y);
}

function isValidStyle(s: unknown): boolean {
  const t = s as Style;
  return (
    !!t &&
    typeof t.stroke === "string" &&
    (t.strokeWidth === 1 || t.strokeWidth === 2 || t.strokeWidth === 3) &&
    (t.dash === "solid" || t.dash === "dashed" || t.dash === "dotted") &&
    typeof t.fill === "string"
  );
}

// 旧形式の boolean dash を現行 enum へ変換する。外部データを変更せず、検証前に再帰適用する。
function normalizeStyle(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const style = value as Record<string, unknown>;
  const dash = style.dash;
  return {
    ...style,
    dash: dash === true ? "dashed" : dash === false || dash === undefined ? "solid" : dash,
  };
}

function normalizeElementStyles(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const element = value as Record<string, unknown>;
  const normalized: Record<string, unknown> = { ...element };
  if ("style" in element) normalized.style = normalizeStyle(element.style);
  // name は v0.20 で追加した任意項目。それ以前のデータに偶然残っていた無効な値（文字列でない・長すぎる・
  // 名前を持たない線に付いている）で文書全体を読めなくしないよう、読み込み時に捨てる
  if ("name" in element) {
    const name = element.name;
    if (typeof name !== "string" || name.length > NAME_MAX || element.type === "line") delete normalized.name;
  }
  if (Array.isArray(element.children)) normalized.children = element.children.map(normalizeElementStyles);
  return normalized;
}

function isValidBody(b: unknown): boolean {
  const t = b as TextBody;
  return (
    !!t &&
    Array.isArray(t.lines) &&
    t.lines.every((l) => typeof l === "string") &&
    isValidTextSize(t.size) &&
    (t.bold === undefined || typeof t.bold === "boolean") &&
    (t.italic === undefined || typeof t.italic === "boolean") &&
    (t.align === undefined || t.align === "left" || t.align === "center" || t.align === "right")
  );
}

export const NAME_MAX = 64; // GDL 上の名前の最大長（文字数）

const LABEL_POSITIONS: readonly string[] = ["center", "top", "bottom", "left", "right"];

// seen を渡すと Doc 全体での id 一意性も検証する（重複 id は updateElDeep が複数要素を
// 巻き込むなど Doc の前提を壊すため）。shape は単純多角形の不変条件（§6.4）も読み込み時に保証する。
export function isValidEl(e: unknown, seen?: Set<string>): boolean {
  const t = e as El;
  if (!t || typeof t.id !== "string" || t.id.length === 0) return false;
  if (seen) {
    if (seen.has(t.id)) return false;
    seen.add(t.id);
  }
  // GDL 上の名前は任意。一意性や識別子としての妥当性は書き出し側で補正するので、ここでは型と長さだけ見る
  const name = (t as { name?: unknown }).name;
  if (name !== undefined && (typeof name !== "string" || name.length > NAME_MAX)) return false;
  switch (t.type) {
    case "line":
      return (
        Array.isArray(t.points) &&
        t.points.length >= 2 &&
        t.points.every(isValidPt) &&
        typeof t.arrowStart === "boolean" &&
        typeof t.arrowEnd === "boolean" &&
        isValidStyle(t.style)
      );
    case "shape":
      return (
        Array.isArray(t.points) &&
        t.points.length >= 3 &&
        t.points.every(isValidPt) &&
        isValidStyle(t.style) &&
        (t.kind === undefined || SHAPE_KINDS.includes(t.kind)) &&
        (t.label === undefined || isValidBody(t.label)) &&
        (t.labelPos === undefined || LABEL_POSITIONS.includes(t.labelPos)) &&
        isSimplePolygon(t.points).ok
      );
    case "text":
      return (
        isValidPt(t.pos) &&
        isValidBody(t.body) &&
        (t.width === undefined || (isInt(t.width) && t.width > 0)) &&
        isValidStyle(t.style)
      );
    case "group":
      return Array.isArray(t.children) && t.children.length >= 1 && t.children.every((c) => isValidEl(c, seen));
    default:
      return false;
  }
}

// 旧形式（v1: セル単位座標）を含む任意のデータを現行 Doc に変換する。不正なら null。
// v1 → v2 は「旧 1 セル = 8pt」で座標を 8 倍し、unitPx = gridPx/8 とする（見た目は 1px も変わらない）。
export function migrateDoc(data: unknown): Doc | null {
  const d = data as {
    version?: number;
    id?: unknown;
    elements?: unknown;
    gridPx?: number;
    unitPx?: number;
    pitch?: number;
  };
  if (!d || !Array.isArray(d.elements)) return null;
  const elements = pruneEmptyGroups(d.elements.map(normalizeElementStyles));
  // 壊れた metadata を開いただけで文書と自動保存が破損しないよう、要素を再帰的に検証する
  // （id の Doc 全体での一意性・shape の単純多角形不変条件を含む）
  const seenIds = new Set<string>();
  if (!elements.every((e) => isValidEl(e, seenIds))) return null;
  // id は保存された値をそのまま使う（不正なら採番）。旧形式のデータにも新規採番する
  const id = typeof d.id === "string" && d.id.length > 0 && d.id.length <= 64 ? d.id : newId();
  if (d.version === 2) {
    const unitPx = typeof d.unitPx === "number" && d.unitPx > 0 && d.unitPx <= 8 ? d.unitPx : UNIT_PX_DEFAULT;
    return { version: 2, id, unitPx, pitch: clampPitch(d.pitch), elements: (elements as El[]).map(sanitizeElText) };
  }
  if (d.version === 1) {
    const gridPx = typeof d.gridPx === "number" && [8, 16, 24, 32].includes(d.gridPx) ? d.gridPx : 16;
    const f = 8;
    return {
      version: 2,
      id,
      unitPx: gridPx / f,
      pitch: PITCH_DEFAULT,
      elements: (elements as El[]).map((e) => sanitizeElText(scaleEl(e, f))),
    };
  }
  return null;
}

export function defaultLineStyle(): Style {
  return { stroke: DEFAULT_STROKE, strokeWidth: 2, dash: "solid", fill: "none" };
}

export function defaultShapeStyle(): Style {
  return { stroke: DEFAULT_STROKE, strokeWidth: 2, dash: "solid", fill: DEFAULT_FILL };
}

function reorderElements(doc: Doc, ids: ReadonlySet<string>, front: boolean): Doc {
  const selected = doc.elements.filter((el) => ids.has(el.id));
  if (!selected.length) return doc;
  const rest = doc.elements.filter((el) => !ids.has(el.id));
  return { ...doc, elements: front ? [...rest, ...selected] : [...selected, ...rest] };
}

export function bringToFront(doc: Doc, ids: ReadonlySet<string>): Doc {
  return reorderElements(doc, ids, true);
}

export function sendToBack(doc: Doc, ids: ReadonlySet<string>): Doc {
  return reorderElements(doc, ids, false);
}

// ---- 文書操作（すべて純関数。元の doc は変更しない）----

export function addElement(doc: Doc, el: El): Doc {
  return { ...doc, elements: [...doc.elements, el] };
}

export function deleteElements(doc: Doc, ids: ReadonlySet<string>): Doc {
  return { ...doc, elements: doc.elements.filter((e) => !ids.has(e.id)) };
}

function movePt(p: GridPt, dx: number, dy: number): GridPt {
  return { x: p.x + dx, y: p.y + dy };
}

export function moveEl(el: El, dx: number, dy: number): El {
  switch (el.type) {
    case "line":
      return { ...el, points: el.points.map((p) => movePt(p, dx, dy)) };
    case "shape":
      return { ...el, points: el.points.map((p) => movePt(p, dx, dy)) };
    case "text":
      return { ...el, pos: movePt(el.pos, dx, dy) };
    case "group":
      return { ...el, children: el.children.map((c) => moveEl(c, dx, dy)) };
  }
}

export function moveElements(doc: Doc, ids: ReadonlySet<string>, dx: number, dy: number): Doc {
  return { ...doc, elements: doc.elements.map((e) => (ids.has(e.id) ? moveEl(e, dx, dy) : e)) };
}

export type PointElement = LineEl | ShapeEl;

// 頂点を1つだけ置き換える（線・図形のドラッグ変形用）。元の要素は変更しない。
export function moveVertex(el: PointElement, index: number, pt: GridPt): PointElement | null {
  if (index < 0 || index >= el.points.length) return null;
  return {
    ...el,
    points: el.points.map((p, i) => (i === index ? { x: pt.x, y: pt.y } : p)),
  };
}

// 図形の軸平行な辺を法線方向へ平行移動する。edgeIndex は始点側の頂点番号。
export function moveEdge(shape: ShapeEl, edgeIndex: number, newCoord: number): ShapeEl | null {
  if (edgeIndex < 0 || edgeIndex >= shape.points.length || !Number.isInteger(newCoord)) return null;
  const nextIndex = (edgeIndex + 1) % shape.points.length;
  const a = shape.points[edgeIndex];
  const b = shape.points[nextIndex];
  if (a.y === b.y) {
    return {
      ...shape,
      points: shape.points.map((p, i) => (i === edgeIndex || i === nextIndex ? { ...p, y: newCoord } : p)),
    };
  }
  if (a.x === b.x) {
    return {
      ...shape,
      points: shape.points.map((p, i) => (i === edgeIndex || i === nextIndex ? { ...p, x: newCoord } : p)),
    };
  }
  return null;
}

export function hasZeroLengthSegment(points: GridPt[]): boolean {
  for (let i = 1; i < points.length; i++) {
    if (points[i - 1].x === points[i].x && points[i - 1].y === points[i].y) return true;
  }
  return false;
}

// 画面ドラッグ用の絶対格子吸着。既存の snapStep はキーボード移動専用。
export function snapToGrid(value: number, pitch: number): number {
  return Math.round(value / pitch) * pitch;
}

// 格子吸着ステップ（設計書 §4.1）: value を dir 方向の「次のピッチ倍数」へ動かす移動量を返す。
// 既にピッチに整合していれば ±pitch（従来の 1 ステップ）。非整合ならピッチ未満の量で格子線に乗る。
// 細かいピッチで微調整した後に粗いピッチへ戻しても、1 押しで格子に合わせ直せる。
export function snapStep(value: number, dir: number, pitch: number): number {
  if (dir > 0) return Math.floor(value / pitch) * pitch + pitch - value;
  if (dir < 0) return Math.ceil(value / pitch) * pitch - pitch - value;
  return 0;
}

// 簡易リサイズ（設計書 §6.6 の「辺の平行移動」のキーボード版）。
// bbox の右端（dx≠0）/下端（dy≠0）にある頂点群だけを動かす。左上は固定。
// 幅・高さが 0 以下になる変形、幅（高さ）ゼロの線の横（縦）伸縮は null。
export function stretchEl(doc: Pick<Doc, "unitPx">, el: El, dx: number, dy: number): El | null {
  if (el.type !== "shape" && el.type !== "line") return null;
  const b = elementBBox(doc, el);
  if (dx !== 0 && b.x1 === b.x0) return null;
  if (dy !== 0 && b.y1 === b.y0) return null;
  if (dx !== 0 && b.x1 + dx <= b.x0) return null;
  if (dy !== 0 && b.y1 + dy <= b.y0) return null;
  const points = el.points.map((p) => ({
    x: dx !== 0 && p.x === b.x1 ? p.x + dx : p.x,
    y: dy !== 0 && p.y === b.y1 ? p.y + dy : p.y,
  }));
  return { ...el, points };
}

// グループ内も含めて id で要素を探す
export function findElDeep(doc: Doc, id: string): El | null {
  const walk = (els: El[]): El | null => {
    for (const e of els) {
      if (e.id === id) return e;
      if (e.type === "group") {
        const found = walk(e.children);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(doc.elements);
}

// グループ内も含めて id の要素を差し替える（純関数）
export function updateElDeep(doc: Doc, id: string, fn: (el: El) => El): Doc {
  const walk = (els: El[]): El[] =>
    els.map((e) => {
      if (e.id === id) return fn(e);
      if (e.type === "group") return { ...e, children: walk(e.children) };
      return e;
    });
  return { ...doc, elements: walk(doc.elements) };
}

// 要素をグループの中まで展開した、線・図形・テキストの一覧（スタイルの適用対象）
export function leafElsDeep(els: readonly El[]): Array<LineEl | ShapeEl | TextEl> {
  const out: Array<LineEl | ShapeEl | TextEl> = [];
  const walk = (e: El): void => {
    if (e.type === "group") e.children.forEach(walk);
    else out.push(e);
  };
  els.forEach(walk);
  return out;
}

// 要素（グループの中も含む）が持つ文字: 図形ラベルと単独テキストの本文
export function textBodiesDeep(els: readonly El[]): TextBody[] {
  const out: TextBody[] = [];
  const walk = (e: El): void => {
    if (e.type === "text") out.push(e.body);
    else if (e.type === "shape" && e.label) out.push(e.label);
    else if (e.type === "group") e.children.forEach(walk);
  };
  els.forEach(walk);
  return out;
}

// グループ内も含めて id の要素を取り除く（純関数）。
// 子が無くなったグループも取り除く（空グループは isValidEl が拒否するため、残すと文書ごと読めなくなる）
export function removeElDeep(doc: Doc, id: string): Doc {
  const walk = (els: El[]): El[] =>
    els
      .filter((e) => e.id !== id)
      .map((e) => (e.type === "group" ? { ...e, children: walk(e.children) } : e))
      .filter((e) => e.type !== "group" || e.children.length > 0);
  return { ...doc, elements: walk(doc.elements) };
}

// グループ化（設計書 §6.9）: 選択要素を取り除き、選択中で最前面だった位置に GroupEl を挿入。
// children の並びは元の相対 Z 順を維持する。2 個未満なら null。
export function groupElements(doc: Doc, ids: ReadonlySet<string>): { doc: Doc; groupId: string } | null {
  const selected = doc.elements.filter((e) => ids.has(e.id));
  if (selected.length < 2) return null;
  let maxIdx = -1;
  doc.elements.forEach((e, i) => {
    if (ids.has(e.id)) maxIdx = i;
  });
  const group: GroupEl = { id: newId(), type: "group", children: selected };
  const elements: El[] = [];
  doc.elements.forEach((e, i) => {
    if (!ids.has(e.id)) elements.push(e);
    if (i === maxIdx) elements.push(group);
  });
  return { doc: { ...doc, elements }, groupId: group.id };
}

// グループ解除（設計書 §6.9): グループがあった位置に children をその並びのまま展開する
export function ungroupElements(doc: Doc, ids: ReadonlySet<string>): { doc: Doc; childIds: string[] } {
  const childIds: string[] = [];
  const elements: El[] = [];
  for (const e of doc.elements) {
    if (ids.has(e.id) && e.type === "group") {
      elements.push(...e.children);
      childIds.push(...e.children.map((c) => c.id));
    } else {
      elements.push(e);
    }
  }
  return { doc: { ...doc, elements }, childIds };
}

// コピー/複製用: 深いコピーを作り、グループ内も含めて id を振り直す
export function reassignIds(el: El): El {
  const copy = structuredClone(el);
  const walk = (e: El): void => {
    e.id = newId();
    if (e.type === "group") e.children.forEach(walk);
  };
  walk(copy);
  return copy;
}

export type BBox = { x0: number; y0: number; x1: number; y1: number };

// テキストの近似文字幅（言語仕様書 §4）: 全角・日本語文字 1.0×サイズ / 半角・ASCII 0.6×サイズ /
// 空白 0.5×サイズ。太字は ×1.1、斜体は無視。実描画（canvas 計測）とは一致しない近似。
function approxCharWidth(ch: string, size: number, bold?: boolean): number {
  const base = /\s/.test(ch) ? size * 0.5 : ch.codePointAt(0)! > 0x7f ? size : size * 0.6;
  return bold ? base * 1.1 : base;
}

export function approxTextMeasure(size: number, bold?: boolean): (s: string) => number {
  return (s: string) => Array.from(s).reduce((a, c) => a + approxCharWidth(c, size, bold), 0);
}

// テキストのレイアウト BBox（言語仕様書 §4）。配置参照・組の外接矩形に使う。
// 高さ = 推定行数 × 行送り（round(size×1.45) px ÷ unitPx）を ceil で pt 整数化。
// width 未設定（既存データ）は TEXT_WIDTH_DEFAULT へフォールバックする（言語仕様書 §9）。
export function textLayoutBBox(doc: Pick<Doc, "unitPx">, t: TextEl): BBox {
  const width = t.width ?? TEXT_WIDTH_DEFAULT;
  const maxPx = width * doc.unitPx;
  // 行頭記法（見出し・箇条書き）も表示と同じ規則で展開し、行ごとの行送りを合計する
  const rows = layoutRich(t.body, maxPx, (s, px, bold) => approxTextMeasure(px, bold)(s));
  const heightPt = Math.ceil(richHeight(rows) / doc.unitPx);
  return { x0: t.pos.x, y0: t.pos.y, x1: t.pos.x + width, y1: t.pos.y + heightPt };
}

// BBox 計算は unitPx に依存する（テキストの行送り換算）ため Doc を必須とする（言語仕様書 §9）。
// 呼び出し側は unitPx の出所（Doc）を明示しなければならない。
export function elementBBox(doc: Pick<Doc, "unitPx">, el: El): BBox {
  switch (el.type) {
    case "line":
    case "shape": {
      const xs = el.points.map((p) => p.x);
      const ys = el.points.map((p) => p.y);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    case "text":
      return textLayoutBBox(doc, el);
    case "group":
      if (!el.children.length) return { x0: 0, y0: 0, x1: 0, y1: 0 };
      return el.children.map((c) => elementBBox(doc, c)).reduce((a, b) => ({
        x0: Math.min(a.x0, b.x0),
        y0: Math.min(a.y0, b.y0),
        x1: Math.max(a.x1, b.x1),
        y1: Math.max(a.y1, b.y1),
      }));
  }
}

// 図形の種類変換。形状は現在の bbox に正規化し、ラベル・位置・スタイルは保持する。
export function convertShapeKind(doc: Pick<Doc, "unitPx">, shape: ShapeEl, kind: ShapeKind): ShapeEl {
  const b = elementBBox(doc, shape);
  const points: GridPt[] = [
    { x: b.x0, y: b.y0 },
    { x: b.x1, y: b.y0 },
    { x: b.x1, y: b.y1 },
    { x: b.x0, y: b.y1 },
  ];
  if (kind === "polygon") {
    const { kind: _kind, ...withoutKind } = shape;
    return { ...withoutKind, points };
  }
  return { ...shape, points, kind };
}

// トップレベル要素の bbox が矩形に完全包含される id を返す（ラバーバンド選択用）。
export function idsInRect(doc: Doc, x0: number, y0: number, x1: number, y1: number): string[] {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  return doc.elements
    .filter((el) => {
      const b = elementBBox(doc, el);
      return b.x0 >= left && b.x1 <= right && b.y0 >= top && b.y1 <= bottom;
    })
    .map((el) => el.id);
}
