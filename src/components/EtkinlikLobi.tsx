import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import type { PlayerState } from '../types'
import Avatar from './Avatar'
import Button from './Button'
import Cip from './Cip'
import DevreHatlari from './DevreHatlari'
import { BaglantiBandi } from './Durum'
import { IkGeri } from './Ikon'
import SesButonu from './SesButonu'

interface Props {
  oyuncular: PlayerState[]
  userId: string | null
  maxPlayers: number
  /** 3-2-1 sırasında gösterilecek sayı; yoksa null. */
  geriSayim: number | null
  onGeri: () => void
}

/** Etkinlik lobisi (öğrenci telefonu): "N / 40 kişi", kaydırılabilir avatar ızgarası, başlat düğmesi yok. */
export default function EtkinlikLobi({ oyuncular, userId, maxPlayers, geriSayim, onGeri }: Props) {
  const benRef = useRef<HTMLLIElement>(null)
  const ilk = useRef(true)
  // Açılışta kendi kartını görünür alana getir (40 kişilik ızgarada kaybolmasın)
  useEffect(() => {
    if (!ilk.current || !benRef.current) return
    ilk.current = false
    benRef.current.scrollIntoView({ block: 'nearest' })
  }, [oyuncular])
  const doluluk = Math.min(100, Math.round((oyuncular.length / maxPlayers) * 100))

  return (
    <main className="sayfa et-sayfa">
      <BaglantiBandi />
      <DevreHatlari kose="sag-kenar" ust={404} boyut={220} />
      <DevreHatlari kose="sol-kenar" ust={476} boyut={220} />
      <header className="ust-bar">
        <button type="button" className="geri-btn" aria-label="Lobiden ayrıl" onClick={onGeri}>
          <IkGeri />
        </button>
        <div className="ust-sag">
          <Cip>MTA Etkinlik</Cip>
          <SesButonu />
        </div>
      </header>

      <section className="et-sayac" aria-live="polite">
        <span className="etiket">Lobi</span>
        <div className="et-sayac-sayi">
          <b>{oyuncular.length}</b> / {maxPlayers} kişi
        </div>
        <div className="et-doluluk" aria-hidden="true">
          <i style={{ width: `${doluluk}%` }} />
        </div>
      </section>

      <ol className="et-izgara" aria-label="Katılan oyuncular">
        {oyuncular.map(p => {
          const ben = p.userId === userId
          return (
            <li key={p.userId} ref={ben ? benRef : undefined} className={`et-kart${ben ? ' ben' : ''}`}>
              <Avatar avatarKey={p.avatarKey} photoUrl={p.photoUrl} ad={p.displayName} boyut={46} ben={ben} />
              <span className="ad">{ben ? 'Sen' : p.displayName}</span>
            </li>
          )
        })}
      </ol>

      <div className="et-alt">
        <p className="et-bekle">Sunucu yarışı başlatınca başlayacak</p>
      </div>

      {geriSayim !== null && (
        <div className="geri-sayim" role="status" aria-live="assertive">
          <DevreHatlari kose="sag-kenar" ust="orta" boyut={240} koyu zemin="#702B3A" hiz={1.6} />
          <DevreHatlari kose="sol-alt" boyut={220} koyu zemin="#702B3A" hiz={1.6} />
          <span className="etiket gs-ust">Hazır ol</span>
          <span key={geriSayim} className="sayi">
            {geriSayim}
          </span>
        </div>
      )}
    </main>
  )
}

/** Host seni lobiden çıkardıysa. */
export function EtkinlikAtildi() {
  const git = useNavigate()
  return (
    <main className="sayfa et-sayfa">
      <BaglantiBandi />
      <DevreHatlari kose="sag-kenar" ust={120} boyut={200} />
      <div className="et-atildi">
        <h1 className="baslik">
          Lobiden
          <br />
          çıkarıldın<em>.</em>
        </h1>
        <p className="alt-metin">Sunucu seni bu yarışmanın lobisinden çıkardı. Aynı kodla tekrar katılamazsın.</p>
        <div className="mt-8">
          <Button tur="uc" onClick={() => git('/menu', { replace: true })}>
            Ana sayfaya dön
          </Button>
        </div>
      </div>
    </main>
  )
}
