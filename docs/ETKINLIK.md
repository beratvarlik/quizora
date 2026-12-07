# Etkinlik Modu (MTA öğrenci etkinliği) — backend

Normal oyundan ayrı mod. Normal mod (5 kişi, 10 soru, 120 sn, 2×, XP) değişmez. Şema: `supabase/migrations/0015_etkinlik_modu.sql` (0014'ten sonra çalıştırılır, yeniden çalıştırılabilir).

## Kurallar
| | Etkinlik oyunu |
|---|---|
| Kimlik | `games.kategori = 'mta'`, `games.mod = 'etkinlik'` |
| Soru | `mta_etkinlik` havuzundan 20 rastgele; aynı `grup`tan en çok 1 (boş `grup` = soru kendi grubu); herkes aynı sırada |
| Süre / oyuncu | 300 sn, en çok 40 oyuncu (`games.max_players`), 2× kapalı (`games.hizlanma = false`) |
| Puan | Değişmez (100–200 / −25 / 0) |
| Host | Sahne cihazı; `game_players`'a EKLENMEZ, oyuncu işlemi yapamaz. Yalnızca host başlatır (en az 2 oyuncu), otomatik başlama yok |
| Yazılmayanlar | XP, `player_stats` (wins, games_played), `mistake_book`, performans, günlük görevler |

## RPC'ler (hepsi giriş ister)
- `create_event_game(p_pin)` → `{game_id, code}`. Profil şart. Hatalar: `Geçersiz etkinlik kodu`, `Bu kategori için yeterli soru yok: mta_etkinlik`.
- `join_game(code)` — sınır `games.max_players`; host katılamaz (`Sunucu yarışa katılamaz`); atılan geri giremez (`Bu lobiden çıkarıldın`).
- `start_game(game_id)` — yalnızca host; etkinlikte en az 2 oyuncu.
- `kick_player(game_id, user_id)` — yalnızca etkinlik host'u, yalnızca lobby.
- `get_game` / `get_game_by_id` — etkinlikte host (oyuncu olmadan) okuyabilir. Host realtime'da `games` ve `game_players` değişikliklerini de alır (RLS: `games_select_host`, `game_players_select_host`).
- `finish_game(game_id)` — host da çağırabilir (yalnızca sonucu alır). Etkinlikte `xp_*` kazanımı 0, `xp_before = xp_after` (rank etiketleri değişmez), `ranked_up = false`.
- `get_game_review` — oyuncular için çalışır (20 soru), `added_to_notebook = 0`.
- `get_event_results(game_id)` — yalnızca host: `{code, status, total_questions, players:[{rank, user_id, display_name, score, correct_count, wrong_count, blank_count, total_time_ms}]}` (CSV indirme için).

## PIN
`app_settings.etkinlik_pin` ilk çalıştırmada rastgele 6 hane atanır (mevcut değer ezilmez). Görmek / değiştirmek (SQL Editor):
```sql
select value from app_settings where key = 'etkinlik_pin';
update app_settings set value = '482913' where key = 'etkinlik_pin';
```

## Sorular
Havuz tablosu `mta_etkinlik` (4 şık, `dogru_sik` A–D, `grup`). Yükleme (`tablo` sütunu `mta_etkinlik`, isteğe bağlı `grup`):
```
npx tsx scripts/import-questions.ts scripts/mta-etkinlik-sorulari.csv --dry-run
npx tsx scripts/import-questions.ts scripts/mta-etkinlik-sorulari.csv
npx tsx scripts/soru-durumu.ts      # "ETKİNLİK HAVUZU": soru ve farklı grup sayısı (≥ 20 gerekir)
```
