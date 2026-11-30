import type { Components } from "react-markdown";

import { COS_IMG_HERO, withCosImageTransform } from "@/lib/cos/shared";

/**
 * 问题解答正文的 Markdown 渲染样式。
 *
 * 前台页面与后台编辑器预览**必须共用这一份**：后台看到的效果就是访客看到的效果，
 * 两处各写一套的话，预览里正常的排版到前台会变样（正是「所见即所得」失效的来源）。
 */
export const troubleshootingMarkdownComponents: Partial<Components> = {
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
  // 正文里的图都是 md 里写死的 COS 完整 URL，此前走 react-markdown 的默认渲染 ——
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
