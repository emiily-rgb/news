import { NextRequest, NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { getConfig } from '@/lib/config'
import { filterArticles, summarizeAndTranslate, generateInsight } from '@/services/ai'
import { v4 as uuidv4 } from 'uuid'

export const maxDuration = 300

export async function POST(_req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  const supabase = createServiceClient()

  // raw_articles 가져오기
  const { data: runData } = await supabase
    .from('run_logs')
    .select('raw_articles, total_collected, status')
    .eq('id', runId)
    .single()

  if (!runData) return NextResponse.json({ error: 'run을 찾을 수 없음' }, { status: 404 })
  if (runData.status === 'completed') return NextResponse.json({ message: '이미 완료됨' })
  // collected/failed 상태에서만 새로 시작 — running 중 재요청(폴링 레이스 등)은 무시해 중복 처리 방지
  if (runData.status !== 'collected' && runData.status !== 'failed') {
    return NextResponse.json({ message: '이미 처리 중' })
  }

  after(async () => {
    try {
      await processPipeline(runId, supabase, runData.raw_articles ?? [])
    } catch (err) {
      console.error('처리 오류:', err)
      const message = err instanceof Error ? err.message : String(err)
      await supabase.from('run_logs').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', runId)
    }
  })

  return NextResponse.json({ ok: true })
}

const MIN_TOTAL = 15
const MAX_TOTAL = 30

async function processPipeline(
  runId: string,
  supabase: ReturnType<typeof createServiceClient>,
  raw: any[]
) {
  const setStep = (step: string) =>
    supabase.from('run_logs').update({ current_step: step, status: 'running', error: null }).eq('id', runId)

  const config = await getConfig()

  // 2. AI 필터링
  await setStep('filtering')
  const filtered = await filterArticles(raw, config.media_tiers)

  // 3. 정렬 + 선택
  await setStep('selecting')
  const impactOrder: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }
  const sorted = filtered.sort((a, b) => {
    const impactDiff = (impactOrder[a.impactLevel] ?? 2) - (impactOrder[b.impactLevel] ?? 2)
    if (impactDiff !== 0) return impactDiff
    if (a.mediaTier !== b.mediaTier) return a.mediaTier - b.mediaTier
    return b.relevanceScore - a.relevanceScore
  })

  const selected: typeof filtered = []
  const catCount: Record<string, number> = {}
  const maxPerCat: Record<string, number> = { '자사': 10, '업계': 10, '정책': 10, '위기이슈': 10 }

  // 정책 최소 보장: 임팩트가 낮아도 정책 기사가 자사·업계에 밀려 탈락하지 않도록
  // 정렬 상위 정책 기사 일정 수를 먼저 확보한다 (정책 컷오프 완화)
  const minPerCat: Record<string, number> = { '정책': 5 }
  for (const [cat, min] of Object.entries(minPerCat)) {
    for (const article of sorted) {
      if ((catCount[cat] ?? 0) >= min) break
      if (article.finalCategory !== cat || selected.includes(article)) continue
      selected.push(article)
      catCount[cat] = (catCount[cat] ?? 0) + 1
    }
  }

  for (const article of sorted) {
    if (selected.includes(article)) continue
    if (selected.length >= MAX_TOTAL) break
    const cat = article.finalCategory
    if ((catCount[cat] ?? 0) >= (maxPerCat[cat] ?? 6)) continue
    selected.push(article)
    catCount[cat] = (catCount[cat] ?? 0) + 1
  }

  if (selected.length < MIN_TOTAL) {
    for (const article of sorted) {
      if (selected.length >= MAX_TOTAL) break
      if (selected.includes(article)) continue
      selected.push(article)
    }
  }

  // 4. 요약 전 중복 제거: 제목(정규화) + 직전 런 URL
  const { data: prevArticles } = await supabase
    .from('articles')
    .select('link')
    .neq('run_id', runId)
    .order('collected_at', { ascending: false })
    .limit(500)
  const prevLinks = new Set((prevArticles ?? []).map((a: { link: string }) => a.link))
  const seenTitles = new Set<string>()
  const dedupedSelected = selected.filter(a => {
    if (a.link && prevLinks.has(a.link)) return false
    const key = (a.title ?? '').replace(/[\s\W]/g, '').toLowerCase()
    if (seenTitles.has(key)) return false
    seenTitles.add(key)
    return true
  })

  // 5. 요약 + 번역
  await setStep('summarizing')
  const processed = await summarizeAndTranslate(dedupedSelected)

  // 6. DB 저장
  await setStep('saving')
  const articles = processed.map((a, i) => ({
    id: uuidv4(),
    run_id: runId,
    order_index: i,
    excluded: false,
    collected_at: new Date().toISOString(),
    tag: a.tag ?? null,
    impact_level: a.impact_level ?? 'MEDIUM',
    why_it_matters_ko: a.why_it_matters_ko ?? null,
    why_it_matters_zh: a.why_it_matters_zh ?? null,
    ...a,
  }))

  if (articles.length > 0) {
    const { error } = await supabase.from('articles').insert(articles)
    if (error) throw new Error(`기사 저장 실패: ${error.message}`)
  }

  // Executive Brief
  await setStep('briefing')
  const insight = await generateInsight(processed)

  await supabase.from('run_logs').update({
    status: 'completed',
    current_step: 'completed',
    total_after_filter: processed.length,
    insight_ko: insight.ko,
    insight_zh: insight.zh,
    key_takeaways: insight.keyTakeaways,
    emerging_signals: insight.emergingSignals,
    tomorrow_watchlist: insight.tomorrowWatchlist,
    insight_generated_at: new Date().toISOString(),
    recipients: config.recipients,
    draft_saved_at: new Date().toISOString(),
  }).eq('id', runId)

  console.log(`[처리완료] runId=${runId}, 선택=${processed.length}건`)
}
