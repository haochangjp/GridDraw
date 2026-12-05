import { describe, expect, it } from "vitest";
import { jumpDraft, retractDraft, stepDraft, type Dir, type Draft, type StepResult } from "./draw";

const DIRS: Record<string, Dir> = {
  R: { dx: 1, dy: 0 },
  L: { dx: -1, dy: 0 },
  U: { dx: 0, dy: -1 },
  D: { dx: 0, dy: 1 },
};

// "RRDDLLUU" のような列を (0,0) 起点で適用し、最後の結果を返す
function play(moves: string): StepResult {
  let draft: Draft = { points: [{ x: 0, y: 0 }] };
  let res: StepResult = { kind: "moved", draft };
  for (const m of moves) {
    res = stepDraft(draft, DIRS[m]);
    if (res.kind !== "moved") return res;
    draft = res.draft;
  }
  return res;
}

function pointsOf(res: StepResult) {
  if (res.kind !== "moved") throw new Error(`expected moved, got ${res.kind}`);
  return res.draft.points;
}

describe("stepDraft（設計書 §6.3 の描線操作）", () => {
  it("同方向の連続入力は 1 セグメントに統合される", () => {
    expect(pointsOf(play("RRR"))).toEqual([
      { x: 0, y: 0 },
      { x: 3, y: 0 },
    ]);
  });

  it("方向転換で頂点が追加される", () => {
    expect(pointsOf(play("RRD"))).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
    ]);
  });

  it("逆方向は後退（1 セル消す）", () => {
    expect(pointsOf(play("RRRL"))).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
    ]);
  });

  it("セグメントを使い切る後退で頂点が消える", () => {
    // 右2 → 下1 → 上1（後退）で L 字が直線に戻る
    expect(pointsOf(play("RRDU"))).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
    ]);
  });

  it("全部後退すると emptied", () => {
    expect(play("RL")).toEqual({ kind: "emptied" });
  });

  it("長方形を一周すると閉合する", () => {
    const res = play("RRRDDLLLUU");
    expect(res.kind).toBe("closed");
    if (res.kind === "closed") {
      expect(res.polygon).toEqual([
        { x: 0, y: 0 },
        { x: 3, y: 0 },
        { x: 3, y: 2 },
        { x: 0, y: 2 },
      ]);
    }
  });

  it("行って戻るだけでは閉合しない（後退になる）", () => {
    // R で (1,0)、L は後退 → emptied（面積 0 の閉合は発生しない）
    expect(play("RL").kind).toBe("emptied");
  });

  it("始点を通過せず一致した瞬間にのみ閉合する", () => {
    // コの字の途中では閉じない
    expect(play("RRDDLL").kind).toBe("moved");
  });

  it("自己交差する経路でも始点に戻れば closed を返す（図形化可否は呼び出し側が判定）", () => {
    // (0,0)→R4→D2→L2→U4→L2→D2→(0,0): 縦辺 (2,2)-(2,-2) が上辺と交差する閉路
    const res = play("RRRRDDLLUUUULLDD");
    expect(res.kind).toBe("closed");
  });
});

describe("jumpDraft（描線中のクリック頂点追加）", () => {
  const draft = (pts: [number, number][]): Draft => ({ points: pts.map(([x, y]) => ({ x, y })) });

  it("任意の格子点（斜め）へ頂点を追加できる", () => {
    const res = jumpDraft(draft([[0, 0], [2, 0]]), { x: 4, y: 3 });
    expect(res).toEqual({
      kind: "moved",
      draft: { points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 3 }] },
    });
  });

  it("直前セグメントの延長上へのクリックは頂点を統合する", () => {
    const res = jumpDraft(draft([[0, 0], [2, 0]]), { x: 5, y: 0 });
    expect(res).toEqual({ kind: "moved", draft: { points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] } });
  });

  it("終点と同じ点へのクリックは何もしない", () => {
    expect(jumpDraft(draft([[0, 0], [2, 0]]), { x: 2, y: 0 })).toEqual({ kind: "noop" });
  });

  it("始点クリックで閉合する（三角形）", () => {
    const res = jumpDraft(draft([[0, 0], [4, 0], [0, 3]]), { x: 0, y: 0 });
    expect(res).toEqual({
      kind: "closed",
      polygon: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 3 }],
    });
  });

  it("頂点 3 つ未満での始点クリックは何もしない", () => {
    expect(jumpDraft(draft([[0, 0], [2, 0]]), { x: 0, y: 0 })).toEqual({ kind: "noop" });
  });
});

describe("stepDraft のピッチ（step）対応", () => {
  const R = { dx: 1, dy: 0 };
  const L = { dx: -1, dy: 0 };

  it("1 回の入力で step 分進む", () => {
    const res = stepDraft({ points: [{ x: 0, y: 0 }] }, R, 6);
    expect(res).toEqual({ kind: "moved", draft: { points: [{ x: 0, y: 0 }, { x: 6, y: 0 }] } });
  });

  it("後退も step 分戻る", () => {
    const res = stepDraft({ points: [{ x: 0, y: 0 }, { x: 12, y: 0 }] }, L, 6);
    expect(res).toEqual({ kind: "moved", draft: { points: [{ x: 0, y: 0 }, { x: 6, y: 0 }] } });
  });

  it("残りが step 以下の後退は頂点ごと消える（行き過ぎない）", () => {
    // ピッチ 1 で 4pt 描いた線を、ピッチ 6 で後退した場合
    const res = stepDraft({ points: [{ x: 0, y: 0 }, { x: 4, y: 0 }] }, L, 6);
    expect(res).toEqual({ kind: "emptied" });
  });

  it("step が違っても閉合は始点との完全一致で判定される", () => {
    let draft: Draft = { points: [{ x: 0, y: 0 }] };
    const seq: [Dir, number][] = [
      [{ dx: 1, dy: 0 }, 6],
      [{ dx: 0, dy: 1 }, 6],
      [{ dx: -1, dy: 0 }, 6],
      [{ dx: 0, dy: -1 }, 6],
    ];
    let last: StepResult = { kind: "moved", draft };
    for (const [d, s] of seq) {
      last = stepDraft(draft, d, s);
      if (last.kind === "moved") draft = last.draft;
    }
    expect(last.kind).toBe("closed");
  });
});

describe("retractDraft（後退の統一処理）", () => {
  it("直交セグメントは step 分だけ戻る", () => {
    const res = retractDraft({ points: [{ x: 0, y: 0 }, { x: 12, y: 0 }] }, 4);
    expect(res).toEqual({ kind: "moved", draft: { points: [{ x: 0, y: 0 }, { x: 8, y: 0 }] } });
  });

  it("斜めセグメント（クリック頂点）は頂点ごと戻る", () => {
    const res = retractDraft({ points: [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 9, y: 2 }] }, 8);
    expect(res).toEqual({ kind: "moved", draft: { points: [{ x: 0, y: 0 }, { x: 6, y: 0 }] } });
  });

  it("斜めセグメントしか無ければ emptied", () => {
    expect(retractDraft({ points: [{ x: 0, y: 0 }, { x: 3, y: 1 }] }, 8)).toEqual({ kind: "emptied" });
  });

  it("点が 1 つ以下なら emptied", () => {
    expect(retractDraft({ points: [{ x: 0, y: 0 }] }, 4)).toEqual({ kind: "emptied" });
  });
});
