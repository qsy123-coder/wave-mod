/**
 * 后台编辑器的「工具栏」文本操作（纯函数）。
 *
 * 目标：让不会 Markdown 的人选中文字点按钮即可，不用记 `**`、`- `、`[ ]( )`。
 * 所有函数都返回新的全文与新的选区，组件层只负责把结果写回 state 并恢复光标。
 */

export type TextEdit = {
  text: string;
  selectionStart: number;
  selectionEnd: number;
};

function clampRange(value: string, start: number, end: number): [number, number] {
  const length = value.length;
  const safeStart = Math.min(Math.max(0, start), length);
  const safeEnd = Math.min(Math.max(safeStart, end), length);
  return [safeStart, safeEnd];
}

/**
 * 用前后缀包住选区（加粗 / 链接）。
 * 没有选区时插入占位文字并选中它，用户直接打字就能替换。
 */
export function wrapSelection(
  value: string,
  start: number,
  end: number,
  before: string,
  after: string = before,
  placeholder = "文字",
): TextEdit {
  const [from, to] = clampRange(value, start, end);
  const selected = value.slice(from, to) || placeholder;

  const text = `${value.slice(0, from)}${before}${selected}${after}${value.slice(to)}`;
  const selectionStart = from + before.length;

  return {
    selectionEnd: selectionStart + selected.length,
    selectionStart,
    text,
  };
}

/**
 * 给选中的每一行加前缀（编号 / 项目符号 / 引用）。
 *
 * 空行不加前缀：正文里段落之间用空行分隔，如果空行也被写成 `1. `，
 * 列表就会出现一个空项，前台看起来多一个点。
 */
export function prefixSelectedLines(
  value: string,
  start: number,
  end: number,
  prefix: (index: number) => string,
): TextEdit {
  const [from, to] = clampRange(value, start, end);

  // 扩到整行：start 所在行的行首、end 所在行的行尾
  const lineStart = value.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const nextBreak = value.indexOf("\n", to);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;

  let index = 0;
  const block = value
    .slice(lineStart, lineEnd)
    .split("\n")
    .map((line) => (line.trim() ? `${prefix(index++)}${line}` : line))
    .join("\n");

  const text = value.slice(0, lineStart) + block + value.slice(lineEnd);

  return {
    selectionEnd: lineStart + block.length,
    selectionStart: lineStart,
    text,
  };
}

/**
 * 在光标处插入一个独立块（分隔线等），并保证前后各空一行。
 * 已有空行时不重复加，避免正文里冒出三四个连续换行。
 */
export function insertBlock(value: string, start: number, end: number, block: string): TextEdit {
  const [from, to] = clampRange(value, start, end);
  const before = value.slice(0, from);
  const after = value.slice(to);

  const lead = before.length === 0 || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = after.length === 0 || after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";

  const inserted = `${before}${lead}${block}${tail}${after}`;
  const caret = before.length + lead.length + block.length;

  return { selectionEnd: caret, selectionStart: caret, text: inserted };
}
