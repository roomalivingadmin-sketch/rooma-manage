-- 非会员加价、15 天内免费返修一次、视频、自动派工
alter table rooma.tickets add column member boolean not null default true;
alter table rooma.zones add column technician_id uuid references rooma.users(id);
alter table rooma.bill_items drop constraint bill_items_kind_check;
alter table rooma.bill_items add constraint bill_items_kind_check check (kind in ('labor','material','special_labor','special_material','no_access','membership','late_fee','non_member'));
alter table rooma.ledger_entries drop constraint ledger_entries_category_check;
alter table rooma.ledger_entries add constraint ledger_entries_category_check check (category in ('membership','repair_labor','repair_material','non_member','no_access','late_fee',
  'staff_allowance','staff_labor','tech_share','tech_material','material_purchase','other'));
-- 视频直接传到私有空间：先登记，传完核对内容后才成为正式档案
create table rooma.pending_uploads (id uuid primary key default gen_random_uuid(), key text not null unique, kind text not null, user_id uuid not null, size int not null, created_at timestamptz not null default now());
alter table rooma.pending_uploads enable row level security;

create or replace function rooma.ensure_settings() returns void language sql as $$
  insert into rooma.settings(key, value) values
    ('material_threshold_sen', '15000'), ('no_access_sen', '3000'), ('no_access_wait_min', '10'), ('late_fee_sen', '1000'), ('warranty_days', '15'), ('warranty_free_visits', '1'), ('bill_due_days', '7'),
    ('non_member_sen', '8000'), ('auto_dispatch', 'true'),
    ('bank_details', '""'), ('company_phone', '""'), ('labor_split', 'null'),
    ('company_name', '"ROOMA LIVING PLT"'), ('company_reg_no', '"202604002568 (LLP0047813-LGN)"'), ('company_email', '"roomalivingadmin@gmail.com"'), ('company_address', '""'),
    ('bank_opening', 'null'), ('technician_claim', 'false')
  on conflict (key) do nothing;
  delete from rooma.settings where key = 'warranty_months';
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
update rooma.settings set value = '1' where key = 'warranty_free_visits';
do $$ declare r text; begin
  revoke all on all functions in schema rooma from public;
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema rooma from %I', r);
      execute format('revoke all on all functions in schema rooma from %I', r);
    end if;
  end loop;
end $$;
