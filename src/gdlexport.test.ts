// GDL 書き出しのテスト。中心は往復の確認: 書き出した GDL を取り込み直すと、元の図と同じになること
import { describe, expect, it } from "vitest";
import { compileGdl } from "./gdl";
import { exportGdl } from "./gdlexport";
import { TEXT_WIDTH_DEFAULT } from "./config";
import { defaultLineStyle, defaultShapeStyle, isValidEl, type El, type LineEl, type ShapeEl, type TextEl } from "./model";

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
function normalize(el: El): unknown {
  if (el.type === "line") return { type: "line", points: el.points, arrowStart: el.arrowStart, arrowEnd: el.arrowEnd, style: el.style };
  if (el.type === "group") return { type: "group", name: el.name, children: el.children.map(normalize) };
  const body = (b: ShapeEl["label"], align: string): unknown =>
    b && { lines: b.lines, size: b.size, bold: b.bold ?? false, italic: b.italic ?? false, align: b.align ?? align };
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
    const els: El[] = [box("a", -24, -8, 32, 16), box("b", 40, 8, 32, 16)];
    const res = exportGdl(els, { pitch: PITCH });
    expect(res.text).toContain("位置(0,0)");
    expect(res.text).toContain("位置(8,2)");
    expect(res.notes.join()).toContain("平行移動");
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

  it("名前が文字列でない・長すぎる保存データは読み込まない", () => {
    expect(isValidEl({ ...box("a", 0, 0, 8, 8), name: 1 })).toBe(false);
    expect(isValidEl({ ...box("a", 0, 0, 8, 8), name: "あ".repeat(65) })).toBe(false);
    expect(isValidEl({ ...box("a", 0, 0, 8, 8), name: "あ".repeat(64) })).toBe(true);
  });
});
