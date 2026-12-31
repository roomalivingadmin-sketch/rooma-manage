-- 分地区路线、10 分钟等候、每位师傅自己的分账比例（取消员工津贴和对半分配）
create table rooma.zones (
  id uuid primary key default gen_random_uuid(),
  name_zh text not null, name_en text not null default '', areas text not null default '',
  weekday int not null check (weekday between 1 and 7),          -- 1 = 星期一 … 7 = 星期日
  daily_cap int not null default 15 check (daily_cap between 1 and 30),
  active boolean not null default true, sort int not null default 0
);
alter table rooma.units add column zone_id uuid references rooma.zones(id);
alter table rooma.tickets add column service text not null default 'normal' check (service in ('normal','emergency')),
  add column target_date date, add column arrived_at timestamptz;
create index on rooma.tickets(target_date);
alter table rooma.users add column share_bp int not null default 6000 check (share_bp between 0 and 10000);
alter table rooma.visits add column arrived_at timestamptz, add column tech_bp int check (tech_bp between 0 and 10000);
alter table rooma.ticket_items add column paid_by text not null default 'technician' check (paid_by in ('technician','company'));

alter table rooma.payouts add column technician_id uuid references rooma.users(id);
alter table rooma.payouts alter column staff_id drop not null;
alter table rooma.payouts drop constraint payouts_kind_check;
alter table rooma.payouts add constraint payouts_kind_check check (kind in ('allowance','labor','tech_labor','tech_material','tech_no_access'));
alter table rooma.payouts add constraint payouts_who check ((staff_id is not null) <> (technician_id is not null));
create unique index payouts_one_tech on rooma.payouts(technician_id, bill_id, kind) where technician_id is not null and status <> 'void';
alter table rooma.ledger_entries drop constraint ledger_entries_category_check;
alter table rooma.ledger_entries add constraint ledger_entries_category_check check (category in ('membership','repair_labor','repair_material','no_access','late_fee',
  'staff_allowance','staff_labor','tech_share','tech_material','material_purchase','other'));

create or replace function rooma.ensure_settings() returns void language sql as $$
  insert into rooma.settings(key, value) values
    ('material_threshold_sen', '15000'), ('no_access_sen', '3000'), ('no_access_wait_min', '10'), ('late_fee_sen', '1000'), ('warranty_months', '3'), ('warranty_free_visits', '2'), ('bill_due_days', '7'),
    ('bank_details', '""'), ('company_phone', '""'), ('labor_split', 'null'),
    ('company_name', '"ROOMA LIVING PLT"'), ('company_reg_no', '"202604002568 (LLP0047813-LGN)"'), ('company_email', '"roomalivingadmin@gmail.com"'), ('company_address', '""'),
    ('bank_opening', 'null'), ('technician_claim', 'false')
  on conflict (key) do nothing;
  insert into rooma.zones(name_zh, name_en, areas, weekday, sort)
    select * from (values
      ('东部', 'East', 'Masai, Pasir Gudang, Permas Jaya', 1, 1),
      ('东北', 'North-east', 'Mount Austin, Tebrau, Ulu Tiram', 2, 2),
      ('市中心', 'City centre', 'JB City, R&F, Danga Bay', 3, 3),
      ('中部', 'Central', 'Larkin, Tampoi, Kempas', 4, 4),
      ('西部', 'West', 'Bukit Indah, Iskandar Puteri, Gelang Patah', 5, 5),
      ('北部', 'North', 'Skudai, Senai, Kulai', 6, 6)) v
    where not exists (select 1 from rooma.zones) $$;
select rooma.ensure_settings();

alter table rooma.zones enable row level security;
do $$ declare r text; begin
  revoke all on all functions in schema rooma from public;
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema rooma from %I', r);
      execute format('revoke all on all functions in schema rooma from %I', r);
    end if;
  end loop;
end $$;
