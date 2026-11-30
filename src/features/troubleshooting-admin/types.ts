import { z } from "zod";

import { troubleshootingConfig } from "@/features/troubleshooting/troubleshooting-config";

/** 分类 key 的合法集合：以后加分类只改 troubleshooting-config.ts，这里自动跟随 */
export const TROUBLESHOOTING_CATEGORY_KEYS = troubleshootingConfig.categories.map((cat) => cat.key);

/** 数据库行（snake_case 与库表一致，避免每层各转一遍） */
export type TroubleshootingEntryRow = {
  id: string;
  category_key: string;
  question_no: number;
  title: string;
  body_md: string;
  is_published: boolean;
  created_at: string;
  updated_at: string;
};

/**
 * 后台编辑器提交的输入。
 *
 * 题号 Qn 是全站唯一标识（锚点 #q12、分享链接都靠它），所以既不能为空、
 * 也不能与别的条目重复 —— 唯一性由库里的唯一索引兜底，这里只做范围校验。
 */
export const troubleshootingEntryInputSchema = z.object({
  id: z.uuid("条目 id 无效").optional(),
  categoryKey: z
    .string()
    .min(1, "请选择分类")
    .refine((value) => TROUBLESHOOTING_CATEGORY_KEYS.includes(value), "分类不存在"),
  questionNo: z
    .number({ error: "题号必须是数字" })
    .int("题号必须是整数")
    .min(1, "题号最小为 1")
    .max(9999, "题号最大为 9999"),
  title: z.string().trim().min(1, "标题不能为空").max(200, "标题最多 200 字"),
  // 200k 足够放几十张图的说明；上限只防误粘贴整页二进制
  bodyMd: z.string().max(200_000, "正文过长（上限 200,000 字）"),
  isPublished: z.boolean(),
});

export type TroubleshootingEntryInput = z.infer<typeof troubleshootingEntryInputSchema>;
