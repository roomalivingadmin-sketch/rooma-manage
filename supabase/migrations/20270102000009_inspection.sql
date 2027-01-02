-- 退房检查：租客搬走后检查整间单位 → 报告和维修价给屋主 → 屋主同意 → 自动开维修单
alter table rooma.tickets
  add column job text not null default 'repair' check (job in ('repair','inspection')),
  add column fee_sen int not null default 0 check (fee_sen >= 0),              -- 预约时的检查费，之后改价不影响
  add column ready_from date,                                                   -- 租客搬走的日子，之前不上门
  add column inspection_id uuid references rooma.tickets(id),                   -- 由哪一张检查单开出的维修单
  add column report_status text check (report_status in ('clear','sent','agreed','declined')),
  add column report_decided_at timestamptz, add column report_decided_by uuid references rooma.users(id);
create unique index tickets_one_repair_per_inspection on rooma.tickets(inspection_id) where status <> 'cancelled';
create table rooma.inspection_items (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references rooma.tickets(id),
  position int not null, item text not null, result text not null check (result in ('ok','bad','na')),
  place text not null default '', note text not null default '',
  price_item_id uuid references rooma.price_items(id), name text not null default '', qty int not null default 1 check (qty > 0),
  labor_sen int not null default 0 check (labor_sen >= 0),
  material_name text not null default '', material_sen int not null default 0 check (material_sen >= 0),
  file_ids uuid[] not null default '{}', agreed boolean,
  unique (ticket_id, position)
);
alter table rooma.inspection_items enable row level security;

create or replace function rooma.ensure_settings() returns void language sql as $$
  insert into rooma.settings(key, value) values
    ('material_threshold_sen', '15000'), ('no_access_sen', '3000'), ('no_access_wait_min', '10'), ('late_fee_sen', '1000'), ('warranty_days', '15'), ('warranty_free_visits', '1'), ('bill_due_days', '7'),
    ('non_member_sen', '8000'), ('inspection_sen', '3500'), ('auto_dispatch', 'true'),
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
do $$ declare r text; begin
  revoke all on all functions in schema rooma from public;
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema rooma from %I', r);
      execute format('revoke all on all functions in schema rooma from %I', r);
    end if;
  end loop;
end $$;
