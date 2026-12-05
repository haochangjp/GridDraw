// localStorage 自動保存（設計書 §7.5）+ IndexedDB 容量フォールバック
// トランザクション確定時にデバウンス付きで保存する。呼び出しは controller の commit から。
//
// 保存先は「文書 id ごとのスロット」で、同じキーに全文書を上書きしない。
// これにより複数タブで別の図を開いている場合でも互いの自動保存を壊さない。
// あわせて容量超過（localStorage 約 5MB）で localStorage が使えなくなった場合に備え、
// IndexedDB にも常時ミラーする。起動時は localStorage / IndexedDB の両方から
// 最も新しいセッションを復元する。

import { DEFAULT_ARROW, migrateDoc, type ArrowState, type Doc, type GridPt } from "./model";
import { kvDeleteMany, kvGetAll, kvQueued, kvSetQueued } from "./kvstore";
import {
  ARROW_DEFAULT_KEY,
  AUTOSAVE_DEBOUNCE_MS,
  AUTOSAVE_KEY,
  AUTOSAVE_PREFIX,
  AUTOSAVE_SLOTS_MAX,
  AUTOSAVE_SLOTS_MIN,
  HELP_OPEN_KEY,
  PNG_BACKGROUND_KEY,
} from "./config";

export type PngBackground = "white" | "transparent";

export type Session = {
  doc: Doc;
  view: { pan: { x: number; y: number }; zoom: number; cursor: GridPt };
  at: number; // 保存時刻（ms）。複数スロットから最新を選ぶために使う
};

// App と構造的に一致させる（循環 import を避けるための最小インターフェース）
export type SessionSource = {
  doc: Doc;
  pan: { x: number; y: number };
  zoom: number;
  cursor: GridPt;
};

type StoredSession = {
  doc?: unknown;
  view?: { pan?: { x: number; y: number }; zoom?: number; cursor?: GridPt };
  at?: unknown;
};

function parseSession(s: StoredSession): Session | null {
  const legacy = (s.doc as { version?: number } | undefined)?.version === 1;
  const doc = migrateDoc(s.doc);
  if (!doc) return null;
  const v = s.view;
  if (!v || typeof v.zoom !== "number" || !v.pan || !v.cursor) return null;
  // v1 セッションのカーソルはセル単位 → pt へ（旧 1 セル = 8pt）
  const cursor = legacy ? { x: v.cursor.x * 8, y: v.cursor.y * 8 } : v.cursor;
  const at = typeof s.at === "number" && Number.isFinite(s.at) ? s.at : 0;
  return { doc, view: { pan: v.pan, zoom: v.zoom, cursor }, at };
}

function storageReadable(): boolean {
  try {
    const probe = "__griddraw_probe__";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

// 起動時に localStorage が使えるか確認する。使えない環境では以後の自動保存は
// IndexedDB 側にのみ行われる（このフラグはユーザーへの通知判定に使う）
let degraded = !storageReadable();

function allLocalKeys(): string[] {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i) ?? "");
    return keys;
  } catch {
    return [];
  }
}

function readSessionFromStorage(key: string): Session | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return parseSession(JSON.parse(raw) as StoredSession);
  } catch {
    return null;
  }
}

function autosaveKey(docId: string): string {
  return AUTOSAVE_PREFIX + docId;
}

// localStorage 内の全スロット（旧形式の単一スロット含む）から最新のセッションを返す。
// 同期で読めるのは localStorage だけなので、起動時の初期復元はこれで行う。
export function loadSession(): Session | null {
  let best: Session | null = null;
  const keys = allLocalKeys();
  if (keys.includes(AUTOSAVE_KEY)) best = readSessionFromStorage(AUTOSAVE_KEY);
  for (const key of keys) {
    if (!key.startsWith(AUTOSAVE_PREFIX)) continue;
    const s = readSessionFromStorage(key);
    if (s && (!best || s.at > best.at)) best = s;
  }
  return best;
}

// IndexedDB 側のスロットから最も新しいセッションを返す。
// localStorage が容量超過・無効になった後も自動保存が生きているための保険。
export async function loadSessionFromIndexedDb(): Promise<Session | null> {
  try {
    const rows = await kvGetAll(AUTOSAVE_PREFIX);
    let best: Session | null = null;
    for (const row of rows) {
      const s = parseSession(row.value as StoredSession);
      if (s && (!best || s.at > best.at)) best = s;
    }
    return best;
  } catch {
    return null;
  }
}

// ---- 古いスロットの整理 ----
// 「開く」「新規」のたびに文書 id が変わりスロットが増える。放置すると localStorage が埋まって
// 退避状態が常態化し、起動時の全スロット読み込みも遅くなるため、新しい順に上限件数だけ残す。

function storedAt(value: unknown): number {
  const at = (value as { at?: unknown } | null)?.at;
  return typeof at === "number" && Number.isFinite(at) ? at : 0;
}

// keepKey（いま編集中の文書）は必ず残し、それを含めて新しい順に max 件を超えるキーを返す
function keysToPrune(slots: Array<{ key: string; at: number }>, keepKey: string, max: number): string[] {
  return slots
    .filter((s) => s.key !== keepKey)
    .sort((a, b) => b.at - a.at)
    .slice(Math.max(0, max - 1))
    .map((s) => s.key);
}

function pruneLocalSlots(keepKey: string, max: number): void {
  try {
    const slots = allLocalKeys()
      .filter((key) => key.startsWith(AUTOSAVE_PREFIX))
      .map((key) => {
        let at = 0;
        try {
          at = storedAt(JSON.parse(localStorage.getItem(key) ?? "null"));
        } catch {
          // 壊れたスロットは最古として扱う（上限を超えたら最初に消える）
        }
        return { key, at };
      });
    for (const key of keysToPrune(slots, keepKey, max)) localStorage.removeItem(key);
  } catch {
    // 整理に失敗しても自動保存そのものには影響しない
  }
}

function pruneIndexedDbSlots(keepKey: string, max: number): Promise<void> {
  return kvQueued(async () => {
    const rows = await kvGetAll(AUTOSAVE_PREFIX);
    await kvDeleteMany(keysToPrune(rows.map((r) => ({ key: r.key, at: storedAt(r.value) })), keepKey, max));
  });
}

// このページで整理を済ませたスロット。新しい文書（= 新しいスロット）を初めて保存するときだけ整理する
const prunedFor = new Set<string>();

let timer: number | undefined;

export function saveSessionDebounced(src: SessionSource): void {
  clearTimeout(timer);
  timer = window.setTimeout(() => saveSessionNow(src), AUTOSAVE_DEBOUNCE_MS);
}

export function saveSessionNow(src: SessionSource): void {
  const session: Session = { doc: src.doc, view: { pan: src.pan, zoom: src.zoom, cursor: src.cursor }, at: Date.now() };
  const key = autosaveKey(src.doc.id);
  const firstSaveOfDoc = !prunedFor.has(key);
  prunedFor.add(key);
  if (firstSaveOfDoc) pruneLocalSlots(key, AUTOSAVE_SLOTS_MAX);
  const json = JSON.stringify(session);
  let lsOk = false;
  try {
    localStorage.setItem(key, json);
    lsOk = true;
  } catch {
    // 容量超過 → 古いスロットを最小限まで減らして 1 度だけ再試行する
    pruneLocalSlots(key, AUTOSAVE_SLOTS_MIN);
    try {
      localStorage.setItem(key, json);
      lsOk = true;
    } catch {
      // それでも入らない・ストレージ無効 → IndexedDB 側にだけ保存する
    }
  }
  // 退避状態は「直近の保存が localStorage に入らなかった」ことを表す（空きが戻れば解除する）
  degraded = !lsOk;
  // IndexedDB にも常時ミラーする（localStorage が溢れても自動保存は失われない）
  kvSetQueued(key, session);
  if (firstSaveOfDoc) void pruneIndexedDbSlots(key, AUTOSAVE_SLOTS_MAX);
  if (lsOk) {
    // 文書 id 導入前の旧スロットは片付ける（読み込みは旧キーも探すため無害だが、ゴミを残さない）
    try {
      localStorage.removeItem(AUTOSAVE_KEY);
    } catch {
      // 削除に失敗しても動作には影響しない
    }
  }
}

export function isAutosaveDegraded(): boolean {
  return degraded;
}

export function loadHelpOpen(): boolean {
  try {
    return localStorage.getItem(HELP_OPEN_KEY) !== "0";
  } catch {
    return true; // ストレージが使えない環境でも既定（開いた状態）で起動する
  }
}

function isArrowState(value: unknown): value is ArrowState {
  if (!value || typeof value !== "object") return false;
  const t = value as Partial<ArrowState>;
  return typeof t.arrowStart === "boolean" && typeof t.arrowEnd === "boolean";
}

export function loadArrowDefault(): ArrowState {
  try {
    const raw = localStorage.getItem(ARROW_DEFAULT_KEY);
    if (!raw) return { ...DEFAULT_ARROW };
    const value: unknown = JSON.parse(raw);
    return isArrowState(value)
      ? { arrowStart: value.arrowStart, arrowEnd: value.arrowEnd }
      : { ...DEFAULT_ARROW };
  } catch {
    return { ...DEFAULT_ARROW };
  }
}

export function saveArrowDefault(value: ArrowState): void {
  try {
    localStorage.setItem(ARROW_DEFAULT_KEY, JSON.stringify(value));
  } catch {
    // localStorage が使えない環境でも編集操作自体は継続する
  }
}

export function loadPngBackground(): PngBackground {
  try {
    const value = localStorage.getItem(PNG_BACKGROUND_KEY);
    return value === "transparent" ? "transparent" : "white";
  } catch {
    return "white";
  }
}

export function savePngBackground(value: PngBackground): void {
  try {
    localStorage.setItem(PNG_BACKGROUND_KEY, value);
  } catch {
    // localStorage が使えない環境でもPNGコピー自体は継続する
  }
}
