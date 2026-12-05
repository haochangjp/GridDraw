import { describe, expect, it } from "vitest";
import { wrapLine } from "./textwrap";

const measure = (text: string): number => Array.from(text).length * 10;

describe("wrapLine（自動折り返し）", () => {
  it("日本語などの空白なし文字列を文字単位で折る", () => {
    expect(wrapLine("あいうえお", 25, measure)).toEqual(["あい", "うえ", "お"]);
  });

  it("空白を含む行は単語境界を優先する", () => {
    expect(wrapLine("abc def ghi", 75, measure)).toEqual(["abc def", "ghi"]);
  });

  it("幅を超える単語は文字単位で分割する", () => {
    expect(wrapLine("abcdefgh", 25, measure)).toEqual(["ab", "cd", "ef", "gh"]);
  });

  it("明示改行と空行を維持する", () => {
    expect(wrapLine("ab\n\ncd", 100, measure)).toEqual(["ab", "", "cd"]);
  });

  it("幅が1文字未満でも最低1文字を置く", () => {
    expect(wrapLine("abc", 1, measure)).toEqual(["a", "b", "c"]);
  });
});
