// Quizora Etkinlik Modu uçtan uca simülasyonu (+ yük ölçümü).
// Doğrudan:  npx tsx scripts/e2e-etkinlik.ts [--oyuncu 30] [--dusunme 800-2500]
// ya da:     npx tsx scripts/e2e-sim.ts --etkinlik [--oyuncu 30] [--kategori mta]
// Önce: 0015_etkinlik_modu.sql çalıştırılmış ve mta_etkinlik'te ≥ 20 farklı grup olmalı.
// Anonim giriş: oyuncu + 1 host kadar (varsayılan 31). Supabase varsayılanı IP başına saatte 30 → sınırı yükselt
// (Authentication → Rate Limits → "Anonymous sign-ins") ya da --oyuncu 25 ile çalıştır.
//
// Adımlar:
//  A) Yarış: host PIN ile lobi açar, N oyuncu katılır (hepsi subscribeGame ile izler, host da), host başlatır,
//     her oyuncu 20 soruyu kendi hızında çözer; HTTP istekleri sayılır ve süreleri ölçülür.
//  B) Doğrulamalar: 20 cevap/oyuncu, puan toplamları, sıralama, get_event_results, finish_game idempotent,
//     XP/player_stats/mistake_book/daily_claims/global_scores değişmedi.
//  C) Süre dolunca biten oyun: 3 oyunculu ikinci lobi; süre geçmişe çekilir, host bitirir, biten/bitmeyen oyuncular.
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { createApi, type Istemci } from '../src/lib/api.ts'
import type { GameResult, GameSnapshot, QuizoraApi, Secenek } from '../src/types.ts'

config({ path: '.env.local' })

const url = process.env.VITE_SUPABASE_URL
const anonKey = process.env.VITE_SUPABASE_ANON_KEY
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const eksik = [['VITE_SUPABASE_URL', url], ['VITE_SUPABASE_ANON_KEY', anonKey], ['SUPABASE_SERVICE_ROLE_KEY', serviceKey]]
  .filter(([, v]) => !v)
  .map(([a]) => a)
if (eksik.length > 0) {
  console.error(`HATA: .env.local içinde eksik değişken: ${eksik.join(', ')}`)
  process.exit(1)
}

// =====================================================================
// Argümanlar
// =====================================================================
function argumanOku(ad: string): string | undefined {
  const i = process.argv.indexOf(ad)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const OYUNCU_EN_COK = 40 // etkinlikte games.max_players
const oyuncuSayisi = Number(argumanOku('--oyuncu') ?? '30')
const kategoriArg = argumanOku('--kategori')
const [dusMin, dusMax] = (argumanOku('--dusunme') ?? '800-2500').split('-').map(Number)
if (!Number.isInteger(oyuncuSayisi) || oyuncuSayisi < 4 || oyuncuSayisi > OYUNCU_EN_COK) {
  console.error(`HATA: --oyuncu etkinlikte 4 ile ${OYUNCU_EN_COK} arasında olmalı`)
  process.exit(1)
}
if (kategoriArg !== undefined && kategoriArg !== 'mta') {
  console.error("HATA: etkinlik modunda --kategori yalnızca 'mta' olabilir")
  process.exit(1)
}
if (!Number.isFinite(dusMin) || !Number.isFinite(dusMax) || dusMin < 0 || dusMax < dusMin) {
  console.error('HATA: --dusunme "en-çok" biçiminde ms olmalı (ör. 800-2500)')
  process.exit(1)
}

const SORU = 20
const SURE_MS = 300_000
const SIKLAR: Secenek[] = ['A', 'B', 'C', 'D']

// =====================================================================
// Rapor
// =====================================================================
interface Kayit { ad: string; gecti: boolean; ms: number; ayrinti: string }
const kayitlar: Kayit[] = []
function kontrol(kosul: boolean, mesaj: string): void {
  if (!kosul) throw new Error(mesaj)
}
async function adim(ad: string, is: () => Promise<string | void>): Promise<boolean> {
  const t0 = Date.now()
  let gecti = true
  let ayrinti = ''
  try {
    ayrinti = (await is()) ?? ''
  } catch (e) {
    gecti = false
    ayrinti = e instanceof Error ? e.message : String(e)
  }
  const ms = Date.now() - t0
  kayitlar.push({ ad, gecti, ms, ayrinti })
  console.log(`${gecti ? 'geçti' : 'KALDI'} — ${ad} (${ms} ms)${ayrinti ? ` — ${ayrinti}` : ''}`)
  return gecti
}
const bekle = (ms: number) => new Promise((r) => setTimeout(r, ms))
const rastgele = (a: number, b: number) => a + Math.random() * (b - a)
async function hataMesaji(is: () => PromiseLike<unknown>): Promise<string | null> {
  try {
    await is()
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

// =====================================================================
// HTTP ölçümü: her istemcinin fetch'i sarılır (RPC adı, süre, yanıt boyutu, durum)
// =====================================================================
interface Olcum { ad: string; ms: number; bayt: number; ok: boolean }
const olcumler: Olcum[] = []
let olcumAcik = false

function istekAdi(u: string): string {
  const m = u.match(/\/rest\/v1\/(rpc\/)?([^?/]+)/)
  if (m) return `${m[1] ? 'rpc' : 'rest'}:${m[2]}`
  if (u.includes('/auth/')) return 'auth'
  return 'diger'
}
const olculuFetch: typeof fetch = async (girdi, secenek) => {
  const u = typeof girdi === 'string' ? girdi : girdi instanceof URL ? girdi.href : girdi.url
  const t0 = Date.now()
  let res: Response
  try {
    res = await fetch(girdi, { ...secenek, signal: AbortSignal.timeout(30_000) })
  } catch (e) {
    if (olcumAcik) olcumler.push({ ad: istekAdi(u), ms: Date.now() - t0, bayt: 0, ok: false })
    throw e
  }
  if (olcumAcik) {
    const bayt = Number(res.headers.get('content-length') ?? (await res.clone().text()).length)
    olcumler.push({ ad: istekAdi(u), ms: Date.now() - t0, bayt, ok: res.ok })
  }
  return res
}

// =====================================================================
// Ortak durum
// =====================================================================
const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } })
const istemciler: Istemci[] = []
const kullanicilar: string[] = []
const oyunlar: string[] = []
const abonelikler: Array<() => void> = []

interface Oyuncu { ad: string; api: QuizoraApi; id: string }
async function oyuncuOlustur(ad: string): Promise<Oyuncu> {
  const client = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: olculuFetch } })
  istemciler.push(client)
  const api = createApi(client)
  const id = await api.ensureSession()
  kullanicilar.push(id)
  await api.saveProfile({ displayName: ad, avatarKey: 'avatar-1' })
  return { ad, api, id }
}

async function dogruSiklar(gameId: string): Promise<Secenek[]> {
  const { data, error } = await admin.from('game_questions').select('position, source_table, question_id').eq('game_id', gameId).order('position')
  if (error || !data) throw new Error(`game_questions: ${error?.message}`)
  kontrol(data.length === SORU && data.every((g) => g.source_table === 'mta_etkinlik'), `game_questions: ${data.length} satır, kaynak ${[...new Set(data.map((g) => g.source_table))].join(',')}`)
  return Promise.all(
    data.map(async (g) => {
      const { data: q, error: e } = await admin.from('mta_etkinlik').select('dogru_sik').eq('id', g.question_id).single()
      if (e || !q) throw new Error(`mta_etkinlik: ${e?.message}`)
      return String(q.dogru_sik) as Secenek
    }),
  )
}

// Sunucudaki puan formülü (süre ms): doğru 100..200, yanlış −25, boş 0
const puanAraligindaMi = (dogru: boolean | null, puan: number) => (dogru === null ? puan === 0 : dogru ? puan >= 100 && puan <= 200 : puan === -25)

interface CevapKaydi { pos: number; gonderilen: Secenek | null; dogruSik: Secenek; puan: number; newScore: number; correct: boolean }
interface OyuncuIzi { o: Oyuncu; cevaplar: CevapKaydi[]; hata: string | null; sizinti: string | null }

async function coz(o: Oyuncu, gameId: string, siklar: Secenek[], dogruOlasilik: number, bosOlasilik: number, kacSoru = SORU): Promise<OyuncuIzi> {
  const iz: OyuncuIzi = { o, cevaplar: [], hata: null, sizinti: null }
  try {
    for (let pos = 0; pos < kacSoru; pos++) {
      const soru = await o.api.getQuestion(gameId, pos)
      if (Object.keys(soru).sort().join(',') !== 'ders,imageUrl,options,position,text' || Object.keys(soru.options).sort().join('') !== 'ABCD' || soru.ders !== 'MTA Etkinlik') {
        iz.sizinti = `soru şekli: ${Object.keys(soru).join(',')}; şıklar ${Object.keys(soru.options).sort().join('')}; ders '${soru.ders}'`
      }
      const yasakli = [...Object.keys(soru), ...Object.keys(soru.options)].filter((k) => /dogru|aciklama|aktif|correct|grup/i.test(k))
      if (yasakli.length > 0) iz.sizinti = `alan sızdı: ${yasakli.join(', ')}`
      await bekle(rastgele(dusMin, dusMax))
      const r = Math.random()
      const gonderilen: Secenek | null = r < bosOlasilik ? null : r < bosOlasilik + dogruOlasilik ? siklar[pos] : SIKLAR.find((s) => s !== siklar[pos])!
      const s = await o.api.submitAnswer(gameId, pos, gonderilen)
      iz.cevaplar.push({ pos, gonderilen, dogruSik: siklar[pos], puan: s.points, newScore: s.newScore, correct: s.correct })
      if (s.correctOption !== siklar[pos]) iz.sizinti = `submit_answer correctOption ${s.correctOption} ≠ ${siklar[pos]} (pozisyon ${pos})`
      if (s.speedupTriggered) iz.sizinti = '2× tetiklendi (hizlanma=false olmalı)'
    }
  } catch (e) {
    iz.hata = e instanceof Error ? e.message : String(e)
  }
  return iz
}

async function durumOku(idler: string[]) {
  const [stats, defter, gorev, skor] = await Promise.all([
    admin.from('player_stats').select('user_id, xp, wins, games_played').in('user_id', idler),
    admin.from('mistake_book').select('user_id', { count: 'exact', head: true }).in('user_id', idler),
    admin.from('daily_claims').select('user_id', { count: 'exact', head: true }).in('user_id', idler),
    admin.from('global_scores').select('user_id, total_points, wins').in('user_id', idler),
  ])
  for (const r of [stats, defter, gorev, skor]) if (r.error) throw new Error(`durum okuma: ${r.error.message}`)
  const sirali = <T extends { user_id: string }>(d: T[] | null) => JSON.stringify([...(d ?? [])].sort((a, b) => a.user_id.localeCompare(b.user_id)))
  return { stats: sirali(stats.data), defter: defter.count ?? 0, gorev: gorev.count ?? 0, skor: sirali(skor.data) }
}

// =====================================================================
// Yük raporu
// =====================================================================
function yuzdelik(sirali: number[], p: number): number {
  if (sirali.length === 0) return 0
  return sirali[Math.min(sirali.length - 1, Math.ceil((p / 100) * sirali.length) - 1)]
}
function yukRaporu(sureSn: number): { satirlar: string[]; toplam: number; p95: number; hata: number } {
  const gruplar = new Map<string, Olcum[]>()
  for (const o of olcumler) gruplar.set(o.ad, [...(gruplar.get(o.ad) ?? []), o])
  const tum = olcumler.map((o) => o.ms).sort((a, b) => a - b)
  const ort = (d: number[]) => (d.length ? Math.round(d.reduce((t, x) => t + x, 0) / d.length) : 0)
  const satirlar = [`${'İSTEK'.padEnd(26)} ${'ADET'.padStart(6)} ${'ORT ms'.padStart(7)} ${'p95 ms'.padStart(7)} ${'MAKS ms'.padStart(8)} ${'ORT bayt'.padStart(9)}`]
  for (const [ad, liste] of [...gruplar].sort((a, b) => b[1].length - a[1].length)) {
    const ms = liste.map((o) => o.ms).sort((a, b) => a - b)
    satirlar.push(`${ad.padEnd(26)} ${String(liste.length).padStart(6)} ${String(ort(ms)).padStart(7)} ${String(yuzdelik(ms, 95)).padStart(7)} ${String(ms[ms.length - 1]).padStart(8)} ${String(Math.round(liste.reduce((t, o) => t + o.bayt, 0) / liste.length)).padStart(9)}`)
  }
  satirlar.push(`${'TOPLAM'.padEnd(26)} ${String(olcumler.length).padStart(6)} ${String(ort(tum)).padStart(7)} ${String(yuzdelik(tum, 95)).padStart(7)} ${String(tum[tum.length - 1] ?? 0).padStart(8)}   (${(olcumler.length / Math.max(1, sureSn)).toFixed(1)} istek/sn, ${sureSn.toFixed(0)} sn)`)
  return { satirlar, toplam: olcumler.length, p95: yuzdelik(tum, 95), hata: olcumler.filter((o) => !o.ok).length }
}

// =====================================================================
// Temizlik
// =====================================================================
async function temizle(): Promise<void> {
  await adim('temizlik: oyunlar, istatistikler, profiller ve kullanıcılar silindi', async () => {
    for (const durdur of abonelikler) durdur()
    if (oyunlar.length > 0) await admin.from('games').delete().in('id', oyunlar)
    if (kullanicilar.length > 0) {
      await admin.from('player_stats').delete().in('user_id', kullanicilar)
      await admin.from('profiles').delete().in('id', kullanicilar)
      for (const id of kullanicilar) await admin.auth.admin.deleteUser(id)
    }
    for (const c of istemciler) await c.removeAllChannels()
    return `${oyunlar.length} oyun, ${kullanicilar.length} kullanıcı`
  })
}

// =====================================================================
// Ana akış
// =====================================================================
async function main(): Promise<void> {
  const n = oyuncuSayisi
  let host!: Oyuncu
  let P: Oyuncu[] = []
  let gameId = ''
  let code = ''
  let siklar: Secenek[] = []
  let sonuc: GameResult
  let izler: OyuncuIzi[] = []
  let yarisSn = 1
  let baslangicDurum: Awaited<ReturnType<typeof durumOku>>
  const izle: { host: GameSnapshot | null; oyuncu: GameSnapshot | null } = { host: null, oyuncu: null }

  const { data: pinSatiri } = await admin.from('app_settings').select('value').eq('key', 'etkinlik_pin').maybeSingle()
  const pin = String(pinSatiri?.value ?? '')
  if (!pin) throw new Error("app_settings.etkinlik_pin yok (0015_etkinlik_modu.sql çalıştırıldı mı?)")

  if (!(await adim(`1. hazırlık: host + ${n} oyuncu (bağımsız anonim oturum, profil)`, async () => {
    const hepsi = await Promise.all(Array.from({ length: n + 1 }, (_, i) => oyuncuOlustur(i === 0 ? 'E2E Sunucu' : `E2E Etk ${i}`)))
    host = hepsi[0]
    P = hepsi.slice(1)
    for (const o of hepsi) await admin.from('player_stats').upsert({ user_id: o.id, xp: 0, wins: 0, games_played: 0 })
    baslangicDurum = await durumOku(hepsi.map((o) => o.id))
    return `${hepsi.length} kullanıcı`
  }))) return

  if (!(await adim('2. host PIN ile etkinlik lobisi açtı; host oyuncu değil', async () => {
    const olusan = await host.api.createEventGame(pin)
    gameId = olusan.gameId
    code = olusan.code
    oyunlar.push(gameId)
    const { count } = await admin.from('game_players').select('*', { count: 'exact', head: true }).eq('game_id', gameId)
    kontrol(count === 0, `host game_players'a eklenmiş (${count} satır)`)
    const snap = await host.api.getGameByCode(code)
    const g = snap.game
    kontrol(g.mod === 'etkinlik' && g.kategori === 'mta' && g.totalQuestions === SORU && g.durationMs === 300_000 && g.maxPlayers === OYUNCU_EN_COK && g.hizlanma === false && g.isPublic === false && g.autoStartAt === null, JSON.stringify(g))
    siklar = await dogruSiklar(gameId)
    return code
  }))) return

  await adim('2b. host süreyi ayarlar (lobide); oyuncu ayarlayamaz; sınır dışı reddedilir', async () => {
    const o = await hataMesaji(() => P[0].api.setEventDuration(gameId, 120))
    kontrol(o !== null, 'oyuncu süreyi değiştirebildi')
    for (const kotu of [30, 7200]) {
      const h = await hataMesaji(() => host.api.setEventDuration(gameId, kotu))
      kontrol(h !== null, `${kotu} sn kabul edildi`)
    }
    await host.api.setEventDuration(gameId, 420)
    const snap = await host.api.getGameByCode(code)
    kontrol(snap.game.durationMs === 420_000, `durationMs ${snap.game.durationMs}`)
    await host.api.setEventDuration(gameId, SURE_MS / 1000) // yarış için 300 sn'ye dön
  })

  await adim(`3. ${n} oyuncu aynı anda katıldı; host ve oyuncular subscribeGame ile görüyor`, async () => {
    olcumAcik = true
    abonelikler.push(host.api.subscribeGame(gameId, (s) => { izle.host = s }))
    const t0 = Date.now()
    await Promise.all(P.map((o) => o.api.joinGame(code)))
    abonelikler.push(...P.map((o) => o.api.subscribeGame(gameId, (s) => { izle.oyuncu = s })))
    const katilimMs = Date.now() - t0
    const goruldu = await (async () => {
      const bitis = Date.now() + 8000
      while (Date.now() < bitis) {
        if (izle.host?.players.length === n) return true
        await bekle(100)
      }
      return false
    })()
    kontrol(goruldu, `host aboneliği ${izle.host?.players.length ?? 0}/${n} oyuncu görüyor`)
    return `${n} katılım ${katilimMs} ms`
  })

  await adim("3b. host joinGame yapamaz; oyuncu kick_player ve get_event_results çağıramaz", async () => {
    olcumAcik = false // bilerek reddedilen çağrılar yük/hata sayısına girmesin
    const h = await hataMesaji(() => host.api.joinGame(code))
    kontrol(h === 'Sunucu yarışa katılamaz', `host joinGame: '${h}'`)
    const k = await hataMesaji(() => P[0].api.kickPlayer(gameId, P[1].id))
    const r = await hataMesaji(() => P[0].api.getEventResults(gameId))
    kontrol(k !== null && r !== null, `oyuncu kick='${k}' sonuç='${r}'`)
    olcumAcik = true
  })

  if (!(await adim('4. host başlattı; geri sayım sonrası host soru çözemez', async () => {
    await host.api.startGame(gameId)
    const snap = await host.api.getGameByCode(code)
    kontrol(snap.game.status === 'playing' && !!snap.game.startedAt, `durum ${snap.game.status}`)
    await bekle(3400)
    olcumAcik = false
    const q = await hataMesaji(() => host.api.getQuestion(gameId, 0))
    const s = await hataMesaji(() => host.api.submitAnswer(gameId, 0, 'A'))
    olcumAcik = true
    kontrol(q !== null && s !== null, `host getQuestion='${q}' submitAnswer='${s}'`)
  }))) return

  if (!(await adim(`5. ${n} oyuncu eşzamanlı 20 soruyu çözdü (düşünme ${dusMin}-${dusMax} ms)`, async () => {
    const t0 = Date.now()
    // Karışık profil: çoğu ~%65 doğru, bazıları hep doğru / hep yanlış / bol boş
    izler = await Promise.all(
      P.map((o, i) => {
        const profil = i % 10 === 0 ? [1, 0] : i % 10 === 1 ? [0, 0] : i % 10 === 2 ? [0.4, 0.4] : [0.65, 0.05]
        return coz(o, gameId, siklar, profil[0], profil[1])
      }),
    )
    yarisSn = (Date.now() - t0) / 1000
    const hatali = izler.filter((x) => x.hata)
    kontrol(hatali.length === 0, `${hatali.length} oyuncuda hata: ${hatali.slice(0, 3).map((x) => `${x.o.ad}: ${x.hata}`).join(' | ')}`)
    const sizan = izler.filter((x) => x.sizinti)
    kontrol(sizan.length === 0, `sızıntı/şekil: ${sizan[0]?.sizinti}`)
    return `${yarisSn.toFixed(0)} sn`
  }))) return
  olcumAcik = false // yük penceresi: katılım + yarış; doğrulama istekleri hariç

  await adim('6. finish_game: host ve iki oyuncu aynı anda, sonra tekrar → idempotent, XP yok', async () => {
    const [a, b, c] = await Promise.all([host.api.finishGame(gameId), P[0].api.finishGame(gameId), P[1].api.finishGame(gameId)])
    sonuc = a
    const normalle = (r: GameResult) => JSON.stringify({ w: r.winnerId, r: r.ranking.map((x) => [x.rank, x.userId, x.score, x.correctCount, x.wrongCount, x.xpGained, x.xpBefore, x.xpAfter]) })
    kontrol(normalle(a) === normalle(b) && normalle(a) === normalle(c), 'eşzamanlı finishGame sonuçları farklı')
    const d = await host.api.finishGame(gameId)
    kontrol(normalle(a) === normalle(d), 'finishGame ikinci çağrıda farklı sonuç verdi')
    kontrol(a.ranking.length === n, `sıralamada ${a.ranking.length} oyuncu (beklenen ${n})`)
    kontrol(a.ranking.every((r) => r.xpGained === 0 && r.xpBefore === r.xpAfter && !r.rankedUp), 'XP/rütbe değişimi var')
    kontrol(b.xpBreakdown.total === 0, `oyuncu xpBreakdown.total ${b.xpBreakdown.total}`)
    const { data: oyun } = await admin.from('games').select('status, finished_at, winner_id, speedup_at, speedup_by').eq('id', gameId).single()
    kontrol(oyun?.status === 'finished' && !!oyun.finished_at && oyun.winner_id === a.winnerId && oyun.speedup_at === null && oyun.speedup_by === null, JSON.stringify(oyun))
    return `kazanan ${a.ranking[0].displayName}, ${a.ranking[0].score} puan`
  })

  await adim(`7. her oyuncunun ${SORU} cevabı yazıldı; puanlar ve sıralama doğru`, async () => {
    const { data: cevaplar, error } = await admin.from('answers').select('user_id, position, secenek, dogru, puan').eq('game_id', gameId)
    if (error) throw new Error(`answers: ${error.message}`)
    const kisi = new Map<string, Array<{ position: number; secenek: string | null; dogru: boolean | null; puan: number }>>()
    for (const c of cevaplar ?? []) kisi.set(c.user_id, [...(kisi.get(c.user_id) ?? []), c])
    const sorunlar: string[] = []
    const { data: gp } = await admin.from('game_players').select('user_id, score, correct_count, wrong_count, total_time_ms, finished_at').eq('game_id', gameId)
    const gpHarita = new Map((gp ?? []).map((r) => [r.user_id, r]))
    for (const x of izler) {
      const satirlar = kisi.get(x.o.id) ?? []
      if (satirlar.length !== SORU) sorunlar.push(`${x.o.ad}: ${satirlar.length} cevap`)
      const pozlar = new Set(satirlar.map((s) => s.position))
      if (pozlar.size !== SORU || [...pozlar].some((p) => p < 0 || p >= SORU)) sorunlar.push(`${x.o.ad}: pozisyonlar eksik/yinelenmiş`)
      const toplam = satirlar.reduce((t, s) => t + s.puan, 0)
      const gonderilenToplam = x.cevaplar.reduce((t, c) => t + c.puan, 0)
      const g = gpHarita.get(x.o.id)
      if (toplam !== g?.score || gonderilenToplam !== g?.score) sorunlar.push(`${x.o.ad}: answers ${toplam}, istemci ${gonderilenToplam}, game_players ${g?.score}`)
      for (const c of x.cevaplar) {
        const dogruMu = c.gonderilen === null ? null : c.gonderilen === c.dogruSik
        if (!puanAraligindaMi(dogruMu, c.puan)) sorunlar.push(`${x.o.ad} soru ${c.pos}: ${dogruMu} için puan ${c.puan}`)
      }
      if (!g?.finished_at) sorunlar.push(`${x.o.ad}: finished_at boş`)
      const d = x.cevaplar.filter((c) => c.gonderilen !== null && c.gonderilen === c.dogruSik).length
      const y = x.cevaplar.filter((c) => c.gonderilen !== null && c.gonderilen !== c.dogruSik).length
      if (g?.correct_count !== d || g?.wrong_count !== y) sorunlar.push(`${x.o.ad}: D/Y ${g?.correct_count}/${g?.wrong_count} (beklenen ${d}/${y})`)
    }
    // Sıralama: puan azalan, eşitlikte süre artan; rank 1..n
    const r = sonuc.ranking
    for (let i = 0; i < r.length; i++) {
      if (r[i].rank !== i + 1) sorunlar.push(`rank ${r[i].rank} (konum ${i + 1})`)
      if (i > 0 && (r[i - 1].score < r[i].score || (r[i - 1].score === r[i].score && r[i - 1].totalTimeMs > r[i].totalTimeMs))) sorunlar.push(`sıra bozuk: ${r[i - 1].displayName} (${r[i - 1].score}) → ${r[i].displayName} (${r[i].score})`)
    }
    kontrol(sorunlar.length === 0, `${sorunlar.length} sorun: ${sorunlar.slice(0, 4).join(' | ')}`)
    return `${n * SORU} cevap`
  })

  await adim('8. get_event_results: finish_game sıralamasıyla aynı; blank + doğru + yanlış = 20', async () => {
    const e = await host.api.getEventResults(gameId)
    kontrol(e.players.length === n && e.status === 'finished' && e.totalQuestions === SORU && e.code === code, `${e.players.length} satır, durum ${e.status}`)
    kontrol(e.players.every((p, i) => p.rank === i + 1 && p.userId === sonuc.ranking[i].userId && p.score === sonuc.ranking[i].score), 'sıra finish_game ile farklı')
    kontrol(e.players.every((p) => p.correct + p.wrong + p.blank === SORU), 'D+Y+B ≠ 20')
    // Soru bazlı noktalar: host'a özel; oyuncunun gönderdikleriyle birebir (D doğru, Y yanlış, B boş)
    const ilerleme = await host.api.getEventProgress(gameId)
    const fark = izler.filter((x) => {
      const beklenen = x.cevaplar.map((c) => (c.gonderilen === null ? 'B' : c.gonderilen === c.dogruSik ? 'D' : 'Y')).join('')
      return ilerleme[x.o.id] !== beklenen
    })
    kontrol(fark.length === 0, `${fark.length} oyuncuda nokta dizisi farklı (ör. ${fark[0]?.o.ad}: '${ilerleme[fark[0]?.o.id]}')`)
    kontrol(Object.values(ilerleme).every((s) => /^[DYB-]{20}$/.test(s)), 'nokta dizisi biçimi bozuk')
    const ilerlemeOyuncu = await hataMesaji(() => P[2].api.getEventProgress(gameId))
    kontrol(ilerlemeOyuncu !== null, 'oyuncu get_event_progress çağırabildi')
    const kimseyeAcik = await hataMesaji(() => P[2].api.getEventResults(gameId))
    kontrol(kimseyeAcik !== null, 'oyuncu get_event_results çağırabildi')
    const inc = await P[3].api.getGameReview(gameId)
    kontrol(inc.items.length === SORU && inc.addedToNotebook === 0, `inceleme ${inc.items.length} öğe, defter ${inc.addedToNotebook}`)
  })

  await adim('9. XP, player_stats, mistake_book, daily_claims, global_scores hiç değişmedi', async () => {
    const sonra = await durumOku([host.id, ...P.map((o) => o.id)])
    kontrol(sonra.stats === baslangicDurum.stats, 'player_stats değişti')
    kontrol(sonra.defter === 0 && baslangicDurum.defter === 0, `mistake_book ${sonra.defter} satır`)
    kontrol(sonra.gorev === 0 && baslangicDurum.gorev === 0, `daily_claims ${sonra.gorev} satır`)
    kontrol(sonra.skor === baslangicDurum.skor, 'global_scores değişti')
    const st = await P[0].api.getMyStats()
    kontrol(st.xp === 0 && st.wins === 0 && st.gamesPlayed === 0, JSON.stringify(st))
    const perf = await P[0].api.getPerformance({})
    kontrol(perf.totals.answered === 0, `performansta ${perf.totals.answered} cevap`)
  })

  // ---- C) Süre dolunca biten oyun ----
  await adim('10. süre dolunca biten yarış: biri 5 soru, biri hiç, biri tamamını çözdü; host bitirir', async () => {
    const O = P.slice(0, 3)
    const { gameId: g2, code: c2 } = await host.api.createEventGame(pin)
    oyunlar.push(g2)
    for (const o of O) await o.api.joinGame(c2)
    await host.api.startGame(g2)
    await bekle(3400)
    const s2 = await dogruSiklar(g2)
    const [a, , c] = await Promise.all([coz(O[0], g2, s2, 1, 0, 5), Promise.resolve(null), coz(O[2], g2, s2, 1, 0, SORU)])
    kontrol(!a.hata && !c?.hata, `çözüm hatası: ${a.hata ?? c?.hata}`)
    // Süreyi geçmişe çek (yarış süresi doldu sayılır)
    const gecmis = new Date(Date.now() - 400_000).toISOString()
    const { error } = await admin.from('games').update({ started_at: gecmis }).eq('id', g2)
    kontrol(!error, `started_at: ${error?.message}`)
    const gec = await hataMesaji(() => O[1].api.submitAnswer(g2, 0, 'A'))
    kontrol(gec !== null, 'süre dolduktan sonra submit_answer kabul edildi')
    const r = await host.api.finishGame(g2)
    const r2 = await host.api.finishGame(g2)
    kontrol(JSON.stringify(r.ranking.map((x) => [x.userId, x.score])) === JSON.stringify(r2.ranking.map((x) => [x.userId, x.score])), 'finishGame idempotent değil (süre dolunca)')
    kontrol(r.ranking.length === 3 && r.ranking[0].userId === O[2].id, `kazanan ${r.ranking[0]?.displayName}`)
    const e = await host.api.getEventResults(g2)
    const satir = (id: string) => e.players.find((p) => p.userId === id)
    kontrol(satir(O[1].id)?.score === 0 && satir(O[1].id)?.blank === SORU, `hiç cevaplamayan: ${JSON.stringify(satir(O[1].id))}`)
    kontrol(satir(O[0].id)?.blank === SORU - 5 && satir(O[2].id)?.blank === 0, `D+Y+B: ${JSON.stringify([satir(O[0].id), satir(O[2].id)])}`)
    const { data: oyun } = await admin.from('games').select('status').eq('id', g2).single()
    kontrol(oyun?.status === 'finished', `durum ${oyun?.status}`)
    const stat = await durumOku([host.id, ...P.map((o) => o.id)])
    kontrol(stat.stats === baslangicDurum.stats && stat.defter === 0 && stat.gorev === 0, 'ikinci oyun sonrası XP/defter/görev değişti')
    return `kazanan ${r.ranking[0].displayName}`
  })

  // ---- D) Yük raporu ----
  await adim('11. yük: istek sayısı ve süreler (katılım + yarış)', async () => {
    const r = yukRaporu(yarisSn)
    console.log(`\n${r.satirlar.join('\n')}\n`)
    const bw = olcumler.filter((o) => o.ad === 'rpc:get_game_by_id')
    const ortBayt = bw.length ? Math.round(bw.reduce((t, o) => t + o.bayt, 0) / bw.length) : 0
    console.log(`Oyuncu başına: ${(r.toplam / n).toFixed(0)} istek; get_game_by_id yanıtı ortalama ${ortBayt} bayt (${n} oyuncu).`)
    console.log('Not: realtime (WebSocket) olayları bu sayıya dahil değil; her olay istemcide en çok 400 ms\'de bir get_game_by_id tetikler.')
    kontrol(r.hata === 0, `${r.hata} istek hata döndürdü`)
    const kritik = ['rpc:submit_answer', 'rpc:get_question'].map((ad) => ({ ad, ms: olcumler.filter((o) => o.ad === ad).map((o) => o.ms).sort((a, b) => a - b) }))
    for (const k of kritik) kontrol(yuzdelik(k.ms, 95) < 1500, `${k.ad} p95 ${yuzdelik(k.ms, 95)} ms (≥ 1500)`)
    return `${r.toplam} istek, p95 ${r.p95} ms`
  })
}

process.on('SIGINT', () => {
  void temizle().finally(() => process.exit(130))
})

main()
  .catch((e) => {
    kayitlar.push({ ad: 'beklenmeyen hata', gecti: false, ms: 0, ayrinti: e instanceof Error ? e.message : String(e) })
    console.error(`KALDI — beklenmeyen hata — ${e instanceof Error ? e.message : String(e)}`)
  })
  .finally(async () => {
    await temizle()
    const ad = Math.max(4, ...kayitlar.map((k) => Math.min(k.ad.length, 110)))
    console.log(`\n${'ADIM'.padEnd(ad)}  SONUÇ  SÜRE (ms)`)
    console.log(`${'-'.repeat(ad)}  -----  ---------`)
    for (const k of kayitlar) console.log(`${k.ad.slice(0, 110).padEnd(ad)}  ${(k.gecti ? 'geçti' : 'KALDI').padEnd(5)}  ${String(k.ms).padStart(9)}`)
    const kalanlar = kayitlar.filter((k) => !k.gecti)
    if (kalanlar.length > 0) {
      console.error(`\n${kalanlar.length} ADIM KALDI:`)
      for (const k of kalanlar) console.error(`  - ${k.ad}: ${k.ayrinti}`)
      if (kalanlar.some((k) => /rate limit/i.test(k.ayrinti))) {
        console.error('\nNOT: Supabase anonim giriş sınırı (IP başına saatte 30). Authentication → Rate Limits → "Anonymous sign-ins" değerini yükselt (ör. 500) ya da --oyuncu 25 ile çalıştır.')
      }
      process.exit(1)
    }
    console.log('\nTÜM TESTLER GEÇTİ')
    process.exit(0)
  })
