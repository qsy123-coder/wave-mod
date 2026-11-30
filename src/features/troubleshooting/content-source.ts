/**
 * 问题解答的 Markdown 解析 / 拼装。
 *
 * 前台原本直接读 `content/troubleshooting/*.md`，后台改成从库表编辑之后，
 * 两边的**唯一格式约定**就是这一份：
 *
 *   ## Q12 · 标题
 *
 *   （正文 Markdown，图片就是标准 ![alt](url)）
 *
 * 解析口径必须与 `<TroubleshootingContent>` 里的 `parseQuestions` 完全一致
 * （那个函数在客户端组件里，不能直接复用），否则「后台存进去 → 前台少一条」
 * 这种问题肉眼看不出来。这里做纯函数，测试覆盖往返。
 */

export type ParsedTroubleshootingQuestion = {
  questionNo: number;
  title: string;
  bodyMd: string;
};

/** 与客户端组件相同的切分：只按「## Q数字」开头的行切 */
const QUESTION_SPLIT_RE = /^## (?=Q\d+)/m;

/** 与客户端组件相同的头部匹配：Q数字 · 标题 */
const QUESTION_HEADER_RE = /^(Q\d+)\s*·\s*(.+)$/m;

export function parseTroubleshootingMarkdown(md: string): ParsedTroubleshootingQuestion[] {
  const items: ParsedTroubleshootingQuestion[] = [];

  for (const part of md.split(QUESTION_SPLIT_RE)) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    const headerMatch = trimmed.match(QUESTION_HEADER_RE);
    if (!headerMatch) continue;

    const questionNo = Number(headerMatch[1].slice(1));
    if (!Number.isInteger(questionNo) || questionNo <= 0) continue;

    const title = headerMatch[2].trim();
    const bodyMd = trimmed.slice(headerMatch[0].length).trim();
    items.push({ bodyMd, questionNo, title });
  }

  return items;
}

/** 把一条或多条记录拼回 Markdown；按题号升序，保证前台顺序稳定 */
export function buildTroubleshootingMarkdown(
  entries: Array<Pick<ParsedTroubleshootingQuestion, "questionNo" | "title" | "bodyMd">>,
): string {
  return entries
    .slice()
    .sort((a, b) => a.questionNo - b.questionNo)
    .map((entry) => {
      const header = `## Q${entry.questionNo} · ${entry.title}`;
      const body = entry.bodyMd.trim();
      return body ? `${header}\n\n${body}` : header;
    })
    .join("\n\n");
}

/** Markdown 图片语法：![alt](url)，URL 里不允许空白与右括号（COS 图片地址满足） */
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

/** 取正文里出现的图片地址（去重、保持出现顺序） */
export function extractImageUrls(markdown: string): string[] {
  const seen = new Set<string>();
  for (const match of markdown.matchAll(MARKDOWN_IMAGE_RE)) {
    const url = match[2];
    if (url) seen.add(url);
  }
  return [...seen];
}

/**
 * 从正文里删掉某张图片的 Markdown 引用（所有出现处）。
 *
 * 只做文本层删除；COS 对象是否真要删由调用方另行决定 —— 老图片可能还被
 * 别处引用（例如同一张图出现在两条问答里）。
 */
export function removeImageFromMarkdown(markdown: string, url: string): string {
  if (!url) return markdown;
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`!\\[[^\\]]*\\]\\(${escaped}\\)`, "g");

  return markdown
    .replace(re, "")
    // 删掉后可能留下空行堆叠：把 3 个以上连续换行压成 2 个
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
