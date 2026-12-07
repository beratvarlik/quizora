// Soru durumu: 24 tablodaki aktif soru sayıları ve 6 kategorinin hazır olup olmadığı.
// Kullanım: npx tsx scripts/soru-durumu.ts
// Yalnızca okur. [TEST] etiketli sorular ayrıca sayılır; "gerçek" = TEST olmayan aktif sorular.
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { ETKINLIK_SORU_SAYISI, ETKINLIK_TABLOLARI, KATEGORI_DAGILIMI, TEST_ETIKETI, TUM_TABLOLAR } from './lib-sorular.ts'

config({ path: '.env.local' })

const url = process.env.VITE_SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

const missing = [
  ['VITE_SUPABASE_URL', url],
  ['SUPABASE_SERVICE_ROLE_KEY', serviceKey],
]
  .filter(([, value]) => !value)
  .map(([name]) => name)

if (missing.length > 0) {
  console.error(`HATA: .env.local içinde eksik değişken: ${missing.join(', ')}`)
  process.exit(1)
}

const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } })

interface Sayilar {
  aktif: number
  test: number
  gercek: number
  eksikAciklama: number // gerçek (TEST olmayan) aktif sorulardan cozum_aciklamasi boş olanlar
  eksikKonu: number // gerçek (TEST olmayan) aktif sorulardan topic boş olanlar
}

async function say(tablo: string): Promise<Sayilar> {
  const toplam = await admin.from(tablo).select('*', { count: 'exact', head: true }).eq('aktif', true)
  if (toplam.error) throw new Error(`${tablo}: ${toplam.error.message}`)
  const test = await admin
    .from(tablo)
    .select('*', { count: 'exact', head: true })
    .eq('aktif', true)
    .like('soru_metni', `${TEST_ETIKETI}%`)
  if (test.error) throw new Error(`${tablo}: ${test.error.message}`)
  const aktif = toplam.count ?? 0
  const testSayisi = test.count ?? 0
  const eksik = await admin
    .from(tablo)
    .select('*', { count: 'exact', head: true })
    .eq('aktif', true)
    .not('soru_metni', 'like', `${TEST_ETIKETI}%`)
    .is('cozum_aciklamasi', null)
  if (eksik.error) throw new Error(`${tablo}: ${eksik.error.message}`)
  const eksikKonu = await admin
    .from(tablo)
    .select('*', { count: 'exact', head: true })
    .eq('aktif', true)
    .not('soru_metni', 'like', `${TEST_ETIKETI}%`)
    .is('topic', null)
  if (eksikKonu.error) throw new Error(`${tablo}: ${eksikKonu.error.message}`)
  return { aktif, test: testSayisi, gercek: aktif - testSayisi, eksikAciklama: eksik.count ?? 0, eksikKonu: eksikKonu.count ?? 0 }
}

// Kategori için eksik tablolar: "fizik_ayt (1 eksik)"; eksik yoksa boş dizi
function eksikler(kategori: string, mevcut: (tablo: string) => number): string[] {
  const liste: string[] = []
  for (const [tablo, gereken] of Object.entries(KATEGORI_DAGILIMI[kategori])) {
    const fark = gereken - mevcut(tablo)
    if (fark > 0) liste.push(`${tablo} (${fark} eksik)`)
  }
  return liste
}

const durumYazisi = (eksik: string[]): string => (eksik.length === 0 ? 'HAZIR' : `EKSİK: ${eksik.join(', ')}`)

// Etkinlik havuzu (mta_etkinlik): aktif soru sayısı ve farklı grup sayısı. Tablo yoksa (0015 çalıştırılmadı) bildirir.
async function etkinlikDurumu(): Promise<void> {
  console.log(`\nETKİNLİK HAVUZU (mta_etkinlik; her yarışta ${ETKINLIK_SORU_SAYISI} soru, aynı gruptan en çok 1)`)
  for (const tablo of ETKINLIK_TABLOLARI) {
    const { data, error } = await admin.from(tablo).select('id, grup, topic, cozum_aciklamasi, soru_metni').eq('aktif', true)
    if (error) {
      console.log(`  ${tablo}: okunamadı (${error.message}). 0015_etkinlik_modu.sql çalıştırıldı mı?`)
      continue
    }
    const satirlar = data ?? []
    const gruplar = new Map<string, number>()
    let grupsuz = 0
    for (const r of satirlar) {
      const g = typeof r.grup === 'string' ? r.grup.trim() : ''
      if (g) gruplar.set(g, (gruplar.get(g) ?? 0) + 1)
      else grupsuz++
    }
    const farkli = gruplar.size + grupsuz
    const eksikAciklama = satirlar.filter((r) => r.cozum_aciklamasi === null).length
    console.log(`  ${tablo}: ${satirlar.length} aktif soru, ${farkli} farklı grup (${gruplar.size} adlı + ${grupsuz} grupsuz)`)
    for (const [g, n] of [...gruplar].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'tr'))) console.log(`    ${g}: ${n}`)
    console.log(`  durum: ${farkli >= ETKINLIK_SORU_SAYISI ? 'HAZIR' : `EKSİK: yarış için en az ${ETKINLIK_SORU_SAYISI} farklı grup gerekir (${ETKINLIK_SORU_SAYISI - farkli} eksik)`}`)
    if (eksikAciklama > 0) console.log(`  not: ${eksikAciklama} sorunun çözüm açıklaması yok`)
  }
}

async function main(): Promise<void> {
  const sonuc: Record<string, Sayilar> = {}
  for (const t of TUM_TABLOLAR) sonuc[t] = await say(t)

  const genislik = Math.max(5, ...TUM_TABLOLAR.map((t) => t.length))
  console.log(`${'TABLO'.padEnd(genislik)}  ${'AKTİF'.padStart(6)}  ${'[TEST]'.padStart(6)}  ${'GERÇEK'.padStart(6)}  ${'AÇIKLAMASI EKSİK'.padStart(16)}  ${'KONUSU EKSİK'.padStart(12)}`)
  console.log(`${'-'.repeat(genislik)}  ${'-'.repeat(6)}  ${'-'.repeat(6)}  ${'-'.repeat(6)}  ${'-'.repeat(16)}  ${'-'.repeat(12)}`)
  let toplamAktif = 0
  let toplamTest = 0
  let toplamEksikAciklama = 0
  let toplamEksikKonu = 0
  for (const t of TUM_TABLOLAR) {
    const s = sonuc[t]
    toplamAktif += s.aktif
    toplamTest += s.test
    toplamEksikAciklama += s.eksikAciklama
    toplamEksikKonu += s.eksikKonu
    console.log(`${t.padEnd(genislik)}  ${String(s.aktif).padStart(6)}  ${String(s.test).padStart(6)}  ${String(s.gercek).padStart(6)}  ${String(s.eksikAciklama).padStart(16)}  ${String(s.eksikKonu).padStart(12)}`)
  }
  console.log(`${'TOPLAM'.padEnd(genislik)}  ${String(toplamAktif).padStart(6)}  ${String(toplamTest).padStart(6)}  ${String(toplamAktif - toplamTest).padStart(6)}  ${String(toplamEksikAciklama).padStart(16)}  ${String(toplamEksikKonu).padStart(12)}`)

  console.log('\nKATEGORİ DURUMU (gereken adetler docs/PROJE.md dağılımına göre)')
  const gercekHazir: string[] = []
  for (const kategori of Object.keys(KATEGORI_DAGILIMI)) {
    const tumu = eksikler(kategori, (t) => sonuc[t].aktif)
    const gercek = eksikler(kategori, (t) => sonuc[t].gercek)
    if (gercek.length === 0) gercekHazir.push(kategori)
    console.log(`\n${kategori}`)
    console.log(`  tüm aktif sorularla (TEST dahil): ${durumYazisi(tumu)}`)
    console.log(`  gerçek sorularla (TEST hariç)   : ${durumYazisi(gercek)}`)
  }

  console.log('\nGerçek sorularla hazır kategoriler:')
  console.log(gercekHazir.length > 0 ? `  ${gercekHazir.join(', ')}` : '  (henüz yok)')
  await etkinlikDurumu()
  if (toplamEksikAciklama > 0) {
    console.log(`
Not: ${toplamEksikAciklama} gerçek sorunun çözüm açıklaması eksik (yarış sonrası incelemede "açıklama henüz eklenmedi" görünür). Yüklemek için: npx tsx scripts/aciklama-yukle.ts <dosya.csv>`)
  }
  if (toplamEksikKonu > 0) {
    console.log(`\nNot: ${toplamEksikKonu} gerçek sorunun konusu (topic) eksik (Performansım analizinde "Diğer" görünür). Yüklemek için: npx tsx scripts/konu-yukle.ts scripts/konu-atamalari.csv`)
  }
  if (toplamTest > 0) {
    console.log(`\nNot: ${toplamTest} [TEST] sorusu var. Demo öncesi temizlemek için: npx tsx scripts/seed-test-questions.ts --temizle`)
  }
}

main().catch((e) => {
  console.error(`HATA: ${e instanceof Error ? e.message : e}`)
  process.exit(1)
})
