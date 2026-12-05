// テキスト折り返し（表示幅の計測は呼び出し側から注入する）

export function wrapLine(text: string, maxWidthPx: number, measure: (s: string) => number): string[] {
  const logicalLines = text.replace(/\r/g, "").split("\n");
  return logicalLines.flatMap((line) => wrapLogicalLine(line, maxWidthPx, measure));
}

function wrapLogicalLine(text: string, maxWidthPx: number, measure: (s: string) => number): string[] {
  if (text.length === 0) return [""];
  const chars = Array.from(text);
  const limit = Math.max(0, maxWidthPx);
  const lines: string[] = [];
  let offset = 0;

  while (offset < chars.length) {
    let fit = 0;
    for (let length = 1; offset + length <= chars.length; length++) {
      if (measure(chars.slice(offset, offset + length).join("")) <= limit) fit = length;
      else break;
    }
    // 幅より大きい1文字でも、1行に最低1文字は置く
    if (fit === 0) fit = 1;
    if (offset + fit === chars.length) {
      lines.push(chars.slice(offset).join(""));
      break;
    }

    // 収まる範囲の最後の空白で折り、行頭に残る空白は捨てる
    let breakAt = fit;
    if (offset + fit < chars.length && !/\s/.test(chars[offset + fit])) {
      for (let i = fit - 1; i > 0; i--) {
        if (/\s/.test(chars[offset + i - 1])) {
          breakAt = i - 1;
          break;
        }
      }
    }
    if (breakAt <= 0) breakAt = fit;
    lines.push(chars.slice(offset, offset + breakAt).join(""));
    offset += breakAt;
    while (offset < chars.length && /\s/.test(chars[offset])) offset++;
  }
  return lines;
}
