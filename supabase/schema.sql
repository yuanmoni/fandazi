-- ============================================================================
-- 饭搭子 · Supabase 数据库初始化脚本
-- 在 Supabase Dashboard → SQL Editor 中整段执行（可重复执行）。
-- 设计目标：
--   1. 单行 JSONB 保存一个用户的完整数据快照，最大程度复用原站数据结构；
--   2. version 由数据库触发器强制递增，前端无法伪造，用于乐观锁；
--   3. RLS 四个动作分别授权，每个用户只能访问自己的数据；
--   4. 不授予 anon 任何表权限；service_role 不进入前端。
-- ============================================================================

-- 说明：不需要 pgcrypto；主键与版本号都由应用/触发器生成。
-- 如果你的项目还想用 gen_random_uuid()，可自行取消下一行注释（Supabase 默认已启用）。
-- create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. 用户数据表
-- ----------------------------------------------------------------------------
create table if not exists public.fandazi_data (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  data           jsonb not null default '{"schema":1,"dishes":[],"stats":{},"history":[],"settings":{"historyView":"day"}}'::jsonb,
  version        bigint not null default 1,
  schema_version integer not null default 1,
  device_id      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint fandazi_data_version_positive check (version > 0),
  constraint fandazi_data_is_object check (jsonb_typeof(data) = 'object'),
  constraint fandazi_data_schema_positive check (schema_version > 0),
  constraint fandazi_data_size check (pg_column_size(data) <= 4194304)
);

comment on table public.fandazi_data is '饭搭子：每个用户一行完整数据快照（dishes/stats/history/settings）';
comment on column public.fandazi_data.data is 'JSONB 快照，结构见 docs/01-audit-and-plan.md';
comment on column public.fandazi_data.version is '乐观锁版本号，由触发器递增';
comment on column public.fandazi_data.device_id is '最后写入的设备标识，仅用于冲突提示';

-- ----------------------------------------------------------------------------
-- 2. 写入触发器：强制 user_id、强制 version+1、刷新 updated_at
--    - INSERT 时忽略客户端伪造的 user_id（有登录态时一律取 auth.uid()）
--    - UPDATE 时版本只能 +1，客户端传什么 version 都不作数
-- ----------------------------------------------------------------------------
create or replace function public.fandazi_data_before_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.user_id := auth.uid();
    end if;
    if new.user_id is null then
      raise exception 'fandazi_data.user_id is required';
    end if;
    new.version := 1;
    new.schema_version := coalesce(nullif(new.schema_version, 0), 1);
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE：身份与版本不可由客户端指定
  new.user_id := old.user_id;
  new.created_at := old.created_at;
  new.version := old.version + 1;
  new.updated_at := now();
  new.schema_version := coalesce(nullif(new.schema_version, 0), old.schema_version);
  return new;
end;
$$;

drop trigger if exists trg_fandazi_data_before_write on public.fandazi_data;
create trigger trg_fandazi_data_before_write
  before insert or update on public.fandazi_data
  for each row execute function public.fandazi_data_before_write();

-- ----------------------------------------------------------------------------
-- 3. RLS：启用 + 强制，四个动作分别建策略
-- ----------------------------------------------------------------------------
alter table public.fandazi_data enable row level security;
alter table public.fandazi_data force row level security;

drop policy if exists fandazi_data_select_own on public.fandazi_data;
create policy fandazi_data_select_own
  on public.fandazi_data for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists fandazi_data_insert_own on public.fandazi_data;
create policy fandazi_data_insert_own
  on public.fandazi_data for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists fandazi_data_update_own on public.fandazi_data;
create policy fandazi_data_update_own
  on public.fandazi_data for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists fandazi_data_delete_own on public.fandazi_data;
create policy fandazi_data_delete_own
  on public.fandazi_data for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- ----------------------------------------------------------------------------
-- 4. 权限：回收 anon / public，仅给 authenticated 四类 DML
-- ----------------------------------------------------------------------------
revoke all on table public.fandazi_data from public;
revoke all on table public.fandazi_data from anon;
revoke all on table public.fandazi_data from authenticated;

grant select, insert, update, delete on table public.fandazi_data to authenticated;

revoke all on function public.fandazi_data_before_write() from public;
revoke all on function public.fandazi_data_before_write() from anon;
revoke all on function public.fandazi_data_before_write() from authenticated;

-- ----------------------------------------------------------------------------
-- 5. 自检（执行后应看到 rls_enabled = true, rls_forced = true, 4 条策略）
-- ----------------------------------------------------------------------------
-- select relrowsecurity as rls_enabled, relforcerowsecurity as rls_forced
--   from pg_class where oid = 'public.fandazi_data'::regclass;
-- select polname, cmd from pg_policies
--   where schemaname = 'public' and tablename = 'fandazi_data' order by polname;
