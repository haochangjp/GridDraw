// 入力の解釈とモード状態機械（設計書 §6）
// キー・マウス入力をモデル操作（コマンド）へ変換する。文書変更は必ず commit() を通す。

import {
  addElement,
  bringToFront,
  clampPitch,
  cycleArrow,
  convertShapeKind,
  defaultLineStyle,
  defaultShapeStyle,
  deleteElements,
  DEFAULT_FILL,
  PITCH_MAX,
  PITCH_MIN,
  elementBBox,
  findElDeep,
  groupElements,
  hasZeroLengthSegment,
  idsInRect,
  moveEl,
  moveEdge,
  moveElements,
  moveVertex,
  newDoc,
  newId,
  reassignIds,
  isValidTextSize,
  removeElDeep,
  stripXmlInvalid,
  textBodiesDeep,
  sendToBack,
  snapToGrid,
  snapStep,
  SHAPE_KINDS,
  stretchEl,
  ungroupElements,
  updateElDeep,
  type Doc,
  type El,
  type ArrowState,
  type DashStyle,
  type GridPt,
  type LabelPos,
  type LineEl,
  type ShapeEl,
  type ShapeKind,
  type TextAlign,
  type TextBody,
  type TextSize,
  type TextEl,
} from "./model";
import { clipboardTime, copyToClipboard, takePaste } from "./clipboard";
import { openTextEditor, type TextEditorHandles } from "./textedit";
import { FILL_COLORS, fontPx, MOD_LABEL, stepFontPx, STROKE_COLORS, TEXT_WIDTH_DEFAULT } from "./config";
import { exportPngBlob, exportSvg, importSvg } from "./io";
import { adoptHandle, currentFileName, downloadBlob, fileFromDrop, openSvgFile, restoreFileHandles, saveSvgFile } from "./files";
import { jumpDraft, retractDraft, stepDraft, type Dir, type Draft } from "./draw";
import { isSimplePolygon } from "./geometry";
import { resolveDblClickTarget } from "./dblclick";
import { History } from "./history";
import { compileGdl, fixIdCollisions, isGdlText } from "./gdl";
import { exportGdl } from "./gdlexport";
import { HELP_OPEN_KEY, MOVE_TXN_MS, STATUS_MS, ZOOM_MAX, ZOOM_MIN } from "./config";

// 保存先ファイルが無いときのタブタイトル（index.html の <title> と同じ）
const DEFAULT_TITLE = "GridDraw — 方眼描画エディタ";
import {
  isAutosaveDegraded,
  loadArrowDefault,
  loadHelpOpen,
  loadPngBackground,
  loadSession,
  loadSessionFromIndexedDb,
  saveArrowDefault,
  savePngBackground,
  saveSessionDebounced,
  saveSessionNow,
  type PngBackground,
} from "./storage";
import * as view from "./view";

export type Mode = "select" | "draw" | "text";

// テキスト入力を確定したときの空行整理。全て空なら null（= ラベル削除/作成中止）
function normalizeLines(value: string): string[] | null {
  // 垂直タブ・改ページ（Word の行内改行などをコピーすると混入する）は改行として扱い、
  // 残りの XML で表現できない制御文字は捨てる（残すと保存した SVG が開けなくなる）
  const lines = stripXmlInvalid(value.replace(/\r/g, "").replace(/[\u000B\u000C]/g, "\n")).split("\n");
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  return lines.length ? lines : null;
}

function arrowName(arrows: ArrowState): string {
  if (arrows.arrowStart && arrows.arrowEnd) return "両端";
  if (arrows.arrowStart) return "始端";
  if (arrows.arrowEnd) return "終端";
  return "なし";
}

const SHAPE_KIND_NAMES: Record<ShapeKind, string> = {
  polygon: "長方形",
  ellipse: "楕円",
  cylinder: "円柱",
  "brace-left": "左中括弧",
  "brace-right": "右中括弧",
};

const ARROWS: Record<string, Dir> = {
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
};

const DRAG_THRESHOLD_PX = 4;

type MoveGesture = {
  kind: "move";
  pointerId: number;
  startX: number;
  startY: number;
  docBefore: Doc;
  ids: string[];
  moved: boolean;
  dx: number;
  dy: number;
};

type HandleGesture = {
  kind: "vertex" | "edge";
  pointerId: number;
  startX: number;
  startY: number;
  docBefore: Doc;
  id: string;
  index: number;
  horizontal?: boolean;
  moved: boolean;
  changed: boolean;
};

type TextWidthGesture = {
  kind: "text-width";
  pointerId: number;
  startX: number;
  startY: number;
  docBefore: Doc;
  id: string;
  moved: boolean;
  changed: boolean;
};

type BandGesture = {
  kind: "band";
  pointerId: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  selectionBefore: string[];
  additive: boolean;
  moved: boolean;
};

type Gesture = MoveGesture | HandleGesture | TextWidthGesture | BandGesture;

export class App {
  doc: Doc;
  history: History;
  selection: string[] = [];
  cursor: GridPt = { x: 5, y: 5 };
  mode: Mode = "select";
  draft: Draft | null = null;
  pan = { x: 0, y: 0 };
  zoom = 1;
  spaceDown = false;
  // コマンド一覧パネル。初回訪問は開いた状態（機能の発見性のため）、以後は前回の開閉を記憶
  helpOpen = loadHelpOpen();
  // 新規線に使う矢印端。A キーでの切替結果を次回起動にも引き継ぐ
  private arrowDefault: ArrowState = loadArrowDefault();
  pngBackground: PngBackground = loadPngBackground();

  private statusText = "";
  private statusUntil = 0;
  // エラー通知は次の status() まで表示し続ける（3 秒で消えると気づけない）
  private errorText = "";
  // 未保存の編集があるか。新規/開く/保存の確認に使う（設計書 §7.5 改訂）
  private dirty = false;
  private degradedNotified = false;
  // 起動時復元セッションの保存時刻（IndexedDB フォールバックとの新旧比較に使う）
  private sessionAt = 0;
  // 線の延長再開（設計書 §6.3）。元の線は doc に残したまま view で非表示にする
  // （doc を直接いじると、描線中の保存・自動保存・beforeunload で線が欠けたデータが残るため）
  private draftResume: { base: LineEl } | null = null;
  // 文字入力モード（設計書 §6.8）。targetId はラベル編集中の図形/編集中のテキスト要素
  private textSession: { targetId: string | null; editor: TextEditorHandles } | null = null;
  // 矢印キー移動のトランザクション統合（設計書 §6.11）
  private moveTxn: { key: string; until: number } | null = null;
  private panDrag: { pointerId: number; startX: number; startY: number; panX: number; panY: number } | null = null;
  // ドラッグ中はこの状態だけを更新し、pointerup で1回だけ commit() する
  private gesture: Gesture | null = null;
  // 読込リクエストの世代番号。遅れて返った古い読込が新しい文書を上書きしないようにする
  private openSeq = 0;
  // 最後に貼り付けで取り込んだ（取り込みを試みた）GDL テキストと、その時刻
  private gdlPasted: { text: string; at: number } | null = null;
  // 上書き保存先を持てない開き方（ハンドル無し）をした文書の、タブタイトル用のファイル名
  private openedName: { docId: string; name: string } | null = null;
  // ユーザー操作開始の世代番号。adoptBackupSession の待機中に、doc を未変更のまま
  // 状態を変える操作（描線開始・テキスト編集開始・ジェスチャ開始・パン開始）が
  // 入ったかどうかの判定に使う。単調増加で戻ることはない
  private interactionSeq = 0;
  private renderQueued = false;
  private svg!: SVGSVGElement;

  constructor() {
    const saved = loadSession();
    this.doc = saved?.doc ?? newDoc();
    this.sessionAt = saved?.at ?? 0;
    if (saved) {
      this.pan = saved.view.pan;
      this.zoom = saved.view.zoom;
      this.cursor = saved.view.cursor;
    }
    this.history = new History(this.doc);
  }

  attach(): void {
    this.svg = document.getElementById("canvas") as unknown as SVGSVGElement;
    window.addEventListener("keydown", (e) => this.onKeyDown(e));
    window.addEventListener("keyup", (e) => this.onKeyUp(e));
    window.addEventListener("blur", () => {
      this.spaceDown = false;
      this.panDrag = null;
      if (this.gesture) this.cancelGesture();
      this.scheduleRender();
    });
    window.addEventListener("resize", () => this.scheduleRender());
    window.addEventListener("beforeunload", () => {
      // ドラッグ中のプレビューは未確定なので、自動保存には残さない
      if (this.gesture && this.gesture.kind !== "band") this.doc = this.gesture.docBefore;
      saveSessionNow(this);
    });
    this.svg.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.svg.addEventListener("dblclick", (e) => this.onDblClick(e));
    this.svg.addEventListener("pointermove", (e) => this.onPointerMove(e));
    this.svg.addEventListener("pointerup", (e) => this.onPointerUp(e));
    this.svg.addEventListener("pointercancel", (e) => this.onPointerCancel(e));
    this.svg.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.bindButton("btn-new", () => this.newDocument());
    this.bindButton("btn-open", () => void this.openFile());
    this.bindButton("btn-save", () => void this.saveFile(false));
    this.bindButton("btn-save-as", () => void this.saveFile(true));
    this.bindButton("btn-png", () => void this.copyPngToClipboard());
    this.bindButton("btn-gdl", () => void this.copyGdlToClipboard());
    this.bindButton("btn-undo", () => this.undo());
    this.bindButton("btn-redo", () => this.redo());
    this.bindButton("btn-zoom", () => this.resetZoom());
    this.bindButton("btn-help", () => this.toggleHelp());
    this.bindButton("btn-help-close", () => this.toggleHelp());
    for (const button of document.querySelectorAll<HTMLButtonElement>("#shape-switch [data-kind]")) {
      button.addEventListener("click", () => {
        this.setShapeKind(button.dataset.kind ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-text-size]")) {
      button.addEventListener("click", () => {
        this.setTextStyle("size", button.dataset.textSize ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-text-align]")) {
      button.addEventListener("click", () => {
        this.setTextStyle("align", button.dataset.textAlign ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-text-toggle]")) {
      button.addEventListener("click", () => {
        this.setTextStyle(button.dataset.textToggle === "bold" ? "bold" : "italic", "toggle");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-style-stroke]")) {
      button.addEventListener("click", () => {
        this.setElementStyle("stroke", button.dataset.styleStroke ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-style-fill]")) {
      button.addEventListener("click", () => {
        this.setElementStyle("fill", button.dataset.styleFill ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-style-width]")) {
      button.addEventListener("click", () => {
        this.setElementStyle("strokeWidth", button.dataset.styleWidth ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-style-dash]")) {
      button.addEventListener("click", () => {
        this.setElementStyle("dash", button.dataset.styleDash ?? "");
        button.blur();
      });
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>("#text-style-bar [data-z-order]")) {
      button.addEventListener("click", () => {
        this.setZOrder(button.dataset.zOrder === "front");
        button.blur();
      });
    }
    // 方眼ピッチの選択（設計書 §4: 操作間隔の変更）
    const pitchSel = document.getElementById("grid-pitch") as HTMLSelectElement;
    for (let i = PITCH_MIN; i <= PITCH_MAX; i++) {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = `${i}pt`;
      pitchSel.appendChild(o);
    }
    pitchSel.value = String(this.doc.pitch);
    pitchSel.addEventListener("change", () => {
      this.setPitch(Number(pitchSel.value));
      pitchSel.blur();
    });
    const pngBgSel = document.getElementById("png-bg") as HTMLSelectElement;
    pngBgSel.value = this.pngBackground;
    pngBgSel.addEventListener("change", () => {
      this.setPngBackground(pngBgSel.value);
      pngBgSel.blur();
    });
    // SVG ファイルのドラッグ＆ドロップで開く（設計書 §7.2）
    const wrap = document.getElementById("canvas-wrap")!;
    wrap.addEventListener("dragover", (e) => e.preventDefault());
    wrap.addEventListener("drop", (e) => {
      e.preventDefault();
      if (e.dataTransfer) void this.openDropped(e.dataTransfer);
    });
    // 前回の保存先ハンドルを復元（権限確認は初回保存時 — 設計書 §7.1）
    void restoreFileHandles().then(() => this.scheduleRender()); // 復元後にファイル名表示を更新
    // localStorage が使えず IndexedDB 側にだけ残っている作業も復元する
    void this.adoptBackupSession();
    if (isAutosaveDegraded()) {
      this.degradedNotified = true;
      this.statusError("自動保存の容量が不足しているため IndexedDB に退避して継続します");
    }
    this.scheduleRender();
  }

  private bindButton(id: string, fn: () => void): void {
    const b = document.getElementById(id) as HTMLButtonElement;
    b.addEventListener("click", () => {
      if (this.gesture) this.cancelGesture();
      if (this.mode === "text") this.textSession?.editor.commit(); // 編集中の内容を失わない
      fn();
      b.blur();
    });
  }

  // ---- 基盤 ----

  scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      // タブタイトルは「いま表示している文書」のファイル名から毎回決める（Undo で文書が戻れば名前も戻る）
      const name = this.fileName() ?? (this.openedName?.docId === this.doc.id ? this.openedName.name : null);
      document.title = name ? `${name} — GridDraw` : DEFAULT_TITLE;
      view.render(this);
    });
  }

  status(text: string): void {
    this.statusText = text;
    this.errorText = ""; // 成功・情報メッセージでエラー表示を解除する
    this.statusUntil = Date.now() + STATUS_MS;
    this.scheduleRender(); // 文書が変わらない操作（コピーなど）でもメッセージをすぐ表示する
    window.setTimeout(() => this.scheduleRender(), STATUS_MS + 60);
  }

  // エラー通知。次の status() まで表示し続ける（ステータスバーに赤で表示）
  statusError(text: string): void {
    this.errorText = text;
    this.statusUntil = 0;
    this.scheduleRender();
  }

  errorActive(): boolean {
    return this.errorText !== "";
  }

  statusActive(): string {
    return this.errorText || (Date.now() < this.statusUntil ? this.statusText : "");
  }

  // 現在の文書の保存先ファイル名（未保存なら null）。ブラウザの制限でフルパスは取得できない。
  // 保存先は文書 id ごとに持つので、新規・開く・Undo/Redo で文書が替われば自動的に追従する
  fileName(): string | null {
    return currentFileName(this.doc.id);
  }

  // 編集中（textarea 表示中）の要素 id。view はこの要素の SVG 描画をスキップする
  textEditTargetId(): string | null {
    return this.textSession?.targetId ?? null;
  }

  // 延長再開中の元線 id。view はドラフトと二重表示にならないよう非表示にする
  draftHiddenId(): string | null {
    return this.draftResume?.base.id ?? null;
  }

  bandRect(): { x0: number; y0: number; x1: number; y1: number } | null {
    const gesture = this.gesture;
    if (!gesture || gesture.kind !== "band" || !gesture.moved) return null;
    const start = this.screenToRawPt(gesture.startX, gesture.startY);
    const current = this.screenToRawPt(gesture.currentX, gesture.currentY);
    return {
      x0: Math.min(start.x, current.x),
      y0: Math.min(start.y, current.y),
      x1: Math.max(start.x, current.x),
      y1: Math.max(start.y, current.y),
    };
  }

  gestureActive(): boolean {
    return this.gesture !== null;
  }

  // 文書変更の唯一の入口。coalesce=true なら直前の履歴エントリに統合する。
  private commit(doc: Doc, coalesce = false): void {
    this.doc = doc;
    this.dirty = true;
    if (coalesce) {
      this.history.replaceTop(doc);
    } else {
      this.history.push(doc);
      this.moveTxn = null;
    }
    saveSessionDebounced(this);
    // 自動保存が IndexedDB 退避に落ちたことを一度だけ通知する
    if (isAutosaveDegraded() && !this.degradedNotified) {
      this.degradedNotified = true;
      this.statusError("自動保存の容量が不足しているため IndexedDB に退避して継続します");
    }
    this.scheduleRender();
  }

  // ユーザー操作が始まったことを記録する（adoptBackupSession の競合判定用）。
  // doc を未変更のまま状態だけ変わる操作の開始点（描線・テキスト編集・ジェスチャ・パン）で呼ぶ
  private bumpInteraction(): void {
    this.interactionSeq++;
  }

  private setSelection(ids: string[]): void {
    this.selection = ids;
    this.moveTxn = null;
    this.scheduleRender();
  }

  // ---- キーボード ----

  private onKeyDown(e: KeyboardEvent): void {
    if (this.mode === "text") return; // 文字入力中は textarea 側が全て処理する
    // ツールバー等のフォーム要素にフォーカスがあるときはネイティブ操作（Tab/Space/矢印）を優先する。
    // これによりツールバーは Tab でフォーカスでき、Space/Enter でボタンを押せる
    const tag = (document.activeElement as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") return;
    if (this.gesture) {
      if (e.key === "Escape") {
        e.preventDefault();
        this.cancelGesture();
      }
      return; // ジェスチャ中は undo/redo・矢印など他の操作を受け付けない
    }
    if (e.isComposing) return;
    if (e.key === "F1") {
      e.preventDefault(); // ブラウザのヘルプを抑止
      this.toggleHelp();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const dir = ARROWS[e.key];
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    if (e.key === " ") {
      e.preventDefault();
      if (!this.spaceDown) {
        this.spaceDown = true;
        this.scheduleRender();
      }
      return;
    }

    // ファイル操作（設計書 §7.1）。Ctrl+P はブラウザの印刷ダイアログを抑止するだけ
    if (ctrl && key === "s") {
      e.preventDefault();
      void this.saveFile(e.shiftKey);
      return;
    }
    if (ctrl && key === "o") {
      e.preventDefault();
      void this.openFile();
      return;
    }
    if (ctrl && key === "p") {
      e.preventDefault();
      this.status("印刷は未対応です");
      return;
    }

    if (this.mode === "draw") {
      if (dir) {
        e.preventDefault();
        if (ctrl) this.stepDraw(dir, e.shiftKey ? 5 : 1);
        else this.status(`${MOD_LABEL}+矢印で描線 / Enter で確定 / Esc で取消`);
        return;
      }
      if (ctrl && key === "z") {
        e.preventDefault();
        this.retractOne();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        this.commitDraftAsLine();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.cancelDraft();
        return;
      }
      return;
    }

    // 選択モード
    if (key === "a" && !ctrl && !e.altKey) {
      e.preventDefault();
      this.cycleSelectedArrows();
      return;
    }
    if (dir) {
      e.preventDefault();
      const cells = e.shiftKey ? 5 : 1;
      if (e.altKey && e.shiftKey) this.resizeSelection(dir);
      else if (e.altKey) this.setLabelPos(dir);
      else if (ctrl) this.startDraw(dir, cells);
      else if (this.selection.length) this.moveSelection(dir, cells);
      else this.moveCursor(dir, cells);
      return;
    }
    if (e.key === "F2") {
      e.preventDefault();
      this.beginEditSelected();
      return;
    }
    if (key === "t" && !ctrl && !e.altKey) {
      e.preventDefault();
      this.beginTextAt({ ...this.cursor });
      return;
    }
    if (ctrl && key === "g") {
      e.preventDefault();
      if (e.shiftKey) this.ungroupSelection();
      else this.groupSelection();
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      this.deleteSelection();
      return;
    }
    if (ctrl && key === "a") {
      e.preventDefault();
      this.setSelection(this.doc.elements.map((el) => el.id));
      if (this.selection.length) this.status(`${this.selection.length} 個の要素を選択しました`);
      return;
    }
    if (ctrl && key === "c") {
      e.preventDefault();
      if (e.shiftKey) void this.copyPngToClipboard();
      else this.copySelection();
      return;
    }
    if (ctrl && key === "x") {
      e.preventDefault();
      this.cutSelection();
      return;
    }
    if (ctrl && e.shiftKey && key === "e") {
      e.preventDefault();
      void this.copyGdlToClipboard();
      return;
    }
    if (ctrl && key === "v") {
      e.preventDefault();
      void this.paste();
      return;
    }
    if (ctrl && key === "d") {
      e.preventDefault();
      this.duplicate();
      return;
    }
    if (ctrl && !e.altKey && (e.key === "]" || e.key === "[")) {
      e.preventDefault();
      this.setZOrder(e.key === "]");
      return;
    }
    if (ctrl && key === "z" && !e.shiftKey) {
      e.preventDefault();
      this.undo();
      return;
    }
    if ((ctrl && key === "y") || (ctrl && key === "z" && e.shiftKey)) {
      e.preventDefault();
      this.redo();
      return;
    }
    if (e.key === "Escape") {
      this.setSelection([]);
      return;
    }
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.key === " ") {
      this.spaceDown = false;
      this.scheduleRender();
    }
  }

  // ---- 描線（設計書 §6.3, §6.4）----

  private startDraw(dir: Dir, cells: number): void {
    this.bumpInteraction();
    let draft: Draft | null = null;
    if (this.selection.length === 1) {
      const el = this.doc.elements.find((x) => x.id === this.selection[0]);
      if (el && el.type === "line") {
        // 線の延長再開: doc はそのまま。確定時に置換、取消なら何もしない
        this.draftResume = { base: el };
        draft = { points: el.points.map((p) => ({ ...p })) };
      }
    }
    if (!draft) draft = { points: [{ ...this.cursor }] };
    this.selection = [];
    this.moveTxn = null;
    this.mode = "draw";
    this.draft = draft;
    this.stepDraw(dir, cells);
  }

  private stepDraw(dir: Dir, cells: number): void {
    if (!this.draft) return;
    const origin = { ...this.draft.points[0] };
    for (let i = 0; i < cells && this.draft; i++) {
      const res = stepDraft(this.draft, dir, this.doc.pitch);
      if (res.kind === "moved") {
        this.draft = res.draft;
      } else if (res.kind === "emptied") {
        this.draft = null;
        this.finishEmptied(origin);
      } else {
        this.draft = null;
        this.finalizeClosure(res.polygon);
      }
    }
    if (this.draft) {
      this.cursor = { ...this.draft.points[this.draft.points.length - 1] };
    }
    this.ensureCursorVisible();
    this.scheduleRender();
  }

  // 描線中の Ctrl+Z = 1 ステップ後退（設計書 §6.11）。斜めセグメントは頂点ごと戻す
  private retractOne(): void {
    if (!this.draft || this.draft.points.length < 2) return;
    const origin = { ...this.draft.points[0] };
    const res = retractDraft(this.draft, this.doc.pitch);
    if (res.kind === "moved") {
      this.draft = res.draft;
      this.cursor = { ...res.draft.points[res.draft.points.length - 1] };
    } else if (res.kind === "emptied") {
      this.draft = null;
      this.finishEmptied(origin);
    }
    this.ensureCursorVisible();
    this.scheduleRender();
  }

  private finishEmptied(origin: GridPt): void {
    this.mode = "select";
    this.cursor = origin;
    if (this.draftResume) {
      // 既存線を後退で消し切った → 線の削除として 1 トランザクション
      const id = this.draftResume.base.id;
      this.draftResume = null;
      this.commit(deleteElements(this.doc, new Set([id])));
      this.status("線を削除しました");
    }
  }

  private finalizeClosure(polygon: GridPt[]): void {
    const base = this.draftResume?.base ?? null;
    const check = isSimplePolygon(polygon);
    let el: El;
    if (check.ok) {
      const style = base ? { ...base.style, fill: DEFAULT_FILL } : defaultShapeStyle();
      el = { id: base?.id ?? newId(), type: "shape", points: polygon, style };
      this.status("閉じた線を図形にしました");
    } else {
      // 単純多角形でない → 閉じた折れ線のまま確定（設計書 §6.4）
      const style = base ? base.style : defaultLineStyle();
      el = {
        id: base?.id ?? newId(),
        type: "line",
        points: [...polygon, { ...polygon[0] }],
        arrowStart: false,
        arrowEnd: false,
        style,
      };
      this.status("自己交差があるため線として確定しました");
    }
    this.cursor = { ...polygon[0] };
    this.finishDraft(el);
  }

  private commitDraftAsLine(): void {
    if (!this.draft) return;
    const pts = this.draft.points;
    if (pts.length < 2) {
      this.cancelDraft();
      return;
    }
    const base = this.draftResume?.base ?? null;
    const el: LineEl = base
      ? { ...base, points: pts }
      : {
          id: newId(),
          type: "line",
          points: pts,
          arrowStart: this.arrowDefault.arrowStart,
          arrowEnd: this.arrowDefault.arrowEnd,
          style: defaultLineStyle(),
        };
    this.cursor = { ...pts[pts.length - 1] };
    this.draft = null;
    this.finishDraft(el);
  }

  private finishDraft(el: El): void {
    const baseId = this.draftResume?.base.id ?? null;
    this.mode = "select";
    this.draft = null;
    this.draftResume = null;
    // 延長再開なら元の線を置換（el は base と同じ id を持つ）、新規なら末尾に追加
    const doc = baseId
      ? { ...this.doc, elements: this.doc.elements.map((x) => (x.id === baseId ? el : x)) }
      : addElement(this.doc, el);
    this.commit(doc);
    this.selection = [el.id];
  }

  private cancelDraft(): void {
    if (this.draft) this.cursor = { ...this.draft.points[0] };
    this.draftResume = null; // doc は触っていないので戻す処理は不要
    this.mode = "select";
    this.draft = null;
    this.scheduleRender();
  }

  // ---- 選択と編集（設計書 §6.5）----

  private cycleSelectedArrows(): void {
    const lines = this.selectedElements().filter((el): el is LineEl => el.type === "line");
    if (!lines.length) {
      this.status("線を選択してから A キーで矢印を切り替えます");
      return;
    }
    const next = cycleArrow(lines[0]);
    const lineIds = new Set(lines.map((line) => line.id));
    const doc: Doc = {
      ...this.doc,
      elements: this.doc.elements.map((el) =>
        el.type === "line" && lineIds.has(el.id)
          ? { ...el, arrowStart: next.arrowStart, arrowEnd: next.arrowEnd }
          : el,
      ),
    };
    this.commit(doc);
    this.arrowDefault = next;
    saveArrowDefault(next);
    this.status(`矢印: ${arrowName(next)}`);
  }

  // 移動量の計算（設計書 §4.1 の格子吸着）: 非整合なら最初の 1 ステップで格子線に乗せる
  private snapDelta(ref: number, dirComponent: number, cells: number): number {
    if (dirComponent === 0) return 0;
    const pitch = this.doc.pitch;
    return snapStep(ref, dirComponent, pitch) + (cells - 1) * pitch * dirComponent;
  }

  private moveSelection(dir: Dir, cells: number): void {
    const els = this.selectedElements();
    if (!els.length) return;
    // 基準は選択全体の左上端。複数選択は相対位置を保ったまま一体で吸着する
    const boxes = els.map((e) => elementBBox(this.doc, e));
    const dx = this.snapDelta(Math.min(...boxes.map((b) => b.x0)), dir.dx, cells);
    const dy = this.snapDelta(Math.min(...boxes.map((b) => b.y0)), dir.dy, cells);
    const key = [...this.selection].sort().join(",");
    const now = Date.now();
    const coalesce = this.moveTxn !== null && this.moveTxn.key === key && now < this.moveTxn.until;
    this.commit(moveElements(this.doc, new Set(this.selection), dx, dy), coalesce);
    this.moveTxn = { key, until: now + MOVE_TXN_MS };
  }

  // サイズ変更（Alt+Shift+矢印）: → 広く / ← 狭く / ↓ 高く / ↑ 低く（設計書 §6.6）
  private resizeSelection(dir: Dir): void {
    if (this.selection.length !== 1) {
      this.status("サイズ変更は要素を 1 つ選択して行います");
      return;
    }
    const el = this.doc.elements.find((x) => x.id === this.selection[0]);
    if (!el) {
      this.status("サイズ変更は要素を 1 つ選択して行います");
      return;
    }
    if (el.type === "text") {
      if (dir.dy !== 0) {
        this.status("テキストの高さは自動です");
        return;
      }
      const currentWidth = el.width ?? TEXT_WIDTH_DEFAULT;
      const nextWidth = Math.max(16, currentWidth + dir.dx * this.doc.pitch);
      if (nextWidth === currentWidth) return;
      const key = "text-width:" + el.id;
      const now = Date.now();
      const coalesce = this.moveTxn !== null && this.moveTxn.key === key && now < this.moveTxn.until;
      this.commit(
        { ...this.doc, elements: this.doc.elements.map((x) => (x.id === el.id ? { ...el, width: nextWidth } : x)) },
        coalesce,
      );
      this.moveTxn = { key, until: now + MOVE_TXN_MS };
      return;
    }
    if (el.type !== "shape" && el.type !== "line") {
      this.status("サイズ変更は図形・線で使えます（グループは解除してから）");
      return;
    }
    // 動く側の端（右端/下端）を次の格子線へ吸着させる（非整合なら 1 押しで格子に乗る）
    const b = elementBBox(this.doc, el);
    const dx = dir.dx !== 0 ? snapStep(b.x1, dir.dx, this.doc.pitch) : 0;
    const dy = dir.dy !== 0 ? snapStep(b.y1, dir.dy, this.doc.pitch) : 0;
    const resized = stretchEl(this.doc, el, dx, dy);
    if (!resized) {
      this.status("これ以上小さくできません");
      return;
    }
    if (resized.type === "shape") {
      const check = isSimplePolygon(resized.points);
      if (!check.ok) {
        this.status("自己交差になるためサイズ変更できません");
        return;
      }
    }
    // 連続したサイズ変更は 1 トランザクションに統合（§6.11 の矢印移動と同じ規則）
    const key = "resize:" + el.id;
    const now = Date.now();
    const coalesce = this.moveTxn !== null && this.moveTxn.key === key && now < this.moveTxn.until;
    this.commit(
      { ...this.doc, elements: this.doc.elements.map((x) => (x.id === el.id ? resized : x)) },
      coalesce,
    );
    this.moveTxn = { key, until: now + MOVE_TXN_MS };
  }

  setShapeKind(kind: string): void {
    if (this.mode !== "select" || this.gesture || this.selection.length !== 1) return;
    if (!SHAPE_KINDS.includes(kind as ShapeKind)) return;
    const el = this.doc.elements.find((x) => x.id === this.selection[0]);
    if (!el || el.type !== "shape") return;
    const nextKind = kind as ShapeKind;
    if ((el.kind ?? "polygon") === nextKind) return;
    const next = convertShapeKind(this.doc, el, nextKind);
    this.commit({ ...this.doc, elements: this.doc.elements.map((x) => (x.id === el.id ? next : x)) });
    this.status(`図形を${SHAPE_KIND_NAMES[nextKind]}に変更しました`);
  }

  // スタイル変更（設計書 §6.7）。選択中の「そのスタイルを持つ要素」すべてへ一括適用する。
  // 対象外の種別（塗りは図形のみ、線幅/線種はテキスト以外）が一緒に選択されていても構わない（それらは変えない）。
  // グループを選択している場合は、その中の要素にも適用する（文字スタイルと同じ扱い）
  setElementStyle(kind: "stroke" | "fill" | "strokeWidth" | "dash", value: string): void {
    if (this.mode !== "select" || this.gesture) return;
    if (kind === "stroke" && !(STROKE_COLORS as readonly string[]).includes(value)) return;
    if (kind === "fill" && !(FILL_COLORS as readonly string[]).includes(value)) return;
    if (kind === "strokeWidth" && !["1", "2", "3"].includes(value)) return;
    if (kind === "dash" && !["solid", "dashed", "dotted"].includes(value)) return;
    let changed = 0;
    const applyDeep = (item: El): El => {
      if (item.type === "group") {
        const children = item.children.map(applyDeep);
        return children.some((c, n) => c !== item.children[n]) ? { ...item, children } : item;
      }
      if (kind === "fill" && item.type !== "shape") return item;
      if ((kind === "strokeWidth" || kind === "dash") && item.type === "text") return item;
      const nextStyle = { ...item.style };
      if (kind === "stroke") nextStyle.stroke = value;
      if (kind === "fill") nextStyle.fill = value;
      if (kind === "strokeWidth") nextStyle.strokeWidth = Number(value) as 1 | 2 | 3;
      if (kind === "dash") nextStyle.dash = value as DashStyle;
      if (
        nextStyle.stroke === item.style.stroke &&
        nextStyle.fill === item.style.fill &&
        nextStyle.strokeWidth === item.style.strokeWidth &&
        nextStyle.dash === item.style.dash
      ) {
        return item;
      }
      changed++;
      return { ...item, style: nextStyle };
    };
    const ids = new Set(this.selection);
    const elements = this.doc.elements.map((item) => (ids.has(item.id) ? applyDeep(item) : item));
    if (!changed) return;
    this.commit({ ...this.doc, elements });
    this.status(`${changed} 個の要素にスタイルを適用しました`);
  }

  // 文字スタイル（サイズ/Bold/斜体/寄せ）。選択中の「文字を持つ要素」すべてへ一括適用する。
  // 線やラベルの無い図形が一緒に選択されていても構わない（それらは変えない）。
  // グループを選択している場合は、その中の図形ラベル・テキストにも適用する
  setTextStyle(kind: "size" | "bold" | "italic" | "align", value: string): void {
    if (this.mode !== "select" || this.gesture) return;
    // サイズ: "up" / "down" は各文字をそれぞれ 1 段階動かす（大小の差を保ったまま全体を拡大・縮小できる）。
    // "S" / "M" / "L" または px の数字は、その値に揃える
    const sizeStep = value === "up" ? 1 : value === "down" ? -1 : null;
    const sizeFixed: TextSize | null = ["S", "M", "L"].includes(value) ? (value as TextSize) : /^\d+$/.test(value) ? Number(value) : null;
    if (kind === "size" && sizeStep === null && (sizeFixed === null || !isValidTextSize(sizeFixed))) return;
    if (kind === "align" && !["left", "center", "right"].includes(value)) return;
    if (kind !== "size" && kind !== "align" && value !== "toggle") return;
    const selected = this.selectedElements();
    // 太字/斜体は要素ごとに反転させない（混在がそのまま入れ替わるだけになる）。
    // 全部が付いていれば外し、1 つでも付いていなければ全部に付ける
    const flag = kind === "bold" || kind === "italic" ? !textBodiesDeep(selected).every((b) => b[kind] === true) : false;
    const apply = (body: TextBody): TextBody => ({
      ...body,
      ...(kind === "size" ? { size: sizeStep !== null ? stepFontPx(fontPx(body.size), sizeStep) : (sizeFixed as TextSize) } : {}),
      ...(kind === "align" ? { align: value as TextAlign } : {}),
      ...(kind === "bold" ? { bold: flag } : {}),
      ...(kind === "italic" ? { italic: flag } : {}),
    });
    const same = (a: TextBody, b: TextBody): boolean =>
      fontPx(a.size) === fontPx(b.size) && a.align === b.align && (a.bold === true) === (b.bold === true) && (a.italic === true) === (b.italic === true);
    let changed = 0;
    const applyDeep = (item: El): El => {
      if (item.type === "text") {
        const next = apply(item.body);
        if (same(next, item.body)) return item;
        changed++;
        return { ...item, body: next };
      }
      if (item.type === "shape" && item.label) {
        const next = apply(item.label);
        if (same(next, item.label)) return item;
        changed++;
        return { ...item, label: next };
      }
      if (item.type === "group") {
        const children = item.children.map(applyDeep);
        return children.some((c, n) => c !== item.children[n]) ? { ...item, children } : item;
      }
      return item; // 線・ラベルの無い図形は対象外
    };
    const ids = new Set(this.selection);
    const elements = this.doc.elements.map((item) => (ids.has(item.id) ? applyDeep(item) : item));
    if (!changed) return;
    this.commit({ ...this.doc, elements });
    this.status(`${changed} 個の要素の文字スタイルを変更しました`);
  }

  setZOrder(front: boolean): void {
    if (this.mode !== "select" || this.gesture || !this.selection.length) return;
    const ids = new Set(this.selection);
    const next = front ? bringToFront(this.doc, ids) : sendToBack(this.doc, ids);
    if (next.elements.map((el) => el.id).join("\0") === this.doc.elements.map((el) => el.id).join("\0")) return;
    this.commit(next);
  }

  private moveCursor(dir: Dir, cells: number): void {
    this.cursor = {
      x: this.cursor.x + this.snapDelta(this.cursor.x, dir.dx, cells),
      y: this.cursor.y + this.snapDelta(this.cursor.y, dir.dy, cells),
    };
    this.ensureCursorVisible();
    this.scheduleRender();
  }

  // ---- ファイル入出力（設計書 §7.1, §7.2）----

  async saveFile(saveAs: boolean): Promise<void> {
    if (this.mode === "text") this.textSession?.editor.commit();
    if (this.mode === "draw") {
      // 描きかけの線はまだ文書に載っていない。欠けたデータが保存されないようブロックする
      this.status("描線中は保存できません（Enter で確定 / Esc で取消してから）");
      return;
    }
    try {
      // 書き出した時点の文書。保存の完了待ち（権限確認・ピッカー・書き込み）の間に編集されたら、
      // その編集はファイルに入っていないので「保存済み」にしない（commit / Undo / Redo は doc を置き換える）
      const saved = this.doc;
      const svg = exportSvg(saved);
      const res = await saveSvgFile(svg, saveAs, saved.id);
      if (!res) return; // キャンセル
      const editedMeanwhile = this.doc !== saved;
      if (!editedMeanwhile) this.dirty = false;
      const note = editedMeanwhile ? "（保存中に行った変更は含まれていません）" : "";
      if (res.downloaded) {
        this.status(`「${res.name}」をダウンロードとして保存しました（この環境では上書き保存が使えません）${note}`);
      } else {
        this.status(`保存しました: ${res.name}${note}`);
      }
      this.scheduleRender(); // ファイル名表示とステータスをすぐ反映する
    } catch (err) {
      console.error(err);
      this.statusError("保存に失敗しました");
    }
  }

  setPngBackground(value: string): void {
    this.pngBackground = value === "transparent" ? "transparent" : "white";
    savePngBackground(this.pngBackground);
    this.status(`PNG の背景: ${this.pngBackground === "white" ? "白" : "透明"}`);
    this.scheduleRender();
  }

  private async copyPngToClipboard(): Promise<void> {
    if (this.mode === "draw") {
      this.status("描線中は PNG コピーできません（Enter で確定 / Esc で取消してから）");
      return;
    }
    const selected = this.selectedElements();
    if (!this.doc.elements.length) {
      this.status("コピーする要素がありません");
      return;
    }
    const ids = selected.length ? new Set(selected.map((el) => el.id)) : null;
    const selectedCopy = selected.length > 0;
    const background = this.pngBackground;
    const backgroundColor = background === "white" ? "#ffffff" : null;
    const backgroundLabel = background === "white" ? "白" : "透明";
    const pngPromise: Promise<Blob> = exportPngBlob(this.doc, ids, 2, backgroundColor).then((blob) => {
      if (!blob) throw new Error("PNGの生成に失敗しました");
      return blob;
    });
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("Clipboard API が使えません");
      }
      // 画像生成の Promise を直接渡し、キー/ボタン操作の transient activation を維持する
      const item = new ClipboardItem({ "image/png": pngPromise });
      await navigator.clipboard.write([item]);
      this.status(
        selectedCopy
          ? `選択部分を PNG コピーしました（${backgroundLabel}背景・2倍解像度）`
          : `図全体を PNG コピーしました（${backgroundLabel}背景・2倍解像度）`,
      );
      return;
    } catch (err) {
      console.warn(err);
    }
    const blob = await pngPromise.catch(() => null);
    if (!blob) {
      this.statusError("PNGの生成に失敗しました");
      return;
    }
    downloadBlob(blob, "griddraw.png");
    this.status("クリップボードが使えないため PNG をダウンロードしました");
  }

  async openFile(): Promise<void> {
    const seq = ++this.openSeq;
    try {
      const res = await openSvgFile();
      if (!res || seq !== this.openSeq) return; // 後から始まった読込があれば破棄
      await this.loadSvgText(res.text, res.name, res.handle);
    } catch (err) {
      console.error(err);
      this.statusError("読み込みに失敗しました");
    }
  }

  private async openDropped(dt: DataTransfer): Promise<void> {
    const seq = ++this.openSeq;
    try {
      const res = await fileFromDrop(dt);
      if (!res || seq !== this.openSeq) return; // 後から始まった読込があれば破棄
      // 先頭の空でない行が #griddraw で始まるテキスト（.txt/.md/.gd）は GDL として取り込む（§6.1）
      if (isGdlText(res.text)) {
        this.importGdl(res.text);
        return;
      }
      await this.loadSvgText(res.text, res.name, res.handle);
    } catch (err) {
      console.error(err);
      this.statusError("読み込みに失敗しました");
    }
  }

  private async loadSvgText(text: string, name: string, fileHandle: FileSystemFileHandle | null): Promise<void> {
    const doc = importSvg(text);
    if (!doc) {
      // 上書き先ハンドルは変更しない（無効なファイルを開いただけで保存先が変わる事故を防ぐ）
      this.statusError("この SVG は GridDraw で保存されたものではないため読み込めません");
      return;
    }
    // 未保存の編集を失わないよう確認する（自動保存は残るため、取り返す手段はある）
    if (this.dirty && !window.confirm("保存していない変更があります。開いたファイルに置き換えますか？（自動保存は残ります）")) {
      return;
    }
    // 文書 id は採り直す（別タブで同じファイルを開いても自動保存スロットが衝突しないように）
    const id = newId();
    // 読み込みが確定したので、このファイルを「この文書の」上書き保存先にする（ハンドル無しなら保存先なし）。
    // 直後の再読み込みでも保存先を復元できるよう、永続化の完了まで待つ
    if (fileHandle) await adoptHandle(id, fileHandle);
    this.openedName = { docId: id, name };
    if (this.mode === "draw") this.cancelDraft();
    if (this.mode === "text") this.textSession?.editor.cancel();
    this.selection = [];
    this.commit({ ...doc, id });
    this.dirty = false; // 読み込みは「保存済み」状態から始まる
    this.status(`開きました: ${name}`);
  }

  // ---- テキスト（設計書 §6.8）----

  private onDblClick(e: MouseEvent): void {
    if (this.mode !== "select") return;
    const target = resolveDblClickTarget(e.target as Element, (id) => findElDeep(this.doc, id));
    if (target.kind === "overlay" || target.kind === "orphan") return;
    if (target.kind === "element") {
      const { id, el } = target;
      if (el.type === "shape") this.beginLabelEdit(id);
      else if (el.type === "text") this.beginTextElEdit(id);
      // 線のラベルは v1 では未対応（拡張候補）
    } else {
      this.beginTextAt(this.screenToPt(e.clientX, e.clientY, this.doc.pitch));
    }
  }

  private beginEditSelected(): void {
    if (this.selection.length !== 1) return;
    const el = this.doc.elements.find((x) => x.id === this.selection[0]);
    if (!el) return;
    if (el.type === "shape") this.beginLabelEdit(el.id);
    else if (el.type === "text") this.beginTextElEdit(el.id);
    else if (el.type === "group") this.status("グループ内のラベルはダブルクリックで直接編集できます");
    else this.status("線のラベルは今後対応予定です（T で近くにテキストを置けます）");
  }

  private screenXY(wx: number, wy: number): { x: number; y: number } {
    return { x: wx * this.zoom + this.pan.x, y: wy * this.zoom + this.pan.y };
  }

  private beginLabelEdit(shapeId: string): void {
    const el = findElDeep(this.doc, shapeId);
    if (!el || el.type !== "shape") return;
    this.bumpInteraction();
    const cell = this.doc.unitPx;
    const body = el.label ?? { lines: [], size: "M" as const };
    // ラベル位置（labelPos）と寄せに合わせて、表示されているラベルと同じ場所に
    // エディタを重ねる（v0.18: 従来は常に図形中央に表示されていた）
    const geo = view.labelEditorGeometry(el, cell);
    const z = this.zoom;
    this.mode = "text";
    const editor = openTextEditor({
      left: geo.x * z + this.pan.x,
      top: geo.top * z + this.pan.y,
      width: geo.width * z,
      value: body.lines.join("\n"),
      scale: this.zoom,
      size: body.size,
      bold: body.bold,
      italic: body.italic,
      align: geo.align,
      onCommit: (v) => this.applyLabel(shapeId, v),
      onCancel: () => this.endTextMode(),
    });
    this.textSession = { targetId: shapeId, editor };
    this.scheduleRender();
  }

  private applyLabel(shapeId: string, value: string): void {
    this.endTextMode();
    const lines = normalizeLines(value);
    this.commit(
      updateElDeep(this.doc, shapeId, (el) => {
        const shape = el as ShapeEl;
        return { ...shape, label: lines ? { ...(shape.label ?? { size: "M" as const }), lines } : undefined };
      }),
    );
  }

  private beginTextAt(p: GridPt): void {
    this.bumpInteraction();
    const cell = this.doc.unitPx;
    const pos = this.screenXY(p.x * cell, p.y * cell);
    this.mode = "text";
    const editor = openTextEditor({
      left: pos.x,
      top: pos.y,
      width: TEXT_WIDTH_DEFAULT * cell * this.zoom,
      value: "",
      scale: this.zoom,
      size: "M",
      align: "left",
      onCommit: (v) => this.applyNewText(p, v),
      onCancel: () => this.endTextMode(),
    });
    this.textSession = { targetId: null, editor };
    this.scheduleRender();
  }

  private applyNewText(p: GridPt, value: string): void {
    this.endTextMode();
    const lines = normalizeLines(value);
    if (!lines) return;
    const el: TextEl = {
      id: newId(),
      type: "text",
      pos: { ...p },
      body: { lines, size: "M" },
      width: TEXT_WIDTH_DEFAULT,
      style: defaultLineStyle(),
    };
    this.commit(addElement(this.doc, el));
    this.selection = [el.id];
  }

  private beginTextElEdit(id: string): void {
    const el = findElDeep(this.doc, id);
    if (!el || el.type !== "text") return;
    this.bumpInteraction();
    const cell = this.doc.unitPx;
    const pos = this.screenXY(el.pos.x * cell, el.pos.y * cell);
    this.mode = "text";
    const editor = openTextEditor({
      left: pos.x,
      top: pos.y,
      width: (el.width ?? TEXT_WIDTH_DEFAULT) * cell * this.zoom,
      value: el.body.lines.join("\n"),
      scale: this.zoom,
      size: el.body.size,
      bold: el.body.bold,
      italic: el.body.italic,
      align: el.body.align ?? "left",
      onCommit: (v) => this.applyTextEl(id, v),
      onCancel: () => this.endTextMode(),
    });
    this.textSession = { targetId: id, editor };
    this.scheduleRender();
  }

  private applyTextEl(id: string, value: string): void {
    this.endTextMode();
    const lines = normalizeLines(value);
    if (!lines) {
      this.commit(removeElDeep(this.doc, id));
      // 最後の子だった場合は親グループごと消えるので、残っている要素だけを選択に残す
      this.selection = this.selection.filter((s) => this.doc.elements.some((e) => e.id === s));
      this.status("空になったテキストを削除しました");
      return;
    }
    this.commit(updateElDeep(this.doc, id, (el) => ({ ...(el as TextEl), body: { ...(el as TextEl).body, lines } })));
  }

  private endTextMode(): void {
    this.mode = "select";
    this.textSession = null;
    this.scheduleRender();
  }

  // ラベル位置の変更（Alt+矢印。同じ方向をもう一度で中央に戻る）
  private setLabelPos(dir: Dir): void {
    if (this.selection.length !== 1) {
      this.status("ラベル位置の変更は図形を 1 つ選択して行います");
      return;
    }
    const el = this.doc.elements.find((x) => x.id === this.selection[0]);
    if (!el || el.type !== "shape") {
      this.status("ラベル位置の変更は図形選択時のみ有効です");
      return;
    }
    if (!el.label) {
      this.status("ラベルがありません（F2 で入力できます）");
      return;
    }
    const target: LabelPos = dir.dy < 0 ? "top" : dir.dy > 0 ? "bottom" : dir.dx < 0 ? "left" : "right";
    const next: LabelPos = (el.labelPos ?? "center") === target ? "center" : target;
    this.commit(updateElDeep(this.doc, el.id, (s) => ({ ...(s as ShapeEl), labelPos: next })));
    const names: Record<LabelPos, string> = { center: "中央", top: "上", bottom: "下", left: "左", right: "右" };
    this.status(`ラベル位置: ${names[next]}（同じ方向でもう一度押すと中央）`);
  }

  // ---- グループ化（設計書 §6.9）----

  private groupSelection(): void {
    const res = groupElements(this.doc, new Set(this.selection));
    if (!res) {
      this.status(`グループ化は 2 個以上選択してから（${MOD_LABEL}+クリックで追加選択）`);
      return;
    }
    this.commit(res.doc);
    this.selection = [res.groupId];
    this.status("グループ化しました");
  }

  private ungroupSelection(): void {
    const groupIds = this.selection.filter(
      (id) => this.doc.elements.find((e) => e.id === id)?.type === "group",
    );
    if (!groupIds.length) {
      this.status("解除するグループを選択してください");
      return;
    }
    const res = ungroupElements(this.doc, new Set(groupIds));
    this.commit(res.doc);
    this.selection = [...res.childIds, ...this.selection.filter((id) => !groupIds.includes(id))];
    this.status("グループを解除しました");
  }

  private topLevelIdFromTarget(target: Element | null): string | null {
    let id: string | null = null;
    let n: Element | null = target;
    while (n && n !== (this.svg as unknown as Element)) {
      const v = n.getAttribute?.("data-id");
      if (v) id = v; // 最後に見つかったものが最外側
      n = n.parentElement;
    }
    return id;
  }

  // ---- コピー & ペースト（設計書 §6.5, §7.4）----

  private selectedElements(): El[] {
    return this.doc.elements.filter((e) => this.selection.includes(e.id));
  }

  private copySelection(): void {
    const els = this.selectedElements();
    if (!els.length) {
      this.status("コピーする要素をクリックで選択してください");
      return;
    }
    copyToClipboard(els);
    this.status(`${els.length} 個の要素をコピーしました`);
  }

  private cutSelection(): void {
    const els = this.selectedElements();
    if (!els.length) return;
    copyToClipboard(els);
    this.commit(deleteElements(this.doc, new Set(this.selection)));
    this.selection = [];
    this.status(`${els.length} 個の要素を切り取りました`);
  }

  private async paste(): Promise<void> {
    try {
      const text = await navigator.clipboard.readText();
      // アプリ内のコピー/切り取りは OS クリップボードを書き換えないので、一度貼った GDL が
      // OS 側に残り続ける。同じ GDL を取り込んだ後にアプリ内でコピーしていたら、そちらが
      // 「最後にコピーしたもの」なので内部クリップボードを貼る（言語仕様書 §6.1）
      const supersededByAppCopy = this.gdlPasted?.text === text && clipboardTime() > this.gdlPasted.at;
      if (isGdlText(text) && !supersededByAppCopy) {
        this.gdlPasted = { text, at: Date.now() };
        this.importGdl(text);
        return;
      }
    } catch {
      // テキストクリップボードが読めない環境では内部クリップボードへフォールバック
    }
    const clip = takePaste();
    if (!clip) {
      this.status("クリップボードは空です");
      return;
    }
    // 元位置 +(1,1) セル。連続ペーストでオフセットが累積する
    const off = clip.offset * this.doc.pitch;
    const pasted = clip.elements.map((e) => moveEl(reassignIds(e), off, off));
    let doc = this.doc;
    for (const el of pasted) doc = addElement(doc, el);
    this.commit(doc);
    this.selection = pasted.map((e) => e.id);
    this.status(`${pasted.length} 個の要素を貼り付けました`);
  }

  // GDL の取り込み（言語仕様書 §6）。全か無か: 1 つでもエラーがあれば何も描かず全件表示する。
  // 成功時は 1 トランザクション（Ctrl+Z 一発で取消）＋全選択。
  // GDL の書き出し（言語仕様書 §12）。選択があれば選択部分、無ければ図全体を GDL のテキストにしてコピーする。
  // GDL で表せない要素や失われる情報があるときは、黙って落とさずダイアログで知らせる。
  private async copyGdlToClipboard(): Promise<void> {
    if (this.mode === "draw") {
      this.status("描線中は GDL コピーできません（Enter で確定 / Esc で取消してから）");
      return;
    }
    const selected = this.selectedElements(); // Z 順（取り込み直したときの前後関係を保つ）
    const res = exportGdl(selected.length ? selected : this.doc.elements, this.doc);
    const noteText = res.notes.map((n) => "・" + n).join("\n");
    if (!res.text) {
      if (res.notes.length) window.alert("GDL にできる要素がありませんでした:\n" + noteText);
      this.status(res.notes.length ? "GDL にできる要素がありません" : "コピーする要素がありません");
      return;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API が使えません");
      await navigator.clipboard.writeText(res.text);
      // いまコピーした GDL が「最後にコピーしたもの」になる。時刻を記録しておき、これより前のアプリ内コピーには
      // GDL を、これより後のアプリ内コピーにはそちらを優先して貼り付ける（paste の判定と対）
      this.gdlPasted = { text: res.text, at: Date.now() };
    } catch (err) {
      console.warn(err);
      downloadBlob(new Blob([res.text], { type: "text/plain" }), "griddraw.gdl.txt");
      this.status("クリップボードが使えないため GDL をダウンロードしました");
      if (res.notes.length) window.alert("GDL に書き出せなかった点があります:\n" + noteText);
      return;
    }
    const scope = selected.length ? "選択部分" : "図全体";
    this.status(`${scope}を GDL でコピーしました（${res.count} 要素${res.notes.length ? "・注意あり" : ""}）`);
    if (res.notes.length) window.alert("GDL をコピーしましたが、図と一致しない点があります:\n" + noteText);
  }

  private importGdl(text: string): void {
    const res = compileGdl(text, this.doc.pitch, this.doc.unitPx, () => newId());
    if (!res.ok) {
      const msg = res.errors.map((e) => (e.line > 0 ? `行${e.line}: ` : "") + e.message).join("\n");
      window.alert("GDL を取り込めませんでした:\n" + msg);
      this.statusError("GDL の取り込みに失敗しました（エラーを確認してください）");
      return;
    }
    // 既存 Doc（トップレベルと GroupEl の全子孫）との id 衝突は controller 側で再採番する（§9）
    const used = new Set<string>();
    const collect = (els: El[]): void => {
      for (const e of els) {
        used.add(e.id);
        if (e.type === "group") collect(e.children);
      }
    };
    collect(this.doc.elements);
    const fixed = fixIdCollisions(res.elements, used, () => newId());
    if (!fixed.ok) {
      // 有限回（100 回）で解消しなければエラー（§9）。commit しない
      window.alert("GDL を取り込めませんでした: 要素 ID の再採番に失敗しました");
      this.statusError("GDL の取り込みに失敗しました（要素 ID の再採番に失敗）");
      return;
    }
    let doc = this.doc;
    for (const el of fixed.elements) doc = addElement(doc, el);
    this.commit(doc);
    this.selection = fixed.elements.map((e) => e.id);
    this.status(`GDLから ${fixed.elements.length} 要素を作成（Ctrl+Zで取消）`);
  }

  private duplicate(): void {
    const els = this.selectedElements();
    if (!els.length) return;
    const copies = els.map((e) => moveEl(reassignIds(e), this.doc.pitch, this.doc.pitch));
    let doc = this.doc;
    for (const el of copies) doc = addElement(doc, el);
    this.commit(doc);
    this.selection = copies.map((e) => e.id);
    this.status(`${copies.length} 個の要素を複製しました`);
  }

  private deleteSelection(): void {
    if (!this.selection.length) return;
    const n = this.selection.length;
    this.commit(deleteElements(this.doc, new Set(this.selection)));
    this.selection = [];
    this.status(`${n} 個の要素を削除しました`);
  }

  undo(): void {
    if (this.mode === "draw") return;
    const doc = this.history.undo();
    if (!doc) return;
    this.doc = doc;
    this.dirty = true;
    this.selection = this.selection.filter((id) => doc.elements.some((e) => e.id === id));
    this.moveTxn = null;
    saveSessionDebounced(this);
    this.status("元に戻しました");
    this.scheduleRender();
  }

  redo(): void {
    if (this.mode === "draw") return;
    const doc = this.history.redo();
    if (!doc) return;
    this.doc = doc;
    this.dirty = true;
    this.selection = this.selection.filter((id) => doc.elements.some((e) => e.id === id));
    this.moveTxn = null;
    saveSessionDebounced(this);
    this.status("やり直しました");
    this.scheduleRender();
  }

  newDocument(): void {
    if (this.mode === "draw") this.cancelDraft();
    if (this.dirty && !window.confirm("保存していない変更があります。図を消去して新規作成しますか？")) return;
    // 新しい文書は新しい id を持つので保存先は無い（前のファイルへ誤って上書き保存する事故を防ぐ）。
    // 次の保存は名前を付けて保存になる
    this.selection = [];
    this.commit({ ...newDoc(), unitPx: this.doc.unitPx, pitch: this.doc.pitch });
    this.dirty = false;
    this.status("新規作成しました");
  }

  // 起動時の自動保存復元（設計書 §7.5）: 同期で読める localStorage のセッションに加え、
  // IndexedDB 側にそれより新しいセッションがあれば採用する（容量超過・ストレージ無効時の保険）
  private async adoptBackupSession(): Promise<void> {
    // 復元完了前にユーザーが操作を始めていたら、後から来た復元で上書きしない。
    // - interactionSeq: 描線・テキスト編集・ジェスチャ・パンの開始は doc を未変更のまま
    //   状態を変えるため、操作開始の世代番号が開始時と一致しない場合は破棄する
    // - doc 参照: commit / ジェスチャ確定は doc オブジェクトを置き換えるため参照不一致で
    //   検出する（dirty だけでは newDocument / 読込が完了後に false へ戻すため判定できない）
    const seqAtStart = this.interactionSeq;
    const docAtStart = this.doc;
    const backup = await loadSessionFromIndexedDb();
    if (this.interactionSeq !== seqAtStart || this.doc !== docAtStart || this.dirty) return;
    if (!backup || backup.at <= this.sessionAt) return;
    this.doc = backup.doc;
    this.pan = backup.view.pan;
    this.zoom = backup.view.zoom;
    this.cursor = backup.view.cursor;
    this.selection = [];
    this.history = new History(this.doc);
    this.dirty = false;
    this.status("容量不足のため IndexedDB に退避していた作業を復元しました");
    this.scheduleRender();
  }

  // コマンド一覧パネルの表示/非表示（F1 / ？ボタン）。開閉でキャンバス幅が変わるため再描画する
  toggleHelp(): void {
    this.helpOpen = !this.helpOpen;
    try {
      localStorage.setItem(HELP_OPEN_KEY, this.helpOpen ? "1" : "0");
    } catch {
      // 保存できなくても動作には影響しない
    }
    this.scheduleRender();
  }

  // 方眼ピッチの変更（設計書 §4）。図形の座標は変わらず、操作の間隔だけが変わる
  setPitch(p: number): void {
    if (this.mode === "text") this.textSession?.editor.commit();
    if (this.mode === "draw") {
      this.status("描線中はピッチを変更できません（Enter で確定 / Esc で取消してから）");
      this.scheduleRender(); // セレクトの表示を元に戻す
      return;
    }
    const pitch = clampPitch(p);
    if (pitch === this.doc.pitch) return;
    this.commit({ ...this.doc, pitch });
    this.status(`方眼の間隔: ${pitch}pt（図形はそのまま、動かせる間隔が変わります）`);
  }

  // ---- ポインタ（設計書 §6.2, §4.3）----

  private onPointerDown(e: PointerEvent): void {
    // フォーカスがツールバー等に残ったままだとショートカットキーが効かなくなるため、
    // キャンバス操作を始めた時点でフォーカスを外す
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (this.mode === "text") {
      // 外側クリック = 確定（設計書 §6.8）。このクリック自体は選択等に使わない
      this.textSession?.editor.commit();
      return;
    }
    if (this.gesture) return;
    if (this.spaceDown || e.button === 1) {
      e.preventDefault();
      this.bumpInteraction();
      this.panDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        panX: this.pan.x,
        panY: this.pan.y,
      };
      this.capturePointer(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    if (this.mode === "draw") {
      // 描線中のクリック = クリックした格子点へ頂点を追加（斜め線もこれで引ける）
      if (!this.draft) return;
      // 始点の近くをクリックしたら閉合の意図とみなす（始点がピッチ非整合でも閉じられるように）
      const fine = this.screenToPt(e.clientX, e.clientY, 1);
      const start = this.draft.points[0];
      const nearStart =
        Math.max(Math.abs(fine.x - start.x), Math.abs(fine.y - start.y)) <= this.doc.pitch / 2;
      const p = nearStart ? { ...start } : this.screenToPt(e.clientX, e.clientY, this.doc.pitch);
      const res = jumpDraft(this.draft, p);
      if (res.kind === "noop") return;
      if (res.kind === "moved") {
        this.draft = res.draft;
        this.cursor = { ...p };
        this.scheduleRender();
      } else {
        this.draft = null;
        this.finalizeClosure(res.polygon);
      }
      return;
    }

    const handle = this.handleFromTarget(e.target);
    if (handle) {
      if (this.beginHandleGesture(e, handle)) e.preventDefault();
      return;
    }

    // グループは常に最外側の要素として選択される（設計書 §6.9）
    const hit = this.topLevelIdFromTarget(e.target as Element);
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    if (hit) {
      const id = hit;
      if (additive) {
        // Ctrl/Shift+クリック: 選択に追加 / 除外（設計書 §6.5）
        const next = this.selection.includes(id)
          ? this.selection.filter((s) => s !== id)
          : [...this.selection, id];
        this.setSelection(next);
        if (!next.includes(id)) return;
        this.beginMoveGesture(e, next);
      } else {
        const ids = this.selection.includes(id) ? [...this.selection] : [id];
        if (!this.selection.includes(id)) this.setSelection([id]);
        this.beginMoveGesture(e, ids);
      }
    } else {
      this.beginBandGesture(e, additive);
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.gesture) {
      if (e.pointerId === this.gesture.pointerId) this.updateGesture(e);
      return;
    }
    if (!this.panDrag || e.pointerId !== this.panDrag.pointerId) return;
    this.pan = {
      x: this.panDrag.panX + (e.clientX - this.panDrag.startX),
      y: this.panDrag.panY + (e.clientY - this.panDrag.startY),
    };
    this.scheduleRender();
  }

  private onPointerUp(e: PointerEvent): void {
    if (this.gesture) {
      if (e.pointerId === this.gesture.pointerId) this.finishGesture();
      return;
    }
    if (this.panDrag && e.pointerId === this.panDrag.pointerId) this.panDrag = null;
  }

  private onPointerCancel(e: PointerEvent): void {
    if (this.gesture && e.pointerId === this.gesture.pointerId) {
      this.cancelGesture();
      return;
    }
    if (this.panDrag && e.pointerId === this.panDrag.pointerId) {
      this.panDrag = null;
      this.scheduleRender();
    }
  }

  private capturePointer(pointerId: number): void {
    try {
      this.svg.setPointerCapture(pointerId);
    } catch {
      // 合成 PointerEvent など、capture できない環境でもドラッグ処理は継続する
    }
  }

  private releasePointer(pointerId: number): void {
    try {
      if (this.svg.hasPointerCapture(pointerId)) this.svg.releasePointerCapture(pointerId);
    } catch {
      // pointer capture が既に解除されていても確定/取消処理は継続する
    }
  }

  private handleFromTarget(
    target: EventTarget | null,
  ): { kind: "vertex" | "edge"; index: number } | { kind: "text-width" } | null {
    const el = target as Element | null;
    const handle = el?.closest?.("[data-handle]");
    const raw = handle?.getAttribute("data-handle") ?? "";
    if (raw === "text-width") return { kind: "text-width" };
    const match = /^(v|e):(\d+)$/.exec(raw);
    if (!match) return null;
    return { kind: match[1] === "v" ? "vertex" : "edge", index: Number(match[2]) };
  }

  private beginMoveGesture(e: PointerEvent, ids: string[]): void {
    if (!ids.length) return;
    this.bumpInteraction();
    this.gesture = {
      kind: "move",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      docBefore: this.doc,
      ids: [...ids],
      moved: false,
      dx: 0,
      dy: 0,
    };
    this.capturePointer(e.pointerId);
  }

  private beginBandGesture(e: PointerEvent, additive: boolean): void {
    this.bumpInteraction();
    this.gesture = {
      kind: "band",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      currentX: e.clientX,
      currentY: e.clientY,
      selectionBefore: [...this.selection],
      additive,
      moved: false,
    };
    this.capturePointer(e.pointerId);
  }

  private beginHandleGesture(
    e: PointerEvent,
    handle: { kind: "vertex" | "edge"; index: number } | { kind: "text-width" },
  ): boolean {
    this.bumpInteraction();
    if (this.mode !== "select" || this.selection.length !== 1) return false;
    const id = this.selection[0];
    const el = this.doc.elements.find((x) => x.id === id);
    if (!el) return false;
    if (handle.kind === "text-width") {
      if (el.type !== "text") return false;
      this.gesture = {
        kind: "text-width",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        docBefore: this.doc,
        id,
        moved: false,
        changed: false,
      };
      this.capturePointer(e.pointerId);
      return true;
    }
    if (el.type !== "line" && el.type !== "shape") return false;
    if (handle.index < 0 || handle.index >= el.points.length) return false;
    if (handle.kind === "edge") {
      if (el.type !== "shape") return false;
      const next = el.points[(handle.index + 1) % el.points.length];
      const point = el.points[handle.index];
      if (point.x !== next.x && point.y !== next.y) return false;
      this.gesture = {
        kind: "edge",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        docBefore: this.doc,
        id,
        index: handle.index,
        horizontal: point.y === next.y,
        moved: false,
        changed: false,
      };
    } else {
      if (el.type === "shape" && el.kind !== undefined && el.kind !== "polygon") return false;
      this.gesture = {
        kind: "vertex",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        docBefore: this.doc,
        id,
        index: handle.index,
        moved: false,
        changed: false,
      };
    }
    this.capturePointer(e.pointerId);
    return true;
  }

  private updateGesture(e: PointerEvent): void {
    const gesture = this.gesture;
    if (!gesture) return;
    const distance = Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY);
    if (!gesture.moved) {
      if (distance < DRAG_THRESHOLD_PX) return;
      gesture.moved = true;
    }
    e.preventDefault();
    if (gesture.kind === "band") {
      gesture.currentX = e.clientX;
      gesture.currentY = e.clientY;
      this.scheduleRender();
      return;
    }
    if (gesture.kind === "move") {
      const boxes = gesture.docBefore.elements
        .filter((el) => gesture.ids.includes(el.id))
        .map((el) => elementBBox(gesture.docBefore, el));
      if (!boxes.length) return;
      const x0 = Math.min(...boxes.map((b) => b.x0));
      const y0 = Math.min(...boxes.map((b) => b.y0));
      const rawDx = (e.clientX - gesture.startX) / (this.zoom * gesture.docBefore.unitPx);
      const rawDy = (e.clientY - gesture.startY) / (this.zoom * gesture.docBefore.unitPx);
      const dx = snapToGrid(x0 + rawDx, gesture.docBefore.pitch) - x0;
      const dy = snapToGrid(y0 + rawDy, gesture.docBefore.pitch) - y0;
      if (dx === gesture.dx && dy === gesture.dy) return;
      gesture.dx = dx;
      gesture.dy = dy;
      this.doc = moveElements(gesture.docBefore, new Set(gesture.ids), dx, dy);
      this.scheduleRender();
      return;
    }

    if (gesture.kind === "text-width") {
      const base = findElDeep(gesture.docBefore, gesture.id);
      if (!base || base.type !== "text") return;
      const p = this.screenToPt(e.clientX, e.clientY, gesture.docBefore.pitch);
      const newWidth = Math.max(16, p.x - base.pos.x);
      const currentWidth = base.width ?? TEXT_WIDTH_DEFAULT;
      gesture.changed = newWidth !== currentWidth;
      this.doc = updateElDeep(gesture.docBefore, gesture.id, (el) =>
        el.type === "text" ? { ...el, width: newWidth } : el,
      );
      this.scheduleRender();
      return;
    }

    const base = findElDeep(gesture.docBefore, gesture.id);
    if (!base || (base.type !== "line" && base.type !== "shape")) return;
    const p = this.screenToPt(e.clientX, e.clientY, gesture.docBefore.pitch);
    let updated: LineEl | ShapeEl | null;
    if (gesture.kind === "vertex") {
      updated = moveVertex(base, gesture.index, p);
      const original = base.points[gesture.index];
      gesture.changed = !!updated && (original.x !== p.x || original.y !== p.y);
    } else {
      if (base.type !== "shape") return;
      const coord = gesture.horizontal ? p.y : p.x;
      const original = gesture.horizontal ? base.points[gesture.index].y : base.points[gesture.index].x;
      updated = moveEdge(base, gesture.index, coord);
      gesture.changed = !!updated && original !== coord;
    }
    if (!updated) return;
    this.doc = updateElDeep(gesture.docBefore, gesture.id, () => updated!);
    this.scheduleRender();
  }

  private finishGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.kind === "band") {
      this.finishBandGesture(gesture);
      return;
    }
    if (!gesture.moved || (gesture.kind === "move" ? gesture.dx === 0 && gesture.dy === 0 : !gesture.changed)) {
      this.doc = gesture.docBefore;
      this.endGesture();
      this.scheduleRender();
      return;
    }
    if (gesture.kind !== "move") {
      const edited = findElDeep(this.doc, gesture.id);
      if (edited?.type === "shape" && !isSimplePolygon(edited.points).ok) {
        this.doc = gesture.docBefore;
        this.endGesture();
        this.status("自己交差になるため変形できません");
        this.scheduleRender();
        return;
      }
      if (edited?.type === "line" && hasZeroLengthSegment(edited.points)) {
        this.doc = gesture.docBefore;
        this.endGesture();
        this.status("長さ 0 の線分になるため変形できません");
        this.scheduleRender();
        return;
      }
    }
    const doc = this.doc;
    this.endGesture();
    this.commit(doc);
  }

  private finishBandGesture(gesture: BandGesture): void {
    if (!gesture.moved) {
      this.endGesture();
      if (!gesture.additive) {
        this.cursor = this.screenToPt(gesture.currentX, gesture.currentY, this.doc.pitch);
        this.setSelection([]);
      } else {
        this.scheduleRender();
      }
      return;
    }
    const rect = this.bandRect();
    const ids = rect ? idsInRect(this.doc, rect.x0, rect.y0, rect.x1, rect.y1) : [];
    const next = gesture.additive
      ? [...gesture.selectionBefore, ...ids.filter((id) => !gesture.selectionBefore.includes(id))]
      : ids;
    this.endGesture();
    this.setSelection(next);
  }

  private cancelGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.kind !== "band") this.doc = gesture.docBefore;
    this.endGesture();
    this.scheduleRender();
  }

  private endGesture(): void {
    const pointerId = this.gesture?.pointerId;
    if (pointerId !== undefined) this.releasePointer(pointerId);
    this.gesture = null;
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (this.mode === "text") return; // 編集中は textarea の位置がずれるためパン/ズームを止める
    if (e.ctrlKey) {
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      this.zoomAt(e.clientX, e.clientY, this.zoom * factor);
    } else if (e.shiftKey && e.deltaX === 0) {
      this.pan = { x: this.pan.x - e.deltaY, y: this.pan.y };
      this.scheduleRender();
    } else {
      this.pan = { x: this.pan.x - e.deltaX, y: this.pan.y - e.deltaY };
      this.scheduleRender();
    }
  }

  private zoomAt(clientX: number, clientY: number, targetZoom: number): void {
    const rect = this.svg.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, targetZoom));
    this.pan = {
      x: sx - ((sx - this.pan.x) / this.zoom) * z,
      y: sy - ((sy - this.pan.y) / this.zoom) * z,
    };
    this.zoom = z;
    this.scheduleRender();
  }

  resetZoom(): void {
    const r = this.svg.getBoundingClientRect();
    this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1);
  }

  // 画面座標 → pt 座標。snap（pt）刻みの格子点に吸着させる
  private screenToPt(clientX: number, clientY: number, snap: number): GridPt {
    const rect = this.svg.getBoundingClientRect();
    const wx = (clientX - rect.left - this.pan.x) / this.zoom;
    const wy = (clientY - rect.top - this.pan.y) / this.zoom;
    const u = this.doc.unitPx;
    return {
      x: Math.round(wx / u / snap) * snap,
      y: Math.round(wy / u / snap) * snap,
    };
  }

  // 画面座標 → pt 座標。ラバーバンドは選択ツールなので吸着しない。
  private screenToRawPt(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.svg.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.pan.x) / (this.zoom * this.doc.unitPx),
      y: (clientY - rect.top - this.pan.y) / (this.zoom * this.doc.unitPx),
    };
  }

  // キーボード操作でカーソルが画面外へ出そうなら自動でパンする
  private ensureCursorVisible(): void {
    const rect = this.svg.getBoundingClientRect();
    const margin = 40;
    const px = this.cursor.x * this.doc.unitPx * this.zoom + this.pan.x;
    const py = this.cursor.y * this.doc.unitPx * this.zoom + this.pan.y;
    let dx = 0;
    let dy = 0;
    if (px < margin) dx = margin - px;
    else if (px > rect.width - margin) dx = rect.width - margin - px;
    if (py < margin) dy = margin - py;
    else if (py > rect.height - margin) dy = rect.height - margin - py;
    if (dx || dy) this.pan = { x: this.pan.x + dx, y: this.pan.y + dy };
  }
}
