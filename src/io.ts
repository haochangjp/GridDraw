// SVG 入出力（設計書 §7.1, §7.2）
// 書き出す SVG は「どのビューアでも表示できる素直な SVG」＋「完全復元用のモデル JSON（metadata）」の
// 二重構造。読み込みは metadata の JSON だけを使う（表示部分は次回保存時にモデルから再生成される）。

import { migrateDoc, sanitizeDocText, stripXmlInvalid, type Doc, type El } from "./model";
import { applyDashStyle, make, renderLabel, renderTextBody, shapeBody } from "./view";

const FORMAT_VERSION = "1";

function collectArrowColors(els: El[], out = new Set<string>()): Set<string> {
  for (const e of els) {
    if (e.type === "line" && (e.arrowStart || e.arrowEnd)) out.add(e.style.stroke);
    else if (e.type === "group") collectArrowColors(e.children, out);
  }
  return out;
}

function buildEl(e: El, cell: number, markerIds: ReadonlyMap<string, string>): SVGElement {
  switch (e.type) {
    case "line": {
      const pl = make("polyline", {
        points: e.points.map((p) => `${p.x * cell},${p.y * cell}`).join(" "),
        fill: "none",
        stroke: e.style.stroke,
        "stroke-width": e.style.strokeWidth,
        "stroke-linejoin": "round",
      });
      applyDashStyle(pl, e.style.dash);
      const mid = markerIds.get(e.style.stroke);
      if (e.arrowEnd && mid) pl.setAttribute("marker-end", `url(#${mid})`);
      if (e.arrowStart && mid) pl.setAttribute("marker-start", `url(#${mid})`);
      return pl;
    }
    case "shape": {
      const body = shapeBody(e, cell);
      if (!e.label) return body;
      const g = make("g");
      g.append(body, renderLabel(e, cell));
      return g;
    }
    case "text":
      return renderTextBody(e, cell);
    case "group": {
      const g = make("g");
      for (const c of e.children) g.appendChild(buildEl(c, cell, markerIds));
      return g;
    }
  }
}

function maxStrokeWidth(els: El[]): number {
  let m = 0;
  for (const e of els) {
    if (e.type === "group") m = Math.max(m, maxStrokeWidth(e.children));
    else if (e.type === "line" || e.type === "shape") m = Math.max(m, e.style.strokeWidth);
  }
  return m;
}

// 文書を単体で表示できる SVG 文字列に書き出す。
// viewBox はテキストの実測寸法を含む描画 BBox ＋ 1 セルの余白（線幅・矢じりのはみ出しもこの余白に収まる）。
export function exportSvg(source: Doc): string {
  // XML で表現できない文字が残っていると、書き出した SVG が整形式でなくなり二度と開けない。
  // 入力時にも除去しているが、どの経路で入った文字でも保存結果は必ず開けるようここでも保証する
  const doc = sanitizeDocText(source);
  const cell = doc.unitPx; // 座標換算は基本単位（pt → px）
  const svg = make("svg") as SVGSVGElement;
  const defs = make("defs");
  // マーカー id は色ごとの連番（色文字列から生成すると異なる色が同じ id に潰れ得るため）
  const markerIds = new Map<string, string>([...collectArrowColors(doc.elements)].map((c, i) => [c, `arrow-${i}`]));
  for (const [color, id] of markerIds) {
    const m = make("marker", {
      id,
      viewBox: "0 0 10 10",
      refX: 9,
      refY: 5,
      markerWidth: 7,
      markerHeight: 7,
      orient: "auto-start-reverse",
      markerUnits: "strokeWidth",
    });
    m.appendChild(make("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: color }));
    defs.appendChild(m);
  }
  const content = make("g") as SVGGElement;
  for (const e of doc.elements) content.appendChild(buildEl(e, cell, markerIds));
  svg.append(defs, content);

  // テキスト寸法の実測（getBBox）にはレイアウトが必要なので、画面外に一時追加する。
  // 出力を汚さないよう、位置決めスタイルは外側のラッパーに付ける
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;left:-100000px;top:0;";
  holder.appendChild(svg);
  document.body.appendChild(holder);
  let bb: DOMRect;
  try {
    bb = content.getBBox();
  } finally {
    holder.remove(); // 例外時にも画面外要素を残さない
  }

  // getBBox はジオメトリのみで線幅・矢じりを含まない。方眼 1 マス分に加えて
  // 線幅の半分＋矢じりのはみ出し（markerUnits=strokeWidth、垂直方向 ≦3.5×線幅）を明示的に確保する
  const margin = doc.pitch * doc.unitPx + 4 * maxStrokeWidth(doc.elements);
  const x = Math.floor(bb.x - margin);
  const y = Math.floor(bb.y - margin);
  const w = Math.ceil(bb.width + margin * 2);
  const h = Math.ceil(bb.height + margin * 2);
  svg.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(h));

  // 完全復元用メタデータ。XML エスケープは textContent 経由でシリアライザが行う
  const meta = make("metadata", { id: "griddraw", "data-app": "griddraw", "data-format": FORMAT_VERSION });
  meta.textContent = JSON.stringify({
    version: doc.version,
    unitPx: doc.unitPx,
    pitch: doc.pitch,
    elements: doc.elements,
  });
  svg.insertBefore(meta, svg.firstChild);

  return `<?xml version="1.0" encoding="UTF-8"?>\n` + new XMLSerializer().serializeToString(svg);
}

// SVG の描画範囲を PNG Blob に変換する。ids=null は文書全体、指定時はトップレベル要素のみ。
// background を省略/null にすると透明、色文字列を渡すとその色で全面を塗る。
export async function exportPngBlob(
  doc: Doc,
  ids: ReadonlySet<string> | null,
  scale = 2,
  background: string | null = null,
): Promise<Blob | null> {
  const elements = ids ? doc.elements.filter((el) => ids.has(el.id)) : doc.elements;
  if (!elements.length || !Number.isFinite(scale) || scale <= 0) return null;
  const target: Doc = { ...doc, elements };
  let url: string | null = null;
  try {
    const svgText = exportSvg(target);
    url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("SVG画像の読み込みに失敗しました"));
      image.src = url!;
    });
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (background !== null) {
      context.fillStyle = background;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  } catch (err) {
    console.error(err);
    return null;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

// 自アプリ産 SVG の読み込み。metadata が無い/壊れている場合は null（設計書 §7.2: 自アプリ産のみ）
// 旧形式（v1）のファイルは migrateDoc が現行形式へ変換する。
export function importSvg(text: string): Doc | null {
  try {
    // 旧版が制御文字入りのテキストをそのまま書き出した SVG は整形式でない。取り除いてから解析して救済する
    // （metadata の JSON 内では制御文字はエスケープ済みなので、文書データは損なわれない）
    const dom = new DOMParser().parseFromString(stripXmlInvalid(text), "image/svg+xml");
    if (dom.querySelector("parsererror")) return null;
    const meta = dom.querySelector("metadata#griddraw");
    if (!meta?.textContent) return null;
    return migrateDoc(JSON.parse(meta.textContent));
  } catch {
    return null;
  }
}
