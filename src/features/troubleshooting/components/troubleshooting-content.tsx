"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { Check, ChevronDown, Search, Share2, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Components } from "react-markdown";

import { COS_IMG_HERO, withCosImageTransform } from "@/lib/cos/shared";
import {
  buildQuestionShareUrl,
  parseQuestionHash,
  questionHash,
} from "@/features/troubleshooting/question-anchor";
import {
  buildSnippet,
  filterCategories,
  normalizeQuery,
  splitHighlight,
} from "@/features/troubleshooting/search";

type CategoryContent = {
  key: string;
  label: string;
  content: string;
  questionCount: number;
};

type Props = {
  categories: CategoryContent[];
};

/** Parsed Q&A item from markdown */
type QAItem = {
  id: string;
  title: string;
  markdown: string;
};

/** Parse a category's markdown into individual Q&A items */
function parseQuestions(md: string): QAItem[] {
  const items: QAItem[] = [];
  // Split by "## Q" headers — each section starts with ## QN · Title
  const parts = md.split(/^## (?=Q\d+)/m);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const headerMatch = trimmed.match(/^(Q\d+)\s*·\s*(.+)$/m);
    if (!headerMatch) continue;
    const id = headerMatch[1];
    const title = headerMatch[2].trim();
    // Remove the header line from the markdown body
    const body = trimmed.slice(headerMatch[0].length).trim();
    items.push({ id, title, markdown: body });
  }
  return items;
}

/** Custom components for react-markdown to apply Neo-brutalism styling */
const markdownComponents: Partial<Components> = {
  a({ href, children, ...props }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 border-[2px] border-black px-1.5 py-0 text-xs font-black text-black no-underline transition hover:bg-[var(--neo-accent)]"
        {...props}
      >
        {children} ↗
      </a>
    );
  },
  blockquote({ children, ...props }) {
    return (
      <blockquote
        className="my-1.5 border-l-4 border-black bg-[var(--neo-muted)]/50 px-3 py-1 text-xs font-bold text-black/70"
        {...props}
      >
        {children}
      </blockquote>
    );
  },
  strong({ children, ...props }) {
    return (
      <strong className="font-black text-black" {...props}>
        {children}
      </strong>
    );
  },
  hr() {
    return <hr className="my-3 border-t-[3px] border-black/20" />;
  },
  ol({ children, ...props }) {
    return (
      <ol className="my-1.5 space-y-0.5 pl-5" style={{ listStyleType: "decimal" }} {...props}>
        {children}
      </ol>
    );
  },
  ul({ children, ...props }) {
    return (
      <ul className="my-1.5 space-y-0.5 pl-5" style={{ listStyleType: "disc" }} {...props}>
        {children}
      </ul>
    );
  },
  li({ children, ...props }) {
    return (
      <li className="text-sm leading-7 text-black/80" {...props}>
        {children}
      </li>
    );
  },
  p({ children, ...props }) {
    return (
      <p className="text-sm leading-7 text-black/80" {...props}>
        {children}
      </p>
    );
  },
  code({ children, ...props }) {
    return (
      <code
        className="border-[2px] border-black bg-[var(--neo-accent)]/30 px-1 py-0 text-xs font-bold text-black"
        {...props}
      >
        {children}
      </code>
    );
  },
  // 正文里的 58 张图都是 md 里写死的 COS 完整 URL，此前走 react-markdown 的默认渲染 ——
  // 也就是 2560px 原图直出（单张 400KB+）。这里只加缩放与懒加载，**不加 className**：
  // 默认渲染靠 Tailwind preflight 的 `img { max-width: 100% }` 约束宽度，加样式会改版式。
  img({ src, alt, ...props }) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={typeof src === "string" ? withCosImageTransform(src, COS_IMG_HERO) : src}
        alt={alt ?? ""}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        {...props}
      />
    );
  },
};

/** 把命中查询词的片段渲染成 <mark>，其余部分原样输出 */
function Highlighted({ text, query }: { text: string; query: string }) {
  const segments = splitHighlight(text, query);
  if (segments.length === 1 && !segments[0].match) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark
            key={index}
            className="rounded-[2px] bg-[var(--neo-accent)] px-0 text-black"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function TroubleshootingContent({ categories }: Props) {
  const qaRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const categoryRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const contentRef = useRef<HTMLDivElement>(null);

  // Pre-parse all Q&A data
  const allCategories = useMemo(
    () =>
      categories.map((cat) => ({
        ...cat,
        questions: parseQuestions(cat.content),
      })),
    [categories],
  );

  // ── Search ──
  const [query, setQuery] = useState("");
  const normalizedQuery = useMemo(() => normalizeQuery(query), [query]);
  const isSearching = normalizedQuery.length > 0;
  const visibleCategories = useMemo(
    () => filterCategories(allCategories, query),
    [allCategories, query],
  );
  const matchCount = useMemo(
    () => visibleCategories.reduce((total, cat) => total + cat.questions.length, 0),
    [visibleCategories],
  );
  const clearSearch = useCallback(() => setQuery(""), []);

  // Default: all Q&A items expanded
  const allIds = useMemo(
    () => allCategories.flatMap((cat) => cat.questions.map((qa) => qa.id)),
    [allCategories],
  );

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allIds));
  const [activeCategory, setActiveCategory] = useState(categories[0]?.key ?? "");
  // TOC: which categories have their Q&A list expanded (default all)
  const [tocExpanded, setTocExpanded] = useState<Set<string>>(() => new Set());
  // 刚复制过分享链接的条目，按钮短暂显示「已复制」
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copiedTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    },
    [],
  );

  const toggleQA = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Scroll spy: track which category heading is closest to the header
  useEffect(() => {
    let rafId = 0;
    const HEADER_OFFSET = 100; // sticky header + some padding

    const onScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        let bestKey = categories[0]?.key ?? "";
        let bestDist = Infinity;

        categoryRefs.current.forEach((el, key) => {
          const top = el.getBoundingClientRect().top;
          // Pick the heading closest to HEADER_OFFSET by absolute distance.
          // This avoids the "skip a level" bug that happens when a heading
          // just passed the header and the next heading is still far below —
          // the old algorithm fell back to the very first category.
          const dist = Math.abs(top - HEADER_OFFSET);
          if (dist < bestDist) {
            bestDist = dist;
            bestKey = key;
          }
        });

        setActiveCategory(bestKey);
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    // Fire once to sync initial state
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(rafId);
    };
  }, [categories]);

  const scrollToCategory = useCallback((key: string) => {
    const el = categoryRefs.current.get(key);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  /** 复制该条 Q&A 的分享链接，并把地址栏同步到对应锚点 */
  const shareQa = useCallback(async (qaId: string) => {
    const url = buildQuestionShareUrl(window.location.origin, window.location.pathname, qaId);

    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // 非安全上下文没有 Clipboard API，退回 textarea + execCommand
      const textarea = document.createElement("textarea");
      textarea.value = url;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }

    window.history.replaceState(null, "", questionHash(qaId));
    setExpanded((prev) => {
      if (prev.has(qaId)) return prev;
      const next = new Set(prev);
      next.add(qaId);
      return next;
    });
    setCopiedId(qaId);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopiedId(null), 1600);
  }, []);

  // 滚动对齐的补正定时器：正文图片是 loading="lazy" 且没有固定高度，
  // 跳转后上方图片陆续撑开会把目标推走，所以对齐后的一小段时间内再滚几次。
  const alignTimers = useRef<number[]>([]);

  const clearAlignTimers = useCallback(() => {
    alignTimers.current.forEach((timer) => window.clearTimeout(timer));
    alignTimers.current = [];
  }, []);

  const alignToQa = useCallback(
    (el: HTMLElement, behavior: ScrollBehavior) => {
      clearAlignTimers();
      el.scrollIntoView({ behavior, block: "start" });
      alignTimers.current = [150, 400, 900, 1600, 2600].map((delay) =>
        window.setTimeout(() => {
          el.scrollIntoView({ block: "start" });
        }, delay),
      );
    },
    [clearAlignTimers],
  );

  // 用户自己开始滚动后，停止补正，避免把页面抢回去
  useEffect(() => {
    const cancelAlign = () => clearAlignTimers();
    window.addEventListener("wheel", cancelAlign, { passive: true });
    window.addEventListener("touchstart", cancelAlign, { passive: true });
    window.addEventListener("keydown", cancelAlign);
    return () => {
      window.removeEventListener("wheel", cancelAlign);
      window.removeEventListener("touchstart", cancelAlign);
      window.removeEventListener("keydown", cancelAlign);
      clearAlignTimers();
    };
  }, [clearAlignTimers]);

  // 分享链接直达：#q37 打开后展开该条并滚到它
  useEffect(() => {
    const jumpToHash = () => {
      const qaId = parseQuestionHash(window.location.hash);
      if (!qaId) return;
      const el = qaRefs.current.get(qaId);
      if (!el) return;
      setExpanded((prev) => {
        if (prev.has(qaId)) return prev;
        const next = new Set(prev);
        next.add(qaId);
        return next;
      });
      window.requestAnimationFrame(() => alignToQa(el, "auto"));
    };

    jumpToHash();
    window.addEventListener("hashchange", jumpToHash);
    return () => window.removeEventListener("hashchange", jumpToHash);
  }, [alignToQa]);

  const scrollToQA = useCallback(
    (qaId: string) => {
      const el = qaRefs.current.get(qaId);
      if (!el) return;
      // Expand the Q&A if it's collapsed
      setExpanded((prev) => {
        if (prev.has(qaId)) return prev;
        const next = new Set(prev);
        next.add(qaId);
        return next;
      });
      alignToQa(el, "smooth");
    },
    [alignToQa],
  );

  // Expand / collapse all
  const allExpanded = expanded.size === allIds.length;
  const toggleAll = useCallback(() => {
    setExpanded(allExpanded ? new Set() : new Set(allIds));
  }, [allExpanded, allIds]);

  // ── Draggable divider ──
  const [sidebarWidth, setSidebarWidth] = useState(340); // px
  const [isDragging, setIsDragging] = useState(false);
  const dragStartX = useRef(0);
  const dragStartWidth = useRef(0);

  const onDividerMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setIsDragging(true);
      dragStartX.current = e.clientX;
      dragStartWidth.current = sidebarWidth;
    },
    [sidebarWidth],
  );

  useEffect(() => {
    if (!isDragging) return;

    const onMouseMove = (e: MouseEvent) => {
      const delta = e.clientX - dragStartX.current;
      const next = Math.min(400, Math.max(160, dragStartWidth.current + delta));
      setSidebarWidth(next);
    };

    const onMouseUp = () => setIsDragging(false);

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
    return () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    };
  }, [isDragging]);

  return (
    <>
      {/* ── Mobile TOC (outside the neo box, sticky) ── */}
      <div className="sticky top-20 z-10 mb-4 overflow-x-auto pb-2 lg:hidden">
        <div className="flex gap-1.5">
          {visibleCategories.map((cat) => (
            <button
              key={cat.key}
              type="button"
              onClick={() => scrollToCategory(cat.key)}
              className={`shrink-0 border-[3px] border-black px-3 py-1.5 text-[11px] font-black uppercase tracking-[0.08em] text-black shadow-[2px_2px_0px_0px_#000] transition active:translate-x-[1px] active:translate-y-[1px] active:shadow-none ${
                activeCategory === cat.key
                  ? "bg-[var(--neo-accent)]"
                  : "bg-white"
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Neo box: TOC | divider | content ── */}
      <div
        className="flex border-4 border-black shadow-[6px_6px_0px_0px_#000]"
        style={{ background: "var(--neo-panel)" }}
      >
        {/* Desktop Sidebar TOC */}
        <aside
          className="hidden shrink-0 lg:block"
          style={{ width: `${sidebarWidth}px` }}
        >
          <nav className="sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto p-3">
            <p className="mb-2 text-xs font-black uppercase tracking-[0.2em] text-black/40">
              目录
            </p>
            {visibleCategories.map((cat) => {
              const isTocOpen = isSearching || tocExpanded.has(cat.key);
              return (
                <div key={cat.key} className="mb-2">
                  <div
                    className={`flex w-full items-center gap-2 border-l-[3px] py-0.5 pl-2 transition ${
                      activeCategory === cat.key
                        ? "border-black"
                        : "border-transparent hover:border-black/20"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setTocExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(cat.key)) next.delete(cat.key);
                          else next.add(cat.key);
                          return next;
                        })
                      }
                      className="shrink-0 rounded p-0.5 text-black/40 hover:bg-black/10 hover:text-black"
                      aria-label={isTocOpen ? "收起" : "展开"}
                    >
                      <ChevronDown
                        className={`size-3.5 transition-transform ${
                          isTocOpen ? "rotate-0" : "-rotate-90"
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => scrollToCategory(cat.key)}
                      className={`text-left text-sm font-black transition ${
                        activeCategory === cat.key
                          ? "text-black"
                          : "text-black/60 hover:text-black"
                      }`}
                    >
                      {cat.label}
                    </button>
                  </div>
                  {isTocOpen && (
                    <div className="ml-4 mt-0.5 space-y-0">
                      {cat.questions.map((qa) => (
                        <button
                          key={qa.id}
                          type="button"
                          onClick={() => scrollToQA(qa.id)}
                          className="block w-full truncate py-0.5 pl-1.5 text-left text-xs font-medium text-black/40 transition hover:text-black/70"
                          title={`${qa.id} · ${qa.title}`}
                        >
                          {qa.id} · {qa.title}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </aside>

        {/* Draggable divider (desktop) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整宽度"
          onMouseDown={onDividerMouseDown}
          className={`hidden w-2 shrink-0 cursor-col-resize border-r-4 border-black transition-colors lg:block ${
            isDragging ? "bg-[var(--neo-accent)]" : "hover:bg-black/5"
          }`}
        />

        {/* Content Area */}
        <div ref={contentRef} className="min-w-0 flex-1 p-5">
          {/* Search + expand / collapse all bar */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 basis-48">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-black/50" />
              <input
                type="text"
                inputMode="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.currentTarget.blur();
                    setQuery("");
                  }
                }}
                placeholder="搜索问题，如「闪退」「贴图」「白名单」"
                aria-label="搜索问题"
                className="w-full border-[2px] border-black bg-white py-1 pl-7 pr-7 text-xs font-bold text-black outline-none placeholder:font-medium placeholder:text-black/35 focus:bg-[var(--neo-accent)]/15"
              />
              {query && (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label="清空搜索"
                  className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-black/50 transition hover:text-black"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            {isSearching ? (
              <span
                aria-live="polite"
                className="shrink-0 text-[11px] font-black text-black/55"
              >
                找到 {matchCount} 条
              </span>
            ) : (
              <button
                type="button"
                onClick={toggleAll}
                className="inline-flex items-center gap-1 border-[2px] border-black px-2.5 py-1 text-[11px] font-black text-black transition hover:bg-[var(--neo-accent)]"
              >
                <ChevronDown
                  className={`size-3 transition-transform ${
                    allExpanded ? "rotate-0" : "-rotate-90"
                  }`}
                />
                {allExpanded ? "全部收起" : "全部展开"}
              </button>
            )}
          </div>

          {visibleCategories.map((cat, catIdx) => (
            <div
              key={cat.key}
              ref={(el) => {
                if (el) categoryRefs.current.set(cat.key, el);
                else categoryRefs.current.delete(cat.key);
              }}
              data-cat-key={cat.key}
              className={`scroll-mt-32 ${catIdx > 0 ? "mt-6" : ""}`}
            >
              {/* Category heading */}
              <h2 className="text-lg font-black text-black">
                {cat.label}
                {isSearching && (
                  <span className="ml-2 text-xs font-bold text-black/40">
                    {cat.questions.length} 条
                  </span>
                )}
              </h2>
              {/* Divider */}
              <div className="mt-1.5 border-t-4 border-black" />

              {/* Q&A items */}
              <div className="mt-2">
                {cat.questions.map((qa) => {
                  // 搜索时强制展开命中的条目，让用户直接看到答案
                  const isOpen = isSearching || expanded.has(qa.id);
                  // 标题没命中、只有正文命中时，补一行上下文摘要
                  const snippet =
                    isSearching && !qa.title.toLowerCase().includes(normalizedQuery)
                      ? buildSnippet(qa.markdown, normalizedQuery)
                      : null;
                  return (
                    <div
                      key={qa.id}
                      id={questionHash(qa.id).slice(1)}
                      ref={(el) => {
                        if (el) qaRefs.current.set(qa.id, el);
                        else qaRefs.current.delete(qa.id);
                      }}
                      className="scroll-mt-28"
                    >
                      {/* Q&A header — 点标题展开/折叠，右侧按钮复制直达链接 */}
                      <div className="flex items-center gap-1">
                        {isSearching ? (
                          <div className="flex min-w-0 flex-1 items-center gap-2 py-2">
                            <ChevronDown className="size-3.5 shrink-0 text-black/50" />
                            <span className="min-w-0 text-sm font-black text-black">
                              {qa.id} · <Highlighted text={qa.title} query={query} />
                            </span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => toggleQA(qa.id)}
                            aria-expanded={isOpen}
                            className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left transition hover:bg-black/5"
                          >
                            <ChevronDown
                              className={`size-3.5 shrink-0 text-black/50 transition-transform ${
                                isOpen ? "rotate-0" : "-rotate-90"
                              }`}
                            />
                            <span className="text-sm font-black text-black">
                              {qa.id} · {qa.title}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void shareQa(qa.id)}
                          aria-label={`复制 ${qa.id} 的分享链接`}
                          title="复制这一条的分享链接"
                          className={`inline-flex shrink-0 items-center gap-1 border-[2px] border-black px-1.5 py-0.5 text-[10px] font-black text-black transition hover:bg-[var(--neo-accent)] ${
                            copiedId === qa.id
                              ? "bg-[var(--neo-accent)]"
                              : "bg-white"
                          }`}
                        >
                          {copiedId === qa.id ? (
                            <Check className="size-3" />
                          ) : (
                            <Share2 className="size-3" />
                          )}
                          {copiedId === qa.id ? "已复制" : "分享"}
                        </button>
                      </div>

                      {/* 正文命中时的上下文摘要 */}
                      {snippet && (
                        <p className="mb-1 pl-5 pr-2 text-xs font-medium leading-5 text-black/55">
                          <Highlighted text={snippet} query={query} />
                        </p>
                      )}

                      {/* Q&A body — collapsible */}
                      {isOpen && (
                        <div className="pb-3 pl-5">
                          <div className="space-y-1 text-sm leading-7 text-black/80">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={markdownComponents}
                            >
                              {qa.markdown}
                            </ReactMarkdown>
                          </div>
                        </div>
                      )}

                      {/* Subtle divider between Q&A items */}
                      <div className="border-t border-black/10" />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {/* 搜索无结果 */}
          {isSearching && matchCount === 0 && (
            <div className="border-[3px] border-dashed border-black/25 px-4 py-12 text-center">
              <p className="text-sm font-black text-black/60">
                没有找到包含「{query.trim()}」的问题
              </p>
              <p className="mt-1 text-xs font-bold text-black/40">
                换个关键词试试，比如「解压」「白名单」「DX12」
              </p>
              <button
                type="button"
                onClick={clearSearch}
                className="mt-3 inline-flex items-center gap-1 border-[2px] border-black bg-white px-2.5 py-1 text-[11px] font-black text-black shadow-[2px_2px_0px_0px_#000] transition hover:bg-[var(--neo-accent)] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none"
              >
                <X className="size-3" />
                清空搜索
              </button>
            </div>
          )}

          {/* Bottom spacing */}
          <div className="h-4" />
        </div>
      </div>
    </>
  );
}
