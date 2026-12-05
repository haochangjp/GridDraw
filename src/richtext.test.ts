// 行頭記法（見出し・箇条書き）の解釈とレイアウト（設計書 §6.8）
import { describe, expect, it } from "vitest";
import { layoutRich, parseRichLine, richHeight } from "./richtext";
import { lineHeight } from "./config";
import { newDoc, textLayoutBBox, type TextEl } from "./model";

// 1 文字 = px 幅（太字でも同じ）の単純な計測
const mono = (s: string, px: number) => Array.from(s).length * px;

describe("parseRichLine", () => {
  it("見出し・箇条書き・通常行を判別する", () => {
    expect(parseRichLine("# 大見出し")).toEqual({ kind: "heading", level: 1, text: "大見出し" });
    expect(parseRichLine("## 小見出し")).toEqual({ kind: "heading", level: 2, text: "小見出し" });
    expect(parseRichLine("- 項目")).toEqual({ kind: "bullet", depth: 0, text: "項目" });
    expect(parseRichLine("  - 子")).toEqual({ kind: "bullet", depth: 1, text: "子" });
    expect(parseRichLine("    - 孫")).toEqual({ kind: "bullet", depth: 2, text: "孫" });
    expect(parseRichLine("\t- タブ")).toEqual({ kind: "bullet", depth: 1, text: "タブ" });
    expect(parseRichLine("　- 全角空白")).toEqual({ kind: "bullet", depth: 1, text: "全角空白" });
    expect(parseRichLine("ふつうの行")).toEqual({ kind: "plain", text: "ふつうの行" });
  });

  it("記号の後ろに空白が無いもの・行の途中のものは記法にしない", () => {
    for (const s of ["#タグ", "-5度", "a - b", "### 3つは対象外", "C# と F#", "--", "#", "-"]) {
      expect(parseRichLine(s)).toEqual({ kind: "plain", text: s });
    }
  });

  it("バックスラッシュで記法を打ち消せる", () => {
    expect(parseRichLine("\\# そのまま")).toEqual({ kind: "plain", text: "# そのまま" });
    expect(parseRichLine("\\- そのまま")).toEqual({ kind: "plain", text: "- そのまま" });
  });
});

describe("layoutRich", () => {
  it("記法の無い本文は従来どおり（全行が基本サイズ・字下げなし）", () => {
    const rows = layoutRich({ lines: ["あいう", "", "えお"], size: "M" }, 1000, mono);
    expect(rows.map((r) => r.text)).toEqual(["あいう", "", "えお"]);
    expect(rows.every((r) => r.px === 14 && !r.bold && !r.bullet && r.indent === 0 && r.mark === null)).toBe(true);
    expect(richHeight(rows)).toBe(3 * lineHeight(14));
  });

  it("見出しは基本サイズより大きい太字（# は 2 段階、## は 1 段階）", () => {
    const rows = layoutRich({ lines: ["# 大", "## 小", "本文"], size: "M" }, 1000, mono);
    expect(rows.map((r) => [r.text, r.px, r.bold])).toEqual([["大", 20, true], ["小", 16, true], ["本文", 14, false]]);
    expect(richHeight(rows)).toBe(lineHeight(20) + lineHeight(16) + lineHeight(14));
    // 基本サイズを変えると見出しも一緒に動く
    expect(layoutRich({ lines: ["# 大"], size: 24 }, 1000, mono)[0].px).toBe(32);
  });

  it("箇条書きは行頭記号を付け、折り返した行を文字の開始位置に揃える", () => {
    const rows = layoutRich({ lines: ["- あいうえおかきくけこ"], size: 10 }, 71, mono); // 字下げ 11px → 残り 60px = 6 文字
    expect(rows.map((r) => r.text)).toEqual(["あいうえおか", "きくけこ"]);
    expect(rows[0].mark).toEqual({ text: "・", x: 0 });
    expect(rows[1].mark).toBeNull();
    expect(rows.every((r) => r.bullet && r.indent === 11)).toBe(true);
  });

  it("入れ子は 1 段ごとに字下げが深くなる", () => {
    const rows = layoutRich({ lines: ["- 親", "  - 子", "    - 孫"], size: 10 }, 1000, mono);
    expect(rows.map((r) => r.mark?.x)).toEqual([0, 12, 24]);
    expect(rows.map((r) => r.indent)).toEqual([11, 23, 35]);
  });

  it("要素内の改行（GDL の \\n）も行として扱う", () => {
    const rows = layoutRich({ lines: ["# 題\n- 一\n- 二"], size: "M" }, 1000, mono);
    expect(rows.map((r) => r.text)).toEqual(["題", "一", "二"]);
    expect(rows.map((r) => r.bullet)).toEqual([false, true, true]);
  });
});

describe("textLayoutBBox は記法を反映した高さになる", () => {
  const t = (lines: string[]): TextEl => ({
    id: "t",
    type: "text",
    pos: { x: 0, y: 0 },
    width: 400,
    body: { lines, size: "M" },
    style: { stroke: "#111827", strokeWidth: 2, dash: "solid", fill: "none" },
  });
  it("見出しがあると、その行のぶんだけ高くなる", () => {
    const doc = newDoc();
    const h = (lines: string[]) => textLayoutBBox(doc, t(lines)).y1;
    expect(h(["# 見出し", "本文"])).toBeGreaterThan(h(["見出し", "本文"]));
    expect(h(["- 項目", "本文"])).toBe(h(["項目", "本文"]));
  });
});
