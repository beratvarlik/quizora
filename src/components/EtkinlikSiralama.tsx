import { useMemo } from 'react'
import { rankPlayers } from '../lib/scoring'
import type { PlayerState } from '../types'
import Avatar from './Avatar'

const SATIR = 34 // px; etkinlik.css'teki .et-sira-satir yüksekliğiyle aynı
const ILK = 5

/** Etkinlik canlı sıralaması için ortak hesap: kendi sıram, oyuncu sayısı, ilk 5 ve (ilk 5'te değilsem) kendi satırım. */
export function etkinlikSirasi(oyuncular: PlayerState[], benId: string) {
  const sirali = rankPlayers(oyuncular)
  const ben = sirali.find(p => p.userId === benId) ?? null
  const ilk = sirali.slice(0, ILK)
  const gorunen = ben && ben.rank > ILK ? [...ilk, ben] : ilk
  return { sirali, ben, gorunen, toplam: sirali.length }
}

/** "Sıran: 7 / 31" rozeti. */
export function EtkinlikSiraRozeti({ oyuncular, benId }: { oyuncular: PlayerState[]; benId: string }) {
  const { ben, toplam } = useMemo(() => etkinlikSirasi(oyuncular, benId), [oyuncular, benId])
  return (
    <span className="et-sira-rozet" role="status" aria-live="off">
      Sıran: <b>{ben ? ben.rank : '–'}</b> / {toplam}
    </span>
  )
}

/**
 * 30+ oyuncuya ölçeklenen canlı sıralama: ilk 5 + (ilk 5'te değilsen) kendi satırın.
 * Satırlar yalnızca transform ile yer değiştirir (en çok 6 satır); azaltılmış harekette geçiş yok (CSS).
 */
export default function EtkinlikSiralama({ oyuncular, benId }: { oyuncular: PlayerState[]; benId: string }) {
  const { gorunen, ben } = useMemo(() => etkinlikSirasi(oyuncular, benId), [oyuncular, benId])
  const disarida = ben !== null && ben.rank > ILK
  return (
    <section className="et-siralama" aria-label="Canlı sıralama">
      <div className="et-sira-ust">
        <span className="canli" />
        <span className="etiket">Canlı sıralama</span>
      </div>
      <ol className="et-sira-liste" style={{ height: gorunen.length * SATIR + (disarida ? 10 : 0) }}>
        {gorunen.map((p, i) => {
          const benim = p.userId === benId
          const ayrik = disarida && i === gorunen.length - 1
          return (
            <li
              key={p.userId}
              className={`et-sira-satir${benim ? ' ben' : ''}${p.rank === 1 ? ' lider' : ''}`}
              style={{ transform: `translateY(${i * SATIR + (ayrik ? 10 : 0)}px)` }}
            >
              <span className="no">{p.rank}</span>
              <Avatar avatarKey={p.avatarKey} photoUrl={p.photoUrl} ad={p.displayName} boyut={26} ben={benim} />
              <span className="ad">{benim ? 'Sen' : p.displayName}</span>
              <span className="puan">{p.score.toLocaleString('tr-TR')}</span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
