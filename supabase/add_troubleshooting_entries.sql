-- ============================================================
-- 问题解答（/troubleshooting）后台可编辑化
-- ============================================================
-- 前台原本直接读 content/troubleshooting/*.md（构建期静态化，改内容要重新部署）。
-- 改成库表后，后台 /admin/troubleshooting 可增删改，正文仍是 Markdown（图片就是
-- 标准 ![](url) 语法），前台把同一张表重新拼成 Markdown 喂给现有渲染组件。
--
-- 题号 Qn 是全站唯一标识（锚点 / 分享链接都靠它），所以 question_no 建唯一索引；
-- 后台保存时撞号会拿到唯一的 23505 错误，转成「题号已被占用」提示。
--
-- 不启用 RLS：应用以表 owner 身份直连 Postgres（与 mods / tutorial_* 的写路径一致），
-- RLS 开了却没有 policy 只会让读写静默返回 0 行。
-- ============================================================

create table if not exists public.troubleshooting_entries (
  id uuid primary key default gen_random_uuid(),
  category_key text not null,
  question_no integer not null check (question_no > 0),
  title text not null,
  body_md text not null default '',
  is_published boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create unique index if not exists troubleshooting_entries_question_no_key
  on public.troubleshooting_entries (question_no);

create index if not exists troubleshooting_entries_category_idx
  on public.troubleshooting_entries (category_key, question_no);

drop trigger if exists troubleshooting_entries_set_updated_at on public.troubleshooting_entries;
create trigger troubleshooting_entries_set_updated_at
  before update on public.troubleshooting_entries
  for each row execute function public.set_updated_at();
