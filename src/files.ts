// ファイル保存・読込のフロー（設計書 §7.1）
// ハンドルあり → 権限を確認して上書き。なし → 名前を付けて保存。
// ハンドルは structured clone 可能なので IndexedDB に永続化する（localStorage には入らない）。
// 保存先は「文書 id ごと」に持つ。全タブ共通の 1 個にすると、別タブで開いたファイルや
// Undo で戻した前の文書が、無関係なファイルへ確認なしで上書きされてしまう。
// File System Access API が使えない環境ではダウンロード方式へフォールバック。

import { kvGet, kvSetQueued, kvUpdateQueued } from "./kvstore";

const HANDLES_KEY = "fileHandles.v2";
const LEGACY_HANDLE_KEY = "fileHandle"; // 全タブ共通 1 個だった旧形式。文書と対応付けられないので使わない
const HANDLES_MAX = 20; // 永続化する件数の上限（新しい順）

type HandleEntry = { docId: string; handle: FileSystemFileHandle; at: number };

// 文書 id → 保存先。このタブで開く/保存した分と、起動時に IndexedDB から復元した分
const handles = new Map<string, HandleEntry>();

// file:// ページでは Chrome が File System Access のピッカーをブロックする（API は存在するが
// 呼び出しが拒否される）ため、最初からダウンロード/input 方式のフォールバックを使う。
// http(s) でも呼び出しに失敗したら以後フォールバックへ切り替える。
let fsaBroken = typeof location !== "undefined" && location.protocol === "file:";

const SVG_TYPES: FilePickerAcceptType[] = [
  { description: "SVG 画像", accept: { "image/svg+xml": [".svg"] } },
];

// 起動時に保存先を復元する。権限はこの時点では要求しない（初回保存時に確認 — 設計書 §7.1）
export async function restoreFileHandles(): Promise<void> {
  try {
    const stored = await kvGet<HandleEntry[]>(HANDLES_KEY);
    for (const e of Array.isArray(stored) ? stored : []) {
      // 復元完了前にこのタブで確定した保存先は巻き戻さない
      if (e && typeof e.docId === "string" && e.handle && !handles.has(e.docId)) handles.set(e.docId, e);
    }
    void kvSetQueued(LEGACY_HANDLE_KEY, null);
  } catch {
    // 復元できなければ保存先なし（次の保存は名前を付けて保存）
  }
}

// その文書の保存先ファイル名。保存先が無ければ null
export function currentFileName(docId: string): string | null {
  return handles.get(docId)?.handle.name ?? null;
}

function rememberHandle(docId: string, h: FileSystemFileHandle): Promise<void> {
  const entry: HandleEntry = { docId, handle: h, at: Date.now() };
  handles.set(docId, entry);
  return kvUpdateQueued<HandleEntry[]>(HANDLES_KEY, (old) => {
    const list = (Array.isArray(old) ? old : []).filter((e) => e && e.docId !== docId);
    list.push(entry);
    list.sort((a, b) => b.at - a.at);
    return list.slice(0, HANDLES_MAX);
  });
}

async function ensureWritePermission(h: FileSystemFileHandle): Promise<boolean> {
  try {
    if (!h.queryPermission || !h.requestPermission) return true;
    if ((await h.queryPermission({ mode: "readwrite" })) === "granted") return true;
    return (await h.requestPermission({ mode: "readwrite" })) === "granted";
  } catch {
    return false;
  }
}

// downloaded: true = ダウンロード方式で保存した（上書き保存ではない）。null = ユーザーがキャンセル
export type SaveResult = { name: string; downloaded?: boolean } | null;

function fallbackName(docId: string): string {
  return currentFileName(docId) ?? "griddraw.svg";
}

// 保存の実書き込みを直列化する（連打時に古い内容の close が後から勝つのを防ぐ）
let saveChain: Promise<unknown> = Promise.resolve();

// docId: 保存する文書の id。その文書の保存先へ上書きし、保存後はその文書の保存先として覚える
export function saveSvgFile(svg: string, forceSaveAs: boolean, docId: string): Promise<SaveResult> {
  const run = saveChain.then(
    () => doSaveSvgFile(svg, forceSaveAs, docId),
    () => doSaveSvgFile(svg, forceSaveAs, docId),
  );
  saveChain = run.catch(() => {});
  return run;
}

async function doSaveSvgFile(svg: string, forceSaveAs: boolean, docId: string): Promise<SaveResult> {
  if (fsaBroken || !window.showSaveFilePicker) {
    const name = fallbackName(docId);
    downloadText(svg, name);
    return { name, downloaded: true };
  }
  let h = handles.get(docId)?.handle ?? null;
  if (forceSaveAs || !h || !(await ensureWritePermission(h))) {
    try {
      h = await window.showSaveFilePicker({ suggestedName: h?.name ?? "griddraw.svg", types: SVG_TYPES });
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return null;
      // ピッカーが使えない環境 → 以後はダウンロード方式に切り替え
      fsaBroken = true;
      const name = fallbackName(docId);
      downloadText(svg, name);
      return { name, downloaded: true };
    }
  }
  try {
    const writable = await h.createWritable();
    await writable.write(svg);
    await writable.close();
  } catch {
    // 権限の失効・ファイルの移動/削除など → 名前を付けて保存で再試行（設計書 §7.1）
    try {
      h = await window.showSaveFilePicker({ suggestedName: h.name, types: SVG_TYPES });
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return null;
      throw err;
    }
    const writable = await h.createWritable();
    await writable.write(svg);
    await writable.close();
  }
  // 直後にページが閉じられても保存先が復元できるよう、永続化の完了まで待つ
  await rememberHandle(docId, h);
  return { name: h.name };
}

export type OpenedFile = { name: string; text: string; handle: FileSystemFileHandle | null };

// 注意: ここではハンドルを保存先として確定しない。読み込み内容の検証に成功してから
// adoptHandle() を呼ぶこと（無効なファイルを開いただけで上書き先が変わる事故を防ぐ）。
export async function openSvgFile(): Promise<OpenedFile | null> {
  if (fsaBroken || !window.showOpenFilePicker) {
    return openViaInput();
  }
  try {
    const [h] = await window.showOpenFilePicker({ types: SVG_TYPES, multiple: false });
    const file = await h.getFile();
    const text = await file.text();
    return { name: file.name, text, handle: h };
  } catch (err) {
    if ((err as DOMException)?.name === "AbortError") return null;
    fsaBroken = true;
    return openViaInput();
  }
}

// 読み込み検証の成功後に呼ぶ。開いたファイルを、その文書（docId）の上書き保存先にする。
// ハンドルが取れなかった文書では呼ばない（保存先なし = 次の保存は名前を付けて保存）。
// 直後のページ終了/再読み込みでも保存先を復元できるよう、永続化完了を await できる
export function adoptHandle(docId: string, h: FileSystemFileHandle): Promise<void> {
  return rememberHandle(docId, h);
}

// どの環境でも動く <input type="file"> によるファイル選択（ハンドルは取得できない）
async function openViaInput(): Promise<OpenedFile | null> {
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".svg,image/svg+xml";
    input.style.display = "none";
    document.body.appendChild(input);
    input.addEventListener("change", () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    });
    input.addEventListener("cancel", () => {
      resolve(null);
      input.remove();
    });
    input.click();
  });
  if (!file) return null;
  return { name: file.name, text: await file.text(), handle: null };
}

// ドラッグ＆ドロップから開く。取れればハンドルも保持する（Chrome の getAsFileSystemHandle）。
// 注意: DataTransferItem はイベント処理を抜けると無効になるため、同期的に先へ取り出しておく。
export async function fileFromDrop(dt: DataTransfer): Promise<OpenedFile | null> {
  const item = [...dt.items].find((i) => i.kind === "file");
  if (!item) return null;
  const plainFile = item.getAsFile();
  const handlePromise = item.getAsFileSystemHandle ? item.getAsFileSystemHandle() : null;
  if (handlePromise) {
    try {
      const h = await handlePromise;
      if (h && h.kind === "file") {
        const fh = h as FileSystemFileHandle;
        const file = await fh.getFile();
        return { name: file.name, text: await file.text(), handle: fh };
      }
    } catch {
      // フォールバックへ
    }
  }
  if (!plainFile) return null;
  return { name: plainFile.name, text: await plainFile.text(), handle: null };
}

export function downloadBlob(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function downloadText(text: string, name: string): void {
  downloadBlob(new Blob([text], { type: "image/svg+xml" }), name);
}
