// examples/ の GDL が現在の文法で取り込めることの確認（言語を変えたときに例が古びるのを防ぐ）
import { describe, expect, it } from "vitest";
import { compileGdl } from "./gdl";
import { PITCH_DEFAULT, UNIT_PX_DEFAULT } from "./model";

const sources = import.meta.glob("../examples/*.gdl", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

describe("examples/*.gdl", () => {
  it("例が 1 つ以上ある", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(0);
  });
  for (const [path, source] of Object.entries(sources)) {
    it(`${path} がエラーなく取り込める`, () => {
      let n = 0;
      const res = compileGdl(source, PITCH_DEFAULT, UNIT_PX_DEFAULT, () => `e${n++}`);
      expect(res.ok ? [] : res.errors).toEqual([]);
    });
  }
});
