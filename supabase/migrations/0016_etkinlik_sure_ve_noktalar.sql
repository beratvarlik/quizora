-- =====================================================================
-- 0016 — Etkinlik: host süre ayarı + soru bazlı ilerleme noktaları
-- 0015'ten sonra çalıştırılır; yeniden çalıştırılabilir. Normal moda dokunmaz.
--  1. set_event_duration(game_id, saniye): yalnızca etkinlik host'u, yalnızca lobide (1-60 dk)
--  2. get_event_progress(game_id): yalnızca etkinlik host'u; oyuncu başına soru sonuç dizisi
--     (D = doğru, Y = yanlış, B = boş bırakıldı, - = henüz cevaplanmadı). Şık bilgisi DÖNMEZ.
-- =====================================================================

create or replace function public.set_event_duration(p_game_id uuid, p_seconds int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  select * into v_game from public.games where id = p_game_id for update;
  if not found then raise exception 'Oyun bulunamadı'; end if;
  if v_game.mod <> 'etkinlik' then raise exception 'Bu bir etkinlik oyunu değil'; end if;
  if v_game.host_id <> v_uid then raise exception 'Sadece host ayarlayabilir'; end if;
  if v_game.status <> 'lobby' then raise exception 'Yarış başladı, süre değiştirilemez'; end if;
  if p_seconds is null or p_seconds < 60 or p_seconds > 3600 then
    raise exception 'Süre 1 ile 60 dakika arasında olmalı';
  end if;
  update public.games set duration_ms = p_seconds * 1000 where id = p_game_id;
end;
$$;

create or replace function public.get_event_progress(p_game_id uuid)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  select * into v_game from public.games where id = p_game_id;
  if not found then raise exception 'Oyun bulunamadı'; end if;
  if v_game.mod <> 'etkinlik' then raise exception 'Bu bir etkinlik oyunu değil'; end if;
  if v_game.host_id <> v_uid then raise exception 'Sadece host görebilir'; end if;

  return json_build_object(
    'total_questions', v_game.total_questions,
    'players', coalesce((
      select json_agg(json_build_object(
        'user_id', gp.user_id,
        'results', (
          select string_agg(
                   case when a.id is null then '-' when a.dogru is null then 'B' when a.dogru then 'D' else 'Y' end,
                   '' order by s.p)
          from generate_series(0, v_game.total_questions - 1) as s(p)
          left join public.answers a on a.game_id = gp.game_id and a.user_id = gp.user_id and a.position = s.p
        )
      ))
      from public.game_players gp
      where gp.game_id = p_game_id
    ), '[]'::json)
  );
end;
$$;

revoke all on function public.set_event_duration(uuid, int) from public, anon;
grant execute on function public.set_event_duration(uuid, int) to authenticated;
revoke all on function public.get_event_progress(uuid) from public, anon;
grant execute on function public.get_event_progress(uuid) to authenticated;
