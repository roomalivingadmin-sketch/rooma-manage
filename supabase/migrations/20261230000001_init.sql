-- ROOMA MANAGE — 初始資料庫結構
-- 全部放在不公開的 schema「rooma」。瀏覽器不能直接連資料庫，只能經後端 API。
-- 金額一律以「仙」(sen) 整數保存；日期一律以馬來西亞日期計算。

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema rooma;

create function rooma.today() returns date language sql stable as
$$ select (now() at time zone 'Asia/Kuala_Lumpur')::date $$;

-- 服務到期日：開始日 + N 個月 - 1 天；31/01 + 1 個月這種月尾情況，到期日取月底，不少算一天
create function rooma.period_end(s date, m int) returns date language sql immutable as $$
  select case when extract(day from (s + make_interval(months => m))::date) < extract(day from s)
    then (s + make_interval(months => m))::date
    else (s + make_interval(months => m))::date - 1 end $$;

-- ───────── 帳戶 ─────────
create table rooma.users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  role text not null check (role in ('admin','owner','technician')),
  status text not null check (status in ('pending','active','disabled')),
  name text not null default '',
  phone text not null default '',
  lang text not null default 'zh' check (lang in ('zh','ms','en')),
  password_hash text,
  referral_code text not null unique,
  referred_by uuid references rooma.users(id),
  preferred_plan text,
  start_address text not null default '', start_lat double precision, start_lng double precision,
  end_address text not null default '', end_lat double precision, end_lng double precision,
  approved_at timestamptz, approved_by uuid,
  created_at timestamptz not null default now(),
  check (referred_by is null or referred_by <> id)
);
create unique index users_email_uq on rooma.users (lower(email));

create table rooma.sessions (
  token_hash text primary key,
  user_id uuid not null references rooma.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on rooma.sessions(user_id);

create table rooma.email_tokens (
  token_hash text primary key,
  purpose text not null check (purpose in ('verify','reset','invite')),
  email text not null,
  user_id uuid references rooma.users(id) on delete cascade,
  payload jsonb not null default '{}',
  expires_at timestamptz not null,
  used_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table rooma.rate_limits (key text not null, at timestamptz not null default now());
create index on rooma.rate_limits(key, at);

create table rooma.settings (
  key text primary key, value jsonb not null,
  updated_at timestamptz not null default now(), updated_by uuid
);
insert into rooma.settings(key, value) values
  ('material_threshold_sen', '15000'),  -- 材料費超過 RM150 要屋主同意
  ('no_access_sen', '3000'),            -- 空跑費 RM30
  ('late_fee_sen', '1000'),             -- 逾期費 RM10（每張帳單一次）
  ('warranty_months', '3'),
  ('warranty_free_visits', '2'),
  ('bill_due_days', '7'),
  ('bank_details', '""'),
  ('company_phone', '""'),
  ('labor_split', 'null');

-- ───────── 配套、房屋、服務期 ─────────
create table rooma.plans (
  code text primary key, months int not null check (months > 0),
  monthly_sen int not null check (monthly_sen >= 0),
  total_sen int not null check (total_sen = monthly_sen * months),
  active boolean not null default true
);
insert into rooma.plans values ('M12',12,10000,120000), ('M6',6,13000,78000), ('M3',3,15000,45000), ('M1',1,18000,18000);

create table rooma.price_items (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name_zh text not null, name_ms text not null default '', name_en text not null default '',
  labor_sen int not null check (labor_sen >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table rooma.price_history (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('plan','item')), ref text not null,
  old_sen int, new_sen int not null, reason text not null default '',
  changed_by uuid, changed_at timestamptz not null default now()
);

create table rooma.units (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references rooma.users(id),
  name text not null, address text not null,
  area text not null default '', postcode text not null default '',
  lat double precision, lng double precision,
  access_enc text,                       -- 門鎖／進門資料（AES-GCM 加密）
  notes text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on rooma.units(owner_id);

create table rooma.unit_contacts (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references rooma.units(id),
  name text not null, phone text not null, relation text not null default ''
);
create index on rooma.unit_contacts(unit_id);

create table rooma.service_periods (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references rooma.units(id),
  kind text not null check (kind in ('plan','reward')),
  plan_code text references rooma.plans(code),
  months int not null, amount_sen int not null,
  start_date date not null, end_date date not null,
  status text not null check (status in ('pending_payment','active','cancelled','terminated')),
  terminated_on date, note text not null default '',
  created_by uuid, created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index on rooma.service_periods(unit_id, end_date);

create table rooma.referral_rewards (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references rooma.users(id),
  referred_id uuid not null unique references rooma.users(id),  -- 每位新屋主最多發一次獎
  qualified_on date not null,
  source_period_id uuid not null references rooma.service_periods(id),
  status text not null check (status in ('available','used','void')),
  used_unit_id uuid references rooma.units(id),
  period_id uuid unique references rooma.service_periods(id),
  used_at timestamptz
);

-- ───────── 工單 ─────────
create sequence rooma.ticket_no; create sequence rooma.bill_no; create sequence rooma.ledger_no;

create table rooma.tickets (
  id uuid primary key default gen_random_uuid(),
  no text not null unique default 'WO-' || lpad(nextval('rooma.ticket_no')::text, 5, '0'),
  unit_id uuid not null references rooma.units(id),
  owner_id uuid not null references rooma.users(id),
  status text not null default 'new' check (status in ('new','to_schedule','scheduled','in_progress','pending_review',
    'completed','awaiting_payment','payment_review','paid','returned','cancelled')),
  returned_to text check (returned_to in ('owner','technician')),
  location text not null, description text not null,
  contact_name text not null, contact_phone text not null,
  access_enc text,
  technician_id uuid references rooma.users(id),
  scheduled_date date,
  claimed_by uuid references rooma.users(id), claimed_at timestamptz,
  started_at timestamptz, completed_at timestamptz,
  is_warranty boolean not null default false,
  root_ticket_id uuid references rooma.tickets(id),
  warranty_until date,
  replacement_advised text, replacement_response text check (replacement_response in ('accepted','declined')),
  note text not null default '',
  created_by uuid not null references rooma.users(id),
  created_at timestamptz not null default now(),
  check ((status = 'returned') = (returned_to is not null)),
  check (is_warranty = (root_ticket_id is not null))
);
create index on rooma.tickets(owner_id); create index on rooma.tickets(technician_id); create index on rooma.tickets(status);
create index on rooma.tickets(root_ticket_id);

create table rooma.visits (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references rooma.tickets(id),
  technician_id uuid not null references rooma.users(id),
  kind text not null check (kind in ('repair','no_access')),
  visited_at timestamptz not null default now(),
  note text not null,
  status text not null default 'submitted' check (status in ('submitted','approved','rejected')),
  review_note text not null default '', reviewed_by uuid references rooma.users(id), reviewed_at timestamptz
);
create index on rooma.visits(ticket_id);
create unique index visits_one_open on rooma.visits(ticket_id) where status = 'submitted';

create table rooma.ticket_items (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references rooma.tickets(id),
  kind text not null check (kind in ('labor','material')),
  price_item_id uuid references rooma.price_items(id),
  name text not null, qty int not null check (qty > 0),
  unit_sen int not null check (unit_sen >= 0),
  amount_sen int not null check (amount_sen = qty * unit_sen),
  added_by uuid references rooma.users(id),
  check (kind = 'material' or price_item_id is not null)   -- 工錢只能來自固定價目表
);
create index on rooma.ticket_items(ticket_id);

create table rooma.approvals (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references rooma.tickets(id),
  kind text not null check (kind in ('material','special_quote')),
  description text not null,
  labor_sen int not null default 0 check (labor_sen >= 0),
  material_sen int not null default 0 check (material_sen >= 0),
  status text not null default 'pending' check (status in ('pending','approved','rejected','superseded')),
  requested_by uuid references rooma.users(id), requested_at timestamptz not null default now(),
  decided_by uuid references rooma.users(id), decided_at timestamptz, note text not null default ''
);
create unique index approvals_one_pending on rooma.approvals(ticket_id, kind) where status = 'pending';

-- ───────── 行程 ─────────
create table rooma.itineraries (
  id uuid primary key default gen_random_uuid(),
  date date not null, technician_id uuid not null references rooma.users(id),
  start_address text not null default '', start_lat double precision, start_lng double precision,
  end_address text not null default '', end_lat double precision, end_lng double precision,
  updated_by uuid references rooma.users(id), updated_at timestamptz not null default now(),
  unique (date, technician_id)
);
create table rooma.itinerary_stops (
  itinerary_id uuid not null references rooma.itineraries(id),
  ticket_id uuid not null references rooma.tickets(id),
  position int not null,
  primary key (itinerary_id, ticket_id)
);

-- ───────── 帳單、收款 ─────────
create table rooma.bills (
  id uuid primary key default gen_random_uuid(),
  no text not null unique default 'INV-' || lpad(nextval('rooma.bill_no')::text, 5, '0'),
  owner_id uuid not null references rooma.users(id),
  unit_id uuid not null references rooma.units(id),
  kind text not null check (kind in ('membership','repair','no_access')),
  ticket_id uuid references rooma.tickets(id),
  visit_id uuid references rooma.visits(id),
  period_id uuid references rooma.service_periods(id),
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment','payment_review','paid','void')),
  issue_date date not null default rooma.today(), due_date date not null,
  total_sen int not null check (total_sen > 0),
  paid_on date, void_reason text,
  created_by uuid, created_at timestamptz not null default now(),
  check (due_date >= issue_date),
  check (case kind when 'repair' then ticket_id is not null when 'no_access' then visit_id is not null else period_id is not null end)
);
create index on rooma.bills(owner_id); create index on rooma.bills(status, due_date);
-- 同一工單／同一次空跑／同一服務期，只可有一張有效帳單
create unique index bills_one_repair on rooma.bills(ticket_id) where kind = 'repair' and status <> 'void';
create unique index bills_one_visit on rooma.bills(visit_id) where kind = 'no_access' and status <> 'void';
create unique index bills_one_period on rooma.bills(period_id) where kind = 'membership' and status <> 'void';

create table rooma.bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references rooma.bills(id),
  kind text not null check (kind in ('labor','material','special_labor','special_material','no_access','membership','late_fee')),
  description text not null, qty int not null default 1,
  unit_sen int not null, amount_sen int not null check (amount_sen = qty * unit_sen),
  calc jsonb
);
create index on rooma.bill_items(bill_id);
create unique index bill_items_one_late_fee on rooma.bill_items(bill_id) where kind = 'late_fee';  -- RM10 每張只可一次

create table rooma.payments (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references rooma.bills(id),
  amount_sen int not null check (amount_sen > 0),
  paid_on date not null, reference text not null default '',
  status text not null default 'submitted' check (status in ('submitted','approved','rejected','reversed')),
  submitted_by uuid not null references rooma.users(id), submitted_at timestamptz not null default now(),
  reviewed_by uuid references rooma.users(id), reviewed_at timestamptz, review_note text not null default ''
);
create index on rooma.payments(bill_id);
create unique index payments_one_live on rooma.payments(bill_id) where status in ('submitted','approved');

-- ───────── 公司財務 ─────────
create table rooma.staff (
  id uuid primary key default gen_random_uuid(),
  name text not null, allowance_sen int not null default 50000 check (allowance_sen >= 0),
  start_month date not null check (extract(day from start_month) = 1),
  active boolean not null default true
);
create table rooma.payouts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('allowance','labor')),
  staff_id uuid not null references rooma.staff(id),
  month date not null, bill_id uuid references rooma.bills(id),
  amount_sen int not null check (amount_sen >= 0),
  calc jsonb not null, status text not null default 'pending' check (status in ('pending','paid','void')),
  created_at timestamptz not null default now()
);
create unique index payouts_one_allowance on rooma.payouts(staff_id, month) where kind = 'allowance' and status <> 'void';
create unique index payouts_one_labor on rooma.payouts(staff_id, bill_id) where kind = 'labor' and status <> 'void';

create table rooma.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  no text not null unique default 'L-' || lpad(nextval('rooma.ledger_no')::text, 6, '0'),
  entry_date date not null, direction text not null check (direction in ('in','out')),
  category text not null check (category in ('membership','repair_labor','repair_material','no_access','late_fee',
    'staff_allowance','staff_labor','material_purchase','other')),
  amount_sen int not null check (amount_sen > 0),
  description text not null,
  bill_id uuid references rooma.bills(id), payment_id uuid references rooma.payments(id),
  payout_id uuid references rooma.payouts(id),
  reverses_id uuid unique references rooma.ledger_entries(id),   -- 每筆最多沖銷一次
  reason text not null default '',
  created_by uuid, created_at timestamptz not null default now()
);
create index on rooma.ledger_entries(entry_date);

-- ───────── 照片／收據 ─────────
create table rooma.files (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  kind text not null check (kind in ('issue','work','receipt')),
  ticket_id uuid references rooma.tickets(id), visit_id uuid references rooma.visits(id),
  payment_id uuid references rooma.payments(id),
  mime text not null, size int not null, sha256 text not null,
  uploaded_by uuid not null references rooma.users(id), created_at timestamptz not null default now(),
  backed_up_at timestamptz, secondary_at timestamptz
);
create index on rooma.files(ticket_id); create index on rooma.files(payment_id);

-- ───────── 操作紀錄、備份、排程 ─────────
create table rooma.audit_logs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid, actor_name text not null, actor_role text not null,
  action text not null, object_type text not null, object_id text,
  before jsonb, after jsonb, reason text not null default '', ip text not null default ''
);
create index on rooma.audit_logs(at desc); create index on rooma.audit_logs(object_type, object_id);

create table rooma.backups (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('auto','manual','pre_restore','import')),
  key text not null, sha256 text not null, size int not null, counts jsonb not null,
  created_by uuid, created_at timestamptz not null default now(),
  verified_at timestamptz, secondary_at timestamptz, restored_at timestamptz
);
create table rooma.job_runs (job text not null, day date not null, at timestamptz not null default now(), result jsonb, primary key (job, day));

-- 帳目和操作紀錄：只可新增。改、刪、清空都會被資料庫拒絕。
create function rooma.append_only() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'ledger_entries' and current_setting('rooma.restoring', true) = 'on' then return null; end if;
  raise exception '% is append-only', tg_table_name using errcode = 'P0001';
end $$;
create trigger ledger_append_only before update or delete on rooma.ledger_entries for each row execute function rooma.append_only();
create trigger ledger_no_truncate before truncate on rooma.ledger_entries for each statement execute function rooma.append_only();
create trigger audit_append_only before update or delete on rooma.audit_logs for each row execute function rooma.append_only();
create trigger audit_no_truncate before truncate on rooma.audit_logs for each statement execute function rooma.append_only();

-- 第一位管理員：只有系統還沒有管理員時才可用。在 Supabase SQL Editor 執行，回傳一次性設定密碼的連結（24 小時有效）。
create function rooma.bootstrap_admin(p_email text, p_app_url text) returns text language plpgsql as $$
declare t text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if exists (select 1 from rooma.users where role = 'admin') then raise exception '已經有管理員，請用管理員帳戶邀請'; end if;
  insert into rooma.email_tokens(token_hash, purpose, email, payload, expires_at)
    values (encode(extensions.digest(t, 'sha256'), 'hex'), 'invite', lower(trim(p_email)), '{"role":"admin"}', now() + interval '24 hours');
  return rtrim(p_app_url, '/') || '/#/set-password?token=' || t;
end $$;

-- 第二層保護：即使日後誤把 schema 公開，匿名／登入角色仍然讀不到任何一行。
do $$ declare t record; r text; begin
  for t in select tablename from pg_tables where schemaname = 'rooma' loop
    execute format('alter table rooma.%I enable row level security', t.tablename);
  end loop;
  revoke all on schema rooma from public;
  revoke all on all functions in schema rooma from public;
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema rooma from %I', r);
      execute format('revoke all on all tables in schema rooma from %I', r);
      execute format('revoke all on all functions in schema rooma from %I', r);
    end if;
  end loop;
end $$;
