/**
 * 把 content/troubleshooting/*.md 导入 public.troubleshooting_entries。
 *
 * 用法：
 *   node scripts/seed-troubleshooting.mjs            # 只在表为空时导入
 *   node scripts/seed-troubleshooting.mjs --force    # 已有数据时补插缺失题号（不覆盖已有条目）
 *   node scripts/seed-troubleshooting.mjs --dry-run  # 只打印会导入多少条
 *
 * 为什么默认只灌空表：后台开始编辑之后，种子脚本不该把「管理员删掉的题」再塞回来。
 * --force 用 `on conflict (question_no) do nothing`，只补缺、不覆盖正文。
 *
 * 前置：先执行 supabase/add_troubleshooting_entries.sql。
 *
 * ⚠️ 分类映射与 src/features/troubleshooting/troubleshooting-config.ts 必须一致。
 * scripts 读不了 TS，只能手抄这一份；加/改分类时两边一起改。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { config } from "dotenv";

import { dollarQuote, psqlJson } from "./psql-db.mjs";

config({ path: resolve(process.cwd(), ".env"), override: true });
config({ path: resolve(process.cwd(), ".env.local"), override: true });

const CATEGORY_FILES = [
  { key: "installation", mdFile: "01-installation.md" },
  { key: "crashes", mdFile: "02-crashes.md" },
  { key: "models", mdFile: "03-models.md" },
  { key: "loading", mdFile: "04-loading.md" },
  { key: "management", mdFile: "05-management.md" },
  { key: "performance", mdFile: "06-performance.md" },
];

const isDryRun = process.argv.includes("--dry-run");
const force = process.argv.includes("--force");

const QUESTION_SPLIT_RE = /^## (?=Q\d+)/m;
const QUESTION_HEADER_RE = /^(Q\d+)\s*·\s*(.+)$/m;

function parseMarkdown(md) {
  const items = [];
  for (const part of md.split(QUESTION_SPLIT_RE)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const header = trimmed.match(QUESTION_HEADER_RE);
    if (!header) continue;
    const questionNo = Number(header[1].slice(1));
    if (!Number.isInteger(questionNo) || questionNo <= 0) continue;
    items.push({
      body_md: trimmed.slice(header[0].length).trim(),
      question_no: questionNo,
      title: header[2].trim(),
    });
  }
  return items;
}

const rows = [];
for (const { key, mdFile } of CATEGORY_FILES) {
  const filePath = resolve(process.cwd(), "content", "troubleshooting", mdFile);
  const md = readFileSync(filePath, "utf8");
  for (const item of parseMarkdown(md)) {
    rows.push({ ...item, category_key: key });
  }
}

const duplicates = rows.map((r) => r.question_no).filter((n, i, arr) => arr.indexOf(n) !== i);
if (duplicates.length > 0) {
  console.error(`❌ 源文件里题号重复：Q${[...new Set(duplicates)].join(", Q")}`);
  process.exit(1);
}

console.log(`解析到 ${rows.length} 条（${CATEGORY_FILES.length} 个分类）`);
if (isDryRun) {
  for (const r of rows) console.log(`  Q${r.question_no} [${r.category_key}] ${r.title}`);
  process.exit(0);
}

let existing;
try {
  const out = await psqlJson(`select json_build_object('n', count(*))::text from public.troubleshooting_entries;`);
  existing = Number(out?.n ?? 0);
} catch (error) {
  console.error("❌ 读取 public.troubleshooting_entries 失败，先执行 supabase/add_troubleshooting_entries.sql");
  console.error(`   ${error.message}`);
  process.exit(1);
}

if (existing > 0 && !force) {
  console.log(`表内已有 ${existing} 条，跳过导入（加 --force 只补插缺失题号）。`);
  process.exit(0);
}

const payload = rows.map((r) => ({
  body_md: r.body_md,
  category_key: r.category_key,
  question_no: r.question_no,
  title: r.title,
}));

const sql = `
with data as (
  select *
    from json_to_recordset(${dollarQuote(JSON.stringify(payload))}::json) as x(
      category_key text, question_no int, title text, body_md text
    )
), ins as (
  insert into public.troubleshooting_entries (category_key, question_no, title, body_md)
  select category_key, question_no, title, body_md from data
  on conflict (question_no) do nothing
  returning question_no
)
select json_build_object('inserted', (select count(*) from ins))::text;
`;

const result = await psqlJson(sql);

// 同一条语句里的 SELECT 看不到 CTE 里刚插入的行（同一个快照），所以另查一次总数
const totalRow = await psqlJson(
  `select json_build_object('n', count(*))::text from public.troubleshooting_entries;`,
);
console.log(`✅ 写入 ${result?.inserted ?? 0} 条，表内现有 ${totalRow?.n ?? "?"} 条。`);
