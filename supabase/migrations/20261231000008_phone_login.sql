-- 用电话号码登入。012-345 6789、+60 12 345 6789、6012… 都视为同一个号码。Email 变成可以没有。
create function rooma.phone_key(p text) returns text language sql immutable strict as $$
  select regexp_replace(regexp_replace(regexp_replace(p, '\D', '', 'g'), '^00', ''), '^0', '60') $$;
alter table rooma.users alter column email set default '';
drop index rooma.users_email_uq;
create unique index users_email_uq on rooma.users (lower(email)) where email <> '';
create unique index users_phone_uq on rooma.users (rooma.phone_key(phone)) where phone <> '';
do $$ declare r text; begin
  revoke all on all functions in schema rooma from public;
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then execute format('revoke all on all functions in schema rooma from %I', r); end if;
  end loop;
end $$;
