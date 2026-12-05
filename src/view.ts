// モデル → SVG DOM の描画（設計書 §3.2, §3.3）
// 変更のたびに要素レイヤーとオーバーレイを全再描画する。数百要素なら十分速い。

import type { App } from "./controller";
import {
  DEFAULT_STROKE,
  elementBBox,
  leafElsDeep,
  textBodiesDeep,
  type DashStyle,
  type El,
  type GridPt,
  type LineEl,
  type ShapeEl,
  type TextAlign,
  type TextBody,
  type TextEl,
  type TextSize,
} from "./model";
import {
  COLORS,
  FONT_FAMILY,
  fontPx,
  MOD_LABEL,
  TEXT_WIDTH_DEFAULT,
  lineHeight,
} from "./config";
import { HELP_HTML } from "./help";
import { layoutRich, richHeight, type RichRow } from "./richtext";

const NS = "http://www.w3.org/2000/svg";

let svg: SVGSVGElement;
let world: SVGGElement;
let gridRect: SVGRectElement;
let gridPattern: SVGPatternElement;
let gridMinor: SVGPathElement;
let gridMajor: SVGPathElement;
let layerEls: SVGGElement;
let layerOverlay: SVGGElement;
let stPos: HTMLElement;
let stMode: HTMLElement;
let stCount: HTMLElement;
let stMsg: HTMLElement;
let stHint: HTMLElement;
let fileNameEl: HTMLElement;
let btnUndo: HTMLButtonElement;
let btnRedo: HTMLButtonElement;
let btnZoom: HTMLButtonElement;
let pitchSel: HTMLSelectElement;
let pngBgSel: HTMLSelectElement;
let shapeSwitch: HTMLElement;
let textStyleBar: HTMLElement;
let textSizeValue: HTMLElement;
let btnHelp: HTMLButtonElement;
let helpPanel: HTMLElement;
let measureCanvas: HTMLCanvasElement | null = null;

function byId<T>(id: string): T {
  return document.getElementById(id) as unknown as T;
}

export function init(): void {
  svg = byId("canvas");
  world = byId("world");
  gridRect = byId("grid-rect");
  gridPattern = byId("grid-pattern");
  gridMinor = byId("grid-minor");
  gridMajor = byId("grid-major");
  layerEls = byId("elements");
  layerOverlay = byId("overlay");
  stPos = byId("status-pos");
  stMode = byId("status-mode");
  stCount = byId("status-count");
  stMsg = byId("status-msg");
  stHint = byId("status-hint");
  fileNameEl = byId("file-name");
  btnUndo = byId("btn-undo");
  btnRedo = byId("btn-redo");
  btnZoom = byId("btn-zoom");
  pitchSel = byId("grid-pitch");
  pngBgSel = byId("png-bg");
  shapeSwitch = byId("shape-switch");
  textStyleBar = byId("text-style-bar");
  textSizeValue = byId("text-size-value");
  btnHelp = byId("btn-help");
  helpPanel = byId("help-panel");
  helpPanel.innerHTML = HELP_HTML; // 自前の静的コンテンツのみ
  // macOS ではショートカット表記を ⌘ に切り替える（Ctrl は OS のスペース切替と衝突する）
  if (MOD_LABEL !== "Ctrl") {
    for (const node of document.querySelectorAll<HTMLElement>("[title]")) {
      const t = node.getAttribute("title");
      if (t) node.setAttribute("title", t.replace(/Ctrl\+/g, `${MOD_LABEL}+`));
    }
  }
}

export function make(name: string, attrs: Record<string, string | number> = {}): SVGElement {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

export function applyDashStyle(node: SVGElement, dash: DashStyle): SVGElement {
  if (dash === "dashed") {
    node.setAttribute("stroke-dasharray", "6 4");
    node.removeAttribute("stroke-linecap");
  } else if (dash === "dotted") {
    node.setAttribute("stroke-dasharray", "1 5");
    node.setAttribute("stroke-linecap", "round");
  } else {
    node.removeAttribute("stroke-dasharray");
    node.removeAttribute("stroke-linecap");
  }
  return node;
}

function ptsAttr(points: GridPt[], cell: number): string {
  return points.map((p) => `${p.x * cell},${p.y * cell}`).join(" ");
}

export function render(app: App): void {
  // パネルの開閉はキャンバス幅を変えるため、寸法（getBoundingClientRect）を読む前に必ず反映する
  helpPanel.hidden = !app.helpOpen;
  btnHelp.classList.toggle("active", app.helpOpen);
  const cell = app.doc.unitPx; // 座標換算は基本単位（pt → px）
  const z = app.zoom;
  world.setAttribute("transform", `translate(${app.pan.x} ${app.pan.y}) scale(${z})`);
  renderGrid(app, cell, z);
  renderElements(app, cell, z);
  renderOverlay(app, cell, z);
  renderChrome(app);
  renderShapeSwitch(app, cell);
  renderStyleBar(app);
  svg.style.cursor = app.spaceDown ? "grab" : "default";
}

function renderGrid(app: App, u: number, z: number): void {
  const pitchPx = app.doc.pitch * u; // 操作ピッチの px
  // 画面上の罫線間隔が 4px を下回るときだけ、表示をピッチの整数倍に集約する
  // （消してしまうと粗いピッチより広く見える逆転が起きるため。操作の刻みは変わらない）
  const k = Math.max(1, Math.ceil(4 / (pitchPx * z)));
  const minorPx = pitchPx * k; // 細罫線の間隔
  const tile = minorPx * 5; // 太罫線は細罫線 5 本ごと
  gridPattern.setAttribute("width", String(tile));
  gridPattern.setAttribute("height", String(tile));

  let minor = "";
  for (let i = 1; i < 5; i++) {
    minor += `M${i * minorPx} 0 V${tile} M0 ${i * minorPx} H${tile} `;
  }
  gridMinor.setAttribute("d", minor);
  gridMinor.setAttribute("stroke-width", String(1 / z));
  // 間隔が詰まっているときは細罫線を薄くして紙面がうるさくならないようにする
  gridMinor.setAttribute("stroke-opacity", String(minorPx * z < 6 ? 0.55 : 1));
  // タイル境界の線は両隣のタイルで半分ずつ描いて 1 本にする（パターンはタイル外を切り取るため）
  gridMajor.setAttribute("d", `M0 0 V${tile} M${tile} 0 V${tile} M0 0 H${tile} M0 ${tile} H${tile}`);
  gridMajor.setAttribute("stroke-width", String(1.4 / z));

  const r = svg.getBoundingClientRect();
  const x0 = -app.pan.x / z - tile;
  const y0 = -app.pan.y / z - tile;
  gridRect.setAttribute("x", String(x0));
  gridRect.setAttribute("y", String(y0));
  gridRect.setAttribute("width", String(r.width / z + tile * 2));
  gridRect.setAttribute("height", String(r.height / z + tile * 2));
}

function renderElements(app: App, cell: number, z: number): void {
  layerEls.replaceChildren();
  const editing = app.textEditTargetId();
  const hidden = app.draftHiddenId();
  for (const e of app.doc.elements) layerEls.appendChild(renderEl(e, cell, z, editing, hidden));
  // テキスト要素のヒット領域は描画後でないと寸法が取れないため後付けする
  for (const t of layerEls.querySelectorAll('g[data-text-hit="1"]')) {
    const bb = (t as SVGGElement).getBBox();
    t.prepend(
      make("rect", {
        x: bb.x - 4,
        y: bb.y - 4,
        width: bb.width + 8,
        height: bb.height + 8,
        fill: "none",
        "pointer-events": "all",
      }),
    );
  }
}

function renderEl(e: El, cell: number, z: number, editing: string | null, hidden: string | null): SVGElement {
  const g = make("g", {});
  g.setAttribute("data-id", e.id);
  if (e.id === hidden) return g; // 延長再開中の元線はドラフト表示に置き換わる
  switch (e.type) {
    case "line": {
      const pts = ptsAttr(e.points, cell);
      // クリック判定用の太い透明ストローク（設計書 §6.5）
      const hit = make("polyline", {
        points: pts,
        fill: "none",
        stroke: "#000",
        "stroke-opacity": 0,
        "stroke-width": 10 / z,
        "pointer-events": "stroke",
      });
      const vis = make("polyline", {
        points: pts,
        fill: "none",
        stroke: e.style.stroke,
        "stroke-width": e.style.strokeWidth,
        "stroke-linejoin": "round",
      });
      applyDashStyle(vis, e.style.dash);
      if (e.arrowEnd) vis.setAttribute("marker-end", "url(#arrowhead)");
      if (e.arrowStart) vis.setAttribute("marker-start", "url(#arrowhead)");
      g.append(hit, vis);
      break;
    }
    case "shape": {
      g.append(shapeBody(e, cell));
      if (e.label && e.id !== editing) g.appendChild(renderLabel(e, cell));
      break;
    }
    case "text": {
      if (e.id === editing) break; // 編集中は textarea 側だけを表示
      g.setAttribute("data-text-hit", "1");
      g.appendChild(renderTextBody(e, cell));
      break;
    }
    case "group":
      for (const c of e.children) g.appendChild(renderEl(c, cell, z, editing, hidden));
      break;
  }
  return g;
}

export function resolveFontPx(size: TextSize): number {
  return fontPx(size);
}

export function resolveLineHeight(size: TextSize): number {
  return lineHeight(resolveFontPx(size));
}

export function resolveAnchorX(
  align: TextAlign,
  left: number,
  right: number,
): { anchor: "start" | "middle" | "end"; x: number } {
  switch (align) {
    case "center":
      return { anchor: "middle", x: (left + right) / 2 };
    case "right":
      return { anchor: "end", x: right };
    case "left":
    default:
      return { anchor: "start", x: left };
  }
}

function makeText(anchor: string, fill: string, body: TextBody): SVGElement {
  const fs = resolveFontPx(body.size);
  return make("text", {
    "text-anchor": anchor,
    "font-size": fs,
    "font-weight": body.bold ? 700 : 400,
    "font-style": body.italic ? "italic" : "normal",
    "font-family": FONT_FAMILY,
    fill,
  });
}

function measureTextPx(value: string, px: number, bold: boolean, italic: boolean): number {
  measureCanvas ??= document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) return Array.from(value).length * px;
  context.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}${px}px ${FONT_FAMILY}`;
  return context.measureText(value).width;
}

// 本文を表示行へ展開する（折り返し＋行頭記法の見出し・箇条書き。richtext.ts）
function richRows(body: TextBody, maxWidthPx: number): RichRow[] {
  return layoutRich(body, maxWidthPx, (value, px, bold) => measureTextPx(value, px, bold, body.italic === true));
}

// 表示行を <text> に並べる。anchorX は寄せに応じた基準 x、left はブロックの左端、top はブロックの上端（px）。
// 箇条書きの行は寄せに関係なく左端から字下げして置く。見出しは行ごとに大きさ・太さを変える
function addRows(text: SVGElement, rows: RichRow[], anchorX: number, left: number, top: number, body: TextBody): void {
  const base = resolveFontPx(body.size);
  const baseBold = body.bold === true;
  const startAnchored = text.getAttribute("text-anchor") === "start";
  let y = top;
  for (const row of rows) {
    // dominant-baseline は SVG インポータ（PowerPoint / LibreOffice）に無視されがちなので、
    // ベースライン位置を明示的に計算する（行中央 + フォントサイズの約 36%）
    const baselineY = y + row.lh / 2 + row.px * 0.36;
    y += row.lh;
    const style = (ts: SVGElement): void => {
      if (row.px !== base) ts.setAttribute("font-size", String(row.px));
      if (row.bold !== baseBold) ts.setAttribute("font-weight", row.bold ? "700" : "400");
      // 全体が左寄せのときは属性を付けない（既定のままにして SVG インポータでの解釈差を避ける）
      if (row.bullet && !startAnchored) ts.setAttribute("text-anchor", "start");
    };
    if (row.mark) {
      const mark = make("tspan", { x: left + row.mark.x, y: baselineY });
      style(mark);
      mark.textContent = row.mark.text;
      text.appendChild(mark);
    }
    const ts = make("tspan", { x: row.bullet ? left + row.indent : anchorX, y: baselineY });
    style(ts);
    ts.textContent = row.text === "" ? " " : row.text; // 空行の高さを維持
    text.appendChild(ts);
  }
}

// 図形ラベル。center は図形内、top/bottom/left/right は図形の外側に隣接（設計書 §6.8）
// 円柱の上面キャップ（楕円）の縦半径（px）。shapeBody とラベル配置で共有する
export function cylinderCapEy(h: number): number {
  return Math.min(h * 0.3, Math.max(2, h * 0.12));
}

// ラベルの上下センタリングに使う上端（px）。円柱はキャップを避けて胴体部分で
// センタリングする（キャップの楕円弧がラベル1行目を横切り、線が乗って見えるため）
function labelTop(e: ShapeEl, y0: number, y1: number): number {
  return (e.kind ?? "polygon") === "cylinder" ? y0 + 2 * cylinderCapEy(y1 - y0) : y0;
}

export function renderLabel(e: ShapeEl, cell: number): SVGElement {
  const body = e.label!;
  const b = elementBBox({ unitPx: cell }, e);
  const x0 = b.x0 * cell;
  const x1 = b.x1 * cell;
  const y0 = b.y0 * cell;
  const y1 = b.y1 * cell;
  const cx = (x0 + x1) / 2;
  const cy = (labelTop(e, y0, y1) + y1) / 2;
  const maxW = Math.max(1, x1 - x0 - 16);
  const rows = richRows(body, maxW);
  const blockH = richHeight(rows);
  const gap = 6;
  let x = cx;
  let anchor = "middle";
  let left = x0 + 8; // ブロックの左端（箇条書きの字下げの基準）
  let top = cy - blockH / 2;
  switch (e.labelPos ?? "center") {
    case "center": {
      const resolved = resolveAnchorX(body.align ?? "center", x0 + 8, x1 - 8);
      x = resolved.x;
      anchor = resolved.anchor;
      break;
    }
    case "top":
      top = y0 - gap - blockH;
      {
        const resolved = resolveAnchorX(body.align ?? "center", x0 + 8, x1 - 8);
        x = resolved.x;
        anchor = resolved.anchor;
      }
      break;
    case "bottom":
      top = y1 + gap;
      {
        const resolved = resolveAnchorX(body.align ?? "center", x0 + 8, x1 - 8);
        x = resolved.x;
        anchor = resolved.anchor;
      }
      break;
    case "left":
      x = x0 - 8;
      anchor = "end";
      left = x0 - 8 - maxW;
      break;
    case "right":
      x = x1 + 8;
      anchor = "start";
      left = x1 + 8;
      break;
  }
  const text = makeText(anchor, DEFAULT_STROKE, body);
  addRows(text, rows, x, left, top, body);
  return text;
}

// ラベル編集 textarea の配置計算（設計書 §6.8）。
// ラベル位置（labelPos）と寄せに合わせ、表示されているラベルと同じ場所に
// エディタを重ねられるよう、世界座標（pt×cell の px）で左上と幅を返す。
// 上下左右のラベルは図形の外側に隣接するため、エディタも外側に置く。
export function labelEditorGeometry(e: ShapeEl, cell: number): { x: number; top: number; width: number; align: TextAlign } {
  // ラベルの無い図形は空ラベルとして編集開始する（F2 と同じ挙動）
  const body = e.label ?? { lines: [], size: "M" as const };
  const b = elementBBox({ unitPx: cell }, e);
  const x0 = b.x0 * cell;
  const x1 = b.x1 * cell;
  const y0 = b.y0 * cell;
  const y1 = b.y1 * cell;
  const cy = (labelTop(e, y0, y1) + y1) / 2; // 表示（renderLabel）と同じセンタリング
  const blockH = richHeight(richRows(body, Math.max(1, x1 - x0 - 16)));
  const gap = 6;
  const width = Math.max(1, x1 - x0);
  // 上下左右のラベルは端に張り付くため、エディタの寄せも表示と同じ側に固定する
  const pos = e.labelPos ?? "center";
  const align: TextAlign = pos === "left" ? "right" : pos === "right" ? "left" : (body.align ?? "center");
  let anchorX: number;
  let top: number;
  switch (pos) {
    case "top":
      anchorX = resolveAnchorX(body.align ?? "center", x0 + 8, x1 - 8).x;
      top = y0 - gap - blockH;
      break;
    case "bottom":
      anchorX = resolveAnchorX(body.align ?? "center", x0 + 8, x1 - 8).x;
      top = y1 + gap;
      break;
    case "left":
      anchorX = x0 - 8;
      top = cy - blockH / 2;
      break;
    case "right":
      anchorX = x1 + 8;
      top = cy - blockH / 2;
      break;
    default:
      anchorX = resolveAnchorX(body.align ?? "center", x0 + 8, x1 - 8).x;
      top = cy - blockH / 2;
      break;
  }
  const x = align === "left" ? anchorX : align === "right" ? anchorX - width : anchorX - width / 2;
  return { x, top, width, align };
}

export function renderTextBody(e: TextEl, cell: number): SVGElement {
  const body = e.body;
  const width = Math.max(1, (e.width ?? TEXT_WIDTH_DEFAULT) * cell);
  const resolved = resolveAnchorX(body.align ?? "left", e.pos.x * cell, e.pos.x * cell + width);
  const text = makeText(resolved.anchor, e.style.stroke, body);
  addRows(text, richRows(body, width), resolved.x, e.pos.x * cell, e.pos.y * cell, body);
  return text;
}

// ShapeEl の種類ごとの本体描画。view と SVG 書き出しで同じ形状を使う。
export function shapeBody(shape: ShapeEl, cell: number): SVGElement {
  const b = elementBBox({ unitPx: cell }, shape);
  const x0 = b.x0 * cell;
  const y0 = b.y0 * cell;
  const x1 = b.x1 * cell;
  const y1 = b.y1 * cell;
  const w = x1 - x0;
  const h = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const kind = shape.kind ?? "polygon";

  const styleNode = (node: SVGElement, fill = shape.style.fill): SVGElement => {
    node.setAttribute("fill", fill);
    node.setAttribute("stroke", shape.style.stroke);
    node.setAttribute("stroke-width", String(shape.style.strokeWidth));
    node.setAttribute("stroke-linejoin", "round");
    applyDashStyle(node, shape.style.dash);
    return node;
  };

  if (kind === "polygon") {
    return styleNode(make("polygon", { points: ptsAttr(shape.points, cell) }));
  }
  if (kind === "ellipse") {
    return styleNode(make("ellipse", { cx, cy, rx: w / 2, ry: h / 2 }));
  }
  if (kind === "cylinder") {
    // ey = 上下の楕円キャップの縦半径。キャップの見た目の高さは 2×ey。浅めの円柱にする
    const ey = cylinderCapEy(h);
    const rx = w / 2;
    const body = styleNode(
      make("path", {
        d: `M ${x0} ${y0 + ey} L ${x0} ${y1 - ey} A ${rx} ${ey} 0 0 0 ${x1} ${y1 - ey} L ${x1} ${y0 + ey}`,
      }),
    );
    const rim = styleNode(make("ellipse", { cx, cy: y0 + ey, rx, ry: ey }));
    const group = make("g");
    group.append(body, rim);
    return group;
  }

  const r = Math.min(w / 2, h / 4);
  const d =
    kind === "brace-left"
      ? `M ${x1} ${y0} Q ${cx} ${y0} ${cx} ${y0 + r} L ${cx} ${cy - r} Q ${cx} ${cy} ${x0} ${cy} Q ${cx} ${cy} ${cx} ${cy + r} L ${cx} ${y1 - r} Q ${cx} ${y1} ${x1} ${y1}`
      : `M ${x0} ${y0} Q ${cx} ${y0} ${cx} ${y0 + r} L ${cx} ${cy - r} Q ${cx} ${cy} ${x1} ${cy} Q ${cx} ${cy} ${cx} ${cy + r} L ${cx} ${y1 - r} Q ${cx} ${y1} ${x0} ${y1}`;
  return styleNode(make("path", { d }), "none");
}

function renderOverlay(app: App, cell: number, z: number): void {
  layerOverlay.replaceChildren();
  const band = app.bandRect();

  // 選択ハイライト（ラベルやテキストも含む実際の描画範囲を囲む）
  if (!band) {
    for (const id of app.selection) {
      const node = layerEls.querySelector(`:scope > g[data-id="${id}"]`) as SVGGElement | null;
      if (!node) continue;
      const b = node.getBBox();
      const pad = 5 / z;
      layerOverlay.appendChild(
        make("rect", {
          x: b.x - pad,
          y: b.y - pad,
          width: b.width + pad * 2,
          height: b.height + pad * 2,
          rx: 3 / z,
          fill: "none",
          stroke: COLORS.selection,
          "stroke-width": 1.5 / z,
          "stroke-dasharray": `${5 / z} ${3 / z}`,
          "pointer-events": "none",
        }),
      );
    }
  }

  // 線・図形を単独選択したときの頂点/辺ハンドル（画面上のサイズはズームに依存しない）
  if (!band && app.mode === "select" && app.selection.length === 1) {
    const selected = app.doc.elements.find((e) => e.id === app.selection[0]);
    if (selected?.type === "line" || selected?.type === "shape") {
      const size = 8 / z;
      const showVertices = selected.type === "line" || selected.kind === undefined || selected.kind === "polygon";
      if (showVertices) {
        selected.points.forEach((p, i) => {
          const handle = make("rect", {
            x: p.x * cell - size / 2,
            y: p.y * cell - size / 2,
            width: size,
            height: size,
            fill: "#ffffff",
            stroke: COLORS.selection,
            "stroke-width": 1.5 / z,
            "pointer-events": "all",
            cursor: "move",
          });
          handle.setAttribute("data-handle", `v:${i}`);
          layerOverlay.appendChild(handle);
        });
      }
      if (selected.type === "shape") {
        const edgeSize = 7 / z;
        selected.points.forEach((p, i) => {
          const next = selected.points[(i + 1) % selected.points.length];
          if (p.x === next.x) {
            const handle = make("rect", {
              x: p.x * cell - edgeSize / 2,
              y: ((p.y + next.y) / 2) * cell - edgeSize / 2,
              width: edgeSize,
              height: edgeSize,
              fill: "#dbeafe",
              stroke: COLORS.selection,
              "stroke-width": 1.2 / z,
              "pointer-events": "all",
              cursor: "ew-resize",
            });
            handle.setAttribute("data-handle", `e:${i}`);
            layerOverlay.appendChild(handle);
          } else if (p.y === next.y) {
            const handle = make("rect", {
              x: ((p.x + next.x) / 2) * cell - edgeSize / 2,
              y: p.y * cell - edgeSize / 2,
              width: edgeSize,
              height: edgeSize,
              fill: "#dbeafe",
              stroke: COLORS.selection,
              "stroke-width": 1.2 / z,
              "pointer-events": "all",
              cursor: "ns-resize",
            });
            handle.setAttribute("data-handle", `e:${i}`);
            layerOverlay.appendChild(handle);
          }
        });
      }
    }

    // 単独テキストを選択したときは右端に折り返し幅ハンドルを表示する
    if (selected?.type === "text") {
      const size = 7 / z;
      const width = selected.width ?? TEXT_WIDTH_DEFAULT;
      let centerY = selected.pos.y * cell;
      const node = layerEls.querySelector(`:scope > g[data-id="${selected.id}"]`) as SVGGElement | null;
      if (node) {
        try {
          const b = node.getBBox();
          if (b.height > 0 && Number.isFinite(b.y) && Number.isFinite(b.height)) centerY = b.y + b.height / 2;
        } catch {
          // getBBox が使えない環境ではテキスト位置を基準にする
        }
      }
      const handle = make("rect", {
        x: (selected.pos.x + width) * cell - size / 2,
        y: centerY - size / 2,
        width: size,
        height: size,
        fill: "#dbeafe",
        stroke: COLORS.selection,
        "stroke-width": 1.2 / z,
        "pointer-events": "all",
        cursor: "ew-resize",
      });
      handle.setAttribute("data-handle", "text-width");
      layerOverlay.appendChild(handle);
    }
  }

  if (band) {
    layerOverlay.appendChild(
      make("rect", {
        x: band.x0 * cell,
        y: band.y0 * cell,
        width: (band.x1 - band.x0) * cell,
        height: (band.y1 - band.y0) * cell,
        fill: COLORS.selection,
        "fill-opacity": 0.06,
        stroke: COLORS.selection,
        "stroke-width": 1.5 / z,
        "stroke-dasharray": `${5 / z} ${3 / z}`,
        "pointer-events": "none",
      }),
    );
  }

  if (app.mode === "draw" && app.draft) {
    // 描線ドラフト
    const d = app.draft;
    if (d.points.length >= 2) {
      layerOverlay.appendChild(
        make("polyline", {
          points: ptsAttr(d.points, cell),
          fill: "none",
          stroke: COLORS.stroke,
          "stroke-width": 2,
          "stroke-linejoin": "round",
          "marker-end": "url(#arrowhead)",
          "pointer-events": "none",
        }),
      );
    }
    const start = d.points[0];
    const last = d.points[d.points.length - 1];
    const nearClose =
      d.points.length >= 3 &&
      !(start.x === last.x && start.y === last.y) &&
      Math.max(Math.abs(start.x - last.x), Math.abs(start.y - last.y)) <= app.doc.pitch;
    // 始点マーカー（閉合が近いと強調 — 設計書 §6.4）
    layerOverlay.appendChild(
      make("circle", {
        cx: start.x * cell,
        cy: start.y * cell,
        r: (nearClose ? 5.5 : 3.5) / z,
        fill: COLORS.close,
        "fill-opacity": 0.85,
        "pointer-events": "none",
      }),
    );
    if (nearClose) {
      layerOverlay.appendChild(
        make("circle", {
          cx: start.x * cell,
          cy: start.y * cell,
          r: 10 / z,
          fill: "none",
          stroke: COLORS.close,
          "stroke-width": 1.5 / z,
          "pointer-events": "none",
        }),
      );
    }
    // 現在の終点
    layerOverlay.appendChild(
      make("circle", {
        cx: last.x * cell,
        cy: last.y * cell,
        r: 3 / z,
        fill: COLORS.cursor,
        "pointer-events": "none",
      }),
    );
  } else if (!band) {
    // ペンカーソル（十字マーカー）
    const cx = app.cursor.x * cell;
    const cy = app.cursor.y * cell;
    const arm = 9 / z;
    layerOverlay.appendChild(
      make("path", {
        d: `M${cx - arm} ${cy} H${cx + arm} M${cx} ${cy - arm} V${cy + arm}`,
        fill: "none",
        stroke: COLORS.cursor,
        "stroke-width": 1.6 / z,
        opacity: 0.9,
        "pointer-events": "none",
      }),
    );
    layerOverlay.appendChild(
      make("circle", { cx, cy, r: 2.2 / z, fill: COLORS.cursor, "pointer-events": "none" }),
    );
  }
}

function renderChrome(app: App): void {
  stPos.textContent = `(${app.cursor.x}, ${app.cursor.y})`;
  stMode.textContent =
    app.mode === "draw"
      ? "描線モード"
      : app.mode === "text"
        ? "文字入力"
        : app.selection.length >= 2
          ? `選択モード（${app.selection.length}個選択）`
          : "選択モード";
  stCount.textContent = `要素: ${app.doc.elements.length}`;
  stMsg.textContent = app.statusActive();
  // エラー通知（statusError）は次の status() まで赤で表示し続ける
  stMsg.classList.toggle("status-error", app.errorActive());
  stHint.textContent = hint(app);
  btnUndo.disabled = !app.history.canUndo();
  btnRedo.disabled = !app.history.canRedo();
  btnZoom.textContent = `${Math.round(app.zoom * 100)}%`;
  if (pitchSel.value !== String(app.doc.pitch)) pitchSel.value = String(app.doc.pitch);
  if (pngBgSel.value !== app.pngBackground) pngBgSel.value = app.pngBackground;
  const name = app.fileName();
  fileNameEl.textContent = name ?? "（未保存）";
  fileNameEl.classList.toggle("unsaved", !name);
}

function renderShapeSwitch(app: App, cell: number): void {
  const selected = app.selection.length === 1 ? app.doc.elements.find((e) => e.id === app.selection[0]) : null;
  if (app.mode !== "select" || app.gestureActive() || selected?.type !== "shape") {
    shapeSwitch.hidden = true;
    return;
  }
  const b = elementBBox(app.doc, selected);
  shapeSwitch.hidden = false;
  shapeSwitch.style.left = `${b.x0 * cell * app.zoom + app.pan.x}px`;
  shapeSwitch.style.top = `${Math.max(0, b.y0 * cell * app.zoom + app.pan.y - 34)}px`;
  const current = selected.kind ?? "polygon";
  for (const button of shapeSwitch.querySelectorAll<HTMLButtonElement>("[data-kind]")) {
    button.classList.toggle("active", button.dataset.kind === current);
  }
}

// スタイルバー。単独選択は従来通り、複数選択時は選択要素すべてへ一括適用できる。
function renderStyleBar(app: App): void {
  if (app.mode !== "select" || app.gestureActive() || !app.selection.length) {
    textStyleBar.hidden = true;
    return;
  }
  const selected = app.selection
    .map((id) => app.doc.elements.find((e) => e.id === id))
    .filter((e): e is El => !!e);
  // スタイルの対象: 選択をグループの中まで展開した線・図形・テキスト。
  // 各項目は「その項目を持つ要素が 1 つでもあれば」表示し、押すとそれらすべてへ適用する
  // （対象外の種別が混ざっていてもよい。設計書 §6.7）
  const els = leafElsDeep(selected);
  const bodies = textBodiesDeep(selected);
  if (!els.length) {
    textStyleBar.hidden = true;
    return;
  }
  const shapes = els.filter((e): e is ShapeEl => e.type === "shape");
  const stroked = els.filter((e): e is LineEl | ShapeEl => e.type !== "text"); // 線幅・線種を持つ要素
  const showText = bodies.length > 0;
  for (const group of textStyleBar.querySelectorAll<HTMLElement>("[data-style-group]")) {
    const kind = group.dataset.styleGroup;
    group.hidden =
      kind === "text" ? !showText : kind === "fill" ? !shapes.length : kind === "width" || kind === "dash" ? !stroked.length : false;
  }
  // 位置は選択要素の描画 BBox（テキストや外側ラベルを含む実寸）の下端
  const cell = app.doc.unitPx;
  let bbox: { x: number; y: number; width: number; height: number } | null = null;
  for (const el of selected) {
    const node = layerEls.querySelector(`:scope > g[data-id="${el.id}"]`) as SVGGElement | null;
    const logical = elementBBox(app.doc, el);
    const b = node?.getBBox() ?? {
      x: logical.x0 * cell,
      y: logical.y0 * cell,
      width: (logical.x1 - logical.x0) * cell,
      height: (logical.y1 - logical.y0) * cell,
    };
    if (!bbox) bbox = b;
    else {
      const x0 = Math.min(bbox.x, b.x);
      const y0 = Math.min(bbox.y, b.y);
      const x1 = Math.max(bbox.x + bbox.width, b.x + b.width);
      const y1 = Math.max(bbox.y + bbox.height, b.y + b.height);
      bbox = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }
  }
  textStyleBar.style.left = `${(bbox?.x ?? 0) * app.zoom + app.pan.x}px`;
  textStyleBar.style.top = `${Math.max(0, ((bbox?.y ?? 0) + (bbox?.height ?? 0)) * app.zoom + app.pan.y + 8)}px`;
  textStyleBar.hidden = false;
  // 活性表示は「その項目の対象がすべて同じ値のとき」だけ（混在時はどのボタンも非活性）
  const allAre = <T extends LineEl | ShapeEl | TextEl>(targets: T[], test: (e: T) => boolean): boolean =>
    targets.length > 0 && targets.every(test);
  for (const button of textStyleBar.querySelectorAll<HTMLButtonElement>("[data-style-stroke]")) {
    const color = button.dataset.styleStroke ?? "";
    button.style.backgroundColor = color;
    button.classList.toggle("active", allAre(els, (e) => e.style.stroke === color));
  }
  for (const button of textStyleBar.querySelectorAll<HTMLButtonElement>("[data-style-fill]")) {
    const color = button.dataset.styleFill ?? "";
    if (color !== "none") button.style.backgroundColor = color;
    button.classList.toggle("active", allAre(shapes, (e) => e.style.fill === color));
  }
  for (const button of textStyleBar.querySelectorAll<HTMLButtonElement>("[data-style-width]")) {
    button.classList.toggle("active", allAre(stroked, (e) => e.style.strokeWidth === Number(button.dataset.styleWidth)));
  }
  for (const button of textStyleBar.querySelectorAll<HTMLButtonElement>("[data-style-dash]")) {
    button.classList.toggle("active", allAre(stroked, (e) => e.style.dash === button.dataset.styleDash));
  }
  // 文字スタイルの活性表示は、選択中の文字がすべて同じ値のときだけ
  const allText = (test: (b: TextBody) => boolean): boolean => showText && bodies.every(test);
  // 文字サイズは現在値（px）を表示する。選択中の文字で大きさが混ざっていれば「―」
  const sizes = new Set(bodies.map((b) => fontPx(b.size)));
  textSizeValue.textContent = sizes.size === 1 ? String([...sizes][0]) : "―";
  for (const button of textStyleBar.querySelectorAll<HTMLButtonElement>("[data-text-align]")) {
    // 寄せの既定は図形ラベルが中央・単独テキストが左で異なるため、明示されていない文字は種別ごとの既定で比べる
    const want = button.dataset.textAlign;
    const aligns = textAlignsDeep(selected);
    button.classList.toggle("active", showText && aligns.every((a) => a === want));
  }
  for (const button of textStyleBar.querySelectorAll<HTMLButtonElement>("[data-text-toggle]")) {
    const key = button.dataset.textToggle === "bold" ? "bold" : "italic";
    button.classList.toggle("active", allText((b) => b[key] === true));
  }
}

// 選択要素（グループの中も含む）の文字の寄せ。未指定は種別ごとの既定（図形ラベル=中央、テキスト=左）
function textAlignsDeep(els: readonly El[]): TextAlign[] {
  const out: TextAlign[] = [];
  const walk = (e: El): void => {
    if (e.type === "text") out.push(e.body.align ?? "left");
    else if (e.type === "shape" && e.label) out.push(e.label.align ?? "center");
    else if (e.type === "group") e.children.forEach(walk);
  };
  els.forEach(walk);
  return out;
}

function hint(app: App): string {
  if (app.mode === "draw") {
    return `${MOD_LABEL}+矢印: 描線（逆方向で後退） / Enter: 確定 / Esc: 取消 / 始点に戻ると図形化`;
  }
  if (app.mode === "text") {
    return `Enter: 改行 / ${MOD_LABEL}+Enter または外側クリック: 確定 / Esc: 取消 / 行頭「# 」「## 」で見出し、「- 」で箇条書き`;
  }
  if (app.selection.length >= 2) {
    return `${MOD_LABEL}+G: グループ化 / 矢印: 移動 / スタイルバー: 一括変更 / Del: 削除 / Esc: 解除`;
  }
  if (app.selection.length === 1) {
    const el = app.doc.elements.find((e) => e.id === app.selection[0]);
    if (el?.type === "shape") return `F2: ラベル / Alt+矢印: ラベル位置 / Alt+Shift+矢印: サイズ変更 / Del: 削除`;
    if (el?.type === "group") return `${MOD_LABEL}+Shift+G: グループ解除 / ダブルクリック: 中のラベル編集 / Del: 削除`;
    if (el?.type === "text") return `F2 / ダブルクリック: 編集 / 矢印: 移動 / Del: 削除`;
    if (el?.type === "line") return `A: 矢印切替 / ${MOD_LABEL}+矢印: 線の延長 / Alt+Shift+矢印: サイズ変更 / Del: 削除`;
    return `${MOD_LABEL}+矢印: 線の延長 / Alt+Shift+矢印: サイズ変更 / Del: 削除`;
  }
  return `${MOD_LABEL}+矢印: 描線 / T: テキスト / ダブルクリック: 文字入力 / Space+ドラッグ: パン`;
}
