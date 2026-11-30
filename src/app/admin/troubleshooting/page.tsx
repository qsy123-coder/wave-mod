import { AlertTriangle, ClipboardList } from "lucide-react";

import { MotionReveal } from "@/components/layout/motion-reveal";
import { troubleshootingConfig } from "@/features/troubleshooting/troubleshooting-config";
import { getTroubleshootingAdminData } from "@/features/troubleshooting/data";
import { TroubleshootingAdminClient } from "@/features/troubleshooting-admin/components/troubleshooting-admin-client";

/**
 * 后台「问题解答」管理。
 *
 * 读库用 getTroubleshootingAdminData（不走缓存）；建表 SQL 未执行时显示提示，
 * 而不是整页 500 —— 部署顺序（先建表 + 种子，再上代码）出错时不至于摸不着头脑。
 */
export const dynamic = "force-dynamic";

export default async function AdminTroubleshootingPage() {
  const { entries, ready, error } = await getTroubleshootingAdminData();

  const categories = troubleshootingConfig.categories
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((cat) => ({ key: cat.key, label: cat.label }));

  return (
    <div className="mx-auto flex w-full max-w-[105rem] flex-col gap-6 px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
      <MotionReveal delay={0.04} rotate={-1}>
        <section
          className="inline-flex items-center gap-3 border-4 border-black px-5 py-4 shadow-[8px_8px_0px_0px_#000]"
          style={{ background: "var(--neo-secondary)" }}
        >
          <ClipboardList className="size-6" />
          <div>
            <p className="neo-label text-black/60">Admin Troubleshooting</p>
            <h1 className="mt-1 text-4xl font-black text-black">问题解答管理</h1>
          </div>
        </section>
      </MotionReveal>

      {ready ? (
        <TroubleshootingAdminClient categories={categories} initialEntries={entries} />
      ) : (
        <section className="border-4 border-black bg-[#ffb5c3] p-6 shadow-[6px_6px_0px_0px_#000]">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 shrink-0" />
            <div className="text-sm font-bold leading-7 text-black">
              <p className="text-base font-black">数据表还没建好，编辑器不可用。</p>
              <p className="mt-1">
                请先对生产库执行 <code className="border-2 border-black bg-white px-1">supabase/add_troubleshooting_entries.sql</code>
                ，再运行 <code className="border-2 border-black bg-white px-1">node scripts/seed-troubleshooting.mjs</code> 导入现有内容。
              </p>
              {error ? (
                <p className="mt-2 border-2 border-black bg-white/70 px-2 py-1 font-mono text-xs">{error}</p>
              ) : null}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
