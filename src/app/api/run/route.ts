import { NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { getConfig } from '@/lib/config'
import { collectArticles } from '@/services/collector'
import { v4 as uuidv4 } from 'uuid'
import { HOLIDAYS } from '@/lib/holidays'

function getKstDateStr(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' })
}

function isNonWorkingDay(date: Date): boolean {
  const kstDate = getKstDateStr(date)
  if (HOLIDAYS.has(kstDate)) return true
  const dow = new Date(kstDate + 'T09:00:00+09:00').getUTCDay()
  return dow === 0 || dow === 6
}

function countPrecedingNonWorkingDays(): number {
  let count = 0
  const d = new Date()
  d.setDate(d.getDate() - 1)
  while (isNonWorkingDay(d)) {
    count++
    d.setDate(d.getDate() - 1)
    if (count > 7) break
  }
  return count
}

export async function GET() {
  const today = new Date()
  if (isNonWorkingDay(today)) {
    return NextResponse.json({ message: '주말/공휴일 — 뉴스 클리핑 생략', date: getKstDateStr(today) })
  }
  const extraDays = countPrecedingNonWorkingDays()
  return POST(undefined, undefined, extraDays)
}

export async function POST(_req?: Request | NextResponse, _ctx?: unknown, extraDays = 0) {
  // hoursBack 쿼리 파라미터 지원 (수동 실행 시 커스텀 수집 기간)
  if (_req && 'url' in _req) {
    const url = new URL((_req as Request).url)
    const customHours = url.searchParams.get('hoursBack')
    if (customHours) extraDays = Math.max(0, Math.ceil((Number(customHours) - 24) / 24))
  }
  const supabase = createServiceClient()
  const runId = uuidv4()

  const { error: logError } = await supabase.from('run_logs').insert({
    id: runId,
    run_at: new Date().toISOString(),
    run_by: 'user',
    status: 'running',
    current_step: 'collecting',
    total_collected: 0,
    total_after_filter: 0,
    insight_ko: [],
    insight_zh: [],
    key_takeaways: [],
    emerging_signals: null,
    tomorrow_watchlist: [],
    recipients: [],
  })

  if (logError) return NextResponse.json({ error: 'DB 연결 실패' }, { status: 500 })

  // 수집 기사 원본은 2주간 보관 (놓친 기사 분석용), 그보다 오래된 run은 정리
  const keepFrom = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()
  await supabase.from('run_logs').update({ raw_articles: null }).lt('run_at', keepFrom).not('raw_articles', 'is', null)

  // 응답 후에도 계속 실행되도록 after() 사용
  after(async () => {
    try {
      await collectAndSave(runId, supabase, (_ctx as any)?.extraDays ?? extraDays)
    } catch (err) {
      console.error('수집 오류:', err)
      await supabase.from('run_logs').update({ status: 'failed' }).eq('id', runId)
    }
  })

  return NextResponse.json({ runId })
}

async function collectAndSave(runId: string, supabase: ReturnType<typeof createServiceClient>, extraDays = 0) {
  const config = await getConfig()
  const collectionHours = (config.collection_hours ?? 24) + extraDays * 24

  const raw = await collectArticles(config.keywords, collectionHours)

  await supabase.from('run_logs').update({
    status: 'collected',
    current_step: 'collected',
    total_collected: raw.length,
    raw_articles: raw,
  }).eq('id', runId)

  console.log(`[수집완료] runId=${runId}, 수집=${raw.length}건 → 2단계(처리)는 클라이언트 트리거 대기`)
}
