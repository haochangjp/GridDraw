// GDL 書き出し（言語仕様書 §12）: 図の現在の状態を GDL のテキストにする。compileGdl の逆方向。
// 元の GDL の書き方（部品・相対配置・参照による線）は復元しない。位置はすべて絶対座標、線はすべて座標折れ線で書く。
// 取り込み時に記録した名前（El.name）は再利用する。DOM 非依存の純粋な変換。

import { FILL_NAMES, SHAPE_KIND_NAMES, STROKE_NAMES, isGdlId, normalizeGdlWord } from "./gdl";
import { TEXT_WIDTH_DEFAULT } from "./config";
import {
  DEFAULT_FILL,
  DEFAULT_STROKE,
  NAME_MAX,
  PITCH_MAX,
  stripXmlInvalid,
  type Doc,
  type El,
  type GridPt,
  type GroupEl,
  type LineEl,
  type ShapeEl,
  type ShapeKind,
  type Style,
  type TextBody,
  type TextEl,
} from "./model";

export type GdlExportResult = {
  text: string; // GDL 全文。書き出せる要素が 1 つも無ければ空文字列
  count: number; // 書き出した要素の数（箱・テキスト・線・組）
  notes: string[]; // 図と GDL が一致しない点（書き出せなかった要素、失われる情報）。無ければ空
};

type Rect = { x: number; y: number; w: number; h: number };

function invert<T extends string>(names: Record<string, T>): Map<T, string> {
  const out = new Map<T, string>();
  for (const key of Object.keys(names)) if (!out.has(names[key])) out.set(names[key], key);
  return out;
}

const KIND_WORD = invert<ShapeKind>(SHAPE_KIND_NAMES);
const STROKE_WORD = invert(STROKE_NAMES);
const FILL_WORD = invert(FILL_NAMES);
const WIDTH_WORD: Record<number, string> = { 1: "線細", 3: "線太" };
const DASH_WORD: Record<string, string> = { dashed: "破線", dotted: "点線" };
const SIZE_WORD: Record<string, string> = { S: "文字小", L: "文字大" };
const SIZE_ALIAS: Record<number, string> = { 11: "S", 14: "M", 20: "L" };
const ALIGN_WORD: Record<string, string> = { left: "寄せ左", center: "寄せ中", right: "寄せ右" };
const LABEL_POS_WORD: Record<string, string> = { top: "ラベル上", bottom: "ラベル下", left: "ラベル左", right: "ラベル右" };
const FALLBACK_NAME = { shape: "box", text: "text", group: "group" } as const;
const NAME_LENGTH = 16; // ラベルから作る名前の最大長
// 書き出す座標の上限（絶対値）。取り込み側は安全な整数（2^53 未満）しか受け付けず、テキストは推定の高さを足した
// 下端まで検査する。高さの分の余裕を残して、上限を低めに取る
const COORD_LIMIT = 2 ** 50;

// 図形を「幅x高 位置(x,y)」で表せる矩形として読む。箱型の図形（楕円・円柱・中括弧）は外接矩形で持っている。
// 自由多角形は、頂点が外接矩形の 4 隅と一致する場合だけ長方形として扱う。
function rectOf(shape: ShapeEl): Rect | null {
  const xs = shape.points.map((p) => p.x);
  const ys = shape.points.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  if (x1 <= x0 || y1 <= y0) return null;
  if ((shape.kind ?? "polygon") === "polygon") {
    if (shape.points.length !== 4) return null;
    const corners = new Set(shape.points.map((p) => `${p.x},${p.y}`));
    for (const c of [`${x0},${y0}`, `${x1},${y0}`, `${x1},${y1}`, `${x0},${y1}`]) if (!corners.has(c)) return null;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// 取り込み側は改行を \n だけで扱う（\r は読み捨てる）ので、書き出しでも \n にそろえる。
// 行ごとに変換してから連結する（行末の \r と行の区切りが \r\n としてまとめられ、改行が 1 つ減るのを避ける）
function bodyText(body: TextBody | undefined): string {
  return body ? stripXmlInvalid(body.lines.map((l) => l.replace(/\r\n?/g, "\n")).join("\n")) : "";
}

// GDL の文字列リテラル（"…"）。取り込み側の字句規則（\\ \" \n）に合わせてエスケープする
function quote(text: string): string {
  return '"' + text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"';
}

// 連続する同一座標は GDL ではエラーになるので詰める
function distinctPoints(points: GridPt[]): GridPt[] {
  return points.filter((p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) [x, y] = [y, x % y];
  return x;
}

// 線分が矩形の内側（辺上を除く）を通るか。箱の辺に接しているだけの線は「手前に重なっている」と数えない
function crossesInside(a: GridPt, b: GridPt, r: Rect): boolean {
  const e = 0.25; // 座標は整数なので、辺の上をなぞる線分はこの余白で除外できる
  let t0 = 0;
  let t1 = 1;
  const clip = (delta: number, from: number, lo: number, hi: number): boolean => {
    if (delta === 0) return from > lo && from < hi;
    const ta = (lo - from) / delta;
    const tb = (hi - from) / delta;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
    return t0 < t1;
  };
  return clip(b.x - a.x, a.x, r.x + e, r.x + r.w - e) && clip(b.y - a.y, a.y, r.y + e, r.y + r.h - e);
}

function labelName(text: string): string {
  const firstLine = text.split("\n").find((l) => l.trim() !== "") ?? "";
  const letters = Array.from(firstLine.replace(/^\s*(#{1,2}|-)\s+/, "")).filter((c) => /[\p{L}\p{N}_]/u.test(c));
  return normalizeGdlWord(letters.slice(0, NAME_LENGTH).join(""));
}

export function exportGdl(elements: readonly El[], doc: Pick<Doc, "pitch">): GdlExportResult {
  const notes: string[] = [];
  const shapes = new Map<ShapeEl, Rect>();
  const texts: TextEl[] = [];
  const lines: { el: LineEl; points: GridPt[]; order: number }[] = [];
  const shapeOrder = new Map<ShapeEl, number>(); // 描画順（グループの中も含めた通し番号。線との前後判定用）
  let order = 0;
  const keptGroups = new Set<GroupEl>();
  let freePolygons = 0;
  let emptyTexts = 0;
  let brokenLines = 0;
  let groupedLines = 0;

  // ---- 1. 書き出せる要素を拾う ----
  const collect = (el: El, inGroup: boolean): boolean => {
    if (el.type === "shape") {
      const rect = rectOf(el);
      if (!rect) {
        freePolygons++;
        return false;
      }
      shapes.set(el, rect);
      shapeOrder.set(el, order++);
      return true;
    }
    if (el.type === "text") {
      if (bodyText(el.body).trim() === "") {
        emptyTexts++;
        return false;
      }
      texts.push(el);
      return true;
    }
    if (el.type === "line") {
      const points = distinctPoints(el.points);
      if (points.length < 2) {
        brokenLines++;
        return false;
      }
      if (inGroup) groupedLines++;
      lines.push({ el, points, order: order++ });
      return false; // 線は組のメンバーにできない
    }
    let members = 0;
    for (const child of el.children) if (collect(child, true)) members++;
    if (members > 0) keptGroups.add(el);
    return members > 0;
  };
  elements.forEach((el) => collect(el, false));

  if (freePolygons) notes.push(`長方形でない多角形 ${freePolygons} 個は GDL で表せないため、書き出していません`);
  if (emptyTexts) notes.push(`内容が空のテキスト ${emptyTexts} 個は書き出していません`);
  if (brokenLines) notes.push(`長さのない線 ${brokenLines} 本は書き出していません`);
  if (groupedLines) notes.push(`グループ内の線 ${groupedLines} 本は、グループから外して書き出しました（GDL の組には線を入れられません）`);

  const count = shapes.size + texts.length + lines.length + keptGroups.size;
  if (shapes.size + texts.length + lines.length === 0) return { text: "", count: 0, notes };

  // ---- 2. 1 マスの大きさ（方眼N）と原点 ----
  // すべての座標・寸法が N の倍数になる N を選ぶ。文書のピッチで割り切れればそれを使い、
  // 細かく動かした図では割り切れる最大の N（最悪 1）まで下げる
  let divisor = 0;
  let minX = Infinity;
  let minY = Infinity;
  const coord = (p: GridPt): void => {
    divisor = gcd(divisor, gcd(p.x, p.y));
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
  };
  for (const r of shapes.values()) {
    coord({ x: r.x, y: r.y });
    divisor = gcd(divisor, gcd(r.w, r.h));
  }
  for (const t of texts) {
    coord(t.pos);
    divisor = gcd(divisor, t.width ?? TEXT_WIDTH_DEFAULT);
  }
  for (const l of lines) l.points.forEach(coord);
  let unit = doc.pitch;
  if (divisor % unit !== 0) {
    unit = 1;
    for (let n = PITCH_MAX; n > 1; n--) {
      if (divisor % n === 0) {
        unit = n;
        break;
      }
    }
  }
  // GDL の座標は非負なので、負の座標があれば全体をマス単位で平行移動する
  const shiftX = minX < 0 ? Math.ceil(-minX / unit) * unit : 0;
  const shiftY = minY < 0 ? Math.ceil(-minY / unit) * unit : 0;
  if (shiftX || shiftY) notes.push("負の座標を含むため、全体を平行移動して書き出しました（要素どうしの位置関係は変わりません）");
  // 取り込み側が受け付けない大きさの座標（平行移動後。箱の右下・テキストの右端を含む）を持つ図は書き出さない
  const extent = [
    ...[...shapes.values()].flatMap((r) => [r.x + shiftX, r.y + shiftY, r.x + r.w + shiftX, r.y + r.h + shiftY]),
    ...texts.flatMap((t) => [t.pos.x + shiftX, t.pos.y + shiftY, t.pos.x + shiftX + (t.width ?? TEXT_WIDTH_DEFAULT)]),
    ...lines.flatMap((l) => l.points.flatMap((p) => [p.x + shiftX, p.y + shiftY])),
  ];
  if (!extent.every((v) => Number.isInteger(v) && Math.abs(v) <= COORD_LIMIT)) {
    return { text: "", count: 0, notes: [...notes, "座標が大きすぎるため GDL にできません"] };
  }
  const cell = (pt: number): number => pt / unit;
  const at = (p: GridPt): string => `(${cell(p.x + shiftX)},${cell(p.y + shiftY)})`;

  // ---- 3. 名前 ----
  // 取り込み時の字句解析と同じ変換をかけた形で扱う（「A１」と「A1」は読むと同じ名前になる）
  const storedName = (el: El): string | undefined => {
    const name = (el as ShapeEl | TextEl | GroupEl).name;
    return name === undefined ? undefined : normalizeGdlWord(name);
  };
  // 記録済みの名前を先に確定し（図の中で重複していれば先に出たものを優先）、残りはラベルから作る
  const names = new Map<El, string>();
  const taken = new Set<string>();
  const named: El[] = []; // 名前が要る要素（Z 順）
  const walkNamed = (el: El, inGroup: boolean): void => {
    if (el.type === "shape" && shapes.has(el)) named.push(el);
    else if (el.type === "text" && texts.includes(el) && (inGroup || el.name !== undefined)) named.push(el);
    else if (el.type === "group" && keptGroups.has(el)) {
      el.children.forEach((c) => walkNamed(c, true));
      named.push(el);
    }
  };
  elements.forEach((el) => walkNamed(el, false));
  for (const el of named) {
    const stored = storedName(el);
    if (stored !== undefined && isGdlId(stored) && !taken.has(stored)) {
      names.set(el, stored);
      taken.add(stored);
    }
  }
  for (const el of named) {
    if (names.has(el)) continue;
    const stored = storedName(el);
    const fromLabel = el.type === "shape" ? labelName(bodyText(el.label)) : el.type === "text" ? labelName(bodyText(el.body)) : "";
    const candidates = [stored, fromLabel].filter((s): s is string => !!s && isGdlId(s));
    const base = candidates[0] ?? FALLBACK_NAME[el.type as "shape" | "text" | "group"];
    // 候補が重複したときは 2 から番号を足す（web, web_2, …）。候補が無い要素は box1, box2, … と番号を振る
    // 番号を足しても記録できる長さ（NAME_MAX）に収める
    let name = candidates.length ? base : `${base}1`;
    for (let n = 2; taken.has(name); n++) {
      const suffix = candidates.length ? `_${n}` : `${n}`;
      let head = base;
      while (head.length + suffix.length > NAME_MAX) head = Array.from(head).slice(0, -1).join("");
      name = head + suffix;
    }
    names.set(el, name);
    taken.add(name);
  }

  // ---- 4. 文を組み立てる ----
  let unknownColors = 0;
  const strokeMods = (style: Style, withFill: boolean): string[] => {
    const mods: string[] = [];
    if (style.stroke !== DEFAULT_STROKE) {
      const word = STROKE_WORD.get(style.stroke);
      if (word) mods.push("色" + word);
      else unknownColors++;
    }
    if (withFill && style.fill !== DEFAULT_FILL) {
      const word = FILL_WORD.get(style.fill);
      if (word) mods.push("塗り" + word);
      else unknownColors++;
    }
    if (WIDTH_WORD[style.strokeWidth]) mods.push(WIDTH_WORD[style.strokeWidth]);
    if (DASH_WORD[style.dash]) mods.push(DASH_WORD[style.dash]);
    return mods;
  };
  const textMods = (body: TextBody, defaultAlign: "left" | "center"): string[] => {
    const mods: string[] = [];
    // px 指定でも 小 / 中 / 大 と同じ大きさ（11 / 14 / 20px）なら語で書く。中は既定なので書かない
    const size = typeof body.size === "number" ? (SIZE_ALIAS[body.size] ?? body.size) : body.size;
    if (typeof size === "number") mods.push(`文字${size}`);
    else if (SIZE_WORD[size]) mods.push(SIZE_WORD[size]);
    if (body.bold) mods.push("太字");
    if (body.italic) mods.push("斜体");
    const align = body.align ?? defaultAlign;
    if (align !== defaultAlign) mods.push(ALIGN_WORD[align]);
    return mods;
  };

  const out: string[] = [];
  const emit = (el: El): void => {
    if (el.type === "shape") {
      const r = shapes.get(el);
      if (!r) return;
      const label = bodyText(el.label);
      const parts = [
        `箱 ${names.get(el)} = ${KIND_WORD.get(el.kind ?? "polygon")} ${cell(r.w)}x${cell(r.h)}`,
        `位置${at({ x: r.x, y: r.y })}`,
      ];
      if (label.trim() !== "") parts.push(quote(label));
      parts.push(...strokeMods(el.style, true));
      if (el.label && label.trim() !== "") {
        parts.push(...textMods(el.label, "center"));
        const pos = el.labelPos ?? "center";
        if (LABEL_POS_WORD[pos]) parts.push(LABEL_POS_WORD[pos]);
      }
      out.push(parts.join(" "));
    } else if (el.type === "text") {
      if (!texts.includes(el)) return;
      const name = names.get(el);
      const parts = [name ? `テキスト ${name} =` : "テキスト", `位置${at(el.pos)}`, quote(bodyText(el.body))];
      const width = el.width ?? TEXT_WIDTH_DEFAULT;
      if (width !== 8 * unit) parts.push(`幅${cell(width)}`); // 省略時の既定は 8 マス
      // 単独テキストの色は線色の欄に入っている。線幅・線種は意味を持たないので書かない
      if (el.style.stroke !== DEFAULT_STROKE) {
        const word = STROKE_WORD.get(el.style.stroke);
        if (word) parts.push("色" + word);
        else unknownColors++;
      }
      parts.push(...textMods(el.body, "left"));
      out.push(parts.join(" "));
    } else if (el.type === "group") {
      // 子を先に定義してから組にまとめる（組の行で子がトップレベルから外れ、組がその位置に入る）
      el.children.forEach(emit);
      if (!keptGroups.has(el)) return;
      const members = el.children.map((c) => names.get(c)).filter((n): n is string => n !== undefined);
      out.push(`組 ${names.get(el)} = [${members.join(", ")}]`);
    }
  };
  elements.forEach(emit);

  // 線は取り込み時に必ず背面へ回るので、箱のあとにまとめて書く（線どうしの前後は Z 順のまま）
  if (lines.length && out.length) out.push("");
  let frontLines = 0;
  for (const { el, points, order: lineOrder } of lines) {
    const last = points.length - 2;
    let stmt = `線 ${at(points[0])}`;
    for (let i = 0; i <= last; i++) {
      const start = i === 0 && el.arrowStart;
      const end = i === last && el.arrowEnd;
      stmt += ` ${start && end ? "<->" : start ? "<-" : end ? "->" : "-"} ${at(points[i + 1])}`;
    }
    out.push([stmt, ...strokeMods(el.style, false)].join(" "));
    // 塗りのある図形の手前を横切っている線は、GDL にすると図形の後ろに隠れる
    const covers = [...shapes].some(
      ([shape, r]) =>
        shapeOrder.get(shape)! < lineOrder &&
        shape.style.fill !== "none" &&
        points.some((p, i) => i > 0 && crossesInside(points[i - 1], p, r)),
    );
    if (covers) frontLines++;
  }
  if (frontLines) notes.push(`図形の手前を通っている線 ${frontLines} 本は、取り込み直すと図形の後ろに回ります（GDL では線は常に背面です）`);
  if (unknownColors) notes.push(`既定の色見本にない色 ${unknownColors} か所は、既定の色で書き出しました`);

  const header = `#griddraw v1 方眼${unit}`;
  return { text: [header, "", ...out].join("\n") + "\n", count, notes };
}
