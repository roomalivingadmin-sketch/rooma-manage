-- 每月收费配套、正式单据编号、准备事项、对账、提醒、公告

-- ───────── 配套：每月收费，或一次收清（体验） ─────────
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'rooma.plans'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%monthly_sen * months%' loop
    execute format('alter table rooma.plans drop constraint %I', c.conname);
  end loop;
end $$;
alter table rooma.plans add column billing text not null default 'monthly' check (billing in ('monthly','once')), add column trial boolean not null default false;
alter table rooma.plans add constraint plans_total check (billing = 'once' or total_sen = monthly_sen * months);
insert into rooma.plans(code, months, monthly_sen, total_sen, active, billing, trial) values ('T3', 3, 0, 25000, true, 'once', true);
update rooma.plans set active = false where code in ('M3','M1');
delete from rooma.plans p where code in ('M3','M1') and not exists (select 1 from rooma.service_periods s where s.plan_code = p.code);

alter table rooma.service_periods add column billing text not null default 'once' check (billing in ('monthly','once')), add column monthly_sen int not null default 0;

-- 会员账单按期：同一服务期的同一个月只可有一张有效账单
alter table rooma.bills add column installment int not null default 1 check (installment > 0), add column cover_from date, add column cover_to date;
drop index rooma.bills_one_period;
create unique index bills_one_period on rooma.bills(period_id, installment) where kind = 'membership' and status <> 'void';

-- ───────── 正式收据编号、给师傅的准备事项 ─────────
create sequence rooma.receipt_no;
alter table rooma.payments add column receipt_no text unique;
alter table rooma.tickets add column prep_note text not null default '';

-- ───────── 对账、提醒、公告 ─────────
create table rooma.bank_checks (month date primary key check (extract(day from month) = 1), actual_sen bigint not null, note text not null default '', checked_by uuid, checked_at timestamptz not null default now());
create table rooma.bank_matches (entry_id uuid primary key references rooma.ledger_entries(id), matched_by uuid, matched_at timestamptz not null default now());
create table rooma.reminders (kind text not null check (kind in ('expiring','overdue','due_soon')), ref uuid not null, opened_by uuid, opened_at timestamptz not null default now(), times int not null default 1, primary key (kind, ref));
create table rooma.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null, body text not null, title_en text not null default '', body_en text not null default '',
  active boolean not null default true, expires_on date,
  created_by uuid references rooma.users(id), created_at timestamptz not null default now()
);
create table rooma.announcement_reads (announcement_id uuid not null references rooma.announcements(id), user_id uuid not null references rooma.users(id), read_at timestamptz not null default now(), primary key (announcement_id, user_id));
alter table rooma.files add column announcement_id uuid references rooma.announcements(id);
alter table rooma.files drop constraint files_kind_check;
alter table rooma.files add constraint files_kind_check check (kind in ('issue','work','receipt','announcement'));
create index on rooma.files(announcement_id);

-- 设定预设值；还原旧备份后也用它补回缺少的项目
create function rooma.ensure_settings() returns void language sql as $$
  insert into rooma.settings(key, value) values
    ('material_threshold_sen', '15000'), ('no_access_sen', '3000'), ('late_fee_sen', '1000'), ('warranty_months', '3'), ('warranty_free_visits', '2'), ('bill_due_days', '7'),
    ('bank_details', '""'), ('company_phone', '""'), ('labor_split', 'null'),
    ('company_name', '"ROOMA LIVING PLT"'), ('company_reg_no', '"202604002568 (LLP0047813-LGN)"'), ('company_email', '"roomalivingadmin@gmail.com"'), ('company_address', '""'),
    ('bank_opening', 'null'), ('technician_claim', 'false')
  on conflict (key) do nothing $$;
select rooma.ensure_settings();
update rooma.settings set value = '"016-714 4316"' where key = 'company_phone' and value = '""';

do $$ declare t text; r text; begin
  foreach t in array array['bank_checks','bank_matches','reminders','announcements','announcement_reads'] loop
    execute format('alter table rooma.%I enable row level security', t);
  end loop;
  revoke all on all functions in schema rooma from public;
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema rooma from %I', r);
      execute format('revoke all on all functions in schema rooma from %I', r);
    end if;
  end loop;
end $$;
