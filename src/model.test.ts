import { describe, expect, it } from "vitest";
import {
  bringToFront,
  groupElements,
  hasZeroLengthSegment,
  idsInRect,
  cycleArrow,
  convertShapeKind,
  migrateDoc,
  moveEdge,
  moveVertex,
  newDoc,
  reassignIds,
  removeElDeep,
  sanitizeDocText,
  stripXmlInvalid,
  snapStep,
  stretchEl,
  snapToGrid,
  sendToBack,
  ungroupElements,
  type Doc,
  type El,
  type LineEl,
  type ShapeEl,
  type TextEl,
  type ShapeKind,
} from "./model";

describe("cycleArrow（Aキーの矢印端巡回）", () => {
  it("終端 → 両端 → なし → 始端 → 終端の順に巡回する", () => {
    expect(cycleArrow({ arrowStart: false, arrowEnd: true })).toEqual({ arrowStart: true, arrowEnd: true });
    expect(cycleArrow({ arrowStart: true, arrowEnd: true })).toEqual({ arrowStart: false, arrowEnd: false });
    expect(cycleArrow({ arrowStart: false, arrowEnd: false })).toEqual({ arrowStart: true, arrowEnd: false });
    expect(cycleArrow({ arrowStart: true, arrowEnd: false })).toEqual({ arrowStart: false, arrowEnd: true });
  });
});

describe("moveVertex / moveEdge（ドラッグ変形）", () => {
  const rect = (): Extract<El, { type: "shape" }> => ({
    id: "r",
    type: "shape",
    points: [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 4 },
      { x: 0, y: 4 },
    ],
    style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "#ffffff" },
  });

  it("指定した頂点だけを置き換える", () => {
    const shape = rect();
    expect(moveVertex(shape, 1, { x: 16, y: 8 })?.points).toEqual([
      { x: 0, y: 0 },
      { x: 16, y: 8 },
      { x: 8, y: 4 },
      { x: 0, y: 4 },
    ]);
    expect(moveVertex(shape, 9, { x: 0, y: 0 })).toBeNull();
  });

  it("水平辺は上下、垂直辺は左右へ平行移動する", () => {
    expect(moveEdge(rect(), 0, 8)?.points).toEqual([
      { x: 0, y: 8 },
      { x: 8, y: 8 },
      { x: 8, y: 4 },
      { x: 0, y: 4 },
    ]);
    expect(moveEdge(rect(), 1, 16)?.points).toEqual([
      { x: 0, y: 0 },
      { x: 16, y: 0 },
      { x: 16, y: 4 },
      { x: 0, y: 4 },
    ]);
  });

  it("軸平行でない辺と長さ0の線分を検出する", () => {
    const diagonal = { ...rect(), points: [{ x: 0, y: 0 }, { x: 2, y: 1 }, { x: 8, y: 4 }, { x: 0, y: 4 }] };
    expect(moveEdge(diagonal, 0, 3)).toBeNull();
    expect(hasZeroLengthSegment([{ x: 0, y: 0 }, { x: 0, y: 0 }])).toBe(true);
    expect(hasZeroLengthSegment([{ x: 0, y: 0 }, { x: 1, y: 0 }])).toBe(false);
  });

  it("絶対座標を最寄りのピッチ格子へ吸着する", () => {
    expect(snapToGrid(5, 8)).toBe(8);
    expect(snapToGrid(-5, 8)).toBe(-8);
    expect(snapToGrid(16, 8)).toBe(16);
  });
});

describe("convertShapeKind（図形種類の変換）", () => {
  const shape = (): Extract<El, { type: "shape" }> => ({
    id: "s",
    type: "shape",
    points: [
      { x: 2, y: 3 },
      { x: 12, y: 3 },
      { x: 12, y: 5 },
      { x: 7, y: 5 },
      { x: 7, y: 9 },
      { x: 2, y: 9 },
    ],
    label: { lines: ["label"], size: "L" },
    labelPos: "right",
    style: { stroke: "#123456", strokeWidth: 3, dash: "dashed", fill: "#abcdef" },
  });

  it("全種類をbboxの4隅へ正規化し、ラベルとスタイルを保持する", () => {
    const expected = [
      { x: 2, y: 3 },
      { x: 12, y: 3 },
      { x: 12, y: 9 },
      { x: 2, y: 9 },
    ];
    const kinds: ShapeKind[] = ["polygon", "ellipse", "cylinder", "brace-left", "brace-right"];
    for (const kind of kinds) {
      const converted = convertShapeKind({ unitPx: 2 }, shape(), kind);
      expect(converted.points).toEqual(expected);
      expect(converted.label).toEqual(shape().label);
      expect(converted.labelPos).toBe("right");
      expect(converted.style).toEqual(shape().style);
      if (kind === "polygon") expect(converted.kind).toBeUndefined();
      else expect(converted.kind).toBe(kind);
    }
  });
});

describe("idsInRect（ラバーバンド選択）", () => {
  const lineAt = (id: string, x0: number, x1: number): LineEl => ({
    ...line(id),
    points: [
      { x: x0, y: 0 },
      { x: x1, y: 0 },
    ],
  });

  it("完全包含だけを返し、部分重なりと空結果を除外する", () => {
    const doc = docOf(lineAt("inside", 2, 4), lineAt("partial", 8, 12), lineAt("outside", 20, 24));
    expect(idsInRect(doc, 0, -1, 10, 1)).toEqual(["inside"]);
    expect(idsInRect(doc, 30, 30, 40, 40)).toEqual([]);
  });

  it("グループは子ではなくグループ全体のbboxで判定する", () => {
    const group: El = {
      id: "g",
      type: "group",
      children: [lineAt("a", 2, 4), lineAt("b", 8, 12)],
    };
    expect(idsInRect(docOf(group), 0, -1, 10, 1)).toEqual([]);
    expect(idsInRect(docOf(group), 0, -1, 12, 1)).toEqual(["g"]);
  });
});

function line(id: string): LineEl {
  return {
    id,
    type: "line",
    points: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ],
    arrowStart: false,
    arrowEnd: false,
    style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" },
  };
}

function docOf(...els: El[]): Doc {
  return { ...newDoc(), elements: els };
}

describe("groupElements / ungroupElements（設計書 §6.9 の Z 順規則）", () => {
  it("選択中で最前面だった位置にグループが入り、children は相対 Z 順を保つ", () => {
    const doc = docOf(line("a"), line("b"), line("c"), line("d"));
    const res = groupElements(doc, new Set(["a", "c"]))!;
    expect(res).not.toBeNull();
    const ids = res.doc.elements.map((e) => e.id);
    // a と c が抜け、c があった位置（b の後ろ）にグループが入る
    expect(ids).toEqual(["b", res.groupId, "d"]);
    const group = res.doc.elements[1];
    expect(group.type).toBe("group");
    if (group.type === "group") {
      expect(group.children.map((c) => c.id)).toEqual(["a", "c"]);
    }
  });

  it("1 個以下の選択では null", () => {
    const doc = docOf(line("a"), line("b"));
    expect(groupElements(doc, new Set(["a"]))).toBeNull();
    expect(groupElements(doc, new Set())).toBeNull();
  });

  it("解除するとグループがあった位置に children が並びのまま展開される", () => {
    const doc = docOf(line("a"), line("b"), line("c"), line("d"));
    const grouped = groupElements(doc, new Set(["a", "c"]))!;
    const res = ungroupElements(grouped.doc, new Set([grouped.groupId]));
    expect(res.doc.elements.map((e) => e.id)).toEqual(["b", "a", "c", "d"]);
    expect(res.childIds).toEqual(["a", "c"]);
  });

  it("入れ子グループも 1 階層ずつ解除される", () => {
    const doc = docOf(line("a"), line("b"), line("c"));
    const g1 = groupElements(doc, new Set(["a", "b"]))!;
    const g2 = groupElements(g1.doc, new Set([g1.groupId, "c"]))!;
    const outer = ungroupElements(g2.doc, new Set([g2.groupId]));
    expect(outer.doc.elements.map((e) => e.id)).toEqual([g1.groupId, "c"]);
  });

  it("reassignIds はグループの子まで id を振り直す", () => {
    const doc = docOf(line("a"), line("b"));
    const g = groupElements(doc, new Set(["a", "b"]))!;
    const copy = reassignIds(g.doc.elements[0]);
    expect(copy.id).not.toBe(g.groupId);
    if (copy.type === "group" && g.doc.elements[0].type === "group") {
      const origIds = g.doc.elements[0].children.map((c) => c.id);
      for (const c of copy.children) expect(origIds).not.toContain(c.id);
    }
  });
});

describe("migrateDoc（旧形式からの移行）", () => {
  it("v1 は座標 8 倍・unitPx=gridPx/8・pitch=8 になる（見た目のピクセルは不変）", () => {
    const v1 = {
      version: 1,
      gridPx: 16,
      elements: [
        {
          id: "a",
          type: "shape",
          points: [
            { x: 5, y: 5 },
            { x: 13, y: 5 },
            { x: 13, y: 9 },
            { x: 5, y: 9 },
          ],
          style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "#ffffff" },
        },
      ],
    };
    const doc = migrateDoc(v1)!;
    expect(doc.version).toBe(2);
    expect(doc.unitPx).toBe(2);
    expect(doc.pitch).toBe(8);
    const shape = doc.elements[0];
    if (shape.type === "shape") {
      expect(shape.points[0]).toEqual({ x: 40, y: 40 });
      // 旧: 5セル × 16px = 80px / 新: 40pt × 2px = 80px（一致）
      expect(shape.points[0].x * doc.unitPx).toBe(5 * 16);
    }
  });

  it("グループの子も再帰的に変換される", () => {
    const v1 = {
      version: 1,
      gridPx: 16,
      elements: [
        {
          id: "g",
          type: "group",
          children: [{ id: "t", type: "text", pos: { x: 2, y: 3 }, body: { lines: ["a"], size: "M" }, style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" } }],
        },
      ],
    };
    const doc = migrateDoc(v1)!;
    const g = doc.elements[0];
    if (g.type === "group" && g.children[0].type === "text") {
      expect(g.children[0].pos).toEqual({ x: 16, y: 24 });
    }
  });

  it("v2 はそのまま通り、pitch は 1〜12 にクランプされる", () => {
    const doc = migrateDoc({ version: 2, unitPx: 2, pitch: 99, elements: [] })!;
    expect(doc.pitch).toBe(12);
  });

  it("文書 id は保存値を保持し、無いデータには採番する（自動保存スロット分離用）", () => {
    const withId = migrateDoc({ version: 2, id: "doc-123", unitPx: 2, pitch: 8, elements: [] })!;
    expect(withId.id).toBe("doc-123");
    const withoutId = migrateDoc({ version: 2, unitPx: 2, pitch: 8, elements: [] })!;
    expect(typeof withoutId.id).toBe("string");
    expect(withoutId.id.length).toBeGreaterThan(0);
    // v1 移行でも id が付与される
    const v1 = migrateDoc({ version: 1, gridPx: 16, id: "doc-v1", elements: [] })!;
    expect(v1.id).toBe("doc-v1");
    expect(migrateDoc({ version: 2, id: "", elements: [] })!.id.length).toBeGreaterThan(0);
    expect(migrateDoc({ version: 2, id: "x".repeat(65), elements: [] })!.id.length).toBeLessThanOrEqual(64);
  });

  it("旧boolean dashをenumへ正規化し、入れ子要素にも適用する", () => {
    const legacy = {
      version: 2,
      unitPx: 2,
      pitch: 8,
      elements: [
        {
          id: "line",
          type: "line",
          points: [{ x: 0, y: 0 }, { x: 8, y: 0 }],
          arrowStart: false,
          arrowEnd: false,
          style: { stroke: "#111827", strokeWidth: 2, dash: true, fill: "none" },
        },
        {
          id: "group",
          type: "group",
          children: [{
            id: "child",
            type: "line",
            points: [{ x: 0, y: 1 }, { x: 8, y: 1 }],
            arrowStart: false,
            arrowEnd: false,
            style: { stroke: "#111827", strokeWidth: 2, fill: "none" },
          }],
        },
      ],
    };
    const doc = migrateDoc(legacy)!;
    expect(doc.elements[0]).toMatchObject({ style: { dash: "dashed" } });
    expect(doc.elements[1]).toMatchObject({ children: [{ style: { dash: "solid" } }] });
    expect((legacy.elements[0] as { style: { dash: boolean } }).style.dash).toBe(true);
  });

  it("不明なdash値は正規化せず拒否する", () => {
    expect(migrateDoc({
      version: 2,
      elements: [{
        id: "line",
        type: "line",
        points: [{ x: 0, y: 0 }, { x: 8, y: 0 }],
        arrowStart: false,
        arrowEnd: false,
        style: { stroke: "#111827", strokeWidth: 2, dash: "dash-dot", fill: "none" },
      }],
    })).toBeNull();
  });

  it("不正データは null", () => {
    expect(migrateDoc(null)).toBeNull();
    expect(migrateDoc({ version: 3, elements: [] })).toBeNull();
    expect(migrateDoc({ version: 2 })).toBeNull();
  });
});

describe("stretchEl（Alt+Shift+矢印のサイズ変更）", () => {
  const rect = (): El => ({
    id: "r",
    type: "shape",
    points: [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 4 },
      { x: 0, y: 4 },
    ],
    style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "#ffffff" },
  });

  it("右端の頂点群だけが動いて幅が変わる（左上は固定）", () => {
    const r = stretchEl({ unitPx: 2 }, rect(), 2, 0)!;
    if (r.type === "shape") {
      expect(r.points).toEqual([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 4 },
        { x: 0, y: 4 },
      ]);
    }
  });

  it("下端の頂点群だけが動いて高さが変わる", () => {
    const r = stretchEl({ unitPx: 2 }, rect(), 0, -2)!;
    if (r.type === "shape") {
      expect(r.points.map((p) => p.y)).toEqual([0, 0, 2, 2]);
    }
  });

  it("幅・高さが 0 以下になる変形は null", () => {
    expect(stretchEl({ unitPx: 2 }, rect(), -8, 0)).toBeNull();
    expect(stretchEl({ unitPx: 2 }, rect(), -10, 0)).toBeNull();
    expect(stretchEl({ unitPx: 2 }, rect(), 0, -4)).toBeNull();
  });

  it("L字は最右端の頂点だけが動く（途中の段は保持）", () => {
    const lshape: El = {
      id: "l",
      type: "shape",
      points: [
        { x: 0, y: 0 },
        { x: 8, y: 0 },
        { x: 8, y: 2 },
        { x: 4, y: 2 },
        { x: 4, y: 6 },
        { x: 0, y: 6 },
      ],
    style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "#ffffff" },
    };
    const r = stretchEl({ unitPx: 2 }, lshape, 2, 0)!;
    if (r.type === "shape") {
      expect(r.points.map((p) => p.x)).toEqual([0, 10, 10, 4, 4, 0]);
    }
  });

  it("水平線は横に伸ばせるが縦には伸ばせない（高さ 0）", () => {
    const line: El = {
      id: "ln",
      type: "line",
      points: [
        { x: 0, y: 0 },
        { x: 6, y: 0 },
      ],
      arrowStart: false,
      arrowEnd: true,
      style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" },
    };
    const wide = stretchEl({ unitPx: 2 }, line, 2, 0)!;
    if (wide.type === "line") expect(wide.points[1]).toEqual({ x: 8, y: 0 });
    expect(stretchEl({ unitPx: 2 }, line, 0, 2)).toBeNull();
  });

  it("テキスト・グループは対象外", () => {
    const text: El = { id: "t", type: "text", pos: { x: 0, y: 0 }, body: { lines: ["a"], size: "M" }, style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" } };
    expect(stretchEl({ unitPx: 2 }, text, 2, 0)).toBeNull();
  });
});

describe("migrateDoc の要素検証（壊れた metadata の拒否）", () => {
  const style = { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" };
  const v2 = (elements: unknown[]) => ({ version: 2, unitPx: 2, pitch: 8, elements });

  it("null 要素・未知 type は拒否", () => {
    expect(migrateDoc(v2([null]))).toBeNull();
    expect(migrateDoc(v2([{ id: "a", type: "circle" }]))).toBeNull();
  });

  it("線の points 不足 / style 欠落は拒否", () => {
    expect(migrateDoc(v2([{ id: "a", type: "line", points: [{ x: 0, y: 0 }], arrowStart: false, arrowEnd: true, style }]))).toBeNull();
    expect(migrateDoc(v2([{ id: "a", type: "line", points: [{ x: 0, y: 0 }, { x: 2, y: 0 }], arrowStart: false, arrowEnd: true }]))).toBeNull();
  });

  it("points が配列でない / 座標が非整数は拒否", () => {
    expect(migrateDoc(v2([{ id: "a", type: "shape", points: "x", style }]))).toBeNull();
    expect(migrateDoc(v2([{ id: "a", type: "text", pos: { x: 0.5, y: 0 }, body: { lines: ["a"], size: "M" }, style }]))).toBeNull();
  });

  it("テキストのwidthは省略可だが正の整数だけを許可する", () => {
    const text = { id: "t", type: "text", pos: { x: 0, y: 0 }, body: { lines: ["a"], size: "M" }, style };
    expect(migrateDoc(v2([text]))).not.toBeNull();
    expect(migrateDoc(v2([{ ...text, width: 64 }]))).not.toBeNull();
    for (const width of [0, -1, 1.5, "64", null]) {
      expect(migrateDoc(v2([{ ...text, width }]))).toBeNull();
    }
  });

  it("グループの子も再帰検証される", () => {
    expect(migrateDoc(v2([{ id: "g", type: "group", children: [{ id: "x", type: "line" }] }]))).toBeNull();
  });

  it("正しい要素は通る", () => {
    const ok = migrateDoc(v2([
      { id: "a", type: "line", points: [{ x: 0, y: 0 }, { x: 8, y: 0 }], arrowStart: false, arrowEnd: true, style },
      { id: "b", type: "shape", points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 0, y: 8 }], label: { lines: ["A"], size: "M" }, labelPos: "top", style: { ...style, fill: "#ffffff" } },
    ]));
    expect(ok).not.toBeNull();
  });

  it("TextBody のスタイル属性は省略可で、型が正しければ通る", () => {
    const text = {
      id: "t",
      type: "text",
      pos: { x: 0, y: 0 },
      body: { lines: ["A"], size: "S", bold: true, italic: false, align: "right" },
      style,
    };
    const shape = {
      id: "s",
      type: "shape",
      points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }],
      label: { lines: ["B"], size: "L", align: "left" },
      style: { ...style, fill: "#ffffff" },
    };
    expect(migrateDoc(v2([text, shape]))).not.toBeNull();
    expect(migrateDoc(v2([{ ...text, body: { ...text.body, bold: "yes" } }]))).toBeNull();
    expect(migrateDoc(v2([{ ...text, body: { ...text.body, italic: 1 } }]))).toBeNull();
    expect(migrateDoc(v2([{ ...text, body: { ...text.body, align: "justify" } }]))).toBeNull();
  });

  it("shapeのkindは許可された値だけを受け付ける", () => {
    const base = { id: "s", type: "shape", points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }], style: { ...style, fill: "#ffffff" } };
    expect(migrateDoc(v2([{ ...base, kind: "ellipse" }]))).not.toBeNull();
    expect(migrateDoc(v2([{ ...base, kind: "star" }]))).toBeNull();
  });
});

describe("migrateDoc の Doc 全体検証（id 一意性・単純多角形）", () => {
  const style = { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" };
  const ln = (id: string) => ({
    id,
    type: "line",
    points: [{ x: 0, y: 0 }, { x: 8, y: 0 }],
    arrowStart: false,
    arrowEnd: false,
    style,
  });
  const v2 = (elements: unknown[]) => ({ version: 2, unitPx: 2, pitch: 8, elements });

  it("重複 id は拒否（グループの子との重複も）", () => {
    expect(migrateDoc(v2([ln("a"), ln("a")]))).toBeNull();
    expect(migrateDoc(v2([ln("a"), { id: "g", type: "group", children: [ln("a")] }]))).toBeNull();
  });

  it("空文字 id は拒否", () => {
    expect(migrateDoc(v2([ln("")]))).toBeNull();
  });

  it("自己交差する shape は拒否（Doc の単純多角形不変条件）", () => {
    const bowtie = {
      id: "s",
      type: "shape",
      points: [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 0, y: 3 }, { x: 4, y: 3 }],
      style: { ...style, fill: "#ffffff" },
    };
    expect(migrateDoc(v2([bowtie]))).toBeNull();
  });

  it("一意な id と単純多角形なら通る", () => {
    const ok = v2([ln("a"), { id: "g", type: "group", children: [ln("b"), ln("c")] }]);
    expect(migrateDoc(ok)).not.toBeNull();
  });
});

describe("snapStep（格子吸着ステップ）", () => {
  it("非整合の位置からは、ピッチ未満の量で次の格子線に乗る", () => {
    expect(snapStep(10, 1, 8)).toBe(6);   // 10 → 16
    expect(snapStep(10, -1, 8)).toBe(-2); // 10 → 8
    expect(snapStep(17, 1, 8)).toBe(7);   // 17 → 24
  });

  it("整合済みなら従来通り 1 ピッチ動く", () => {
    expect(snapStep(16, 1, 8)).toBe(8);   // 16 → 24
    expect(snapStep(16, -1, 8)).toBe(-8); // 16 → 8
    expect(snapStep(0, -1, 8)).toBe(-8);  // 0 → -8
  });

  it("負の座標でも正しく吸着する", () => {
    expect(snapStep(-10, 1, 8)).toBe(2);  // -10 → -8
    expect(snapStep(-10, -1, 8)).toBe(-6); // -10 → -16
  });

  it("方向 0 は移動なし", () => {
    expect(snapStep(10, 0, 8)).toBe(0);
  });
});

describe("bringToFront / sendToBack（Z順）", () => {
  it("複数選択を相対順のまま前面へ移動する", () => {
    const doc = docOf(line("a"), line("b"), line("c"), line("d"));
    expect(bringToFront(doc, new Set(["b", "d"])).elements.map((el) => el.id)).toEqual(["a", "c", "b", "d"]);
  });

  it("複数選択を相対順のまま背面へ移動する", () => {
    const doc = docOf(line("a"), line("b"), line("c"), line("d"));
    expect(sendToBack(doc, new Set(["b", "d"])).elements.map((el) => el.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("存在しないidだけなら元のdocを返す", () => {
    const doc = docOf(line("a"));
    expect(bringToFront(doc, new Set(["missing"]))).toBe(doc);
    expect(sendToBack(doc, new Set(["missing"]))).toBe(doc);
  });
});

describe("空グループを残さない / 救済する", () => {
  const style = { stroke: "#111827", strokeWidth: 2 as const, dash: "solid" as const, fill: "none" };
  const text = (id: string): El => ({ id, type: "text", pos: { x: 0, y: 0 }, body: { lines: ["x"], size: "M" }, style });

  it("removeElDeep は最後の子を消したグループごと取り除く（入れ子も連鎖）", () => {
    const doc: Doc = {
      ...newDoc(),
      elements: [{ id: "outer", type: "group", children: [{ id: "inner", type: "group", children: [text("t")] }] }, text("u")],
    };
    const after = removeElDeep(doc, "t");
    expect(after.elements.map((e) => e.id)).toEqual(["u"]);
    expect(migrateDoc(JSON.parse(JSON.stringify(after)))).not.toBeNull();
  });

  it("removeElDeep は子が残るグループは保つ", () => {
    const doc: Doc = { ...newDoc(), elements: [{ id: "g", type: "group", children: [text("a"), text("b")] }] };
    const after = removeElDeep(doc, "a");
    expect(after.elements).toHaveLength(1);
    expect((after.elements[0] as { children: El[] }).children.map((e) => e.id)).toEqual(["b"]);
  });

  it("migrateDoc は旧版が残した空グループを捨てて文書を読み込む", () => {
    const data = { ...newDoc(), elements: [{ id: "g", type: "group", children: [] }, text("u")] };
    const doc = migrateDoc(JSON.parse(JSON.stringify(data)));
    expect(doc?.elements.map((e) => e.id)).toEqual(["u"]);
  });
});

describe("XML で表現できない文字の除去", () => {
  it("stripXmlInvalid は制御文字と U+FFFE/FFFF を除き、タブ・改行・通常文字は保つ", () => {
    expect(stripXmlInvalid("a\u0001b\u000Bc\u000Cd\u001Fe￾f￿g")).toBe("abcdefg");
    expect(stripXmlInvalid("タブ\t改行\n絵文字😀<&>")).toBe("タブ\t改行\n絵文字😀<&>");
  });

  it("migrateDoc / sanitizeDocText はラベルとテキスト（グループ内も）を無害化する", () => {
    const style = { stroke: "#111827", strokeWidth: 2 as const, dash: "solid" as const, fill: "none" };
    const data = {
      ...newDoc(),
      elements: [
        {
          id: "g",
          type: "group",
          children: [
            { id: "t", type: "text", pos: { x: 0, y: 0 }, body: { lines: ["a\u000Bb"], size: "M" }, style },
            {
              id: "s",
              type: "shape",
              points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }],
              label: { lines: ["x\u0001y"], size: "M" },
              style,
            },
          ],
        },
      ],
    };
    for (const doc of [migrateDoc(JSON.parse(JSON.stringify(data))), sanitizeDocText(data as unknown as Doc)]) {
      const [t, s] = (doc!.elements[0] as { children: El[] }).children as [TextEl, ShapeEl];
      expect(t.body.lines).toEqual(["ab"]);
      expect(s.label?.lines).toEqual(["xy"]);
    }
  });
});
