import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AVATAR_KEYS } from '../components/Avatar'
import Button from '../components/Button'
import DevreHatlari from '../components/DevreHatlari'
import { BaglantiBandi, HataEkrani, Yukleniyor } from '../components/Durum'
import { UstBar } from '../components/Logo'
import { hataMesaji } from '../hooks/hata'
import { useSession } from '../hooks/useSession'
import { api } from '../lib/client'

const VARSAYILAN_AD = 'MTA Sunucu'

/**
 * /etkinlik (menüde görünmez): sunucu PIN'i ile etkinlik lobisi açar → /sahne/:code.
 * Anonim oturum ve profil yoksa önce sunucu adı sorulur (hazır avatar otomatik atanır).
 */
export default function Etkinlik() {
  const git = useNavigate()
  const { profile, loading, error, refresh } = useSession()
  const [ad, setAd] = useState(VARSAYILAN_AD)
  const [pin, setPin] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)

  useEffect(() => {
    if (profile) setAd(profile.displayName)
  }, [profile])

  if (loading) return <Yukleniyor />
  if (error) return <HataEkrani mesaj={error} onTekrar={() => void refresh()} />

  async function ac() {
    const temizAd = ad.trim()
    const temizPin = pin.trim()
    if (!profile && (temizAd.length < 2 || temizAd.length > 20)) return setHata('Sunucu adı 2-20 karakter olmalı.')
    if (!temizPin) return setHata('Etkinlik kodunu (PIN) yaz.')
    setMesgul(true)
    setHata(null)
    try {
      if (!profile) {
        await api.saveProfile({ displayName: temizAd, avatarKey: AVATAR_KEYS[Math.floor(Math.random() * AVATAR_KEYS.length)] })
      }
      const { code } = await api.createEventGame(temizPin)
      git(`/sahne/${code}`, { replace: true })
    } catch (e) {
      setHata(hataMesaji(e))
      setMesgul(false)
    }
  }

  return (
    <main className="sayfa">
      <BaglantiBandi />
      <DevreHatlari kose="sag-kenar" ust={160} boyut={220} />
      <UstBar sag={<span className="etiket">Etkinlik</span>} />
      <div className="icerik px-5 pt-2">
        <h1 className="baslik">
          Etkinlik
          <br />
          lobisi<em>.</em>
        </h1>
        <p className="alt-metin">Sunucu cihazı bu ekrandan etkinlik lobisini açar; öğrenciler QR ile katılır.</p>

        {!profile && (
          <div className="alan" style={{ marginTop: 24 }}>
            <label className="etiket" htmlFor="sunucu-ad">
              Sunucu adı
            </label>
            <div className="isim-giris">
              <input id="sunucu-ad" value={ad} maxLength={20} autoComplete="off" onChange={e => setAd(e.target.value)} />
            </div>
          </div>
        )}

        <div className="alan" style={{ marginTop: 24 }}>
          <label className="etiket" htmlFor="pin">
            Etkinlik kodu (PIN)
          </label>
          <div className="isim-giris">
            <input
              id="pin"
              value={pin}
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="go"
              placeholder="6 haneli kod"
              onChange={e => setPin(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && void ac()}
            />
          </div>
        </div>
        {hata && (
          <div className="hata-kutu" role="alert">
            {hata}
          </div>
        )}
        <div className="mt-8" style={{ maxWidth: 420 }}>
          <Button onClick={() => void ac()} disabled={mesgul}>
            {mesgul ? 'Açılıyor…' : 'Etkinlik lobisi aç'}
          </Button>
        </div>
      </div>
    </main>
  )
}
