-- ============================================================================
-- EXAM OS — Supabase schema (PostgreSQL)
-- ============================================================================
-- 実行方法:
--   Supabase ダッシュボード → SQL Editor → このファイルの中身を貼り付けて Run
--
-- 設計方針:
--   * 1レコード = 1行。単一の巨大JSONを上書きしないので、ある端末の予定追加が
--     別端末のタスクや他の予定を上書き・消失させることはない。
--   * 主キーは (user_id, id)。id はクライアント生成のランダムID（text）。
--   * updated_at は必ずサーバー時刻（トリガー）で設定する。
--   * Row Level Security (RLS) を全テーブルで有効化し、auth.uid() = user_id の
--     行だけを閲覧・登録・更新・削除できるようにする。
--   * Supabase Realtime（postgres_changes）で全テーブルの変更を配信する。
--   * 何度実行しても安全なように、可能な箇所は IF NOT EXISTS / DROP ... IF EXISTS
--     で冪等にしている。
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------

-- 受験設定（入試日 examDate）— 1ユーザー1行
create table if not exists public.settings (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  exam_date  date,
  updated_at timestamptz not null default now()
);

-- カレンダーの予定（events）
create table if not exists public.events (
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id               text not null,
  title            text not null default '',
  date             date not null,
  time             text not null default '',
  category         text not null default '勉強',
  memo             text not null default '',
  source_school_id text, -- 志望校から自動生成された「入試」予定の紐付け
  updated_at       timestamptz not null default now(),
  primary key (user_id, id)
);

-- 学習タスク（tasks）
create table if not exists public.tasks (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  title      text not null default '',
  subject    text not null default '英語',
  minutes    integer not null default 0,
  date       date,
  done       boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 勉強時間の記録（sessions）
create table if not exists public.sessions (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  date       date not null,
  subject    text not null default '英語',
  title      text not null default '',
  minutes    integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 模試の点数・偏差値（exams）
create table if not exists public.exams (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  title      text not null default '',
  date       date not null,
  deviation  numeric not null default 0,
  scores     jsonb not null default '{}'::jsonb, -- 例: {"国語":72,"数学":65,...}
  memo       text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 志望校情報（schools）
create table if not exists public.schools (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  name       text not null default '',
  type       text not null default '',
  location   text not null default '',
  deviation  text not null default '', -- 目標偏差値（入力どおりの文字列。未入力を許容）
  current    text not null default '', -- 現在の偏差値
  exam_date  date,                     -- 入試日
  status     text not null default '検討中',
  memo       text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- 苦手単元・メモ（weaknesses）
create table if not exists public.weaknesses (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  title      text not null default '',
  subject    text not null default '数学',
  memo       text not null default '',
  date       date,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- ----------------------------------------------------------------------------
-- 2. Indexes
-- ----------------------------------------------------------------------------
create index if not exists events_user_date_idx     on public.events     (user_id, date);
create index if not exists tasks_user_date_idx      on public.tasks      (user_id, date);
create index if not exists sessions_user_date_idx   on public.sessions   (user_id, date);
create index if not exists exams_user_date_idx      on public.exams      (user_id, date);
create index if not exists schools_user_idx         on public.schools    (user_id);
create index if not exists weaknesses_user_idx      on public.weaknesses (user_id);

-- ----------------------------------------------------------------------------
-- 3. updated_at trigger (サーバー時刻を強制)
-- ----------------------------------------------------------------------------
create or replace function public.exam_os_set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists exam_os_set_updated_at on public.settings;
create trigger exam_os_set_updated_at
  before insert or update on public.settings
  for each row execute function public.exam_os_set_updated_at();

drop trigger if exists exam_os_set_updated_at on public.events;
create trigger exam_os_set_updated_at
  before insert or update on public.events
  for each row execute function public.exam_os_set_updated_at();

drop trigger if exists exam_os_set_updated_at on public.tasks;
create trigger exam_os_set_updated_at
  before insert or update on public.tasks
  for each row execute function public.exam_os_set_updated_at();

drop trigger if exists exam_os_set_updated_at on public.sessions;
create trigger exam_os_set_updated_at
  before insert or update on public.sessions
  for each row execute function public.exam_os_set_updated_at();

drop trigger if exists exam_os_set_updated_at on public.exams;
create trigger exam_os_set_updated_at
  before insert or update on public.exams
  for each row execute function public.exam_os_set_updated_at();

drop trigger if exists exam_os_set_updated_at on public.schools;
create trigger exam_os_set_updated_at
  before insert or update on public.schools
  for each row execute function public.exam_os_set_updated_at();

drop trigger if exists exam_os_set_updated_at on public.weaknesses;
create trigger exam_os_set_updated_at
  before insert or update on public.weaknesses
  for each row execute function public.exam_os_set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Row Level Security (RLS)
--    - 全テーブルで RLS 有効。ポリシーは authenticated ロールのみ。
--    - 未認証（anon）には一切のポリシーを与えないため、データアクセス不可。
-- ----------------------------------------------------------------------------
alter table public.settings   enable row level security;
alter table public.events     enable row level security;
alter table public.tasks      enable row level security;
alter table public.sessions   enable row level security;
alter table public.exams      enable row level security;
alter table public.schools    enable row level security;
alter table public.weaknesses enable row level security;

-- ---- settings ----
drop policy if exists "settings_select_own" on public.settings;
create policy "settings_select_own" on public.settings
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "settings_insert_own" on public.settings;
create policy "settings_insert_own" on public.settings
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "settings_update_own" on public.settings;
create policy "settings_update_own" on public.settings
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "settings_delete_own" on public.settings;
create policy "settings_delete_own" on public.settings
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---- events ----
drop policy if exists "events_select_own" on public.events;
create policy "events_select_own" on public.events
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "events_insert_own" on public.events;
create policy "events_insert_own" on public.events
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "events_update_own" on public.events;
create policy "events_update_own" on public.events
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "events_delete_own" on public.events;
create policy "events_delete_own" on public.events
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---- tasks ----
drop policy if exists "tasks_select_own" on public.tasks;
create policy "tasks_select_own" on public.tasks
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "tasks_insert_own" on public.tasks;
create policy "tasks_insert_own" on public.tasks
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "tasks_update_own" on public.tasks;
create policy "tasks_update_own" on public.tasks
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "tasks_delete_own" on public.tasks;
create policy "tasks_delete_own" on public.tasks
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---- sessions ----
drop policy if exists "sessions_select_own" on public.sessions;
create policy "sessions_select_own" on public.sessions
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "sessions_insert_own" on public.sessions;
create policy "sessions_insert_own" on public.sessions
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "sessions_update_own" on public.sessions;
create policy "sessions_update_own" on public.sessions
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "sessions_delete_own" on public.sessions;
create policy "sessions_delete_own" on public.sessions
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---- exams ----
drop policy if exists "exams_select_own" on public.exams;
create policy "exams_select_own" on public.exams
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "exams_insert_own" on public.exams;
create policy "exams_insert_own" on public.exams
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "exams_update_own" on public.exams;
create policy "exams_update_own" on public.exams
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "exams_delete_own" on public.exams;
create policy "exams_delete_own" on public.exams
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---- schools ----
drop policy if exists "schools_select_own" on public.schools;
create policy "schools_select_own" on public.schools
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "schools_insert_own" on public.schools;
create policy "schools_insert_own" on public.schools
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "schools_update_own" on public.schools;
create policy "schools_update_own" on public.schools
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "schools_delete_own" on public.schools;
create policy "schools_delete_own" on public.schools
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---- weaknesses ----
drop policy if exists "weaknesses_select_own" on public.weaknesses;
create policy "weaknesses_select_own" on public.weaknesses
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "weaknesses_insert_own" on public.weaknesses;
create policy "weaknesses_insert_own" on public.weaknesses
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "weaknesses_update_own" on public.weaknesses;
create policy "weaknesses_update_own" on public.weaknesses
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "weaknesses_delete_own" on public.weaknesses;
create policy "weaknesses_delete_own" on public.weaknesses
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ----------------------------------------------------------------------------
-- 5. Table privileges
--    - authenticated にのみ DML 権限を付与。
--    - anon（未認証）からは権限自体を剥奪し、RLS と二重に防御する。
--    - service_role は管理者用（フロントエンドには絶対に置かない）。
-- ----------------------------------------------------------------------------
grant usage on schema public to authenticated;

revoke all on public.settings,   public.events, public.tasks, public.sessions,
              public.exams,      public.schools, public.weaknesses from anon;

grant select, insert, update, delete on
  public.settings, public.events, public.tasks, public.sessions,
  public.exams, public.schools, public.weaknesses
  to authenticated;

grant all on public.settings,   public.events, public.tasks, public.sessions,
             public.exams,      public.schools, public.weaknesses to service_role;

-- ----------------------------------------------------------------------------
-- 6. Realtime publication
--    - postgres_changes で DELETE イベントも RLS 越しに受け取れるよう
--      replica identity を full に設定する。
--    - supabase_realtime publication へ全テーブルを追加（既に追加済みなら何もしない）。
-- ----------------------------------------------------------------------------
alter table public.settings   replica identity full;
alter table public.events     replica identity full;
alter table public.tasks      replica identity full;
alter table public.sessions   replica identity full;
alter table public.exams      replica identity full;
alter table public.schools    replica identity full;
alter table public.weaknesses replica identity full;

do $$
declare
  t text;
begin
  foreach t in array array['settings', 'events', 'tasks', 'sessions', 'exams', 'schools', 'weaknesses']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ============================================================================
-- 完了確認用クエリ（任意・SQL Editor で実行して確認できます）
-- ============================================================================
-- RLS が全テーブルで有効か（すべて rowsecurity = true になっていること）
-- select tablename, rowsecurity from pg_tables where schemaname = 'public' and tablename in ('settings','events','tasks','sessions','exams','schools','weaknesses');
--
-- ポリシー一覧
-- select tablename, policyname, cmd from pg_policies where schemaname = 'public' order by tablename, policyname;
--
-- Realtime publication に含まれているか
-- select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' order by tablename;
