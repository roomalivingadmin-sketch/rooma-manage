-- 兩個私有儲存空間。沒有建立任何公開存取規則，所以只有後端的 secret key 能讀寫。
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('rooma-files', 'rooma-files', false), ('rooma-backup', 'rooma-backup', false)
    on conflict (id) do update set public = false;
  end if;
end $$;
