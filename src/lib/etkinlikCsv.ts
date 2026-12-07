import type { EventResults } from '../types'

// Excel'de formül olarak çalışmasın: = + - @ ile başlayan hücrelerin başına ' konur
const hucre = (v: string | number): string => {
  let s = String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** UTF-8 BOM'lu, ';' ayraçlı (Türkçe Excel) sonuç tablosu. */
export function etkinlikCsv(r: EventResults): string {
  const satirlar = [
    ['Sıra', 'Ad', 'Puan', 'Doğru', 'Yanlış', 'Boş', 'Toplam süre (sn)'],
    // Süre: Türkçe Excel ondalık virgülü bekler
    ...r.players.map(p => [p.rank, p.displayName, p.score, p.correct, p.wrong, p.blank, String(Math.round(p.totalTimeMs / 100) / 10).replace('.', ',')]),
  ]
  return '﻿' + satirlar.map(s => s.map(hucre).join(';')).join('\r\n') + '\r\n'
}

export function csvIndir(r: EventResults) {
  const blob = new Blob([etkinlikCsv(r)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `etkinlik-${r.code}-sonuclar.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
