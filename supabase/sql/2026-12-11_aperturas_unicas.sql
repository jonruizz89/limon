-- Aperturas de la app: cada conexión cuenta una sola vez al día (aunque abra Limón 10 veces) y los robots no cuentan.
-- No se guarda la IP: solo un resumen (hash) de la IP con una sal aleatoria del día. La sal se sobrescribe al cambiar
-- de día, así que los resúmenes de días anteriores ya no se pueden relacionar con ninguna IP ni entre días.

create table if not exists public.app_open_sal (
  id int primary key default 1 check (id = 1),
  day date not null,
  sal text not null
);
alter table public.app_open_sal enable row level security;  -- sin políticas: solo la función

create table if not exists public.app_open_vistos (
  day date not null,
  h text not null,
  primary key (day, h)
);
alter table public.app_open_vistos enable row level security;  -- sin políticas: solo la función

create or replace function public.contar_apertura(p_city text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_day date := (now() at time zone 'Europe/Madrid')::date;
  v_hdr json;
  v_ip text;
  v_sal text;
  v_n int;
begin
  if p_city is null or not exists (select 1 from cities where id = p_city) then return; end if;
  begin v_hdr := nullif(current_setting('request.headers', true), '')::json; exception when others then v_hdr := null; end;
  -- robots y navegadores automáticos (la app ya los filtra; esto es por si llaman directamente)
  if coalesce(v_hdr->>'user-agent', '') ~* '(headless|\mbot\M|bot/|crawl|spider|slurp|facebookexternalhit|meta-external|lighthouse)' then return; end if;
  v_ip := nullif(btrim(coalesce(v_hdr->>'cf-connecting-ip', v_hdr->>'x-real-ip', split_part(coalesce(v_hdr->>'x-forwarded-for', ''), ',', 1))), '');
  if v_ip is not null then
    select sal into v_sal from app_open_sal where id = 1 and day = v_day;
    if v_sal is null then
      insert into app_open_sal(id, day, sal) values (1, v_day, encode(extensions.gen_random_bytes(32), 'hex'))
      on conflict (id) do update set day = excluded.day, sal = excluded.sal where app_open_sal.day <> excluded.day;
      select sal into v_sal from app_open_sal where id = 1;
    end if;
    insert into app_open_vistos(day, h)
    values (v_day, left(encode(extensions.digest(v_ip || '|' || v_sal, 'sha256'), 'hex'), 32))
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then return; end if;  -- esta conexión ya contó hoy
  end if;
  insert into app_opens(day, city_id, n) values (v_day, p_city, 1)
  on conflict (day, city_id) do update set n = app_opens.n + 1;
end $function$;
