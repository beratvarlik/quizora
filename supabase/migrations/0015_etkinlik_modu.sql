-- Quizora — 0015 Etkinlik Modu (Milli Teknoloji Atölyesi öğrenci etkinliği)
-- 0014'ten SONRA çalıştırılır. Yeniden çalıştırılabilir. Eski migration'lara dokunulmaz.
-- Normal mod (5 kişi, 10 soru, 120 sn, 2x, XP) birebir aynı kalır: yeni sütunların varsayılanları normal modu korur.
--
-- Tasarım:
-- * Etkinlik oyunu: kategori 'mta', mod 'etkinlik', 20 soru, 300 sn, en çok 40 oyuncu, 2x kapalı, herkese açık DEĞİL.
-- * Host (sahne cihazı) oyuncu değildir: game_players'a EKLENMEZ. "Herkes bitirdi", sıralama ve oyuncu sayısı
--   hesapları game_players üzerinden yapıldığı için host kendiliğinden sayılmaz.
-- * Host okuma erişimini RLS politikalarıyla alır (is_member DEĞİŞMEZ; zaten yalnızca iki RLS politikası kullanır,
--   hiçbir RPC kullanmaz). RPC'ler üyeliği game_players'tan kendileri kontrol eder; host get_question, submit_answer,
--   get_game_review, leave_game, start_if_ready işlemlerini yapamaz.
-- * Etkinlik oyunları XP, rank, wins, games_played, mistake_book, performans ve günlük görevlere hiç yazılmaz/sayılmaz.
-- * İÇ DEĞİŞİKLİK NOTU: aşağıdaki "yeniden tanımlanan" fonksiyonlar, en güncel gövdelerinin (kaynak dosya her birinin
--   başında yazılı) kopyasıdır ve yalnızca işaretli "ETKİNLİK:" satırlarıyla farklıdır. Bu fonksiyonlardan birini sonradan
--   değiştirirken 0015'teki hâlinden başla; 0010/0013 gibi eski dosyaları yeniden çalıştırma (0015 sonrası eski hâle döner).

-- =====================================================================
-- 1. Etkinlik soru tablosu (LGS tablolarıyla aynı şema + grup)
-- Hiç policy yok + RLS açık + anon/authenticated yetkisi alınır: yalnızca security definer RPC'ler okur.
-- =====================================================================
create table if not exists public.mta_etkinlik (
  id uuid primary key default gen_random_uuid(),
  soru_metni text not null,
  gorsel_url text,
  secenek_a text not null,
  secenek_b text not null,
  secenek_c text not null,
  secenek_d text not null,
  secenek_e text,                                   -- 4 şıklı: boş olabilir
  dogru_sik char(1) not null check (dogru_sik in ('A','B','C','D')),
  aciklama text,
  cozum_aciklamasi text check (cozum_aciklamasi is null or char_length(cozum_aciklamasi) <= 400),
  topic text check (topic is null or char_length(btrim(topic)) between 1 and 60),
  grup text,                                        -- aynı grup değerinden bir yarışta en çok 1 soru; null = her soru ayrı
  aktif boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.mta_etkinlik enable row level security;
revoke all on public.mta_etkinlik from anon, authenticated;

-- =====================================================================
-- 2. games: mod / max_players / hizlanma + kısıtlar
-- =====================================================================
alter table public.games add column if not exists mod text not null default 'normal'
  check (mod in ('normal', 'etkinlik'));
alter table public.games add column if not exists max_players int not null default 5;
alter table public.games add column if not exists hizlanma boolean not null default true;

-- Kategori kısıtı: eski kısıt adı sabit varsayılmaz (0003'teki gibi pg_constraint'ten bulunur).
-- 'kategori' geçen tüm check kısıtları düşer (bu dosyanın kısıtları dahil: aşağıda yeniden eklenir).
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.games'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kategori%'
  loop
    execute format('alter table public.games drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.games drop constraint if exists games_kategori_check;
alter table public.games add constraint games_kategori_check
  check (kategori in ('sayisal','esit_agirlik','sozel','tyt','lgs_sozel','lgs_sayisal','mta'));

-- mod ile kategori birbirine bağlı: etkinlik <=> mta
alter table public.games drop constraint if exists games_mod_kategori_check;
alter table public.games add constraint games_mod_kategori_check
  check ((mod = 'etkinlik') = (kategori = 'mta'));

-- Etkinlik oyunu asla herkese açık olamaz ve otomatik başlamaz. Böylece quick_join, start_if_ready ve
-- bot_doldur (hepsi is_public ister) etkinlik oyunlarına DOKUNAMAZ.
alter table public.games drop constraint if exists games_etkinlik_gizli_check;
alter table public.games add constraint games_etkinlik_gizli_check
  check (mod = 'normal' or (is_public = false and auto_start_at is null));

-- =====================================================================
-- 3. game_questions.position: 0 <= position < 50 (asıl sınır games.total_questions)
-- =====================================================================
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.game_questions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%position%'
  loop
    execute format('alter table public.game_questions drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.game_questions drop constraint if exists game_questions_position_check;
alter table public.game_questions add constraint game_questions_position_check
  check (position >= 0 and position < 50);

-- =====================================================================
-- 4. Ayarlar, atılan oyuncular
-- =====================================================================
-- Etkinlik PIN'i (rastgele 6 hane). Mevcut değer ASLA ezilmez. Değiştirmek için SQL Editor:
--   update app_settings set value = '482913' where key = 'etkinlik_pin';
insert into public.app_settings (key, value)
values ('etkinlik_pin', lpad((floor(random() * 1000000))::int::text, 6, '0'))
on conflict (key) do nothing;

-- Host'un lobiden attığı oyuncular (aynı oyuna geri katılamaz)
create table if not exists public.game_kicked (
  game_id uuid not null references public.games on delete cascade,
  user_id uuid not null,
  kicked_at timestamptz not null default now(),
  primary key (game_id, user_id)
);
alter table public.game_kicked enable row level security;
revoke all on public.game_kicked from anon, authenticated;

-- =====================================================================
-- 5. Host okuma erişimi (RLS). is_member DEĞİŞMEZ.
-- Yalnızca etkinlik oyunlarında host'a açılır; normal oyunda host zaten üyedir, yetki genişlemez.
-- Realtime postgres_changes olayları da bu politikalardan geçer.
-- =====================================================================
create or replace function public.is_game_host(gid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.games
    where id = gid and mod = 'etkinlik' and host_id = auth.uid()
  );
$$;

revoke all on function public.is_game_host(uuid) from public, anon;
grant execute on function public.is_game_host(uuid) to authenticated;

drop policy if exists games_select_host on public.games;
create policy games_select_host on public.games
  for select to authenticated using (public.is_game_host(id));

drop policy if exists game_players_select_host on public.game_players;
create policy game_players_select_host on public.game_players
  for select to authenticated using (public.is_game_host(game_id));

-- =====================================================================
-- 6. question_label (0003 gövdesi + mta_etkinlik)
-- =====================================================================
create or replace function public.question_label(source_table text)
returns text
language sql
immutable
security definer
set search_path = public
as $$
  select case source_table
    when 'matematik_tyt'   then 'Matematik (TYT)'
    when 'turkce_tyt'      then 'Türkçe (TYT)'
    when 'kimya_tyt'       then 'Kimya (TYT)'
    when 'fizik_tyt'       then 'Fizik (TYT)'
    when 'biyoloji_tyt'    then 'Biyoloji (TYT)'
    when 'tarih_tyt'       then 'Tarih (TYT)'
    when 'cografya_tyt'    then 'Coğrafya (TYT)'
    when 'felsefe_tyt'     then 'Felsefe (TYT)'
    when 'din_kulturu_tyt' then 'Din Kültürü (TYT)'
    when 'fizik_ayt'       then 'Fizik (AYT)'
    when 'kimya_ayt'       then 'Kimya (AYT)'
    when 'biyoloji_ayt'    then 'Biyoloji (AYT)'
    when 'matematik_ayt'   then 'Matematik (AYT)'
    when 'edebiyat_ayt'    then 'Edebiyat (AYT)'
    when 'tarih_ayt'       then 'Tarih (AYT)'
    when 'cografya_ayt'    then 'Coğrafya (AYT)'
    when 'felsefe_ayt'     then 'Felsefe (AYT)'
    when 'din_kulturu_ayt' then 'Din Kültürü (AYT)'
    when 'turkce_lgs'      then 'Türkçe (LGS)'
    when 'inkilap_lgs'     then 'T.C. İnkılap Tarihi ve Atatürkçülük (LGS)'
    when 'din_kulturu_lgs' then 'Din Kültürü ve Ahlak Bilgisi (LGS)'
    when 'ingilizce_lgs'   then 'İngilizce (LGS)'
    when 'matematik_lgs'   then 'Matematik (LGS)'
    when 'fen_lgs'         then 'Fen Bilimleri (LGS)'
    when 'mta_etkinlik'    then 'MTA Etkinlik'  -- ETKİNLİK
    else source_table
  end;
$$;

-- ---------------------------------------------------------------------
-- submit_answer (kaynak: 0007 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public.submit_answer(p_game_id uuid, p_position int, p_secenek text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_gp public.game_players;
  v_gq public.game_questions;
  v_secenek text := p_secenek;
  v_correct text;
  v_has_e boolean;
  v_dogru boolean;
  v_sure_ms int;
  v_puan int;
  v_new_q int;
  v_new_score int;
  v_finished boolean;
  v_speedup boolean := false;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  if p_secenek is not null and p_secenek not in ('A', 'B', 'C', 'D', 'E') then
    raise exception 'Geçersiz şık';
  end if;

  -- Oyuncu satırını kilitle (aynı oyuncudan eşzamanlı iki cevap sıraya girer)
  select * into v_gp from public.game_players
  where game_id = p_game_id and user_id = v_uid
  for update;
  if not found then raise exception 'Bu oyuna erişimin yok'; end if;

  select * into v_game from public.games where id = p_game_id;
  if not found then raise exception 'Oyun bulunamadı'; end if;
  if v_game.status = 'finished' then raise exception 'Oyun bitti'; end if;
  if v_game.status <> 'playing' then raise exception 'Oyun başlamadı'; end if;

  if p_position is null or p_position < 0 or p_position >= v_game.total_questions then
    raise exception 'Sıra dışı soru';
  end if;
  if p_position < v_gp.current_q
     or exists (select 1 from public.answers
                where game_id = p_game_id and user_id = v_uid and position = p_position) then
    raise exception 'Bu soru zaten cevaplandı';
  end if;
  if p_position <> v_gp.current_q then raise exception 'Sıra dışı soru'; end if;
  if v_gp.q_started_at is null then raise exception 'Önce soruyu getir'; end if;

  select * into v_gq from public.game_questions
  where game_id = p_game_id and position = p_position;
  if not found then raise exception 'Soru bulunamadı'; end if;

  -- Doğru şık ve E şıkkının var olup olmadığı (LGS sorularında secenek_e boştur)
  execute format('select dogru_sik, secenek_e is not null from public.%I where id = $1', v_gq.source_table)
  into v_correct, v_has_e
  using v_gq.question_id;
  if v_correct is null then raise exception 'Soru bulunamadı'; end if;

  -- Soruda olmayan şık (4 şıklı soruda E): geçersiz; hiçbir kayıt yazılmaz, soru cevaplanmamış kalır
  if p_secenek = 'E' and not v_has_e then raise exception 'Geçersiz şık'; end if;

  -- Cevap süresi (sunucu saati)
  v_sure_ms := greatest(0, floor(extract(epoch from (now() - v_gp.q_started_at)) * 1000))::int;

  -- Geç cevap: süre bittiyse BOŞ say
  if public.remaining_ms(v_game) <= 0 then v_secenek := null; end if;

  -- Puan: boş 0 (dogru null), doğru 100..200, yanlış -25
  if v_secenek is null then
    v_dogru := null;
    v_puan := 0;
  elsif v_secenek = v_correct then
    v_dogru := true;
    v_puan := 100 + round(100 * greatest(0, 1 - (v_sure_ms / 1000.0) / 20.0))::int;
  else
    v_dogru := false;
    v_puan := -25;
  end if;

  insert into public.answers (game_id, user_id, position, secenek, dogru, sure_ms, puan)
  values (p_game_id, v_uid, p_position, v_secenek, v_dogru, v_sure_ms, v_puan);

  v_new_q := v_gp.current_q + 1;
  v_new_score := v_gp.score + v_puan;
  v_finished := v_new_q >= v_game.total_questions;

  update public.game_players
  set score = v_new_score,
      correct_count = correct_count + case when v_dogru is true then 1 else 0 end,
      wrong_count = wrong_count + case when v_dogru is false then 1 else 0 end,
      total_time_ms = total_time_ms + v_sure_ms,
      current_q = v_new_q,
      q_started_at = null,
      finished_at = case when v_finished then now() else finished_at end
  where game_id = p_game_id and user_id = v_uid;

  -- İlk bitiren: oyun satırını kilitle, hâlâ kimse tetiklememişse 2x hızı başlat.
  -- "for no key update": answers insert'inin FK kilidiyle (KEY SHARE) çakışmaz (bkz. 0006b).
  if v_finished then
    select * into v_game from public.games where id = p_game_id for no key update;
    -- ETKİNLİK: hizlanma kapalıysa speedup_* alanları hiç yazılmaz
    if v_game.hizlanma and v_game.speedup_at is null then
      update public.games
      set speedup_at = now(),
          speedup_remaining_ms = public.remaining_ms(v_game, now()),
          speedup_by = v_uid
      where id = p_game_id;
      v_speedup := true;
    end if;
  end if;

  return json_build_object(
    'correct', coalesce(v_dogru, false),
    'points', v_puan,
    'correct_option', v_correct,
    'new_score', v_new_score,
    'finished', v_finished,
    'speedup_triggered', v_speedup
  );
end;
$$;

-- ---------------------------------------------------------------------
-- finish_game (kaynak: 0013 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public.finish_game(p_game_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_me public.game_players;
  v_n int;
  v_r record;
  v_winner uuid;
  v_answered boolean;
  v_part int;
  v_pts int;
  v_plc int;
  v_first int;
  v_gain int;
  v_before int;
  v_ranking json;
  v_correct int;
  v_wrong int;
  v_sum_correct int;
  v_has_bots boolean;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;

  -- ETKİNLİK: etkinlik host'u (oyuncu değil) yalnızca sonucu almak için çağırabilir
  if not exists (select 1 from public.game_players where game_id = p_game_id and user_id = v_uid)
     and not exists (select 1 from public.games where id = p_game_id and mod = 'etkinlik' and host_id = v_uid) then
    if not exists (select 1 from public.games where id = p_game_id) then
      raise exception 'Oyun bulunamadı';
    end if;
    raise exception 'Bu oyuna erişimin yok';
  end if;

  -- Kilit sırası submit_answer ile aynı olmalı (önce oyuncu satırları, sonra oyun);
  -- aksi halde iki fonksiyon birbirini bekleyip kilitlenebilir (deadlock).
  perform 1 from public.game_players where game_id = p_game_id order by user_id for update;
  select * into v_game from public.games where id = p_game_id for update;

  -- Demo botları: bot cevaplarından zamanı gelenleri şimdi yaz (bot durumu güncel olsun).
  -- Kilitler yukarıda ALINDI (önce oyuncu satırları, sonra oyun): bot işleme kilit sırasını bozmaz, deadlock olmaz.
  if public._bot_modu_acik() and v_game.status = 'playing' and v_game.mod = 'normal' then
    perform public._bot_isle(p_game_id);
    select * into v_game from public.games where id = p_game_id;
  end if;

  if v_game.status <> 'finished' then
    -- Yarış bitmiş sayılması için: süre dolmuş VEYA herkes bitirmiş
    if v_game.status = 'lobby' then raise exception 'Yarış henüz bitmedi'; end if;
    if public.remaining_ms(v_game) > 0
       and exists (select 1 from public.game_players where game_id = p_game_id and finished_at is null) then
      raise exception 'Yarış henüz bitmedi';
    end if;

    -- Bitirmemiş oyuncuları işaretle (cevaplanmayan sorular boş sayılır)
    update public.game_players set finished_at = now()
    where game_id = p_game_id and finished_at is null;

    select count(*) into v_n from public.game_players where game_id = p_game_id;
    select exists (select 1 from public.game_players gp2
                   join public.profiles pr2 on pr2.id = gp2.user_id
                   where gp2.game_id = p_game_id and pr2.is_bot) into v_has_bots;

    -- Sıralama: puan azalan, eşitlikte toplam süre artan, sonra katılım sırası
    for v_r in
      select gp.user_id, gp.score, gp.current_q, pr.is_bot,
             row_number() over (order by gp.score desc, gp.total_time_ms asc, gp.joined_at asc) as rn
      from public.game_players gp
      join public.profiles pr on pr.id = gp.user_id
      where gp.game_id = p_game_id
      order by rn
    loop
      if v_r.rn = 1 then v_winner := v_r.user_id; end if;

      v_answered := v_r.current_q >= 1;
      v_part := 0; v_pts := 0; v_plc := 0; v_first := 0;

      -- XP: yalnızca >= 2 oyunculu yarış ve en az bir cevap veren oyuncu
      if not v_game.xp_applied and v_n >= 2 and v_answered then
        v_part := 20;
        v_pts := greatest(0, floor(v_r.score / 10.0)::int);
        v_plc := case v_r.rn when 1 then 30 when 2 then 15 when 3 then 8 else 0 end;
        v_first := case when v_r.user_id = v_game.speedup_by then 10 else 0 end;
      end if;
      -- Demo botları: bot hiç XP almaz; botlu oyunda insan yalnızca katılım + puan XP'si alır
      -- (derece ve ilk bitiren bonusu yok, wins artmaz).
      if v_r.is_bot then
        v_part := 0; v_pts := 0; v_plc := 0; v_first := 0;
      elsif v_has_bots then
        v_plc := 0; v_first := 0;
      end if;
      -- ETKİNLİK: XP yok (katılım, puan, derece, ilk bitiren hep 0)
      if v_game.mod = 'etkinlik' then
        v_part := 0; v_pts := 0; v_plc := 0; v_first := 0;
      end if;
      v_gain := v_part + v_pts + v_plc + v_first;

      if not v_game.xp_applied then
        if v_game.mod = 'etkinlik' then
          -- ETKİNLİK: player_stats'a YAZILMAZ (wins, games_played, xp değişmez); xp_before = xp_after = mevcut XP,
          -- böylece rank etiketleri değişmeden döner.
          select coalesce(max(xp), 0) into v_before from public.player_stats where user_id = v_r.user_id;
        elsif v_r.is_bot then
          -- Bot: player_stats satırı OLUŞTURULMAZ ve GÜNCELLENMEZ
          v_before := 0;
        elsif v_n >= 2 then
          insert into public.player_stats (user_id) values (v_r.user_id) on conflict do nothing;
          -- Satırı kilitleyerek xp_before oku (eşzamanlı iki yarış aynı oyuncuyu ezmesin)
          select xp into v_before from public.player_stats where user_id = v_r.user_id for update;
          update public.player_stats
          set xp = xp + v_gain,
              games_played = games_played + case when v_answered then 1 else 0 end,
              wins = wins + case when v_r.rn = 1 and v_answered and not v_has_bots then 1 else 0 end,
              updated_at = now()
          where user_id = v_r.user_id;
        else
          -- Tek oyunculu (geliştirme modu): XP verilmez, xp_before = xp_after = mevcut XP
          select coalesce(max(xp), 0) into v_before from public.player_stats where user_id = v_r.user_id;
        end if;

        update public.game_players
        set xp_before = v_before,
            xp_after = v_before + v_gain,
            xp_gained = v_gain,
            xp_participation = v_part,
            xp_points = v_pts,
            xp_placement = v_plc,
            xp_first = v_first
        where game_id = p_game_id and user_id = v_r.user_id;
      end if;
    end loop;

    update public.games
    set status = 'finished', finished_at = now(), winner_id = v_winner, xp_applied = true
    where id = p_game_id;
  end if;

  -- Yanlışlarım defteri: bu oyundaki yanlış/boş cevapları deftere işler.
  -- Oyun başına BİR kez uygulanır (mistake_games işareti); finish_game kaç kez çağrılırsa çağrılsın
  -- wrong_count tekrar artmaz. Oyun 'finished' değilse hiçbir şey yapmaz.
  -- ETKİNLİK: Yanlışlarım defterine yazılmaz
  if v_game.mod = 'normal' then
    perform public._apply_mistakes(p_game_id);
  end if;

  -- ---- Sonuç: ilk çağrıda da sonraki çağrılarda da aynı koddan okunur ----
  select * into v_game from public.games where id = p_game_id;

  select coalesce(json_agg(json_build_object(
    'rank', t.rn,
    'user_id', t.user_id,
    'display_name', t.display_name,
    'avatar_key', t.avatar_key,
    'photo_url', t.photo_url,
    'is_bot', t.is_bot,
    'score', t.score,
    'current_q', t.current_q,
    'correct_count', t.correct_count,
    'wrong_count', t.wrong_count,
    'finished', t.finished_at is not null,
    'total_time_ms', t.total_time_ms,
    'rank_key', ra.rank_key,
    'rank_label', ra.rank_label,
    'xp_gained', coalesce(t.xp_gained, 0),
    'xp_before', coalesce(t.xp_before, 0),
    'xp_after', coalesce(t.xp_after, 0),
    'rank_label_before', rb.rank_label,
    'rank_label_after', ra.rank_label,
    'ranked_up', rb.rank_label <> ra.rank_label
  ) order by t.rn), '[]'::json)
  into v_ranking
  from (
    select row_number() over (order by gp.score desc, gp.total_time_ms asc, gp.joined_at asc) as rn,
           gp.*, pr.display_name, pr.avatar_key, pr.photo_url, pr.is_bot
    from public.game_players gp
    join public.profiles pr on pr.id = gp.user_id
    where gp.game_id = p_game_id
  ) t
  left join lateral public.rank_of(coalesce(t.xp_after, 0)) ra on true
  left join lateral public.rank_of(coalesce(t.xp_before, 0)) rb on true;

  -- breakdown: çağıran oyuncunun cevaplarından
  select count(*) filter (where dogru is true),
         count(*) filter (where dogru is false),
         coalesce(sum(puan) filter (where dogru is true), 0)
  into v_correct, v_wrong, v_sum_correct
  from public.answers
  where game_id = p_game_id and user_id = v_uid;

  select * into v_me from public.game_players where game_id = p_game_id and user_id = v_uid;

  return json_build_object(
    'winner_id', v_game.winner_id,
    'ranking', v_ranking,
    'breakdown', json_build_object(
      'base', 100 * v_correct,
      'bonus', v_sum_correct - 100 * v_correct,
      'penalty', 25 * v_wrong,
      'correct', v_correct,
      'wrong', v_wrong,
      'blank', greatest(0, v_game.total_questions - v_correct - v_wrong)
    ),
    'xp_breakdown', json_build_object(
      'participation', coalesce(v_me.xp_participation, 0),
      'points', coalesce(v_me.xp_points, 0),
      'placement', coalesce(v_me.xp_placement, 0),
      'first_finisher', coalesce(v_me.xp_first, 0),
      'total', coalesce(v_me.xp_gained, 0)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------
-- leave_game (kaynak: 0013 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public.leave_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_n int;
  v_new_host uuid;
  v_insan int;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;

  -- Kilit sırası: önce games, sonra game_players
  select * into v_game from public.games where id = p_game_id for update;
  if not found
     or not exists (select 1 from public.game_players where game_id = p_game_id and user_id = v_uid) then
    raise exception 'Bu oyuna erişimin yok';
  end if;
  if v_game.status <> 'lobby' then raise exception 'Oyun başladı'; end if;

  delete from public.game_players where game_id = p_game_id and user_id = v_uid;
  select count(*) into v_n from public.game_players where game_id = p_game_id;
  select count(*) into v_insan
  from public.game_players gp join public.profiles pr on pr.id = gp.user_id
  where gp.game_id = p_game_id and not pr.is_bot;

  -- Kimse kalmadıysa ya da yalnızca botlar kaldıysa oyunu sil (game_questions vb. cascade ile gider)
  -- ETKİNLİK: son öğrenci çıksa da lobi silinmez (sahne host'unundur)
  if v_game.mod = 'normal' and (v_n = 0 or v_insan = 0) then
    delete from public.games where id = p_game_id;
    return;
  end if;

  -- Host ayrıldıysa en eski oyuncuya devret
  v_new_host := v_game.host_id;
  if v_game.host_id = v_uid then
    -- Önce insanlar (bot host olmasın), sonra en eski
    select gp.user_id into v_new_host
    from public.game_players gp join public.profiles pr on pr.id = gp.user_id
    where gp.game_id = p_game_id
    order by pr.is_bot, gp.joined_at asc, gp.user_id asc
    limit 1;
  end if;

  update public.games
  set host_id = v_new_host,
      last_activity_at = now(),
      auto_start_at = case when is_public and v_n < 2 then null else auto_start_at end
  where id = p_game_id;
end;
$$;

-- ---------------------------------------------------------------------
-- _game_mistakes (kaynak: 0013 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public._game_mistakes(p_game_id uuid)
returns table (uid uuid, qid uuid, tbl text, pos int, ans text)
language sql
stable
security definer
set search_path = public
as $$
  select gp.user_id, gq.question_id, gq.source_table, gq.position,
         nullif(trim(a.secenek::text), '')
  from public.game_players gp
  join public.profiles pb on pb.id = gp.user_id and not pb.is_bot
  join public.game_questions gq on gq.game_id = gp.game_id
  left join public.answers a
    on a.game_id = gp.game_id and a.user_id = gp.user_id and a.position = gq.position
  where gp.game_id = p_game_id
    -- ETKİNLİK: etkinlik oyunları deftere girmez (finish_game, get_game_review ve backfill bunu kullanır)
    and not exists (select 1 from public.games ge where ge.id = gp.game_id and ge.mod = 'etkinlik')
    and (a.id is null or a.dogru is not true)
    and (a.id is not null
         or gq.position < gp.current_q
         or (gq.position = gp.current_q and gp.q_started_at is not null))
$$;

-- ---------------------------------------------------------------------
-- _daily_progress (kaynak: 0013 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public._daily_progress(p_uid uuid, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with gm as (
    select g.id, g.winner_id, g.is_public, gp.correct_count, gp.wrong_count,
           (select count(*) from public.game_players x
            join public.profiles px on px.id = x.user_id and not px.is_bot
            where x.game_id = g.id) as nplayers
    from public.games g
    join public.game_players gp on gp.game_id = g.id and gp.user_id = p_uid
    where g.status = 'finished'
      and g.mod = 'normal'  -- ETKİNLİK: günlük görevlere sayılmaz
      and gp.current_q >= 1
      and (g.finished_at at time zone 'Europe/Istanbul')::date = p_day
  ),
  an as (
    select a.dogru, gq.source_table
    from gm
    join public.answers a on a.game_id = gm.id and a.user_id = p_uid and a.secenek is not null
    join public.game_questions gq on gq.game_id = a.game_id and gq.position = a.position
  )
  select jsonb_build_object(
    'math10',    (select count(*) from an where source_table in ('matematik_tyt', 'matematik_ayt', 'matematik_lgs')),
    'win1',      (select count(*) from gm where winner_id = p_uid),
    'correct5',  (select count(*) from an where dogru is true),
    'friends2',  (select count(*) from gm where nplayers >= 3),
    'notebook3', (select count(*) from public.mistake_book mb
                  where mb.user_id = p_uid
                    and (mb.practice_resolved_at at time zone 'Europe/Istanbul')::date = p_day),
    'acc70',     (select count(*) from gm
                  where correct_count + wrong_count >= 5
                    and correct_count * 10 >= (correct_count + wrong_count) * 7),
    'quick1',    (select count(*) from gm where is_public),
    'games3',    (select count(*) from gm)
  )
$$;

-- ---------------------------------------------------------------------
-- _perf_rows (kaynak: 0011 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public._perf_rows(p_uid uuid, p_since timestamptz, p_exam text)
returns table (gid uuid, fin timestamptz, tbl text, qid uuid, outcome text, ms int)
language sql
stable
security definer
set search_path = public
as $$
  select g.id, g.finished_at, gq.source_table, gq.question_id,
         case when a.dogru is true then 'correct'
              when a.secenek is not null then 'wrong'
              else 'blank' end,
         a.sure_ms
  from public.games g
  join public.game_players gp on gp.game_id = g.id and gp.user_id = p_uid
  join public.game_questions gq on gq.game_id = g.id
  left join public.answers a
    on a.game_id = g.id and a.user_id = p_uid and a.position = gq.position
  where g.status = 'finished'
    and g.mod = 'normal'  -- ETKİNLİK: performansa sayılmaz
    and g.finished_at >= p_since
    and (a.id is not null
         or gq.position < gp.current_q
         or (gq.position = gp.current_q and gp.q_started_at is not null))
    and (p_exam is null
         or (case when right(gq.source_table, 4) = '_lgs' then 'lgs' else 'yks' end) = p_exam)
$$;

-- ---------------------------------------------------------------------
-- get_performance (kaynak: 0011 gövdesi + "ETKİNLİK:" satırları)
-- ---------------------------------------------------------------------

create or replace function public.get_performance(p_exam text default null, p_days int default 30)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_days int := least(greatest(coalesce(p_days, 30), 1), 365);
  v_today date := (now() at time zone 'Europe/Istanbul')::date;
  v_win timestamptz := now() - make_interval(days => v_days);
  v_since timestamptz;
  t record;
  v_part jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_gun date[];
  v_d date;
  v_streak int := 0;
  v_result json;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  if p_exam is not null and p_exam not in ('yks', 'lgs') then raise exception 'Geçersiz sınav'; end if;

  -- Hem pencere hem son 7 gün için gereken en eski tarih
  v_since := least(v_win, ((v_today - 6)::timestamp at time zone 'Europe/Istanbul'));

  -- Satırlar soru tablosuna göre (topic için) tek tek çekilir; silinmiş soru join'de elenir
  for t in select distinct tbl from public._perf_rows(v_uid, v_since, p_exam) order by 1 loop
    execute format($f$
      select coalesce(jsonb_agg(jsonb_build_object(
        'gid', r.gid, 'fin', r.fin, 'tbl', r.tbl,
        'topic', coalesce(nullif(btrim(q.topic), ''), 'Diğer'),
        'outcome', r.outcome, 'ms', r.ms)), '[]'::jsonb)
      from public._perf_rows($1, $2, $3) r
      join public.%I q on q.id = r.qid
      where r.tbl = $4$f$, t.tbl)
    into v_part
    using v_uid, v_since, p_exam, t.tbl;
    v_rows := v_rows || v_part;
  end loop;

  -- Seri: tüm bitmiş oyunlardaki oyun günleri (filtrelerden bağımsız)
  select coalesce(array_agg(distinct (g.finished_at at time zone 'Europe/Istanbul')::date), '{}')
  into v_gun
  from public.games g
  join public.game_players gp on gp.game_id = g.id and gp.user_id = v_uid
  where g.status = 'finished' and gp.current_q >= 1
    and g.mod = 'normal';  -- ETKİNLİK: seriye sayılmaz

  v_d := case when v_today = any(v_gun) then v_today
              when (v_today - 1) = any(v_gun) then v_today - 1
              else null end;
  while v_d is not null and v_d = any(v_gun) loop
    v_streak := v_streak + 1;
    v_d := v_d - 1;
  end loop;

  with x as (
    select (e->>'gid')::uuid as gid,
           (e->>'fin')::timestamptz as fin,
           e->>'tbl' as tbl,
           e->>'topic' as topic,
           e->>'outcome' as outcome,
           nullif(e->>'ms', '')::int as ms
    from jsonb_array_elements(v_rows) e
  ),
  w as (select * from x where fin >= v_win),
  tot as (
    select count(distinct gid)::int as games,
           count(*) filter (where outcome in ('correct', 'wrong'))::int as answered,
           count(*) filter (where outcome = 'correct')::int as correct,
           count(*) filter (where outcome = 'wrong')::int as wrong,
           count(*) filter (where outcome = 'blank')::int as blank,
           coalesce(round(avg(ms) filter (where outcome in ('correct', 'wrong')))::int, 0) as avg_ms
    from w
  ),
  subj as (
    select tbl,
           count(*) filter (where outcome in ('correct', 'wrong'))::int as answered,
           count(*) filter (where outcome = 'correct')::int as correct,
           coalesce(round(avg(ms) filter (where outcome in ('correct', 'wrong')))::int, 0) as avg_ms
    from w group by tbl
  ),
  top as (
    select tbl, topic,
           count(*) filter (where outcome in ('correct', 'wrong'))::int as answered,
           count(*) filter (where outcome = 'correct')::int as correct
    from w group by tbl, topic
  ),
  dy as (
    select (fin at time zone 'Europe/Istanbul')::date as d,
           count(*) filter (where outcome in ('correct', 'wrong'))::int as answered,
           count(*) filter (where outcome = 'correct')::int as correct
    from x
    where (fin at time zone 'Europe/Istanbul')::date >= v_today - 6
    group by 1
  )
  select json_build_object(
    'totals', (select json_build_object(
        'games', games, 'answered', answered, 'correct', correct, 'wrong', wrong, 'blank', blank,
        'avg_time_ms', avg_ms,
        'accuracy', case when answered > 0 then round(100.0 * correct / answered, 1) else 0 end)
      from tot),
    'by_subject', coalesce((
      select json_agg(json_build_object(
          'exam', case when right(tbl, 4) = '_lgs' then 'lgs' else 'yks' end,
          'subject', public.question_label(tbl),
          'answered', answered, 'correct', correct,
          'accuracy', round(100.0 * correct / answered, 1),
          'avg_time_ms', avg_ms) order by answered desc, tbl)
      from subj where answered > 0), '[]'::json),
    'by_topic', coalesce((
      select json_agg(json_build_object(
          'exam', case when right(tbl, 4) = '_lgs' then 'lgs' else 'yks' end,
          'subject', public.question_label(tbl),
          'topic', topic,
          'answered', answered, 'correct', correct,
          'accuracy', round(100.0 * correct / answered, 1),
          'low_sample', answered < 3)
        order by (answered < 3), round(100.0 * correct / answered, 1), answered desc, tbl, topic)
      from top where answered > 0), '[]'::json),
    'daily', (
      select json_agg(json_build_object(
          'date', to_char(v_today - 6 + i, 'YYYY-MM-DD'),
          'answered', coalesce(dy.answered, 0),
          'correct', coalesce(dy.correct, 0)) order by i)
      from generate_series(0, 6) i
      left join dy on dy.d = v_today - 6 + i),
    'streak_days', v_streak
  ) into v_result;

  return v_result;
end;
$$;

-- =====================================================================
-- 7. create_event_game(p_pin): etkinlik lobisi açar. HOST game_players'a EKLENMEZ.
-- Soru seçimi: aktif sorulardan her grup değerinden en çok 1 (grup null olanlar ayrı ayrı sayılır), rastgele 20.
-- =====================================================================
create or replace function public.create_event_game(p_pin text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_pin text;
  v_ids uuid[];
  v_alpha constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_game_id uuid;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'Önce profil oluştur';
  end if;

  select value into v_pin from public.app_settings where key = 'etkinlik_pin';
  if v_pin is null or p_pin is null or btrim(p_pin) <> v_pin then
    raise exception 'Geçersiz etkinlik kodu';
  end if;

  -- Her gruptan bir soru (grup boşsa soru kendi grubu), sonra rastgele 20
  select array_agg(s.id) into v_ids
  from (
    select b.id
    from (
      select distinct on (coalesce(nullif(btrim(q.grup), ''), 'null:' || q.id::text)) q.id
      from public.mta_etkinlik q
      where q.aktif
      order by coalesce(nullif(btrim(q.grup), ''), 'null:' || q.id::text), random()
    ) b
    order by random()
    limit 20
  ) s;
  if coalesce(array_length(v_ids, 1), 0) < 20 then
    raise exception 'Bu kategori için yeterli soru yok: mta_etkinlik';
  end if;

  -- Benzersiz kod (games.code tüm oyunlar arasında unique)
  loop
    v_code := 'QZ-' || (
      select string_agg(substr(v_alpha, 1 + floor(random() * 32)::int, 1), '')
      from generate_series(1, 4)
    );
    exit when not exists (select 1 from public.games where code = v_code);
  end loop;

  insert into public.games (code, kategori, host_id, mod, total_questions, duration_ms, max_players, hizlanma, is_public, last_activity_at)
  values (v_code, 'mta', v_uid, 'etkinlik', 20, 300000, 40, false, false, now())
  returning id into v_game_id;

  -- Herkes aynı sırayı görür: sıra bir kez, rastgele belirlenir (position 0..19)
  insert into public.game_questions (game_id, position, source_table, question_id)
  select v_game_id, (row_number() over (order by random()) - 1)::int, 'mta_etkinlik', t.qid
  from unnest(v_ids) as t(qid);

  return json_build_object('game_id', v_game_id, 'code', v_code);
end;
$$;

-- =====================================================================
-- 8. join_game (0009 gövdesi + ETKİNLİK satırları): lobi sınırı games.max_players
-- =====================================================================
create or replace function public.join_game(p_code text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_n int;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;

  -- Aynı anda katılımlarda sayım yarışını önlemek için oyun satırını kilitle
  select * into v_game from public.games where code = upper(trim(p_code)) for update;
  if not found then raise exception 'Kod bulunamadı'; end if;

  -- ETKİNLİK: sahne (host) cihazı yarışa oyuncu olarak giremez
  if v_game.mod = 'etkinlik' and v_game.host_id = v_uid then
    raise exception 'Sunucu yarışa katılamaz';
  end if;

  -- Zaten üyeyse yeniden bağlanma (oyun başlamış olsa da)
  if exists (select 1 from public.game_players where game_id = v_game.id and user_id = v_uid) then
    return json_build_object('game_id', v_game.id);
  end if;

  if v_game.status <> 'lobby' then raise exception 'Oyun başladı'; end if;
  -- ETKİNLİK: sınır 5 yerine oyunun kendi sınırı (normal oyunda varsayılan 5)
  if (select count(*) from public.game_players where game_id = v_game.id) >= v_game.max_players then
    raise exception 'Lobi dolu';
  end if;
  -- Herkese açık lobide geri sayım bittiyse yeni oyuncu alınmaz
  if v_game.is_public and v_game.auto_start_at is not null and v_game.auto_start_at <= now() then
    raise exception 'Oyun başlamak üzere';
  end if;
  -- ETKİNLİK: host'un attığı oyuncu geri giremez
  if exists (select 1 from public.game_kicked where game_id = v_game.id and user_id = v_uid) then
    raise exception 'Bu lobiden çıkarıldın';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'Önce profil oluştur';
  end if;

  insert into public.game_players (game_id, user_id) values (v_game.id, v_uid);
  select count(*) into v_n from public.game_players where game_id = v_game.id;

  update public.games
  set last_activity_at = now(),
      auto_start_at = case
        when mod = 'etkinlik' then null          -- ETKİNLİK: otomatik başlama hiç yok
        when not is_public then auto_start_at
        when v_n >= 5 then now()
        when v_n = 2 then now() + interval '10 seconds'
        else auto_start_at
      end
  where id = v_game.id;

  return json_build_object('game_id', v_game.id);
end;
$$;

-- =====================================================================
-- 9. start_game (0002 gövdesi + ETKİNLİK): etkinlikte en az 2 oyuncu (min_players 1 olsa bile)
-- Yalnızca host başlatır (zaten host_id kontrolü var). started_at = now() + 3 sn aynı.
-- =====================================================================
create or replace function public.start_game(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_min int;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;

  select * into v_game from public.games where id = p_game_id for update;
  if not found then raise exception 'Oyun bulunamadı'; end if;
  if v_game.host_id <> v_uid then raise exception 'Sadece host başlatabilir'; end if;
  if v_game.status <> 'lobby' then raise exception 'Oyun zaten başladı'; end if;

  v_min := case when v_game.mod = 'etkinlik' then greatest(2, public.min_players()) else public.min_players() end;
  if (select count(*) from public.game_players where game_id = p_game_id) < v_min then
    raise exception 'En az % oyuncu gerekli', v_min;
  end if;

  -- 3 sn geri sayımdan sonra başlar
  update public.games
  set status = 'playing', started_at = now() + interval '3 seconds'
  where id = p_game_id;

  update public.game_players
  set current_q = 0, q_started_at = null
  where game_id = p_game_id;
end;
$$;

-- =====================================================================
-- 10. kick_player: yalnızca etkinlik host'u, yalnızca lobby durumunda
-- Kilit sırası: önce games, sonra game_players (lobi kuralı).
-- =====================================================================
create or replace function public.kick_player(p_game_id uuid, p_user_id uuid)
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
  if v_game.mod <> 'etkinlik' then raise exception 'Bu oyunda oyuncu çıkarılamaz'; end if;
  if v_game.host_id <> v_uid then raise exception 'Sadece host oyuncu çıkarabilir'; end if;
  if v_game.status <> 'lobby' then raise exception 'Oyun başladı'; end if;

  delete from public.game_players where game_id = p_game_id and user_id = p_user_id;
  if not found then raise exception 'Oyuncu bulunamadı'; end if;

  insert into public.game_kicked (game_id, user_id) values (p_game_id, p_user_id) on conflict do nothing;
  update public.games set last_activity_at = now() where id = p_game_id;
end;
$$;

-- =====================================================================
-- 11. get_game / get_game_by_id (0013 gövdesi + ETKİNLİK): etkinlik host'u (oyuncu olmadan) okuyabilir.
-- Etkinlikte botlar hiç işlenmez. Normal oyunda davranış aynı.
-- =====================================================================
create or replace function public.get_game(p_code text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_mod text;
  v_host boolean;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  select id, mod, (mod = 'etkinlik' and host_id = v_uid) into v_id, v_mod, v_host
  from public.games where code = upper(trim(p_code));
  if v_id is null then raise exception 'Kod bulunamadı'; end if;
  if not v_host
     and not exists (select 1 from public.game_players where game_id = v_id and user_id = v_uid) then
    raise exception 'Bu oyuna erişimin yok';
  end if;
  if v_mod = 'normal' and public._bot_modu_acik() then
    perform public.bot_doldur(v_id);
    perform public.bot_ilerlet(v_id);
  end if;
  return public.game_snapshot(v_id);
end;
$$;

create or replace function public.get_game_by_id(p_game_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_mod text;
  v_host boolean;
begin
  if v_uid is null then raise exception 'Oturum yok'; end if;
  select mod, (mod = 'etkinlik' and host_id = v_uid) into v_mod, v_host
  from public.games where id = p_game_id;
  if not found then
    raise exception 'Oyun bulunamadı';
  end if;
  if not v_host
     and not exists (select 1 from public.game_players where game_id = p_game_id and user_id = v_uid) then
    raise exception 'Bu oyuna erişimin yok';
  end if;
  if v_mod = 'normal' and public._bot_modu_acik() then
    perform public.bot_doldur(p_game_id);
    perform public.bot_ilerlet(p_game_id);
  end if;
  return public.game_snapshot(p_game_id);
end;
$$;

-- =====================================================================
-- 12. get_event_results: yalnızca etkinlik host'u (CSV indirme için tüm oyuncular)
-- =====================================================================
create or replace function public.get_event_results(p_game_id uuid)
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
    'code', v_game.code,
    'status', v_game.status,
    'total_questions', v_game.total_questions,
    'players', coalesce((
      select json_agg(json_build_object(
        'rank', t.rn,
        'user_id', t.user_id,
        'display_name', t.display_name,
        'score', t.score,
        'correct_count', t.correct_count,
        'wrong_count', t.wrong_count,
        'blank_count', greatest(0, v_game.total_questions - t.correct_count - t.wrong_count),
        'total_time_ms', t.total_time_ms
      ) order by t.rn)
      from (
        select row_number() over (order by gp.score desc, gp.total_time_ms asc, gp.joined_at asc) as rn,
               gp.user_id, pr.display_name, gp.score, gp.correct_count, gp.wrong_count, gp.total_time_ms
        from public.game_players gp
        join public.profiles pr on pr.id = gp.user_id
        where gp.game_id = p_game_id
      ) t
    ), '[]'::json)
  );
end;
$$;

-- =====================================================================
-- 13. Yetkiler (yeniden tanımlananlar için create or replace yetkileri korur; yine de açıkça yazılır)
-- =====================================================================
revoke all on function public.create_event_game(text) from public, anon;
grant execute on function public.create_event_game(text) to authenticated;
revoke all on function public.kick_player(uuid, uuid) from public, anon;
grant execute on function public.kick_player(uuid, uuid) to authenticated;
revoke all on function public.get_event_results(uuid) from public, anon;
grant execute on function public.get_event_results(uuid) to authenticated;

revoke all on function public.join_game(text) from public, anon;
grant execute on function public.join_game(text) to authenticated;
revoke all on function public.start_game(uuid) from public, anon;
grant execute on function public.start_game(uuid) to authenticated;
revoke all on function public.get_game(text) from public, anon;
grant execute on function public.get_game(text) to authenticated;
revoke all on function public.get_game_by_id(uuid) from public, anon;
grant execute on function public.get_game_by_id(uuid) to authenticated;
revoke all on function public.submit_answer(uuid, int, text) from public, anon;
grant execute on function public.submit_answer(uuid, int, text) to authenticated;
revoke all on function public.finish_game(uuid) from public, anon;
grant execute on function public.finish_game(uuid) to authenticated;
revoke all on function public.leave_game(uuid) from public, anon;
grant execute on function public.leave_game(uuid) to authenticated;
revoke all on function public.get_performance(text, int) from public, anon;
grant execute on function public.get_performance(text, int) to authenticated;

-- İç fonksiyonlar: istemci erişimi YOK
revoke all on function public.question_label(text) from public, anon, authenticated;
revoke all on function public._game_mistakes(uuid) from public, anon, authenticated;
revoke all on function public._daily_progress(uuid, date) from public, anon, authenticated;
revoke all on function public._perf_rows(uuid, timestamptz, text) from public, anon, authenticated;

