import { QRCodeSVG } from 'qrcode.react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import Avatar from '../components/Avatar'
import { BaglantiBandi, HataEkrani, Yukleniyor } from '../components/Durum'
import SesButonu from '../components/SesButonu'
import { hataMesaji } from '../hooks/hata'
import { finishGameYeniden } from '../hooks/useBitir'
import { useCountdown } from '../hooks/useCountdown'
import { useGame } from '../hooks/useGame'
import { useSes } from '../hooks/useSes'
import { api } from '../lib/client'
import { csvIndir } from '../lib/etkinlikCsv'
import { rankPlayers } from '../lib/scoring'
import type { GameInfo, PlayerState, RankedPlayer } from '../types'

// Sahne yalnızca hazır avatar gösterir: photoUrl hiç Avatar'a verilmez.
// Avatar boyutu px ister; 1920×1080 tasarım ölçüsü pencereye göre ölçeklenir (1366×768'de ~0,71).
const OlcekCtx = createContext(1)
function Av({ p, boyut }: { p: { avatarKey: string | null; displayName: string }; boyut: number }) {
  const o = useContext(OlcekCtx)
  return <Avatar avatarKey={p.avatarKey} photoUrl={null} ad={p.displayName} boyut={Math.max(20, Math.round(boyut * o))} />
}
function useOlcek() {
  const hesap = () => Math.min(window.innerWidth / 1920, window.innerHeight / 1080)
  const [o, setO] = useState(hesap)
  useEffect(() => {
    const d = () => setO(hesap())
    window.addEventListener('resize', d)
    return () => window.removeEventListener('resize', d)
  }, [])
  return o
}

const sureYaz = (ms: number) => {
  const sn = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(sn / 60)}:${String(sn % 60).padStart(2, '0')}`
}

/** Tam ekran (Fullscreen API) düğmesi. */
function TamEkran() {
  const [tam, setTam] = useState(Boolean(document.fullscreenElement))
  useEffect(() => {
    const d = () => setTam(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', d)
    return () => document.removeEventListener('fullscreenchange', d)
  }, [])
  const degis = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen?.().catch(() => {})
  }
  return (
    <button type="button" className="sh-ikon-btn" onClick={degis} aria-label={tam ? 'Tam ekrandan çık' : 'Tam ekran'} title={tam ? 'Tam ekrandan çık' : 'Tam ekran'}>
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {tam ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /> : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
      </svg>
    </button>
  )
}

function UstSerit({ baslik }: { baslik: string }) {
  return (
    <header className="sh-ust">
      <span className="sh-logo">
        quizora<i>.</i>
      </span>
      <span className="sh-baslik">{baslik}</span>
      <div className="sh-ust-sag">
        <span className="sh-ses">
          <SesButonu koyu />
        </span>
        <TamEkran />
      </div>
    </header>
  )
}

// ---------------------------------------------------------------------
// 1) Lobi
// ---------------------------------------------------------------------
const SURE_EN_AZ_SN = 60
const SURE_EN_COK_SN = 3600
const SURE_HAZIR_SN = [180, 300, 600, 900]
function sureEtiketi(sn: number): string {
  const d = Math.floor(sn / 60)
  const s = sn % 60
  return s === 0 ? `${d} dk` : `${d}:${String(s).padStart(2, '0')}`
}

function SahneLobi({ oyun, oyuncular }: { oyun: GameInfo; oyuncular: PlayerState[] }) {
  const [onay, setOnay] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)
  const [hata, setHata] = useState<string | null>(null)
  const [bekleyenSn, setBekleyenSn] = useState<number | null>(null) // iyimser gösterim: sunucu yanıtlayana kadar
  const link = `${window.location.origin}/join/${oyun.code}?e=1`
  const yeterli = oyuncular.length >= 2
  const sureSn = bekleyenSn ?? Math.round(oyun.durationMs / 1000)

  async function sureAyarla(sn: number) {
    const yeni = Math.min(SURE_EN_COK_SN, Math.max(SURE_EN_AZ_SN, sn))
    if (yeni === sureSn) return
    setHata(null)
    setBekleyenSn(yeni)
    try {
      await api.setEventDuration(oyun.id, yeni)
    } catch (e) {
      setHata(hataMesaji(e))
    } finally {
      setBekleyenSn(null)
    }
  }

  async function cikar(id: string) {
    setHata(null)
    try {
      await api.kickPlayer(oyun.id, id)
    } catch (e) {
      setHata(hataMesaji(e))
    } finally {
      setOnay(null)
    }
  }
  async function baslat() {
    setMesgul(true)
    setHata(null)
    try {
      await api.startGame(oyun.id)
    } catch (e) {
      setHata(hataMesaji(e))
      setMesgul(false)
    }
  }

  return (
    <div className="sh-lobi">
      <section className="sh-qr-yan">
        <div className="sh-qr-kart">
          <QRCodeSVG value={link} size={512} level="M" bgColor="#FFFFFF" fgColor="#2B0E17" className="sh-qr" />
        </div>
        <span className="sh-etiket">Telefonunla okut ya da kodu gir</span>
        <div className="sh-kod">{oyun.code}</div>
        <div className="sh-link">{link.replace(/^https?:\/\//, '').replace(/\?e=1$/, '')}</div>
      </section>

      <section className="sh-oyuncu-yan">
        <div className="sh-sayac-satir">
          <div className="sh-sayac">
            <b>{oyuncular.length}</b>
            <span>/ {oyun.maxPlayers} kişi katıldı</span>
          </div>
          <div className="sh-baslat-kap">
            <button type="button" className="sh-baslat" disabled={!yeterli || mesgul} onClick={() => void baslat()}>
              {mesgul ? 'Başlıyor…' : 'Yarışı başlat'}
            </button>
            {!yeterli && <small>En az 2 oyuncu gerekli</small>}
          </div>
        </div>
        <div className="sh-sure">
          <span className="sh-etiket">Yarış süresi</span>
          <div className="kontrol">
            <button type="button" aria-label="Süreyi 1 dakika azalt" disabled={sureSn <= SURE_EN_AZ_SN} onClick={() => void sureAyarla(sureSn - 60)}>
              −
            </button>
            <b aria-live="polite">{sureEtiketi(sureSn)}</b>
            <button type="button" aria-label="Süreyi 1 dakika artır" disabled={sureSn >= SURE_EN_COK_SN} onClick={() => void sureAyarla(sureSn + 60)}>
              +
            </button>
          </div>
          <div className="hazir">
            {SURE_HAZIR_SN.map(sn => (
              <button key={sn} type="button" className={sn === sureSn ? 'secili' : ''} onClick={() => void sureAyarla(sn)}>
                {sn / 60} dk
              </button>
            ))}
          </div>
        </div>
        {hata && (
          <div className="sh-hata" role="alert">
            {hata}
          </div>
        )}
        <ol className="sh-izgara" aria-label="Katılan oyuncular">
          {oyuncular.map(p => (
            <li key={p.userId} className={`sh-kart${onay === p.userId ? ' onay' : ''}`}>
              <Av p={p} boyut={56} />
              <span className="ad" title={p.displayName}>
                {p.displayName}
              </span>
              {onay === p.userId ? (
                <span className="onay-satir">
                  <button type="button" className="evet" onClick={() => void cikar(p.userId)}>
                    Çıkar
                  </button>
                  <button type="button" className="hayir" onClick={() => setOnay(null)}>
                    Vazgeç
                  </button>
                </span>
              ) : (
                <button type="button" className="cikar" aria-label={`${p.displayName} oyuncusunu çıkar`} title="Lobiden çıkar" onClick={() => setOnay(p.userId)}>
                  ✕
                </button>
              )}
            </li>
          ))}
        </ol>
        {oyuncular.length === 0 && <p className="sh-bos">Oyuncular QR kodu okutunca burada görünecek.</p>}
      </section>
    </div>
  )
}

// ---------------------------------------------------------------------
// 3) Yarış
// ---------------------------------------------------------------------
const ILK_N = 10

// Sıralama her cevapta değişir; satırlar sürekli kayarsa birbirinin üstünden geçip okunmaz olur.
// Bu yüzden tablo en çok bu aralıkta bir güncellenir: satırlar kayar, yerine oturur, sonra tekrar kayar.
const TOP10_YENILE_MS = 2500
function Top10({ oyuncular, toplam, noktaVar }: { oyuncular: PlayerState[]; toplam: number; noktaVar: boolean }) {
  const guncel = useMemo(() => rankPlayers(oyuncular), [oyuncular])
  const [sirali, setSirali] = useState(guncel)
  const sonRef = useRef(guncel)
  sonRef.current = guncel
  useEffect(() => {
    const t = window.setInterval(() => setSirali(sonRef.current), TOP10_YENILE_MS)
    return () => window.clearInterval(t)
  }, [])
  // Satır konumu yalnızca transform ile değişir: sıra değişince kayar (azaltılmış harekette geçiş yok)
  const gorunen = sirali.slice(0, ILK_N)
  return (
    <section className="sh-top" aria-label="Canlı ilk 10">
      <div className="sh-top-ust">
        <span className="sh-canli" />
        <span className="sh-etiket">Canlı sıralama · ilk {ILK_N}</span>
        {noktaVar && (
          <span className="sh-lejant" aria-label="Alttaki noktaların anlamı">
            <i className="dogru" /> doğru <i className="yanlis" /> yanlış <i className="bos" /> boş
          </span>
        )}
      </div>
      <ol className="sh-top-liste" style={{ ['--n' as string]: ILK_N }}>
        {gorunen.map((p, i) => (
          <li key={p.userId} className={`sh-satir${i === 0 ? ' lider' : ''}${p.finished ? ' bitti' : ''}`} style={{ ['--i' as string]: i }}>
            <span className="no">{p.rank}</span>
            <Av p={p} boyut={48} />
            <span className="ad">{p.displayName}</span>
            <span className="soru">{p.finished ? 'Bitirdi ✓' : `Soru ${Math.min(p.currentQ + 1, toplam)}/${toplam}`}</span>
            <span className="puan">{p.score.toLocaleString('tr-TR')}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Ilerleme({ oyuncular, toplam, sonuclar }: { oyuncular: PlayerState[]; toplam: number; sonuclar: Record<string, string> | null }) {
  return (
    <section className="sh-serit" aria-label="Oyuncu ilerlemeleri">
      {oyuncular.map(p => (
        <div key={p.userId} className={`sh-hucre${p.finished ? ' bitti' : ''}`}>
          <div className="ust">
            <Av p={p} boyut={26} />
            <span className="ad">{p.displayName}</span>
          </div>
          <div className="noktalar" aria-label={`${p.currentQ}/${toplam} soru`}>
            {Array.from({ length: toplam }, (_, i) => {
              const c = sonuclar?.[p.userId]?.[i]
              // Sunucudan soru bazlı sonuç geldiyse gerçek renk; gelmediyse (eski şema) yalnızca ilerleme
              const sinif = sonuclar
                ? c === 'D' ? 'dogru' : c === 'Y' ? 'yanlis' : c === 'B' ? 'bos' : i === p.currentQ && !p.finished ? 's' : ''
                : i < p.currentQ ? 'd' : i === p.currentQ && !p.finished ? 's' : ''
              return <i key={i} className={sinif} />
            })}
          </div>
        </div>
      ))}
    </section>
  )
}

// ---------------------------------------------------------------------
// 4) Podyum + tam tablo
// ---------------------------------------------------------------------
const KONFETI_RENK = ['#F15A24', '#F5F2ED', '#FFB15C', '#E0262B', '#702B3A', '#13805A']
function Konfeti() {
  const parcalar = useMemo(
    () =>
      Array.from({ length: 90 }, (_, i) => ({
        sol: Math.random() * 100,
        gecikme: Math.random() * 1.6,
        sure: 3.2 + Math.random() * 2.4,
        boy: 0.5 + Math.random() * 0.6,
        renk: KONFETI_RENK[i % KONFETI_RENK.length],
        don: Math.random() * 360,
      })),
    [],
  )
  return (
    <div className="sh-konfeti" aria-hidden="true">
      {parcalar.map((k, i) => (
        <i key={i} style={{ left: `${k.sol}%`, background: k.renk, width: `${k.boy}em`, height: `${k.boy * 1.6}em`, animationDelay: `${k.gecikme}s`, animationDuration: `${k.sure}s`, transform: `rotate(${k.don}deg)` }} />
      ))}
    </div>
  )
}

function Podyum({ ranking, adim }: { ranking: RankedPlayer[]; adim: number }) {
  // Sütun sırası: 2. – 1. – 3. ; adim 1: 3., 2: 2., 3: davul (1. gizli), 4+: 1. + konfeti
  const [bir, iki, uc] = ranking
  const sutun = [
    { p: iki, sira: 2, acik: adim >= 2 },
    { p: bir, sira: 1, acik: adim >= 4 },
    { p: uc, sira: 3, acik: adim >= 1 },
  ]
  return (
    <div className="sh-podyum">
      {adim >= 4 && <Konfeti />}
      <div className="sh-podyum-sutunlar">
        {sutun.map(({ p, sira, acik }) =>
          p ? (
            <div key={sira} className={`sh-sutun s${sira}${acik ? ' acik' : ''}`}>
              <div className="kisi">
                {sira === 1 && <span className="sh-tac" aria-hidden="true">♛</span>}
                <Av p={p} boyut={sira === 1 ? 150 : 118} />
                <b className="ad">{p.displayName}</b>
                <span className="puan">{p.score.toLocaleString('tr-TR')} puan</span>
              </div>
              <div className="blok">
                <span>{sira}</span>
              </div>
            </div>
          ) : (
            <div key={sira} className="sh-sutun bos" />
          ),
        )}
      </div>
      {adim === 3 && <p className="sh-davul">Birinci kim?</p>}
    </div>
  )
}

function TamTablo({ ranking, onCsv, csvHata, csvMesgul, onPodyum }: { ranking: RankedPlayer[]; onCsv: () => void; csvHata: string | null; csvMesgul: boolean; onPodyum: () => void }) {
  const kolon = ranking.length > 20 ? 3 : 2
  const yari = Math.ceil(ranking.length / kolon)
  const sutunlar = Array.from({ length: kolon }, (_, k) => ranking.slice(k * yari, (k + 1) * yari))
  return (
    <div className="sh-tablo">
      <div className="sh-tablo-ust">
        <h2>Sıralama</h2>
        <div className="sh-tablo-btn">
          <button type="button" className="ikincil" onClick={onPodyum}>
            Podyumu göster
          </button>
          <button type="button" className="sh-baslat" onClick={onCsv} disabled={csvMesgul}>
            {csvMesgul ? 'Hazırlanıyor…' : 'Sonuçları CSV indir'}
          </button>
        </div>
      </div>
      {csvHata && (
        <div className="sh-hata" role="alert">
          {csvHata}
        </div>
      )}
      <div className="sh-tablo-sutunlar">
        {sutunlar.map((s, k) => (
          <ol key={k} className="sh-tablo-liste">
            {s.map(p => (
              <li key={p.userId} className={p.rank <= 3 ? `m${p.rank}` : ''}>
                <span className="no">{p.rank}</span>
                <Av p={p} boyut={38} />
                <span className="ad">{p.displayName}</span>
                <span className="d">
                  {p.correctCount}D {p.wrongCount}Y
                </span>
                <span className="puan">{p.score.toLocaleString('tr-TR')}</span>
              </li>
            ))}
          </ol>
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------
// Sayfa
// ---------------------------------------------------------------------
export default function Sahne() {
  const { code = '' } = useParams()
  const { snapshot, userId, offsetMs, loading, error } = useGame(code)
  const oyun = snapshot?.game
  const sayac = useCountdown(oyun, offsetMs)
  const olcek = useOlcek()
  const ses = useSes()
  const { muzikModu, baslangicPlanla, oyunDurumu, sayac: sesSayac, oyunBitti, toren, efekt } = ses

  const [sonuc, setSonuc] = useState<RankedPlayer[] | null>(null)
  const [bitirHata, setBitirHata] = useState<string | null>(null)
  const [adim, setAdim] = useState(0) // podyum adımı: 0 bekle, 1 üçüncü, 2 ikinci, 3 davul, 4 birinci+konfeti, 5 tam tablo
  const [csvMesgul, setCsvMesgul] = useState(false)
  const [csvHata, setCsvHata] = useState<string | null>(null)
  const [sonuclar, setSonuclar] = useState<Record<string, string> | null>(null) // userId → 'DYB-…'
  const kilit = useRef(false)
  const zamanlar = useRef<number[]>([])

  const host = Boolean(oyun && userId && oyun.mod === 'etkinlik' && oyun.hostId === userId)
  const durum = oyun?.status
  const oyunId = oyun?.id
  const oyuncular = snapshot?.players ?? []
  const toplam = oyun?.totalQuestions ?? 20
  const herkesBitti = oyuncular.length > 0 && oyuncular.every(p => p.finished)
  const sureBitti = sayac.phase === 'bitti'

  // Soru bazlı sonuçlar (alt noktalar): yarış boyunca 2 sn'de bir host'a özel RPC'den. Alınamazsa (eski şema vb.)
  // noktalar yalnızca ilerlemeyi gösterir.
  const yarisSonucluk = host && durum === 'playing' && !sonuc
  useEffect(() => {
    if (!yarisSonucluk || !oyunId) return
    let iptal = false
    let mesgul = false
    const al = async () => {
      if (mesgul) return
      mesgul = true
      try {
        const h = await api.getEventProgress(oyunId)
        if (!iptal) setSonuclar(h)
      } catch {
        /* geçici hata: bir önceki görünüm kalır */
      } finally {
        mesgul = false
      }
    }
    void al()
    const t = window.setInterval(() => void al(), 2000)
    return () => {
      iptal = true
      window.clearInterval(t)
    }
  }, [yarisSonucluk, oyunId])

  // Lobi müziği
  useEffect(() => {
    if (host && durum === 'lobby') return muzikModu('sakin')
  }, [host, durum, muzikModu])

  // 3-2-1 bipleri + başlama kornası
  const baslangicZamani = oyun?.startedAt
  useEffect(() => {
    if (host && oyunId && baslangicZamani && (sayac.phase === 'gerisayim' || sayac.phase === 'oyun')) baslangicPlanla(oyunId, new Date(baslangicZamani).getTime(), offsetMs)
  }, [host, oyunId, baslangicZamani, sayac.phase, offsetMs, baslangicPlanla])

  // Yarış müziği: son 20 sn yoğun, son 5 sn tik-tak
  const yarisSuruyor = host && sayac.phase === 'oyun' && durum === 'playing' && !sonuc
  const son20 = sayac.kalanMs <= 20_000
  const son3 = sayac.kalanMs <= 3000
  useEffect(() => {
    if (yarisSuruyor) oyunDurumu({ hizli: false, son20, son3 })
  }, [yarisSuruyor, son20, son3, oyunDurumu])
  const kalanSn = Math.ceil(sayac.kalanMs / 1000)
  const kalanRef = useRef(sayac.kalanMs)
  kalanRef.current = sayac.kalanMs
  useEffect(() => {
    if (yarisSuruyor && oyunId) sesSayac(oyunId, kalanRef.current, false)
  }, [yarisSuruyor, oyunId, kalanSn, sesSayac])

  // Podyum zamanlaması (3. → 2. → davul → 1.): bitiş kornası bitince başlar
  const podyumBaslat = useCallback(
    (gecikmeMs: number, gameId: string) => {
      zamanlar.current.forEach(t => window.clearTimeout(t))
      zamanlar.current = []
      const at = (ms: number, f: () => void) => zamanlar.current.push(window.setTimeout(f, gecikmeMs + ms))
      at(500, () => (setAdim(1), efekt('pop')))
      at(2300, () => (setAdim(2), efekt('pop')))
      at(4100, () => {
        setAdim(3)
        toren(gameId, 3, 1, false) // davul ruleti + fanfar (~1,9 sn)
      })
      at(6100, () => setAdim(4))
      at(13_500, () => setAdim(5))
    },
    [efekt, toren],
  )
  useEffect(() => () => zamanlar.current.forEach(t => window.clearTimeout(t)), [])

  // Bitiş: süre doldu / herkes bitirdi → finishGame (host da çağırabilir), sonra podyum
  useEffect(() => {
    if (!host || !oyunId || sonuc || kilit.current) return
    const bitmis = durum === 'finished' || (durum === 'playing' && (sureBitti || herkesBitti))
    if (!bitmis) return
    kilit.current = true
    setBitirHata(null)
    ;(async () => {
      try {
        const korna = oyunBitti(oyunId)
        const r = await finishGameYeniden(oyunId)
        setSonuc(r.ranking)
        podyumBaslat(korna, oyunId)
      } catch (e) {
        kilit.current = false
        setBitirHata(hataMesaji(e))
      }
    })()
  }, [host, oyunId, durum, sureBitti, herkesBitti, sonuc, oyunBitti, podyumBaslat])

  async function csv() {
    if (!oyunId) return
    setCsvMesgul(true)
    setCsvHata(null)
    try {
      csvIndir(await api.getEventResults(oyunId))
    } catch (e) {
      setCsvHata(hataMesaji(e))
    } finally {
      setCsvMesgul(false)
    }
  }

  if (loading) return <Yukleniyor />
  if (error && /erişimin yok/i.test(error)) return <HataEkrani mesaj="Bu ekran yalnızca sunucu içindir." />
  if (error || !snapshot || !oyun) return <HataEkrani mesaj={error ?? 'Etkinlik bulunamadı.'} />
  if (!host) return <HataEkrani mesaj="Bu ekran yalnızca sunucu içindir." />

  const bitirenSayi = oyuncular.filter(p => p.finished).length
  const asama = oyun.status === 'lobby' ? 'lobi' : sayac.phase === 'gerisayim' ? 'geri' : sonuc ? 'sonuc' : 'yaris'

  return (
    <OlcekCtx.Provider value={olcek}>
    <main className={`sahne sahne-${asama}`}>
      <BaglantiBandi />
      <UstSerit baslik={asama === 'lobi' ? 'MTA Etkinlik · Lobi' : asama === 'sonuc' ? 'MTA Etkinlik · Sonuçlar' : 'MTA Etkinlik'} />

      {asama === 'lobi' && <SahneLobi oyun={oyun} oyuncular={oyuncular} />}

      {asama === 'geri' && (
        <div className="sh-geri" role="status" aria-live="assertive">
          <span className="sh-etiket">Hazır ol</span>
          <span key={sayac.geriSayim} className="sayi">
            {sayac.geriSayim}
          </span>
        </div>
      )}

      {asama === 'yaris' && (
        <div className="sh-yaris">
          <div className="sh-sol">
            <div className={`sh-zaman${son20 ? ' son' : ''}`} role="timer" aria-label={`${kalanSn} saniye kaldı`}>
              <span className="sh-etiket">Kalan süre</span>
              <b>{sureYaz(sayac.kalanMs)}</b>
            </div>
            <div className="sh-bitiren">
              <span className="sh-etiket">Bitiren</span>
              <b>
                {bitirenSayi} <small>/ {oyuncular.length}</small>
              </b>
            </div>
            <div className="sh-kod-kucuk">
              <span className="sh-etiket">Kod</span>
              <b>{oyun.code}</b>
            </div>
            {bitirHata && (
              <div className="sh-hata" role="alert">
                {bitirHata}
              </div>
            )}
          </div>
          <Top10 oyuncular={oyuncular} toplam={toplam} noktaVar={sonuclar !== null} />
          <Ilerleme oyuncular={oyuncular} toplam={toplam} sonuclar={sonuclar} />
        </div>
      )}

      {asama === 'sonuc' && sonuc && (
        <>
          {adim >= 5 ? (
            <TamTablo ranking={sonuc} onCsv={() => void csv()} csvHata={csvHata} csvMesgul={csvMesgul} onPodyum={() => (setAdim(4), zamanlar.current.forEach(t => window.clearTimeout(t)))} />
          ) : (
            <>
              <Podyum ranking={sonuc} adim={adim} />
              <button type="button" className="sh-atla" onClick={() => (zamanlar.current.forEach(t => window.clearTimeout(t)), setAdim(5))}>
                Tam sıralamayı göster →
              </button>
            </>
          )}
        </>
      )}
      {asama === 'sonuc' && !sonuc && bitirHata && <div className="sh-hata">{bitirHata}</div>}
    </main>
    </OlcekCtx.Provider>
  )
}
