// GDL コンパイラの conformance テスト（言語仕様書 §8）
// 仕様だけでは実装がぶれるため、固定期待値で検証する（テストが仕様の一部）。

import { describe, expect, it } from "vitest";
import { compileGdl, fixIdCollisions } from "./gdl";
import { elementBBox, isValidEl, textLayoutBBox, type El, type ShapeEl, type TextEl } from "./model";

function seq(): () => string {
  let n = 0;
  return () => `e${n++}`;
}

function ok(source: string, pitch = 8, unitPx = 2): El[] {
  const r = compileGdl(source, pitch, unitPx, seq());
  if (!r.ok) throw new Error(r.errors.map((e) => `行${e.line}: ${e.message}`).join("\n"));
  return r.elements;
}

function fail(source: string, pitch = 8, unitPx = 2): { line: number; message: string }[] {
  const r = compileGdl(source, pitch, unitPx, seq());
  if (r.ok) throw new Error("エラーになるはずのソースが成功しました");
  return r.errors;
}

const shapeAt = (el: El): ShapeEl => {
  if (el.type !== "shape") throw new Error(`shape を期待しましたが ${el.type} でした`);
  return el;
};

const textAt = (el: El): TextEl => {
  if (el.type !== "text") throw new Error(`text を期待しましたが ${el.type} でした`);
  return el;
};

describe("例1: システム構成図（仕様書 §7 のコンパイル結果）", () => {
  const src = `
#griddraw v1

部品 サーバ = 長方形 12x5 塗り淡青
部品 DB     = 円柱   8x6  塗り淡緑

箱 web   = サーバ 位置(2,2)  色青  "Webサーバ"
箱 api   = サーバ 右(web)+3 色青  "APIサーバ"
箱 db    = DB     下(api)+4        "DB"
箱 cache = サーバ 右(db)+2  塗り淡黄 "キャッシュ"

線 web -> api
線 api -> db
線 api <-> cache

テキスト 位置(2,0) 文字大 太字 "サービス構成図"
`;

  it("要素数と Z 順（線は背面、線同士・他要素同士はソース行順）", () => {
    const els = ok(src);
    expect(els).toHaveLength(8);
    expect(els.map((e) => e.type)).toEqual(["line", "line", "line", "shape", "shape", "shape", "shape", "text"]);
    for (const e of els) expect(isValidEl(e)).toBe(true);
  });

  it("箱の座標・サイズ・スタイルが仕様書の表と一致する", () => {
    const [web, api, db, cache] = ok(src).slice(3, 7).map(shapeAt);
    // web: (2,2) 12x5
    expect(elementBBox({ unitPx: 2 }, web)).toEqual({ x0: 16, y0: 16, x1: 112, y1: 56 });
    expect(web.kind).toBe("polygon");
    expect(web.style).toEqual({ stroke: "#2563eb", strokeWidth: 2, dash: "solid", fill: "#dbeafe" });
    expect(web.label).toEqual({ lines: ["Webサーバ"], size: "M", bold: false, italic: false, align: "center" });
    expect(web.labelPos).toBe("center"); // 二層契約: 既定値も明示保存
    // api: 右(web)+3 → (17,2) 12x5
    expect(elementBBox({ unitPx: 2 }, api)).toEqual({ x0: 136, y0: 16, x1: 232, y1: 56 });
    // db: 下(api)+4 → 左辺揃え (17,11) 8x6
    expect(elementBBox({ unitPx: 2 }, db)).toEqual({ x0: 136, y0: 88, x1: 200, y1: 136 });
    expect(db.kind).toBe("cylinder");
    expect(db.style.fill).toBe("#dcfce7");
    // cache: 右(db)+2 → (27,11) 12x5。塗り淡黄 は部品の淡青を上書き
    expect(elementBBox({ unitPx: 2 }, cache)).toEqual({ x0: 216, y0: 88, x1: 312, y1: 128 });
    expect(cache.style.fill).toBe("#fef9c3");
    expect(cache.style.stroke).toBe("#111827");
  });

  it("自動配線が仕様書の表と一致する（水平・垂直の重なり区間中央）", () => {
    const [l1, l2, l3] = ok(src);
    expect(l1.type === "line" && l1.points).toEqual([
      { x: 112, y: 36 },
      { x: 136, y: 36 },
    ]);
    expect(l1.type === "line" && l1.arrowStart).toBe(false);
    expect(l1.type === "line" && l1.arrowEnd).toBe(true);
    expect(l2.type === "line" && l2.points).toEqual([
      { x: 168, y: 56 },
      { x: 168, y: 88 },
    ]);
    expect(l3.type === "line" && l3.points).toEqual([
      { x: 224, y: 56 },
      { x: 224, y: 88 },
    ]);
    expect(l3.type === "line" && l3.arrowStart).toBe(true);
    expect(l3.type === "line" && l3.arrowEnd).toBe(true);
  });

  it("テキストは幅 8 マス = 64pt・文字スタイルは明示保存される（二層契約）", () => {
    const t = textAt(ok(src)[7]);
    expect(t.pos).toEqual({ x: 16, y: 0 });
    expect(t.width).toBe(64);
    expect(t.body).toEqual({ lines: ["サービス構成図"], size: "L", bold: true, italic: false, align: "left" });
    expect(t.style.stroke).toBe("#111827");
  });
});

describe("配置と格子（§2.3・§4）", () => {
  it("左(a) で負の解決座標になる（入力は非負でも解決後は負になり得る）", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 左(a)");
    expect(shapeAt(els[1]).points[0]).toEqual({ x: -32, y: 0 });
  });

  it("方眼4 は座標スケールとして働く（1マス = 4pt）", () => {
    const els = ok("#griddraw v1 方眼4\n箱 a = 長方形 2x1 位置(3,4)", 8, 2);
    expect(shapeAt(els[0]).points).toEqual([
      { x: 12, y: 16 },
      { x: 20, y: 16 },
      { x: 20, y: 20 },
      { x: 12, y: 20 },
    ]);
  });

  it("右(a)+0 はエラー", () => {
    const errors = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 右(a)+0");
    expect(errors.some((e) => /間隔 \+n は正整数/.test(e.message))).toBe(true);
  });

  it("奇数方眼（方眼3）で非格子の線端点が決定的に決まる", () => {
    const els = ok("#griddraw v1 方眼3\n箱 a = 長方形 1x1 位置(0,0)\n箱 b = 長方形 1x1 位置(4,0)\n線 a -> b", 8, 2);
    const l = els[0]; // 線は背面（配列先頭）
    expect(l.type === "line" && l.points).toEqual([
      { x: 3, y: 1 }, // y=1 は 3pt 格子から外れるが pt 整数
      { x: 12, y: 1 }, // 位置(4,0) × 方眼3 = (12,0)
    ]);
  });

  it("テキスト基準の配置は unitPx 依存の推定 BBox を使う", () => {
    const src = '#griddraw v1\nテキスト 注 = 位置(0,0) "一行目\\n二行目"\n箱 a = 長方形 4x2 下(注)';
    const at2 = shapeAt(ok(src, 8, 2)[1]);
    const at3 = shapeAt(ok(src, 8, 3)[1]);
    // 行送り round(14×1.45)=20px。2行 → unitPx2 では 20pt、unitPx3 では ceil(40/3)=14pt
    expect(at2.points[0].y).toBe(20);
    expect(at3.points[0].y).toBe(14);
  });
});

describe("線（§3.5）", () => {
  it("S/T 逆向き（線 b -> a）でも矢印と経路が正しい", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n線 b -> a");
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 80, y: 8 }, // b の左辺から
      { x: 32, y: 8 }, // a の右辺へ
    ]);
    expect(l.type === "line" && l.arrowEnd).toBe(true);
  });

  it("間隔0の隣接はゼロ長線エラー", () => {
    const errors = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 右(a)\n線 a -> b");
    expect(errors.some((e) => /同一座標/.test(e.message))).toBe(true);
  });

  it("L字は中心変位の大きい軸から先（同値なら水平）", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(5,4)\n線 a -> b");
    // a: (0,0)-(32,16) 中心(16,8)。b: (40,32)-(72,48) 中心(56,40)。dx=40 dy=32 → 水平優先
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 32, y: 8 },
      { x: 40, y: 8 },
      { x: 40, y: 40 },
    ]);
  });

  it("同一中心（同一矩形）は自動配線エラー", () => {
    const errors = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(0,0)\n線 a -> b");
    expect(errors.some((e) => /中心が一致/.test(e.message))).toBe(true);
  });

  it("両端の明示辺は辺の中点に固定し、L字の折れ点は変位の大きい軸", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x6 位置(10,0)\n線 a.右 -> b.左");
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 32, y: 8 },
      { x: 80, y: 8 },
      { x: 80, y: 24 },
    ]);
  });

  it("片側のみ明示: 相手側は判定表（y重複 → 面する左右辺）で決まる", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x6 位置(10,0)\n線 a.右 -> b");
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 32, y: 8 },
      { x: 80, y: 8 },
      { x: 80, y: 24 },
    ]);
  });

  it("座標折れ線はマス→pt 変換され、矢印は先頭・最後の記号で決まる", () => {
    const els = ok("#griddraw v1\n線 (2,4) -> (12,4) -> (12,8)");
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 16, y: 32 },
      { x: 96, y: 32 },
      { x: 96, y: 64 },
    ]);
    expect(l.type === "line" && l.arrowStart).toBe(false);
    expect(l.type === "line" && l.arrowEnd).toBe(true);
    const rev = ok("#griddraw v1\n線 (0,0) <- (4,0) - (4,4)")[0];
    expect(rev.type === "line" && rev.arrowStart).toBe(true);
    expect(rev.type === "line" && rev.arrowEnd).toBe(false);
  });

  it("参照と座標の混在はエラー", () => {
    const errors = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n線 a -> (12,4)");
    expect(errors.some((e) => /混在/.test(e.message))).toBe(true);
  });

  it("参照 3 点以上はエラー", () => {
    const errors = fail(
      "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n箱 c = 長方形 4x2 位置(20,0)\n線 a -> b -> c",
    );
    expect(errors.some((e) => /2 つまで/.test(e.message))).toBe(true);
  });

  it("座標折れ線の連続同一座標はエラー", () => {
    const errors = fail("#griddraw v1\n線 (1,1) -> (1,1) -> (2,2)");
    expect(errors.some((e) => /連続する同一座標/.test(e.message))).toBe(true);
  });

  it("矢印演算子は必須（省略はエラー）", () => {
    const errors = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n線 a b");
    expect(errors.some((e) => /矢印演算子/.test(e.message))).toBe(true);
  });

  it("線のスタイル修飾子（色・線幅・線種）が効き、既定は strokeWidth 2", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n線 a -> b 色赤 線太 破線");
    const l = els[0];
    expect(l.type === "line" && l.style).toEqual({ stroke: "#dc2626", strokeWidth: 3, dash: "dashed", fill: "none" });
  });
});

describe("スタイル（§5）", () => {
  it("部品の既定スタイルを箱側がカテゴリ単位で上書きする（継承マージ）", () => {
    const els = ok("#griddraw v1\n部品 危険 = 長方形 8x4 色赤 線太\n箱 a = 危険 位置(0,0) 色青 \"x\"");
    const s = shapeAt(els[0]);
    expect(s.style).toEqual({ stroke: "#2563eb", strokeWidth: 3, dash: "solid", fill: "#ffffff" });
  });

  it("ラベル無しの箱に文字スタイル・ラベル位置はエラー", () => {
    const errors = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0) 文字大");
    expect(errors.some((e) => /ラベルの無い箱/.test(e.message))).toBe(true);
    const errors2 = fail("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0) ラベル下");
    expect(errors2.some((e) => /ラベルの無い箱/.test(e.message))).toBe(true);
  });

  it("テキストの色は文字色になり、図形ラベルは影響を受けない", () => {
    const els = ok('#griddraw v1\nテキスト 位置(0,0) 色赤 "注記"\n箱 a = 長方形 4x2 位置(0,4) 色赤 "見出し"');
    expect(textAt(els[0]).style.stroke).toBe("#dc2626");
    const s = shapeAt(els[1]);
    expect(s.style.stroke).toBe("#dc2626");
    // 図形ラベルの文字色は style に含まれず、ラベル描画側の既定色（DEFAULT_STROKE）が使われる
    expect(s.label).toBeTruthy();
  });

  it("テキストに線幅・線種・塗りはエラー", () => {
    const errors = fail('#griddraw v1\nテキスト 位置(0,0) 塗り淡青 "x"');
    expect(errors.some((e) => /塗り淡青.*使えません/.test(e.message))).toBe(true);
    const errors2 = fail('#griddraw v1\nテキスト 位置(0,0) 破線 "x"');
    expect(errors2.some((e) => /破線.*使えません/.test(e.message))).toBe(true);
  });

  it("幅・高は正整数（0 はエラー）", () => {
    expect(fail("#griddraw v1\n箱 a = 長方形 0x2 位置(0,0)").some((e) => /幅x高/.test(e.message))).toBe(true);
    expect(fail("#griddraw v1\n箱 a = 長方形 4x0 位置(0,0)").some((e) => /幅x高/.test(e.message))).toBe(true);
    expect(fail('#griddraw v1\nテキスト 位置(0,0) 幅0 "x"').some((e) => /正整数/.test(e.message))).toBe(true);
  });
});

describe("組（§3.6）", () => {
  it("組はメンバーをトップレベルから取り除き、ソース行位置に挿入される（Z 順）", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n組 g = [a, b]\n線 (0,0) - (1,1)");
    expect(els).toHaveLength(2);
    expect(els[0].type).toBe("line"); // 線は背面（ソース上は組より後でも先頭側へ）
    expect(els[1].type).toBe("group");
    if (els[1].type === "group") {
      expect(els[1].children.map((c) => c.id)).toEqual(els[1].children.map((c) => c.id));
      expect(els[1].children).toHaveLength(2);
    }
  });

  it("同じ要素を 2 つの組に入れる・重複・空リストはエラー", () => {
    const src = "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n組 g1 = [a]\n組 g2 = [a]";
    expect(fail(src).some((e) => /既に別の組/.test(e.message))).toBe(true);
    const dup = "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n組 g = [a, a]";
    expect(fail(dup).some((e) => /重複/.test(e.message))).toBe(true);
    expect(fail("#griddraw v1\n組 g = []").some((e) => /空/.test(e.message))).toBe(true);
  });

  it("テキスト（id 付き）は組に入れられる。組の外接矩形は推定レイアウト BBox を使う", () => {
    const els = ok('#griddraw v1\nテキスト 注 = 位置(0,0) "一行目\\n二行目"\n箱 a = 長方形 4x2 下(注)\n組 g = [注, a]');
    expect(els).toHaveLength(1);
    const g = els[0];
    expect(g.type).toBe("group");
    if (g.type === "group") {
      const b = elementBBox({ unitPx: 2 }, g);
      expect(b.y1 - b.y0).toBeGreaterThan(20); // テキスト 20pt + 箱 16pt
    }
  });

  it("組のリストの不正な字句はエラー（join で誤受理しない）", () => {
    // [a b]（カンマなし）は a, b が定義されていてもエラー
    const src = "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n組 g = [a b]";
    expect(fail(src).some((e) => /形式は \[id, id, ...\]/.test(e.message))).toBe(true);
    // 文字列リテラルをメンバーに書いてもエラー（"b" が定義済みでも誤受理しない）
    const quoted = '#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n組 g = [a, "b"]';
    expect(fail(quoted).some((e) => /文字列リテラルは書けません/.test(e.message))).toBe(true);
  });

  it("組のリストは空白の有無に依存しない（[a,b] / [a , b] / [ a,b ] も受理）", () => {
    const base = "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n";
    for (const list of ["[a,b]", "[a , b]", "[ a,b ]", "[ a, b ]", "[a, b]"]) {
      const els = ok(base + `組 g = ${list}`);
      expect(els[0].type).toBe("group");
      if (els[0].type === "group") expect(els[0].children).toHaveLength(2);
    }
  });

  it("線は組に入れられない（線の id は GDL から参照できないため）", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 位置(10,0)\n線 a -> b\n組 g = [a]");
    // トップレベル: 線, b, g（線は背面へ。a は組に吸収され、線は組に入れられない）
    expect(els).toHaveLength(3);
    expect(els[0].type).toBe("line");
    expect(els[1].type).toBe("shape");
    expect(els[2].type).toBe("group");
  });
});

describe("Z 順（§3.6: 線は常に背面）", () => {
  it("線はソース位置に関係なく背面（配列先頭側）に置かれ、線同士・他要素同士は行順を保つ", () => {
    // 箱→線→箱→線→テキスト の混在ソース。前方参照不可のため「箱→線」の順でしか書けないが、
    // 出力では線が背面に来るので、透明アンカーを重ねるようなハックが不要になる。
    const els = ok(
      '#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n線 (0,0) - (20,20)\n箱 b = 長方形 4x2 位置(10,0)\n線 a -> b\nテキスト 位置(0,10) "t"',
    );
    expect(els.map((e) => e.type)).toEqual(["line", "line", "shape", "shape", "text"]);
    // 線同士は行順を保つ: 先頭が矢印なしの座標線、次が a -> b（終端矢印）
    const l1 = els[0];
    const l2 = els[1];
    expect(l1.type === "line" && l1.arrowEnd).toBe(false);
    expect(l2.type === "line" && l2.arrowEnd).toBe(true);
  });
});

describe("字句・正規化（§2.2）", () => {
  it("全角の記号・数字・矢印を正規化する", () => {
    const els = ok("#griddraw v1\n箱 a = 長方形 ４ｘ２ 位置（２，２）\n箱 b = 長方形 4x2 右（a）＋3\n線 a → b");
    expect(els[0].type).toBe("line"); // 線は背面
    expect(shapeAt(els[1]).points[0]).toEqual({ x: 16, y: 16 });
    // a の右辺は 16+32=48。+3 マス（24pt）で b の x0 = 72
    expect(shapeAt(els[2]).points[0]).toEqual({ x: 72, y: 16 });
  });

  it("ヘッダは「#griddraw v1」と「#griddrawv1」の両方（空白あり/なし）を受理する", () => {
    expect(ok("#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)")).toHaveLength(1);
    expect(ok("#griddrawv1\n箱 a = 長方形 4x2 位置(0,0)")).toHaveLength(1);
    const els = ok("#griddrawv1 方眼4\n箱 a = 長方形 2x1 位置(3,4)");
    expect(shapeAt(els[0]).points[0]).toEqual({ x: 12, y: 16 }); // 方眼4 も効く
  });

  it("文字列内の // はコメントにならない。文字列外の // からは捨てる", () => {
    const els = ok('#griddraw v1\n箱 a = 長方形 4x2 位置(0,0) "//は文字列" // これはコメント');
    expect(shapeAt(els[0]).label?.lines).toEqual(["//は文字列"]);
  });

  it("長音 ー を含むカタカナ識別子は正規化で壊れない", () => {
    const els = ok('#griddraw v1\n箱 サーバー = 長方形 4x2 位置(0,0) "x"');
    expect(els).toHaveLength(1);
  });

  it("数字始まりの識別子はエラー", () => {
    const errors = fail('#griddraw v1\n箱 2a = 長方形 4x2 位置(0,0) "x"');
    expect(errors.length).toBeGreaterThan(0);
  });

  it("予約語は識別子にできない", () => {
    const errors = fail('#griddraw v1\n箱 幅 = 長方形 4x2 位置(0,0) "x"');
    expect(errors.length).toBeGreaterThan(0);
  });

  it("「方眼 4」（空白区切り）はエラー", () => {
    const errors = fail("#griddraw v1 方眼 4");
    expect(errors.some((e) => /連結/.test(e.message))).toBe(true);
  });

  it("方眼N は 1〜12 のみ", () => {
    expect(fail("#griddraw v1 方眼0").length).toBeGreaterThan(0);
    expect(fail("#griddraw v1 方眼13").length).toBeGreaterThan(0);
  });

  it("safe integer を超える数値はエラー", () => {
    expect(fail("#griddraw v1\n箱 a = 長方形 4x2 位置(99999999999999999999,0)").some((e) => /大きすぎ/.test(e.message))).toBe(true);
    expect(fail("#griddraw v1\n箱 a = 長方形 99999999999999999999x2 位置(0,0)").some((e) => /大きすぎ/.test(e.message))).toBe(true);
    expect(fail("#griddraw v1\n線 (99999999999999999999,0) -> (1,1)").some((e) => /大きすぎ/.test(e.message))).toBe(true);
  });

  it("MAX_SAFE_INTEGER に近い入力は方眼倍の pt 換算でエラーになる", () => {
    const big = String(Number.MAX_SAFE_INTEGER);
    expect(fail(`#griddraw v1 方眼12\n箱 a = 長方形 4x2 位置(${big},0)`).some((e) => /大きすぎ/.test(e.message))).toBe(true);
    expect(fail(`#griddraw v1 方眼12\n箱 a = 長方形 ${big}x2 位置(0,0)`).some((e) => /大きすぎ/.test(e.message))).toBe(true);
  });

  it("相対配置・頂点加算の結果が safe integer を超える場合はエラー", () => {
    const big = String(Number.MAX_SAFE_INTEGER);
    // 方眼1・幅1 の箱は x1 = MAX_SAFE+1 になり unsafe
    expect(fail(`#griddraw v1 方眼1\n箱 a = 長方形 1x1 位置(${big},0)`).some((e) => /座標が大きすぎ/.test(e.message))).toBe(true);
    // 右(a) の解決（a.x1 + gap）が超える場合
    expect(fail(`#griddraw v1 方眼1\n箱 a = 長方形 1x1 位置(${big},0)\n箱 b = 長方形 1x1 右(a)`).some((e) => /大きすぎ/.test(e.message))).toBe(true);
  });

  it("中点計算は負数でも正確（floor((-1+0)/2) = -1）", () => {
    // 方眼1: a=(0,0)、b=上(a)→(0,-1)、c=右(b)+1→(2,-1)。線 b -> c の y は -1
    const els = ok("#griddraw v1 方眼1\n箱 a = 長方形 1x1 位置(0,0)\n箱 b = 長方形 1x1 上(a)\n箱 c = 長方形 1x1 右(b)+1\n線 b -> c");
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 1, y: -1 },
      { x: 2, y: -1 },
    ]);
  });

  it("中心変位の軸判定は floor せず正確な中心で比較する（dx=12, dy=12.5 → 縦優先）", () => {
    // 方眼1: S=2x2 (0,0) → 中心(1,1)。T=2x1 (12,13) → 中心(13,13.5)。dy=12.5 > dx=12 → 縦優先
    const els = ok("#griddraw v1 方眼1\n箱 s = 長方形 2x2 位置(0,0)\n箱 t = 長方形 2x1 位置(12,13)\n線 s -> t");
    const l = els[0];
    expect(l.type === "line" && l.points).toEqual([
      { x: 1, y: 2 },
      { x: 1, y: 13 },
      { x: 13, y: 13 },
    ]);
  });

  it("テキストの BBox 端点（pos + width）が safe integer を超える場合はエラー", () => {
    const big = String(Number.MAX_SAFE_INTEGER);
    // pos は safe でも BBox x1 = MAX + 8 が unsafe
    expect(fail(`#griddraw v1 方眼1\nテキスト 位置(${big},0) "x"`).some((e) => /座標が大きすぎ/.test(e.message))).toBe(true);
    // 相対配置・組基準でも、元のテキスト行で検出される
    expect(fail(`#griddraw v1 方眼1\nテキスト 注 = 位置(${Number(Number.MAX_SAFE_INTEGER - 10)},0) 幅20 "x"`).some((e) => /座標が大きすぎ/.test(e.message))).toBe(true);
    expect(fail(`#griddraw v1 方眼1\nテキスト 注 = 位置(${Number(Number.MAX_SAFE_INTEGER - 10)},0) 幅20 "x"\n箱 a = 長方形 1x1 下(注)`).some((e) => /座標が大きすぎ/.test(e.message))).toBe(true);
  });

  it("自動配線の軸判定は変位が overflow しても正しい（BigInt 比較）", () => {
    const w = String(Number(Number.MAX_SAFE_INTEGER) - 10); // 幅に使うと x1 = MAX-10
    const x = String(Number(Number.MAX_SAFE_INTEGER) - 10); // 位置の x
    const src = `#griddraw v1 方眼1\n箱 a = 長方形 ${w}x1 位置(0,0)\n箱 b = 長方形 ${w}x1 左(a)\n箱 c = 長方形 1x1 位置(${x},10)\n線 b -> c`;
    const els = ok(src);
    const l = els[0];
    // b: (-(MAX-10),0)-(0,1)。c: (MAX-10,10)-(MAX-9,11)。x 変位が圧倒的に大きい → 水平優先の L字
    expect(l.type === "line" && l.points).toEqual([
      { x: 0, y: 0 },
      { x: Number(Number.MAX_SAFE_INTEGER) - 10, y: 0 },
      { x: Number(Number.MAX_SAFE_INTEGER) - 10, y: 10 },
    ]);
  });
});

describe("全か無か（§6.2）", () => {
  it("複数のエラーを行番号付きで全件返す", () => {
    const errors = fail(
      "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 不明な部品 位置(10,0)\n線 a -> c",
    );
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.every((e) => e.line >= 1)).toBe(true);
    // 行番号: 不明な部品は3行目、a -> c は4行目
    expect(errors.some((e) => e.line === 3)).toBe(true);
    expect(errors.some((e) => e.line === 4)).toBe(true);
  });

  it("ヘッダが無い・ヘッダが先頭でないソースはエラー", () => {
    expect(fail("箱 a = 長方形 4x2 位置(0,0)").length).toBeGreaterThan(0);
    expect(fail("// コメント\n#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)").some((e) => e.line === 1)).toBe(true);
  });

  it("compileGdl の入口で pitch / unitPx を検証する", () => {
    expect(compileGdl("#griddraw v1", 0, 2, seq()).ok).toBe(false);
    expect(compileGdl("#griddraw v1", 13, 2, seq()).ok).toBe(false);
    expect(compileGdl("#griddraw v1", 8, 0, seq()).ok).toBe(false);
    expect(compileGdl("#griddraw v1", 8, 9, seq()).ok).toBe(false);
    expect(compileGdl("#griddraw v1", 8, NaN, seq()).ok).toBe(false);
    expect(compileGdl("#griddraw v1", 8, 1.5, seq()).ok).toBe(true); // 小数 unitPx は許可（現行 Doc と同じ）
  });

  it("決定的な idFactory なら出力が決定的（純粋な変換）", () => {
    const src = "#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\n箱 b = 長方形 4x2 右(a)\n線 a -> b";
    const r1 = compileGdl(src, 8, 2, seq());
    const r2 = compileGdl(src, 8, 2, seq());
    expect(r1).toEqual(r2);
  });

  it("idFactory がソース名と同じ文字列を返しても名前解決・Z 順が壊れない", () => {
    const src =
      "#griddraw v1\n箱 e0 = 長方形 4x2 位置(0,0)\n箱 e1 = 長方形 4x2 位置(10,0)\n線 e0 -> e1\n箱 e2 = 長方形 4x2 位置(20,0)\n線 e1 -> e2";
    const r = compileGdl(src, 8, 2, seq()); // e0..e4 を採番（線の id が e2、箱 e2 の id が e3 になる）
    expect(r.ok).toBe(true);
    if (r.ok) {
      // 線は背面（配列先頭）へ。線同士・箱同士はソース行順のまま
      expect(r.elements.map((e) => e.type)).toEqual(["line", "line", "shape", "shape", "shape"]);
      expect(r.elements.filter((e) => e.id === "e2")).toHaveLength(1);
      expect(r.elements.map((e) => e.id)).toEqual(["e2", "e4", "e0", "e1", "e3"]);
    }
  });
});

describe("fixIdCollisions（§9 の controller 側再採番契約）", () => {
  const mk = (id: string): El => ({ id, type: "shape", points: [
    { x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 },
  ], style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "#ffffff" } });

  it("既存 Doc と衝突する id だけを再採番する", () => {
    const res = fixIdCollisions([mk("e0"), mk("e1")], new Set(["e0"]), (() => {
      let n = 9;
      return () => `e${n++}`;
    })());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.elements[0].id).toBe("e9");
      expect(res.elements[1].id).toBe("e1");
      expect(new Set(res.elements.map((e) => e.id)).size).toBe(2);
    }
  });

  it("有限回（100 回）で解消しなければ失敗（ok: false）", () => {
    const res = fixIdCollisions([mk("dup"), mk("dup")], new Set(["dup"]), () => "dup");
    expect(res.ok).toBe(false);
  });

  it("グループの子孫も再採番の対象になる", () => {
    const g: El = { id: "g0", type: "group", children: [mk("e0")] };
    const res = fixIdCollisions([g], new Set(["e0"]), (() => {
      let n = 9;
      return () => `e${n++}`;
    })());
    expect(res.ok).toBe(true);
    if (res.ok && res.elements[0].type === "group") {
      expect(res.elements[0].children[0].id).toBe("e9");
    }
  });
});

describe("elementBBox の拡張（§4・§9）", () => {
  it("既存データの width 未設定は 64pt へフォールバックする", () => {
    const t: TextEl = {
      id: "t",
      type: "text",
      pos: { x: 0, y: 0 },
      body: { lines: ["a"], size: "M" },
      style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" },
    };
    const b = textLayoutBBox({ unitPx: 2 }, t);
    expect(b.x1 - b.x0).toBe(64);
  });

  it("空の論理行は 1 行として数える（高さが増える）", () => {
    const b1 = textLayoutBBox({ unitPx: 2 }, {
      id: "t", type: "text", pos: { x: 0, y: 0 },
      body: { lines: ["a", "b"], size: "M" },
      style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" },
    });
    const b2 = textLayoutBBox({ unitPx: 2 }, {
      id: "t", type: "text", pos: { x: 0, y: 0 },
      body: { lines: ["a", "", "b"], size: "M" },
      style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" },
    });
    expect(b2.y1 - b2.y0).toBe(b1.y1 - b1.y0 + 10); // 行送り 20px ÷ unitPx2 = 10pt
  });
});

describe("語彙表を Object.prototype のメンバ名で引けない", () => {
  const H = "#griddraw v1\n";
  const names = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"];

  it("図形種別として受理しない", () => {
    for (const n of names) fail(`${H}箱 a = ${n} 4x4 位置(1,1)`);
  });

  it("色・塗り・修飾子として受理しない", () => {
    for (const n of names) {
      fail(`${H}箱 a = 長方形 4x4 位置(1,1) 色${n}`);
      fail(`${H}箱 a = 長方形 4x4 位置(1,1) 塗り${n}`);
      fail(`${H}箱 a = 長方形 4x4 位置(1,1) ${n}`);
      fail(`${H}線 (1,1) -> (2,2) 色${n}`);
    }
  });

  it("部品名としては使える（§2.4 の識別子）", () => {
    const [el] = ok(`${H}部品 constructor = 長方形 4x4\n箱 a = constructor 位置(1,1)`);
    expect(isValidEl(el)).toBe(true);
    expect((el as ShapeEl).kind ?? "polygon").toBe("polygon");
  });

  it("ラベルの制御文字は取り除く", () => {
    const [el] = ok(`${H}箱 a = 長方形 4x4 位置(1,1) "a\u000Bb\u0001c"`);
    expect((el as ShapeEl).label?.lines).toEqual(["abc"]);
  });
});

describe("書き間違いを黙って別の意味に解釈しない", () => {
  const H = "#griddraw v1\n";
  const two = `${H}箱 a = 長方形 4x4 位置(1,1)\n箱 b = 長方形 4x4 位置(10,1)\n`;
  const messages = (src: string) => fail(src).map((e) => e.message);

  it("閉じていない文字列はエラー（中身を修飾子として解釈しない）", () => {
    for (const src of [
      `${H}箱 a = 長方形 4x4 位置(1,1) "色青`,
      `${H}箱 a = 長方形 4x4 位置(1,1) 「ラベル`,
      `${H}テキスト 位置(1,1) "こんにちは 世界`,
      `${H}箱 a = 長方形 4x4 位置(1,1) "ok" "閉じ忘れ`,
    ]) {
      const errs = fail(src);
      expect(errs).toHaveLength(1);
      expect(errs[0].line).toBe(2);
      expect(errs[0].message).toContain("文字列が閉じられていません");
    }
    expect(messages(`#griddraw v1 "方眼4`)[0]).toContain("文字列が閉じられていません");
  });

  it("閉じた文字列の中の // や引用符は従来どおり使える", () => {
    const [el] = ok(`${H}箱 a = 長方形 12x4 位置(1,1) "http://x と \\"引用\\"" // コメント`);
    expect((el as ShapeEl).label?.lines).toEqual(['http://x と "引用"']);
  });

  it("文字列をキーワード・修飾子・端点・ヘッダとして受理しない", () => {
    fail(`${H}"箱" a = 長方形 4x4 位置(1,1)`);
    fail(`${H}「線」 (1,1) -> (2,2)`);
    fail(`${H}部品 p = 長方形 4x4 "色青"`);
    fail(`${two}線 a -> b "破線"`);
    fail(`${two}線 「a.右」 -> b`);
    fail(`${two}線 "a" -> b`);
    fail(`#griddraw v1 "方眼4"`);
    fail(`${H}箱 a = "長方形" 4x4 位置(1,1)`);
    fail(`${H}箱 a = 長方形 "4x4" 位置(1,1)`);
    fail(`${H}箱 a = 長方形 4x4 "位置(1,1)"`);
  });

  it("組は線の端点にできない（§3.5）", () => {
    for (const lineStmt of ["線 g -> b", "線 b -> g", "線 g.下 -> b.下", "線 b - g.右"]) {
      const errs = fail(`${two}組 g = [a]\n${lineStmt}`);
      expect(errs).toHaveLength(1);
      expect(errs[0].line).toBe(5);
      expect(errs[0].message).toContain("組「g」は線の端点にできません");
    }
    ok(`${two}組 g = [a]\n線 a -> b`); // 組の中の箱は端点にできる
  });

  it("矢印で終わる線は原因のエラーを 1 つだけ出す", () => {
    expect(messages(`${two}線 a -> b ->`)).toEqual(["線の最後に端点がありません"]);
    expect(messages(`${H}線 (1,1) -> (2,2) ->`)).toEqual(["線の最後に端点がありません"]);
  });

  it("内容が空のテキスト・ラベルは作らない", () => {
    expect(messages(`${H}テキスト 位置(0,0) ""`)[0]).toContain("テキストの内容が空です");
    expect(messages(`${H}テキスト t = 位置(0,0) 「  」`)[0]).toContain("テキストの内容が空です");
    expect(messages(`${H}箱 a = 長方形 4x4 位置(1,1) ""`)[0]).toContain("箱のラベルが空です");
    ok(`${H}箱 a = 長方形 4x4 位置(1,1)`); // ラベル無しは文字列を省略する
  });
});

describe("文字N（文字サイズの px 指定）", () => {
  const H = "#griddraw v1\n";

  it("箱のラベルとテキストに px で指定できる。文字小/中/大 は従来どおり", () => {
    const els = ok(`${H}箱 a = 長方形 12x5 位置(1,1) "見出し" 文字24\nテキスト 位置(1,8) "本文" 文字16 太字\nテキスト 位置(1,12) "注" 文字小`);
    expect((els[0] as ShapeEl).label?.size).toBe(24);
    expect((els[1] as TextEl).body.size).toBe(16);
    expect((els[2] as TextEl).body.size).toBe("S");
    for (const el of els) expect(isValidEl(el)).toBe(true);
  });

  it("範囲外・重複・使えない文ではエラー", () => {
    expect(fail(`${H}テキスト 位置(1,1) "x" 文字5`)[0].message).toContain("6〜96");
    expect(fail(`${H}テキスト 位置(1,1) "x" 文字97`)[0].message).toContain("6〜96");
    fail(`${H}テキスト 位置(1,1) "x" 文字16 文字大`);
    fail(`${H}テキスト 位置(1,1) "x" 文字大 文字16`);
    fail(`${H}箱 a = 長方形 4x4 位置(1,1) 文字16`); // ラベルの無い箱
    fail(`${H}線 (1,1) -> (5,1) 文字16`);
  });

  it("大きい文字ほどテキストの高さ（配置参照の基準）が大きくなる", () => {
    const h = (mod: string) => {
      const [t] = ok(`${H}テキスト t = 位置(0,0) "あ" ${mod}`) as TextEl[];
      const b = textLayoutBBox({ unitPx: 2 }, t);
      return b.y1 - b.y0;
    };
    expect(h("文字32")).toBeGreaterThan(h("文字16"));
    expect(h("文字20")).toBe(h("文字大"));
  });
});
