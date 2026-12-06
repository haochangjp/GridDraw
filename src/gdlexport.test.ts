// GDL 書き出しのテスト。中心は往復の確認: 書き出した GDL を取り込み直すと、元の図と同じになること
import { describe, expect, it } from "vitest";
import { compileGdl } from "./gdl";
import { exportGdl } from "./gdlexport";
import { TEXT_WIDTH_DEFAULT } from "./config";
import { defaultLineStyle, defaultShapeStyle, isValidEl, migrateDoc, type El, type LineEl, type ShapeEl, type TextEl } from "./model";

const sources = import.meta.glob("../examples/*.gdl", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

const PITCH = 8;

function compile(source: string): El[] {
  let n = 0;
  const res = compileGdl(source, PITCH, 2, () => `e${n++}`);
  expect(res.ok ? [] : res.errors).toEqual([]);
  return res.ok ? res.elements : [];
}

// id と、意味の変わらない表現の違い（頂点の並び順・省略された既定値）を取り除いて比べる
// 小 / 中 / 大 は 11 / 14 / 20px の別名。同じ大きさは同じものとして比べる
const SIZE_PX: Record<string, number> = { S: 11, M: 14, L: 20 };
function normalize(el: El): unknown {
  if (el.type === "line") return { type: "line", points: el.points, arrowStart: el.arrowStart, arrowEnd: el.arrowEnd, style: el.style };
  if (el.type === "group") return { type: "group", name: el.name, children: el.children.map(normalize) };
  const body = (b: ShapeEl["label"], align: string): unknown =>
    b && { lines: b.lines, size: SIZE_PX[b.size as string] ?? b.size, bold: b.bold ?? false, italic: b.italic ?? false, align: b.align ?? align };
  if (el.type === "text") {
    return { type: "text", name: el.name, pos: el.pos, width: el.width ?? TEXT_WIDTH_DEFAULT, body: body(el.body, "left"), stroke: el.style.stroke };
  }
  const xs = el.points.map((p) => p.x);
  const ys = el.points.map((p) => p.y);
  return {
    type: "shape",
    name: el.name,
    kind: el.kind ?? "polygon",
    box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    style: el.style,
    label: body(el.label, "center"),
    labelPos: el.label ? (el.labelPos ?? "center") : undefined,
  };
}

function roundTrip(elements: El[]): El[] {
  const res = exportGdl(elements, { pitch: PITCH });
  return compile(res.text);
}

const box = (id: string, x: number, y: number, w: number, h: number, extra: Partial<ShapeEl> = {}): ShapeEl => ({
  id,
  type: "shape",
  points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  style: defaultShapeStyle(),
  ...extra,
});
const label = (text: string): ShapeEl["label"] => ({ lines: text.split("\n"), size: "M" });
const line = (id: string, points: [number, number][], extra: Partial<LineEl> = {}): LineEl => ({
  id,
  type: "line",
  points: points.map(([x, y]) => ({ x, y })),
  arrowStart: false,
  arrowEnd: true,
  style: defaultLineStyle(),
  ...extra,
});
const text = (id: string, x: number, y: number, content: string, extra: Partial<TextEl> = {}): TextEl => ({
  id,
  type: "text",
  pos: { x, y },
  body: { lines: content.split("\n"), size: "M" },
  style: defaultLineStyle(),
  ...extra,
});

describe("GDL 書き出し: 往復", () => {
  const cheatSheet = [
    '#griddraw v1\n部品 サーバ = 長方形 12x5 塗り淡青\n部品 DB = 円柱 8x6 塗り淡緑\n箱 web = サーバ 位置(2,2) "Webサーバ"\n箱 api = サーバ 右(web)+3 "APIサーバ"\n箱 db = DB 下(api)+4 "DB"\n箱 cache = サーバ 右(db)+2 塗り淡黄 "キャッシュ"\n線 web -> api\n線 api -> db\n線 api <-> cache\nテキスト 位置(2,0) 文字大 太字 "サービス構成図"',
    '#griddraw v1 方眼4\n箱 a = 楕円 5x3 位置(1,1) "A\\n2行目" 色赤 線太 点線 塗り透明 文字20 斜体 寄せ右 ラベル下\n箱 b = 左中括弧 2x9 位置(9,1)\n箱 c = 右中括弧 2x9 位置(13,1)\nテキスト t = 位置(1,12) "# 見出し\\n- 項目" 幅30 色青 寄せ中\n組 g = [a, t]\n組 外 = [g, b]\n線 (0,0) <- (4,0) - (4,4) -> (8,8) 色灰 線細 破線',
  ];
  for (const [name, source] of [...Object.entries(sources), ...cheatSheet.map((s, i) => [`早見表の例${i + 1}`, s] as const)]) {
    it(`${name}: 取り込み → 書き出し → 取り込みで同じ図になる`, () => {
      const first = compile(source);
      const res = exportGdl(first, { pitch: PITCH });
      expect(res.notes).toEqual([]);
      const second = compile(res.text);
      expect(second.map(normalize)).toEqual(first.map(normalize));
      // 書き出しは安定している（取り込み直して再度書き出しても同じテキスト）
      expect(exportGdl(second, { pitch: PITCH }).text).toBe(res.text);
    });
  }

  it("取り込み時の名前を保ったまま書き出す", () => {
    const res = exportGdl(compile(sources["../examples/01_web.gdl"]), { pitch: PITCH });
    for (const name of ["user", "cdn", "静的", "lb", "web1", "db2", "cache", "内部"]) expect(res.text).toContain(`箱 ${name} = `);
  });
});

describe("GDL 書き出し: 手で直した図", () => {
  it("方眼に乗らない座標は、割り切れる大きさのマスに下げて正確に書く", () => {
    const els: El[] = [box("a", 3, 5, 21, 9, { label: label("ずれた箱") }), line("l", [[24, 9], [40, 9]])];
    const res = exportGdl(els, { pitch: PITCH });
    expect(res.text.split("\n")[0]).toBe("#griddraw v1 方眼1");
    expect(roundTrip(els).map(normalize)).toEqual(
      // 線は取り込み時に背面へ回る
      [els[1], { ...els[0], name: "ずれた箱" }].map(normalize),
    );
  });

  it("文書のピッチで割り切れなければ、割り切れる最大のマスを使う", () => {
    expect(exportGdl([box("a", 12, 24, 36, 12)], { pitch: PITCH }).text.split("\n")[0]).toBe("#griddraw v1 方眼12");
    expect(exportGdl([box("a", 16, 32, 48, 16)], { pitch: PITCH }).text.split("\n")[0]).toBe("#griddraw v1 方眼8");
  });

  it("負の座標は全体を平行移動し、その旨を知らせる", () => {
    const els: El[] = [box("a", -24, -8, 32, 16), box("b", 40, 8, 32, 16), line("l", [[-20, 30], [72, -4]]), text("t", -3, 50, "文")];
    const res = exportGdl(els, { pitch: PITCH });
    expect(res.text.split("\n")[0]).toBe("#griddraw v1 方眼1");
    expect(res.text).toContain("位置(0,0)");
    expect(res.notes.join()).toContain("平行移動");
    // 取り込み直すと、全要素が同じ量（+24, +8）だけ動いている
    const moved = (e: El): El =>
      e.type === "text"
        ? { ...e, pos: { x: e.pos.x + 24, y: e.pos.y + 8 } }
        : e.type === "group"
          ? e
          : { ...e, points: e.points.map((p) => ({ x: p.x + 24, y: p.y + 8 })) };
    const expected = [els[2], { ...els[0], name: "box1" }, { ...els[1], name: "box2" }, els[3]].map(moved);
    expect(compile(res.text).map(normalize)).toEqual(expected.map(normalize));
  });

  it("取り込む側の文書のピッチが違っても、同じ pt 座標・幅に戻る", () => {
    const els: El[] = [box("a", 16, 32, 48, 16), text("t", 16, 64, "既定幅のテキスト"), text("u", 16, 96, "幅を変えたテキスト", { width: 40 })];
    const res = exportGdl(els, { pitch: PITCH });
    let n = 0;
    const other = compileGdl(res.text, 3, 2, () => `e${n++}`);
    expect(other.ok && other.elements.map(normalize)).toEqual([{ ...els[0], name: "box1" }, els[1], els[2]].map(normalize));
  });

  it("取り込み側が受け付けない大きさの座標は書き出さず、知らせる", () => {
    for (const el of [
      line("l", [[-Number.MAX_SAFE_INTEGER, 0], [Number.MAX_SAFE_INTEGER, 0]]),
      text("t", 0, Number.MAX_SAFE_INTEGER, "下端が範囲を超えるテキスト"),
      box("b", 2 ** 50, 0, 8, 8),
    ]) {
      const res = exportGdl([el], { pitch: PITCH });
      expect(res.text).toBe("");
      expect(res.notes.join()).toContain("座標が大きすぎる");
    }
    // 上限ちょうどまでは書き出せて、取り込み直せる
    const edge = text("t", 2 ** 50 - 64, 2 ** 50, "上限のテキスト");
    expect(roundTrip([edge]).map(normalize)).toEqual([edge].map(normalize));
  });

  it("名前の無い箱はラベルから名前を作り、重複は番号で区別する", () => {
    const els: El[] = [
      box("a", 0, 0, 32, 16, { label: label("Web サーバ 1") }),
      box("b", 0, 32, 32, 16, { label: label("Web サーバ 1") }),
      box("c", 0, 64, 32, 16),
      box("d", 0, 96, 32, 16, { label: label("123") }),
      box("e", 0, 128, 32, 16, { name: "api" }),
      box("f", 0, 160, 32, 16, { name: "api", label: label("複製") }),
      box("g", 0, 192, 32, 16, { name: "線", label: label("-> 矢印") }),
    ];
    const names = exportGdl(els, { pitch: PITCH })
      .text.split("\n")
      .filter((l) => l.startsWith("箱 "))
      .map((l) => l.split(" ")[1]);
    expect(names).toEqual(["Webサーバ1", "Webサーバ1_2", "box1", "box2", "api", "api_2", "矢印"]);
    expect(roundTrip(els)).toHaveLength(els.length);
  });

  it("取り込み時の字句解析で同じ名前になるものは、重複として扱う", () => {
    // 全角数字・全角 x は取り込み時に半角へ変換される。変換前の見かけが違っても別名にはならない
    const els: El[] = [
      box("a", 0, 0, 32, 16, { label: label("A1") }),
      box("b", 0, 32, 32, 16, { label: label("A１") }),
      box("c", 0, 64, 32, 16, { name: "Ｘ軸" }),
      box("d", 0, 96, 32, 16, { name: "x軸" }),
      box("e", 0, 128, 32, 16, { label: label("１番") }),
    ];
    const res = exportGdl(els, { pitch: PITCH });
    const names = res.text.split("\n").filter((l) => l.startsWith("箱 ")).map((l) => l.split(" ")[1]);
    expect(names).toEqual(["A1", "A1_2", "x軸", "x軸_2", "box1"]);
    expect(compile(res.text)).toHaveLength(els.length);
  });

  it("上限いっぱいの長さの名前が重複しても、記録できる長さに収める", () => {
    const long = "あ".repeat(64);
    const els: El[] = [box("a", 0, 0, 32, 16, { name: long }), box("b", 0, 32, 32, 16, { name: long })];
    const res = exportGdl(els, { pitch: PITCH });
    const back = compile(res.text) as ShapeEl[];
    expect(back.map((e) => e.name)).toEqual([long, "あ".repeat(62) + "_2"]);
    expect(exportGdl(back, { pitch: PITCH }).text).toBe(res.text);
  });

  it("文字列の中の CR は改行にそろえる", () => {
    const back = roundTrip([text("t", 0, 0, "x", { body: { lines: ["1行目\r\n2行目", "3行目\r"], size: "M" } })]);
    expect((back[0] as TextEl).body.lines).toEqual(["1行目", "2行目", "3行目", ""]);
    // 行末の CR と行の区切りを 1 つの改行にまとめない
    const kept = roundTrip([text("t", 0, 0, "x", { body: { lines: ["A\r", "B"], size: "M" } })]);
    expect((kept[0] as TextEl).body.lines).toEqual(["A", "", "B"]);
  });

  it("文字列の特殊文字をエスケープする", () => {
    const content = '引用"と\\バックスラッシュ\n\\# 記法にしない行\n// コメントではない';
    const els: El[] = [box("a", 0, 0, 160, 80, { label: label(content) }), text("t", 0, 96, content)];
    const back = roundTrip(els);
    expect((back[0] as ShapeEl).label?.lines).toEqual(content.split("\n"));
    expect((back[1] as TextEl).body.lines).toEqual(content.split("\n"));
  });

  it("頂点の並びが違っても長方形として書き出し、長方形でない多角形は知らせて省く", () => {
    const rotated: ShapeEl = { ...box("a", 0, 0, 32, 16), points: [{ x: 32, y: 16 }, { x: 0, y: 16 }, { x: 0, y: 0 }, { x: 32, y: 0 }] };
    const lShape: ShapeEl = {
      ...box("b", 0, 0, 0, 0),
      points: [{ x: 0, y: 40 }, { x: 32, y: 40 }, { x: 32, y: 56 }, { x: 16, y: 56 }, { x: 16, y: 72 }, { x: 0, y: 72 }],
    };
    const res = exportGdl([rotated, lShape], { pitch: PITCH });
    expect(res.count).toBe(1);
    expect(res.text).toContain("長方形 4x2 位置(0,0)");
    expect(res.notes).toEqual(["長方形でない多角形 1 個は GDL で表せないため、書き出していません"]);
  });

  it("グループ内の線はグループから外し、名前の無いテキストにも組のために名前を付ける", () => {
    const group: El = {
      id: "g",
      type: "group",
      children: [box("a", 0, 0, 32, 16), text("t", 0, 24, "説明"), line("l", [[32, 8], [64, 8]])],
    };
    const res = exportGdl([group], { pitch: PITCH });
    expect(res.text).toContain("テキスト 説明 = 位置(0,3)");
    expect(res.text).toContain("組 group1 = [box1, 説明]");
    expect(res.notes.join()).toContain("グループ内の線 1 本");
    const back = roundTrip([group]);
    expect(back.map((e) => e.type)).toEqual(["line", "group"]);
  });

  it("線だけのグループは組にせず、線だけを書き出す", () => {
    const res = exportGdl([{ id: "g", type: "group", children: [line("l", [[0, 0], [16, 0]])] }], { pitch: PITCH });
    expect(res.text).not.toContain("組 ");
    expect(res.count).toBe(1);
  });

  it("塗りのある図形の手前を通る線は、背面に回ることを知らせる", () => {
    const a = box("a", 0, 0, 32, 32);
    const through = line("l", [[-16, 16], [48, 16]]);
    expect(exportGdl([a, through], { pitch: PITCH }).notes.join()).toContain("図形の手前を通っている線 1 本");
    // 辺に接しているだけ・図形より後ろにある・塗りが透明、のときは知らせない
    const quiet = (els: El[]): string[] => exportGdl(els, { pitch: PITCH }).notes.filter((n) => n.includes("手前"));
    expect(quiet([a, line("l", [[32, 16], [64, 16]])])).toEqual([]);
    expect(quiet([a, line("l", [[0, 0], [32, 0]])])).toEqual([]);
    expect(quiet([through, a])).toEqual([]);
    expect(quiet([{ ...a, style: { ...a.style, fill: "none" } }, through])).toEqual([]);
    // 同じグループの中での前後も見る
    expect(quiet([{ id: "g", type: "group", children: [a, through] }])).toHaveLength(1);
    expect(quiet([{ id: "g", type: "group", children: [through, a] }])).toEqual([]);
  });

  it("書き出せる要素が無ければ空のテキストを返す", () => {
    expect(exportGdl([], { pitch: PITCH })).toEqual({ text: "", count: 0, notes: [] });
    expect(exportGdl([text("t", 0, 0, "  ")], { pitch: PITCH }).text).toBe("");
  });

  it("矢印の向きと折れ線を保つ", () => {
    const els: El[] = [
      line("a", [[0, 0], [16, 0]], { arrowStart: true, arrowEnd: true }),
      line("b", [[0, 8], [16, 8]], { arrowStart: true, arrowEnd: false }),
      line("c", [[0, 16], [16, 16]], { arrowStart: false, arrowEnd: false }),
      line("d", [[0, 24], [16, 24], [16, 24], [16, 40], [32, 56]], { arrowStart: true }),
    ];
    const lines = exportGdl(els, { pitch: PITCH }).text.trim().split("\n").slice(2);
    expect(lines).toEqual([
      "線 (0,0) <-> (2,0)",
      "線 (0,1) <- (2,1)",
      "線 (0,2) - (2,2)",
      "線 (0,3) <- (2,3) - (2,5) -> (4,7)",
    ]);
  });
});

describe("GDL の名前の記録", () => {
  it("取り込んだ箱・名前付きテキスト・組に名前を記録し、保存データとして有効", () => {
    const els = compile('#griddraw v1\n箱 a = 長方形 4x2 位置(0,0)\nテキスト t = 位置(0,4) "x"\nテキスト 位置(0,8) "y"\n組 g = [a, t]\n線 (0,0) -> (4,4)');
    const group = els.find((e) => e.type === "group")!;
    expect(group.type === "group" && [group.name, ...group.children.map((c) => (c as ShapeEl).name)]).toEqual(["g", "a", "t"]);
    expect((els.find((e) => e.type === "text") as TextEl).name).toBeUndefined();
    expect(els.every((e) => isValidEl(e))).toBe(true);
  });

  it("要素として有効な名前は、64 文字以下の文字列だけ", () => {
    expect(isValidEl({ ...box("a", 0, 0, 8, 8), name: 1 })).toBe(false);
    expect(isValidEl({ ...box("a", 0, 0, 8, 8), name: "あ".repeat(65) })).toBe(false);
    expect(isValidEl({ ...box("a", 0, 0, 8, 8), name: "あ".repeat(64) })).toBe(true);
  });

  it("保存データに無効な名前が残っていても、名前だけ捨てて文書は読み込む", () => {
    const doc = migrateDoc({
      version: 2,
      unitPx: 2,
      pitch: 8,
      elements: [
        { ...box("a", 0, 0, 8, 8), name: 1 },
        { ...box("b", 0, 16, 8, 8), name: "あ".repeat(65) },
        { ...line("l", [[0, 0], [8, 8]]), name: "線の名前" },
        { id: "g", type: "group", name: "組", children: [{ ...box("c", 0, 32, 8, 8), name: "web" }, { ...box("d", 0, 48, 8, 8), name: null }] },
      ],
    });
    const names = (els: El[]): unknown[] => els.map((e) => (e.type === "group" ? [e.name, names(e.children)] : (e as { name?: unknown }).name));
    expect(doc && names(doc.elements)).toEqual([undefined, undefined, undefined, ["組", ["web", undefined]]]);
  });

  it("名前の無い従来の保存データはそのまま読み込める", () => {
    const doc = migrateDoc({ version: 2, unitPx: 2, pitch: 8, elements: [box("a", 0, 0, 8, 8), line("l", [[0, 0], [8, 8]])] });
    expect(doc?.elements).toEqual([box("a", 0, 0, 8, 8), line("l", [[0, 0], [8, 8]])]);
  });

  it("px 指定の文字サイズが 小 / 中 / 大 と同じなら語で書き、中（既定）は書かない", () => {
    const sized = (id: string, y: number, size: number): El => text(id, 0, y, "x", { body: { lines: ["x"], size } });
    const res = exportGdl([sized("a", 0, 11), sized("b", 8, 14), sized("c", 16, 20), sized("d", 24, 13)], { pitch: PITCH });
    expect(res.text.split("\n").filter((l) => l.startsWith("テキスト")).map((l) => l.split(" ").slice(3).join(" "))).toEqual([
      "文字小", "", "文字大", "文字13",
    ]);
  });
});
