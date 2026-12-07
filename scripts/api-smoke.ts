import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { createApi, type Istemci } from '../src/lib/api.ts'
import type { GameSnapshot, GlobalRow, QuizoraApi } from '../src/types.ts'

config({ path: '.env.local' })

const url = process.env.VITE_SUPABASE_URL
const anonKey = process.env.VITE_SUPABASE_ANON_KEY
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

const missing = [
  ['VITE_SUPABASE_URL', url],
  ['VITE_SUPABASE_ANON_KEY', anonKey],
  ['SUPABASE_SERVICE_ROLE_KEY', serviceKey],
]
  .filter(([, value]) => !value)
  .map(([name]) => name)

if (missing.length > 0) {
  console.error(`HATA: .env.local içinde eksik değişken: ${missing.join(', ')}`)
  process.exit(1)
}

let basarisiz = 0
function rapor(ad: string, gecti: boolean, ayrinti = '') {
  if (!gecti) basarisiz++
  console.log(`${gecti ? 'geçti' : 'KALDI'} — ${ad}${ayrinti ? ` (${ayrinti})` : ''}`)
}

const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } })
const istemciler: Istemci[] = []
const kullanicilar: string[] = []
const oyunlar: string[] = []
const abonelikler: Array<() => void> = []

// Her kullanıcı için bağımsız bir istemci (kendi oturumu) ve ona bağlı QuizoraApi
function apiOlustur(): QuizoraApi {
  const client = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } })
  istemciler.push(client)
  return createApi(client)
}

const bekle = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Koşul sağlanana kadar bekler (en geç zamanAsimiMs)
async function bekleKosul(kosul: () => boolean, zamanAsimiMs = 5000): Promise<boolean> {
  const bitis = Date.now() + zamanAsimiMs
  while (Date.now() < bitis) {
    if (kosul()) return true
    await bekle(50)
  }
  return kosul()
}

async function hataMesaji(is: () => Promise<unknown>): Promise<string | null> {
  try {
    await is()
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

async function temizle() {
  for (const durdur of abonelikler) durdur()
  if (oyunlar.length > 0) await admin.from('games').delete().in('id', oyunlar)
  for (const id of kullanicilar) await admin.auth.admin.deleteUser(id)
  for (const c of istemciler) await c.removeAllChannels()
}

// Etkinlik modu (0015): pin ile lobi, host oyuncu değil, kick, başlat, 20 soru, finish; XP/istatistik değişmez
async function etkinlikSenaryosu() {
  console.log('\n— Etkinlik senaryosu —')
  const { data: pinSatiri } = await admin.from('app_settings').select('value').eq('key', 'etkinlik_pin').maybeSingle()
  const pin = String(pinSatiri?.value ?? '')
  rapor('app_settings etkinlik_pin okunabildi', pin.length > 0)

  const H = apiOlustur()
  const P = [apiOlustur(), apiOlustur(), apiOlustur()]
  const idH = await H.ensureSession()
  const idP = await Promise.all(P.map((a) => a.ensureSession()))
  kullanicilar.push(idH, ...idP)
  await H.saveProfile({ displayName: 'Etkinlik Host', avatarKey: null })
  for (let i = 0; i < P.length; i++) await P[i].saveProfile({ displayName: `Etkinlik ${i + 1}`, avatarKey: 'avatar-1' })
  const xpOnce = await Promise.all(P.map((a) => a.getMyStats()))

  const yanlisPin = await hataMesaji(() => H.createEventGame('000000x'))
  rapor("yanlış pin → 'Geçersiz etkinlik kodu'", yanlisPin === 'Geçersiz etkinlik kodu', yanlisPin ?? 'hata yok')
  const { gameId, code } = await H.createEventGame(pin)
  oyunlar.push(gameId)
  rapor('createEventGame pin ile lobi kurdu', /^QZ-[A-HJ-NP-Z2-9]{4}$/.test(code), code)

  const hostIzle: { son: GameSnapshot | null } = { son: null }
  abonelikler.push(H.subscribeGame(gameId, (s) => { hostIzle.son = s }))
  const ilk = await bekleKosul(() => hostIzle.son !== null, 5000)
  const g0 = hostIzle.son?.game
  rapor(
    "host oyuncu olmadan snapshot alıyor: mod 'etkinlik', kategori 'mta', 20 soru, 300 sn, 40 kişi, 2× kapalı, oyuncu 0",
    ilk && g0?.mod === 'etkinlik' && g0.kategori === 'mta' && g0.totalQuestions === 20 && g0.durationMs === 300_000 &&
      g0.maxPlayers === 40 && g0.hizlanma === false && g0.isPublic === false && g0.autoStartAt === null && hostIzle.son?.players.length === 0,
    JSON.stringify(g0),
  )

  const hostKatil = await hataMesaji(() => H.joinGame(code))
  rapor("host joinGame → 'Sunucu yarışa katılamaz'", hostKatil === 'Sunucu yarışa katılamaz', hostKatil ?? 'hata yok')
  for (const a of P) await a.joinGame(code)
  const doldu = await bekleKosul(() => hostIzle.son?.players.length === 3, 6000)
  rapor('3 oyuncu katıldı; host aboneliği 3 oyuncu görüyor (≤6 sn)', doldu, `${hostIzle.son?.players.length} oyuncu`)

  // Oyuncu başlatamaz, host oynayamaz
  const oyuncuBaslat = await hataMesaji(() => P[0].startGame(gameId))
  rapor('oyuncu startGame yapamaz', oyuncuBaslat !== null, oyuncuBaslat ?? 'hata yok')
  const oyuncuKick = await hataMesaji(() => P[0].kickPlayer(gameId, idP[1]))
  rapor('oyuncu kickPlayer yapamaz', oyuncuKick !== null, oyuncuKick ?? 'hata yok')

  // Kick: 3. oyuncu atılır, geri giremez
  await H.kickPlayer(gameId, idP[2])
  const atildi = await bekleKosul(() => hostIzle.son?.players.length === 2, 6000)
  rapor('kickPlayer: oyuncu lobiden çıktı (≤6 sn)', atildi, `${hostIzle.son?.players.length} oyuncu`)
  const geriGir = await hataMesaji(() => P[2].joinGame(code))
  rapor("atılan oyuncu geri giremez → 'Bu lobiden çıkarıldın'", geriGir === 'Bu lobiden çıkarıldın', geriGir ?? 'hata yok')

  await H.startGame(gameId)
  const basladi = await bekleKosul(() => hostIzle.son?.game.status === 'playing', 6000)
  rapor('host startGame; host aboneliği playing aldı', basladi)
  await bekle(3500)
  const hostSoru = await hataMesaji(() => H.getQuestion(gameId, 0))
  rapor('host soru alamaz (oyuncu değil)', hostSoru !== null, hostSoru ?? 'hata yok')

  // İki oyuncu 20 soruyu oynar: biri hep 'A', biri hep boş
  const dersler = new Set<string>()
  let dortSik = true
  const oyna = async (api: QuizoraApi, secim: 'A' | null) => {
    let son = null
    for (let i = 0; i < 20; i++) {
      const q = await api.getQuestion(gameId, i)
      dersler.add(q.ders)
      if (Object.keys(q.options).sort().join('') !== 'ABCD') dortSik = false
      son = await api.submitAnswer(gameId, i, secim)
    }
    return son
  }
  const [son1, son2] = await Promise.all([oyna(P[0], 'A'), oyna(P[1], null)])
  rapor('iki oyuncu 20 soruyu bitirdi', son1?.finished === true && son2?.finished === true)
  rapor("sorular 'MTA Etkinlik' dersinde ve 4 şıklı", dersler.size === 1 && dersler.has('MTA Etkinlik') && dortSik, [...dersler].join(','))
  const { count: soruSayisi } = await admin.from('game_questions').select('*', { count: 'exact', head: true }).eq('game_id', gameId)
  rapor('oyuna tam 20 soru atanmış', soruSayisi === 20, String(soruSayisi))
  const { data: gq } = await admin.from('game_questions').select('question_id').eq('game_id', gameId)
  const { data: gruplar } = await admin.from('mta_etkinlik').select('id, grup').in('id', (gq ?? []).map((r) => r.question_id))
  const gorulen = (gruplar ?? []).map((r) => r.grup).filter((g): g is string => typeof g === 'string' && g.trim() !== '')
  rapor('aynı gruptan en çok 1 soru', new Set(gorulen).size === gorulen.length, `${gorulen.length} gruplu soru`)
  const hizSon = await bekleKosul(() => hostIzle.son?.game.status === 'finished' || hostIzle.son?.game.speedupAt === null, 1000)
  rapor('2× hiç başlamadı (speedupAt null)', hizSon && hostIzle.son?.game.speedupAt === null && hostIzle.son?.game.speedupBy === null)

  // Bitiş: host da, oyuncular da finishGame çağırabilir; XP yok
  const sonucH = await H.finishGame(gameId)
  rapor('host finishGame: 2 oyunculu sıralama', sonucH.ranking.length === 2 && sonucH.ranking[0].rank === 1, JSON.stringify(sonucH.ranking.map((r) => [r.displayName, r.score])))
  const sonuc1 = await P[0].finishGame(gameId)
  rapor('oyuncu finishGame: XP kazanımı 0, rütbe değişmedi', sonuc1.xpBreakdown.total === 0 && sonuc1.ranking.every((r) => r.xpGained === 0 && r.xpBefore === r.xpAfter && !r.rankedUp), JSON.stringify(sonuc1.xpBreakdown))
  rapor('A’lar boş bırakandan önde değil/ayrımı puana göre', sonuc1.ranking[0].score >= sonuc1.ranking[1].score)
  const stSonra = await Promise.all(P.map((a) => a.getMyStats()))
  rapor(
    'XP, galibiyet ve oynanan oyun sayısı değişmedi',
    stSonra.every((s, i) => s.xp === xpOnce[i].xp && s.wins === xpOnce[i].wins && s.gamesPlayed === xpOnce[i].gamesPlayed),
    JSON.stringify(stSonra.map((s) => [s.xp, s.wins, s.gamesPlayed])),
  )
  const { count: defterSayisi } = await admin.from('mistake_book').select('*', { count: 'exact', head: true }).in('user_id', idP)
  rapor('yanlışlarım defterine yazılmadı', (defterSayisi ?? 0) === 0, String(defterSayisi))
  const inc = await P[1].getGameReview(gameId)
  rapor('getGameReview: 20 soru, defter 0', inc.items.length === 20 && inc.addedToNotebook === 0, `${inc.items.length} soru, defter ${inc.addedToNotebook}`)

  // Sonuç tablosu (yalnızca host)
  const sonuclar = await H.getEventResults(gameId)
  const r0 = sonuclar.players[0]
  rapor(
    'getEventResults: 2 satır, sıralı, doğru/yanlış/boş toplamı 20',
    sonuclar.players.length === 2 && r0.rank === 1 && sonuclar.players.every((r) => r.correct + r.wrong + r.blank === 20) && sonuclar.totalQuestions === 20 && sonuclar.code === code,
    JSON.stringify(sonuclar.players.map((r) => [r.rank, r.displayName, r.score, r.correct, r.wrong, r.blank])),
  )
  const oyuncuSonuc = await hataMesaji(() => P[0].getEventResults(gameId))
  rapor('oyuncu getEventResults göremez', oyuncuSonuc !== null, oyuncuSonuc ?? 'hata yok')
}

async function main() {
  const A = apiOlustur()
  const B = apiOlustur()

  // Oturum: her istemci kendi anonim kullanıcısı; ikinci çağrı aynı kullanıcıyı döndürür
  const idA = await A.ensureSession()
  const idB = await B.ensureSession()
  kullanicilar.push(idA, idB)
  rapor('iki bağımsız oturum açıldı', !!idA && !!idB && idA !== idB)
  rapor('ensureSession tekrar çağrılınca aynı kullanıcı', (await A.ensureSession()) === idA)

  // Profil: doğrulama ve kayıt
  const kisa = await hataMesaji(() => A.saveProfile({ displayName: 'a', avatarKey: null }))
  rapor("saveProfile kısa isim → 'İsim 2-20 karakter olmalı'", kisa === 'İsim 2-20 karakter olmalı', kisa ?? 'hata yok')
  const buyuk = await hataMesaji(() =>
    A.saveProfile({ displayName: 'Api A', avatarKey: null, photoFile: new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'x.png') }),
  )
  rapor("saveProfile büyük fotoğraf → 'Fotoğraf çok büyük'", buyuk === 'Fotoğraf çok büyük', buyuk ?? 'hata yok')

  const profA = await A.saveProfile({ displayName: 'Api A', avatarKey: 'avatar-1' })
  const profB = await B.saveProfile({ displayName: 'Api B', avatarKey: 'avatar-2' })
  rapor('saveProfile A ve B', profA.id === idA && profA.displayName === 'Api A' && profB.id === idB, JSON.stringify(profA))
  const okunan = await A.getProfile()
  rapor('getProfile kaydedileni döndürür', okunan?.displayName === 'Api A' && okunan.avatarKey === 'avatar-1', JSON.stringify(okunan))

  // Sunucu saati farkı
  const ofset = await A.getServerOffsetMs()
  rapor('getServerOffsetMs makul bir sayı', Number.isFinite(ofset) && Math.abs(ofset) < 60_000, `${ofset} ms`)

  // Yeni kullanıcı istatistikleri
  const st = await A.getMyStats()
  rapor(
    "getMyStats yeni kullanıcı: xp 0, 'Çaylak', sonraki 'Bronz I'",
    st.xp === 0 && st.rankLabel === 'Çaylak' && st.rankKey === 'caylak' && st.nextRankLabel === 'Bronz I' &&
      st.xpToNext === 100 && st.progressPct === 0 && st.wins === 0 && st.gamesPlayed === 0,
    JSON.stringify(st),
  )

  // Oyun: A kurar (LGS), B katılır
  const { gameId, code } = await A.createGame('lgs_sozel')
  oyunlar.push(gameId)
  rapor('A createGame(lgs_sozel)', /^QZ-[A-HJ-NP-Z2-9]{4}$/.test(code), code)
  const kotuKod = await hataMesaji(() => B.joinGame('QZ-0000'))
  rapor("geçersiz kodla joinGame → 'Kod bulunamadı'", kotuKod === 'Kod bulunamadı', kotuKod ?? 'hata yok')
  const katil = await B.joinGame(code)
  rapor('B joinGame', katil.gameId === gameId)

  // B subscribeGame: 2 oyuncu, sinav lgs, oyuncularda rankLabel (en geç 5 sn)
  const izle: { son: GameSnapshot | null; gelen: number } = { son: null, gelen: 0 }
  abonelikler.push(
    B.subscribeGame(gameId, (s) => {
      izle.son = s
      izle.gelen++
    }),
  )
  const goruldu = await bekleKosul(
    () => izle.son?.players.length === 2,
    5000,
  )
  const s1 = izle.son
  rapor(
    'subscribeGame: B 2 oyuncu görüyor (≤5 sn)',
    goruldu && s1 !== null && s1.players.length === 2,
    s1 ? `${s1.players.length} oyuncu` : 'snapshot gelmedi',
  )
  rapor("snapshot game.sinav 'lgs', kategori 'lgs_sozel', status 'lobby'", s1?.game.sinav === 'lgs' && s1.game.kategori === 'lgs_sozel' && s1.game.status === 'lobby', JSON.stringify(s1?.game))
  rapor(
    "oyuncularda rankLabel 'Çaylak' (camelCase eşleme)",
    !!s1 && s1.players.every((p) => p.rankLabel === 'Çaylak' && p.rankKey === 'caylak' && typeof p.displayName === 'string'),
    JSON.stringify(s1?.players.map((p) => [p.displayName, p.rankLabel])),
  )

  // getGameByCode aynı oyunu verir
  const byCode = await A.getGameByCode(code)
  rapor('getGameByCode', byCode.game.id === gameId && byCode.game.hostId === idA && byCode.players.length === 2)

  // A başlatır: B'nin aboneliği 'playing' durumunu almalı (realtime veya 3 sn'lik güvenlik ağı)
  const oncekiGelen = izle.gelen
  await A.startGame(gameId)
  const basladi = await bekleKosul(() => izle.son?.game.status === 'playing', 5000)
  rapor('A startGame; B aboneliği playing durumunu aldı (≤5 sn)', basladi && izle.gelen > oncekiGelen, `${izle.gelen - oncekiGelen} yeni snapshot`)
  rapor('startedAt dolu', !!izle.son?.game.startedAt)

  // Soru: geri sayımdan sonra B 0. soruyu alır, doğru şık yok, camelCase
  await bekle(3500)
  const soru = await B.getQuestion(gameId, 0)
  rapor(
    "getQuestion: ders '(LGS)', 4 şık (A-D, E yok), doğru şık yok",
    soru.position === 0 && soru.ders.includes('(LGS)') && Object.keys(soru.options).sort().join('') === 'ABCD' &&
      !('dogru_sik' in soru) && !('correctOption' in soru) && soru.imageUrl === null,
    soru.ders,
  )
  const cevap = await B.submitAnswer(gameId, 0, null)
  rapor('submitAnswer (boş) camelCase sonuç', cevap.points === 0 && cevap.correct === false && cevap.newScore === 0 && cevap.finished === false && cevap.speedupTriggered === false && /^[A-E]$/.test(cevap.correctOption), JSON.stringify(cevap))
  const tekrar = await hataMesaji(() => B.submitAnswer(gameId, 0, 'A'))
  rapor('aynı soruya ikinci cevap hatası olduğu gibi iletildi', tekrar === 'Bu soru zaten cevaplandı', tekrar ?? 'hata yok')

  // Genel liderlik
  const lb: GlobalRow[] = await A.getGlobalLeaderboard()
  rapor('getGlobalLeaderboard dizi döndürür', Array.isArray(lb) && lb.every((r) => typeof r.rankLabel === 'string' && typeof r.xp === 'number' && typeof r.gamesPlayed === 'number'), `${lb.length} satır`)
  const lbIzle: { rows: GlobalRow[] | null } = { rows: null }
  abonelikler.push(A.subscribeGlobalLeaderboard((rows) => { lbIzle.rows = rows }))
  const lbGeldi = await bekleKosul(() => lbIzle.rows !== null, 5000)
  rapor('subscribeGlobalLeaderboard ilk veriyi verdi (≤5 sn)', lbGeldi && Array.isArray(lbIzle.rows))

  // Oturumsuz istemci: anlaşılır hata
  const oturumsuz = createApi(createClient(url!, anonKey!, { auth: { persistSession: false } }))
  istemciler.push(createClient(url!, anonKey!, { auth: { persistSession: false } }))
  const oturumHata = await hataMesaji(() => oturumsuz.getProfile())
  rapor("oturumsuz getProfile → 'Oturum yok'", oturumHata === 'Oturum yok', oturumHata ?? 'hata yok')
  const oturumHata2 = await hataMesaji(() => oturumsuz.createGame('tyt'))
  rapor("oturumsuz createGame → 'Oturum yok'", oturumHata2 === 'Oturum yok', oturumHata2 ?? 'hata yok')

  await etkinlikSenaryosu()
}

main()
  .catch((e) => rapor('beklenmeyen hata', false, e instanceof Error ? e.message : String(e)))
  .finally(async () => {
    await temizle()
    if (basarisiz > 0) {
      console.error(`\nHATA: ${basarisiz} adım kaldı`)
      process.exit(1)
    }
    console.log('\nOK — tüm adımlar geçti')
    process.exit(0)
  })
