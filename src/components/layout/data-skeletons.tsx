import { MotionReveal } from "@/components/layout/motion-reveal";

export function SkeletonBar({ className }: { className: string }) {
  return <div className={`animate-pulse border-4 border-black bg-white/80 ${className}`} />;
}

export function FeaturedCarouselSkeleton() {
  return (
    <MotionReveal delay={0.14} y={32} rotate={2}>
      <div className="neo-card-lg relative rotate-2 p-3" style={{ background: "var(--neo-panel)" }}>
        <div className="relative overflow-hidden border-4 border-black bg-black">
          <div className="h-[31.25rem] w-full animate-pulse bg-[var(--neo-muted)] md:h-[35rem]" />
          <div className="absolute left-3 top-3 flex gap-2">
            <SkeletonBar className="h-7 w-20" />
            <SkeletonBar className="h-7 w-16 rotate-2" />
          </div>
          <div className="absolute right-3 top-3 h-12 w-16 rotate-2 animate-pulse border-4 border-black bg-[var(--neo-secondary)] shadow-[4px_4px_0px_0px_#000]" />
          <div className="absolute inset-x-0 bottom-0 space-y-3 px-4 pb-4 pt-24">
            <SkeletonBar className="h-4 w-24" />
            <SkeletonBar className="h-10 w-2/3" />
            <SkeletonBar className="h-4 w-full" />
            <SkeletonBar className="h-4 w-3/5" />
            <div className="flex gap-2">
              <SkeletonBar className="h-8 w-20 bg-white/90" />
              <SkeletonBar className="h-8 w-20 bg-white/90" />
            </div>
            <div className="absolute bottom-4 right-4 h-8 w-28 animate-pulse rounded-full border-2 border-white/70 bg-white/20" />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex gap-1.5">
              <SkeletonBar className="h-2.5 w-12 bg-[var(--neo-accent)]" />
              <SkeletonBar className="h-2.5 w-6" />
              <SkeletonBar className="h-2.5 w-6" />
            </div>
            <SkeletonBar className="h-8 w-28" />
          </div>
          <SkeletonBar className="h-9 w-24 bg-[var(--neo-secondary)]" />
        </div>
      </div>
    </MotionReveal>
  );
}

/**
 * 单个 mod 卡片骨架 — 用于瀑布流/网格占位。
 *
 * 三种定尺寸方式，按调用场景选：
 *   - 默认：`aspectClass`（Tailwind 静态类），网格/首屏骨架用；
 *   - `aspectRatio`：内联 `aspect-ratio`，Tailwind 生成不了动态比例时用；
 *   - `fillHeight`：**撑满外层给定的高度**。瀑布流里占位卡是按
 *     `masonryCardHeight()` 算好坐标绝对定位的，高度必须与那个数字一致 ——
 *     用 aspect-ratio 自己长高的话，图片区 + 标题条的总高比预留值多出五六十像素，
 *     每张都往下溢出，同一个列里的占位卡就会**层层叠在一起**（2026-10-27 实测）。
 */
export function ModCardSkeleton({
  aspectClass = "aspect-[4/5]",
  aspectRatio,
  fillHeight = false,
}: {
  aspectClass?: string;
  aspectRatio?: number;
  fillHeight?: boolean;
}) {
  // 手机端卡片只留预览图（名称与收藏都收进详情页，见 ModCard），骨架也跟着不画文字条
  const footer = (
    <div className="shrink-0 space-y-2 px-1 pb-1 pt-3 text-black max-md:hidden">
      <SkeletonBar className="h-6 w-3/4" />
      <div className="flex gap-2">
        <SkeletonBar className="h-3 w-12" />
        <SkeletonBar className="h-3 w-10" />
      </div>
    </div>
  );

  if (fillHeight) {
    return (
      <article className="neo-card neo-card-lift flex h-full flex-col bg-[var(--neo-panel)] p-2.5">
        <div className="relative min-h-0 flex-1 overflow-hidden border-4 border-black bg-black">
          <div className="size-full animate-pulse bg-[var(--neo-muted)]" />
          <div className="absolute left-2 top-2 flex gap-1">
            <SkeletonBar className="h-6 w-14 bg-[var(--neo-secondary)]" />
            <SkeletonBar className="h-6 w-8 bg-[var(--neo-accent)]" />
          </div>
        </div>
        {footer}
      </article>
    );
  }

  return (
    <article className="neo-card neo-card-lift h-full bg-[var(--neo-panel)] p-2.5">
      <div className="relative overflow-hidden border-4 border-black bg-black">
        <div
          className={`w-full animate-pulse bg-[var(--neo-muted)] ${aspectRatio ? "" : aspectClass}`}
          style={aspectRatio ? { aspectRatio: String(aspectRatio) } : undefined}
        />
        <div className="absolute left-2 top-2 flex gap-1">
          <SkeletonBar className="h-6 w-14 bg-[var(--neo-secondary)]" />
          <SkeletonBar className="h-6 w-8 bg-[var(--neo-accent)]" />
        </div>
      </div>
      {footer}
    </article>
  );
}

/**
 * 瀑布流骨架卡片 — 随机高度，模拟真实瀑布流。
 *
 * ⚠️ 这五个比例**全是竖屏**。横屏为主的分类（绯雪等）必须由调用方传 `aspectRatio`
 * （该角色横屏封面的平均比例），否则骨架会画成一整版竖卡、与落下来的横屏大卡对不上
 * —— 这正是 2026-10-27 用户报的「骨架屏横竖屏不对」。
 */
const MASONRY_HEIGHTS = ["aspect-[3/4]", "aspect-[4/5]", "aspect-[5/6]", "aspect-[2/3]", "aspect-[3/5]"];

export function MasonryCardSkeleton({
  index,
  aspectRatio,
  fillHeight = false,
}: {
  index: number;
  aspectRatio?: number;
  fillHeight?: boolean;
}) {
  if (fillHeight) return <ModCardSkeleton fillHeight />;
  if (aspectRatio) return <ModCardSkeleton aspectRatio={aspectRatio} />;
  const aspect = MASONRY_HEIGHTS[index % MASONRY_HEIGHTS.length];
  return <ModCardSkeleton aspectClass={aspect} />;
}

export function ModGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {Array.from({ length: count }).map((_, index) => (
        <article key={index} className="neo-card h-full bg-[var(--neo-panel)] p-3">
          <div className="relative overflow-hidden border-4 border-black bg-black">
            <div className="aspect-[4/5] w-full animate-pulse bg-[var(--neo-muted)]" />
            <div className="absolute left-3 top-3 flex flex-wrap gap-2">
              <SkeletonBar className="h-8 w-20 bg-[var(--neo-secondary)]" />
              <SkeletonBar className="h-8 w-18 bg-[var(--neo-accent)]" />
            </div>
          </div>
          <div className="space-y-3 px-1 pb-1 pt-4 text-black">
            <SkeletonBar className="h-8 w-4/5" />
            <SkeletonBar className="h-4 w-full" />
            <SkeletonBar className="h-4 w-2/3" />
            <div className="flex flex-wrap gap-2">
              <SkeletonBar className="h-7 w-16" />
              <SkeletonBar className="h-7 w-20" />
              <SkeletonBar className="h-7 w-14" />
            </div>
            <div className="flex items-center justify-between border-t-4 border-black pt-3">
              <div className="flex gap-3">
                <SkeletonBar className="h-4 w-12" />
                <SkeletonBar className="h-4 w-12" />
              </div>
              <SkeletonBar className="h-4 w-20" />
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

/** 角色分类页专用骨架 — 侧边栏 + 工具栏 + 卡片网格 */
export function ModsPageSkeleton() {
  return (
    <div className="flex gap-6">
      {/* 侧边栏骨架 — 匹配 CharacterSidebar 样式，撑满高度 */}
      <div className="hidden w-[240px] shrink-0 flex-col lg:flex">
        <div className="flex flex-1 flex-col gap-2 overflow-hidden border-4 border-black bg-[var(--neo-panel)] p-3 shadow-[6px_6px_0px_0px_#000]">
          <SkeletonBar className="h-10 w-full shrink-0 bg-[var(--neo-accent)]" />
          <SkeletonBar className="h-10 w-full shrink-0 bg-white" />
          <SkeletonBar className="h-10 w-full shrink-0 bg-white" />
          <div className="my-1 shrink-0 border-t-4 border-black" />
          {Array.from({ length: 15 }).map((_, i) => (
            <SkeletonBar key={i} className={`h-10 w-full shrink-0 ${i % 3 === 0 ? "bg-[var(--neo-muted)]" : i % 3 === 1 ? "bg-[var(--neo-secondary)]" : "bg-white"}`} />
          ))}
        </div>
      </div>
      {/* 右侧骨架 — 工具栏 + 卡片 */}
      <div className="min-w-0 flex-1 space-y-4">
        <div className="flex flex-wrap items-center gap-2 border-4 border-black bg-[var(--neo-panel)] p-3 shadow-[6px_6px_0px_0px_#000]">
          <SkeletonBar className="h-10 w-16 bg-[var(--neo-secondary)]" />
          <SkeletonBar className="h-10 flex-1 bg-white" />
          <SkeletonBar className="h-10 w-14 bg-white" />
          <SkeletonBar className="h-10 w-14 bg-white" />
          <SkeletonBar className="h-10 w-14 bg-white" />
          <SkeletonBar className="h-10 w-14 bg-[var(--neo-accent)]" />
        </div>
        <ModGridSkeleton count={10} />
      </div>
    </div>
  );
}

export function ModDetailSkeleton() {
  return (
    <div className="grid gap-8 xl:grid-cols-[1.15fr_0.85fr] xl:items-start">
      <section className="space-y-5">
        <MotionReveal delay={0.08} y={28} rotate={-1}>
          <div className="neo-card-lg bg-[var(--neo-panel)] p-3">
            <div className="h-[480px] w-full animate-pulse border-4 border-black bg-[var(--neo-muted)] md:h-[620px]" />
          </div>
        </MotionReveal>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <MotionReveal key={index} delay={0.12 + index * 0.05} y={24} rotate={index % 2 === 0 ? 2 : -2}>
              <div className="neo-card bg-[var(--neo-panel)] p-2">
                <div className="h-52 w-full animate-pulse border-4 border-black bg-[var(--neo-muted)]" />
              </div>
            </MotionReveal>
          ))}
        </div>
      </section>

      <aside className="xl:sticky xl:top-24">
        <MotionReveal delay={0.12} y={28} rotate={1}>
          <div className="neo-card-lg bg-[var(--neo-panel)] p-6">
            <div className="space-y-6 text-black">
              <div className="flex flex-wrap gap-2">
                <SkeletonBar className="h-8 w-20 bg-[var(--neo-accent)]" />
                <SkeletonBar className="h-8 w-16 bg-[var(--neo-secondary)]" />
                <SkeletonBar className="h-8 w-20 bg-[var(--neo-muted)]" />
              </div>
              <div className="space-y-3">
                <SkeletonBar className="h-10 w-4/5" />
                <SkeletonBar className="h-4 w-full" />
                <SkeletonBar className="h-4 w-2/3" />
              </div>
              <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-1">
                <SkeletonBar className="h-14 w-full bg-[var(--neo-accent)]" />
                <SkeletonBar className="h-14 w-full bg-[var(--neo-secondary)]" />
                <SkeletonBar className="h-14 w-full" />
              </div>
              <div className="border-4 border-black bg-[var(--neo-secondary)] p-5 shadow-[8px_8px_0px_0px_#000]">
                <SkeletonBar className="h-5 w-32 bg-white" />
                <div className="mt-4 space-y-3">
                  <SkeletonBar className="h-4 w-full bg-white" />
                  <SkeletonBar className="h-4 w-5/6 bg-white" />
                  <SkeletonBar className="h-4 w-2/3 bg-white" />
                </div>
              </div>
            </div>
          </div>
        </MotionReveal>
      </aside>
    </div>
  );
}

export function AdminModsSkeleton() {
  return (
    <div className="grid gap-4">
      {Array.from({ length: 5 }).map((_, index) => (
        <MotionReveal key={index} delay={0.06 + index * 0.03} y={20} rotate={index % 2 === 0 ? -1 : 1}>
          <div className="neo-card bg-[var(--neo-panel)] p-4 text-black">
            <div className="grid gap-4 lg:grid-cols-[1.2fr_0.9fr_0.5fr_auto] lg:items-center">
              <div className="space-y-3">
                <SkeletonBar className="h-7 w-2/3" />
                <SkeletonBar className="h-4 w-full" />
              </div>
              <div className="flex flex-wrap gap-2">
                <SkeletonBar className="h-8 w-20 bg-[var(--neo-secondary)]" />
                <SkeletonBar className="h-8 w-16 bg-[var(--neo-accent)]" />
              </div>
              <SkeletonBar className="h-8 w-24 bg-[var(--neo-muted)]" />
              <div className="flex gap-2">
                <SkeletonBar className="h-10 w-20" />
                <SkeletonBar className="h-10 w-20 bg-[var(--neo-accent)]" />
              </div>
            </div>
          </div>
        </MotionReveal>
      ))}
    </div>
  );
}
