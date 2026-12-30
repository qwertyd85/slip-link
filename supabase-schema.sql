-- SlipLink · Supabase 建表 / 升级脚本
-- 在 Supabase 控制台 → SQL Editor 中整段执行一次即可（旧版表也可以直接重跑）
create table if not exists links (
  code       text primary key,
  url        text not null,
  created_at timestamptz not null default now(),
  note       text,
  enabled    boolean not null default true,
  expires_at timestamptz,
  pwd_hash   text
);

create table if not exists clicks (
  id       bigint generated always as identity primary key,
  code     text not null,
  ts       timestamptz not null default now(),
  referrer text,
  ua       text,
  lang     text,
  screen   text
);

create index if not exists clicks_code_ts_idx on clicks (code, ts desc);

-- 从旧版升级：如果已经建过 links 表，补上新增的列
alter table links add column if not exists note text;
alter table links add column if not exists enabled boolean not null default true;
alter table links add column if not exists expires_at timestamptz;
alter table links add column if not exists pwd_hash text;

-- 演示用开放策略：生产环境请改成登录用户才能读写
alter table links  enable row level security;
alter table clicks enable row level security;

drop policy if exists "public read links" on links;
create policy "public read links"   on links  for select using (true);
drop policy if exists "public insert links" on links;
create policy "public insert links" on links  for insert with check (true);
drop policy if exists "public update links" on links;
create policy "public update links" on links  for update using (true) with check (true);
drop policy if exists "public delete links" on links;
create policy "public delete links" on links  for delete using (true);

drop policy if exists "public read clicks" on clicks;
create policy "public read clicks"   on clicks for select using (true);
drop policy if exists "public insert clicks" on clicks;
create policy "public insert clicks" on clicks for insert with check (true);
drop policy if exists "public delete clicks" on clicks;
create policy "public delete clicks" on clicks for delete using (true);

-- 表权限：新版项目不再自动给 anon 授权，缺这段会报
-- 42501 permission denied for table links
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on links  to anon, authenticated;
grant select, insert, delete on clicks to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
