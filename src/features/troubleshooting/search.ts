/**
 * 问题解答页的搜索 / 高亮工具。
 *
 * 全部是纯函数（不依赖 DOM、不依赖 React），方便单测；
 * 页面组件只负责把 query 传进来、把结果渲染出去。
 */

/** 可被搜索的一条 Q&A */
export type SearchableQuestion = {
  id: string;
  title: string;
  markdown: string;
};

/** 过滤后的分类（只要渲染用得到的字段） */
export type SearchableCategory<Q extends SearchableQuestion = SearchableQuestion> = {
  key: string;
  label: string;
  questions: Q[];
};

/** 高亮切分后的一段文本 */
export type HighlightSegment = {
  text: string;
  match: boolean;
};

/** 查询词归一化：去掉首尾空白并转小写 */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** 一条 Q&A 是否命中查询词（标题或正文，大小写不敏感）；空查询视为全部命中 */
export function matchesQuestion(qa: SearchableQuestion, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return (
    qa.title.toLowerCase().includes(normalizedQuery) ||
    qa.markdown.toLowerCase().includes(normalizedQuery)
  );
}

/**
 * 按查询词过滤分类：
 * - 空查询原样返回（保持引用不变，避免无谓重渲染）；
 * - 非空查询时只保留命中的 Q&A，并丢掉没有命中的分类。
 */
export function filterCategories<Q extends SearchableQuestion>(
  categories: readonly SearchableCategory<Q>[],
  query: string,
): SearchableCategory<Q>[] {
  const normalized = normalizeQuery(query);
  if (!normalized) return categories as SearchableCategory<Q>[];

  return categories
    .map((cat) => ({
      key: cat.key,
      label: cat.label,
      questions: cat.questions.filter((qa) => matchesQuestion(qa, normalized)),
    }))
    .filter((cat) => cat.questions.length > 0);
}

/**
 * 把文本按查询词切成「命中 / 未命中」的片段，供组件渲染 <mark>。
 * 大小写不敏感；查询词按字面量处理（不做正则解释）。
 */
export function splitHighlight(text: string, query: string): HighlightSegment[] {
  const normalized = normalizeQuery(query);
  if (!normalized || !text) return [{ text, match: false }];

  const lower = text.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  let found = lower.indexOf(normalized, cursor);

  while (found !== -1) {
    if (found > cursor) {
      segments.push({ text: text.slice(cursor, found), match: false });
    }
    segments.push({ text: text.slice(found, found + normalized.length), match: true });
    cursor = found + normalized.length;
    found = lower.indexOf(normalized, cursor);
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }

  return segments;
}

/** 摘要上下文默认左右各取的字符数 */
const SNIPPET_RADIUS = 36;

/** 粗略去掉 markdown 记号，得到可读的纯文本（只用于摘要，不追求精确） */
function toPlainText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // 图片
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 链接保留文字
    .replace(/^\s*-{3,}\s*$/gm, " ") // 分隔线
    .replace(/[`*_#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 当命中只发生在正文（标题不含查询词）时，截取包含查询词的一小段上下文。
 * 找不到（例如只命中图片 URL）时返回 null。
 */
export function buildSnippet(
  markdown: string,
  query: string,
  radius = SNIPPET_RADIUS,
): string | null {
  const normalized = normalizeQuery(query);
  if (!normalized) return null;

  const plain = toPlainText(markdown);
  const index = plain.toLowerCase().indexOf(normalized);
  if (index === -1) return null;

  const start = Math.max(0, index - radius);
  const end = Math.min(plain.length, index + normalized.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < plain.length ? "…" : "";

  return `${prefix}${plain.slice(start, end)}${suffix}`;
}
