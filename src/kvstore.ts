// IndexedDB のキー・バリューストア（files.ts のファイルハンドル永続化と、
// storage.ts の自動保存の容量フォールバックで共用する）
// localStorage は文字列しか持てないが、IndexedDB は structured clone 可能な任意値を
// 容量の心配なく（実質クォータは大きい）保存できる。

const DB_NAME = "griddraw";
const STORE = "kv";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function kvGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function kvGetAll(prefix: string): Promise<Array<{ key: string; value: unknown }>> {
  const db = await openDb();
  try {
    const rows: Array<{ key: string; value: unknown }> = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      // getAll() は値の配列を返すためキーが取れない。カーソルで key/value を対応付けて集める
      const req = tx.objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        if (typeof cursor.key === "string" && cursor.key.startsWith(prefix)) {
          rows.push({ key: cursor.key, value: cursor.value });
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    return rows;
  } finally {
    db.close();
  }
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error); // 容量超過などは abort のみ発火する。未決のまま連鎖を止めない
    });
  } finally {
    db.close();
  }
}

// 読んで書き換える更新を 1 トランザクションで行う（他タブの書き込みと混ざって更新が消えないように）
export async function kvUpdate<T>(key: string, fn: (old: T | null) => T): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        try {
          store.put(fn((req.result as T) ?? null), key);
        } catch (err) {
          reject(err);
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// IndexedDB への書き込みを直列化する（fire-and-forget の順序競合で旧値が残らないように）。
// また呼び出し元が await を飛ばして使えるよう、連鎖は常に成功に落ち着かせる。
let kvWriteChain: Promise<void> = Promise.resolve();

export function kvSetQueued(key: string, value: unknown): Promise<void> {
  const p = kvWriteChain.then(() => kvSet(key, value));
  kvWriteChain = p.catch(() => {});
  // 永続化の失敗は呼び出し側の処理（保存そのもの等）の成否に影響させない
  return p.catch(() => {});
}

export function kvUpdateQueued<T>(key: string, fn: (old: T | null) => T): Promise<void> {
  const p = kvWriteChain.then(() => kvUpdate(key, fn));
  kvWriteChain = p.catch(() => {});
  return p.catch(() => {});
}

export async function kvDeleteMany(keys: readonly string[]): Promise<void> {
  if (!keys.length) return;
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const key of keys) store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// 書き込みチェーンに載せて実行する（直前の書き込みと順序が入れ替わらないように）。失敗しても連鎖は止めない
export function kvQueued(task: () => Promise<void>): Promise<void> {
  const p = kvWriteChain.then(task);
  kvWriteChain = p.catch(() => {});
  return p.catch(() => {});
}
