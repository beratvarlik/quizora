# Etkinlik Modu (MTA öğrenci etkinliği) — backend

Normal oyundan ayrı mod. Normal mod (5 kişi, 10 soru, 120 sn, 2×, XP) değişmez. Şema: `supabase/migrations/0015_etkinlik_modu.sql` (0014'ten sonra) ve `0016_etkinlik_sure_ve_noktalar.sql` (süre ayarı + soru bazlı noktalar; 0015'ten sonra). İkisi de yeniden çalıştırılabilir.

## Kurallar
| | Etkinlik oyunu |
|---|---|
| Kimlik | `games.kategori = 'mta'`, `games.mod = 'etkinlik'` |
| Soru | `mta_etkinlik` havuzundan 20 rastgele; aynı `grup`tan en çok 1 (boş `grup` = soru kendi grubu); herkes aynı sırada |
| Süre / oyuncu | Varsayılan 300 sn (host lobide 1-60 dk arası ayarlar), en çok 40 oyuncu (`games.max_players`), 2× kapalı (`games.hizlanma = false`) |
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
- `set_event_duration(game_id, saniye)` (0016) — yalnızca etkinlik host'u, yalnızca lobide, 60-3600 sn. Sahne lobisinde "Yarış süresi" − / + ve 3-5-10-15 dk düğmeleriyle ayarlanır; yarış başlayınca kilitlenir. Öğrenci telefonları yeni süreyi canlı alır.
- `get_event_progress(game_id)` (0016) — yalnızca host: oyuncu başına soru sonuç dizisi (`D` doğru, `Y` yanlış, `B` boş, `-` henüz yok; şık bilgisi dönmez). Sahne alt şeridindeki renkli noktalar bundan gelir (yeşil doğru, kırmızı yanlış, sarı boş). 0016 çalışmamışsa noktalar yalnızca ilerlemeyi gösterir.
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

# Etkinlik günü — adım adım

## Öncesi (bir gün önce)
1. **Migration:** `0015_etkinlik_modu.sql` Supabase SQL Editor'de çalıştırılmış olmalı (0014'ten sonra). Kontrol: `npx tsx scripts/check-schema.ts`.
2. **Sorular:** yukarıdaki "Sorular" adımlarıyla yükle; `soru-durumu.ts` → ETKİNLİK HAVUZU en az 20 FARKLI grup göstermeli.
3. **PIN:** gör/değiştir (bölüm "PIN"). Sunucu kişiye yalnızca PIN'i ver.
4. **Anonim giriş sınırı:** Supabase → Authentication → Rate Limits → "Anonymous sign-ins" değerini yükselt (ör. 500). Varsayılan IP başına saatte 30'dur; tüm öğrenciler aynı Wi-Fi'de (tek IP) olacağı için aşılırsa "Çok fazla deneme yapıldı" görülür.
5. **Deneme:** `npx tsx scripts/e2e-sim.ts --etkinlik --oyuncu 30` (sınır yükseltildiyse) ve `npx tsx scripts/security-test.ts`.

## Gün içinde
1. Sunucu bilgisayarı projektöre bağla, tarayıcıda `<site>/etkinlik` aç (menüde görünmez). Giriş yoksa sunucu adı sorulur.
2. PIN'i yaz → "Etkinlik lobisi aç". `/sahne/KOD` açılır; tam ekran düğmesiyle projeksiyona al (1920×1080 ve 1366×768 test edildi).
3. Öğrenciler QR'ı okur ya da `/join/KOD` açar, ad + hazır avatar seçer (fotoğraf yüklenmez). Sahnede katılanlar görünür (en çok 40).
4. Herkes katılınca "Yarışı başlat" (en az 2 oyuncu). 3-2-1 sonrası yarış 5 dakika sürer; herkes 20 soruyu bitirirse ya da süre dolarsa kendiliğinden biter.
5. Bitişte podyum açılır, ardından tam tablo. "Sonuçları CSV indir": UTF-8 BOM'lu, `;` ayraçlı (Türkçe Excel'de doğrudan açılır).
6. Ses: sağ üstteki hoparlör düğmesi. Tarayıcı ses için ilk tıklamayı bekleyebilir; sahneye bir kez tıkla.

## Sorun giderme
| Belirti | Çözüm |
|---|---|
| "Çok fazla deneme yapıldı, biraz bekleyip tekrar dene" | Anonim giriş hız sınırı doldu. Sınırı yükselt (yukarıda adım 4); en çok 1 saat içinde kendiliğinden açılır. Yeni giren öğrenciler etkilenir, oyundakiler etkilenmez. |
| "Geçersiz etkinlik kodu" | PIN yanlış; `select value from app_settings where key='etkinlik_pin';` ile bak. |
| "Bu kategori için yeterli soru yok: mta_etkinlik" | Havuzda 20'den az farklı grup var; soru yükle. |
| Öğrenci lobide "Lobi dolu" görüyor | 40 kişi doldu. Gelmeyen/yanlış girenleri sahnede ✕ ile çıkar. |
| Öğrencinin bağlantısı koptu | Sayfayı yenilemesi yeterli: oturum korunur, lobiye ya da kaldığı soruya döner. Yarış başladıktan sonra yeni katılım olmaz. Süre sunucuda işlediği için kopukluk süre kaybettirir. |
| Sahne ekranı güncellenmiyor | Sahne sayfasını yenile (host oturumu korunur). Aynı tarayıcıdan açıldığından emin ol; başka tarayıcı/gizli pencere farklı host olur ve "Bu ekran yalnızca sunucu içindir" der. |
| Yanlış kişi girdi | Lobide kartındaki ✕ → "Çıkar". Atılan aynı lobiye geri giremez ("Bu lobiden çıkarıldın"). Yarış başladıktan sonra çıkarılamaz. |
| Süre doldu ama podyum gelmedi | Sahne `finish_game`'i otomatik dener; gelmezse "Tam sıralamayı göster →" ya da sayfa yenile (`finish_game` idempotenttir). |
| CSV'de Türkçe karakter bozuk | Dosyayı çift tıkla aç (BOM var). "Metinden içe aktar" kullanıyorsan kodlamayı UTF-8 seç. |

