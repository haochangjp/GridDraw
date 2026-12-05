// Undo/Redo（設計書 §3.2, §6.11）
// トランザクション確定ごとに文書スナップショットを積む。states[index] が常に現在状態。

import type { Doc } from "./model";

const LIMIT = 100;

export class History {
  private states: Doc[];
  private index = 0;

  constructor(initial: Doc) {
    this.states = [clone(initial)];
  }

  push(doc: Doc): void {
    this.states.splice(this.index + 1);
    this.states.push(clone(doc));
    if (this.states.length > LIMIT + 1) this.states.shift();
    this.index = this.states.length - 1;
  }

  // トランザクション統合用: 現在のスナップショットを置き換える（新しいエントリを作らない）
  replaceTop(doc: Doc): void {
    if (this.index === 0) {
      this.push(doc);
      return;
    }
    this.states[this.index] = clone(doc);
  }

  undo(): Doc | null {
    if (this.index === 0) return null;
    this.index--;
    return clone(this.states[this.index]);
  }

  redo(): Doc | null {
    if (this.index >= this.states.length - 1) return null;
    this.index++;
    return clone(this.states[this.index]);
  }

  canUndo(): boolean {
    return this.index > 0;
  }

  canRedo(): boolean {
    return this.index < this.states.length - 1;
  }
}

function clone(d: Doc): Doc {
  return structuredClone(d);
}
