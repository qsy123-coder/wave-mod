import { troubleshootingConfig } from "@/features/troubleshooting/troubleshooting-config";
import { getTroubleshootingCategories } from "@/features/troubleshooting/data";
import { TroubleshootingContent } from "@/features/troubleshooting/components/troubleshooting-content";

/**
 * 内容来自库表（后台 /admin/troubleshooting 可编辑），库不可用时回退到
 * `content/troubleshooting/*.md`。读路径带 unstable_cache + tag（见 data.ts），
 * 后台保存后立即失效，页面本身仍可被预渲染。
 */
export async function generateMetadata() {
  const categories = await getTroubleshootingCategories();
  const total = categories.reduce((sum, category) => sum + category.questionCount, 0);

  return {
    title: "问题解答 — 常见问题排查指南",
    description: `安装失败、闪退、贴图错误、资源不生效？查看 ${total} 个常见问题及解决方法，持续更新。`,
  };
}

export default async function TroubleshootingPage() {
  const categories = await getTroubleshootingCategories();

  return (
    <div className="py-6 lg:py-8">
      {/* Yellow header card + neo panel merged together */}
      <section
        className="border-4 border-b-0 border-black px-4 py-2.5 shadow-[6px_6px_0px_0px_#000]"
        style={{ background: "var(--neo-panel)" }}
      >
        <p className="text-xs font-black uppercase tracking-[0.16em] text-black/60">
          {troubleshootingConfig.subtitle}
        </p>
        <h1 className="mt-1 text-2xl font-black text-black">
          📋 {troubleshootingConfig.title}
        </h1>
      </section>

      <TroubleshootingContent categories={categories} />
    </div>
  );
}
