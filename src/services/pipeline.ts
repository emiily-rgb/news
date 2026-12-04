// 수집 → 처리 → 초안 누적. 화면의 수집 버튼과 아침 크론이 같은 코드를 쓴다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { v4 as uuidv4 } from 'uuid'
import { getConfig } from '@/lib/config'
import { isNonWorkingDay } from '@/lib/holidays'
import { loadPreferenceText } from '@/lib/preference'
import { selectArticles } from '@/lib/selection'
import { collectArticles, type RawArticle } from '@/services/collector'
import { filterArticles, selectByEditor, summarizeAndTranslate, generateInsight } from '@/services/ai'
import { absorbDrafts, editedHighlight, findOpenDrafts, titleKey } from '@/services/draft'
import type { Article } from '@/types'

const OVERLAP_HOURS = 3        // 색인 지연·경계 누락 보완 (중복은 처리 단계에서 제거)
const MAX_COLLECT_HOURS = 168  // 오래 쉬었어도 일주일까지만 거슬러 올라간다
const WORKDAY_MAX = 25
const HOLIDAY_MAX = 12

export async function createRun(supabase: SupabaseClient, runBy: 'user' | 'cron'): Promise<string> {
  const runId = uuidv4()
  const { error } = await supabase.from('run_logs').insert({
    id: runId,
    run_at: new Date().toISOString(),
    run_by: runBy,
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
  if (error) throw new Error(`DB 연결 실패: ${error.message}`)

  // 수집 기사 원본은 2주간 보관 (놓친 기사 분석용), 그보다 오래된 run은 정리
  const keepFrom = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()
  await supabase.from('run_logs').update({ raw_articles: null }).lt('run_at', keepFrom).not('raw_articles', 'is', null)
  return runId
}

// 마지막으로 처리까지 끝난 수집 이후를 모은다. 실패한 날이나 주말은 다음 수집이 함께 가져온다.
async function collectionHoursSinceLast(supabase: SupabaseClient, minHours: number): Promise<number> {
  const { data } = await supabase
    .from('run_logs')
    .select('run_at')
    .in('status', ['completed', 'merged'])
    .order('run_at', { ascending: false })
    .limit(1)
  if (!data?.[0]) return minHours
  const elapsed = Math.ceil((Date.now() - new Date(data[0].run_at).getTime()) / (60 * 60 * 1000))
  return Math.min(MAX_COLLECT_HOURS, Math.max(minHours, elapsed + OVERLAP_HOURS))
}

export async function collectInto(runId: string, supabase: SupabaseClient): Promise<void> {
  try {
    const config = await getConfig()
    const hours = await collectionHoursSinceLast(supabase, config.collection_hours ?? 24)
    const raw = await collectArticles(config.keywords, hours)
    const { error } = await supabase.from('run_logs').update({
      status: 'collected',
      current_step: 'collected',
      total_collected: raw.length,
      raw_articles: raw,
    }).eq('id', runId)
    if (error) throw new Error(`수집 저장 실패: ${error.message}`)
    console.log(`[수집완료] runId=${runId}, 최근 ${hours}시간, ${raw.length}건`)
  } catch (err) {
    console.error('수집 오류:', err)
    await supabase.from('run_logs').update({ status: 'failed' }).eq('id', runId)
  }
}

// 처리를 시작할 권한을 한 곳만 갖게 한다 (화면 폴링과 크론이 겹쳐도 한 번만 실행)
export async function claimForProcessing(runId: string, supabase: SupabaseClient): Promise<boolean> {
  const { data } = await supabase
    .from('run_logs')
    // run_at을 처리 시작 시각으로 갱신: 아침에 처리 중일 때 버튼을 눌러도 같은 run을 이어 보게 한다
    .update({ status: 'running', current_step: 'filtering', error: null, run_at: new Date().toISOString() })
    .eq('id', runId)
    .in('status', ['collected', 'failed'])
    .select('id')
  return (data?.length ?? 0) > 0
}

export async function processClaimed(runId: string, supabase: SupabaseClient): Promise<void> {
  try {
    await processPipeline(runId, supabase)
  } catch (err) {
    console.error('처리 오류:', err)
    const message = err instanceof Error ? err.message : String(err)
    await supabase.from('run_logs').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', runId)
  }
}

async function loadArticles(supabase: SupabaseClient, runIds: string[]): Promise<Article[]> {
  if (runIds.length === 0) return []
  const { data, error } = await supabase.from('articles').select('*').in('run_id', runIds)
  if (error) throw new Error(`기존 초안 기사 조회 실패: ${error.message}`)
  return (data ?? []) as Article[]
}

// 앞선 수집에서 이미 검토한 기사 링크. 버튼을 다시 눌러도 탈락한 기사를 또 골라 건수가 불어나지 않게 한다.
// 처리에 실패한 run은 검토한 것으로 치지 않는다.
async function consideredLinks(supabase: SupabaseClient, runId: string): Promise<Set<string>> {
  const { data, error } = await supabase
    .from('run_logs')
    .select('raw_articles')
    .eq('status', 'completed')
    .neq('id', runId)
    .gt('run_at', new Date(Date.now() - MAX_COLLECT_HOURS * 60 * 60 * 1000).toISOString())
  if (error) throw new Error(`이전 수집 원본 조회 실패: ${error.message}`)
  return new Set((data ?? []).flatMap(r => ((r.raw_articles ?? []) as RawArticle[]).map(a => a.link)))
}

async function processPipeline(runId: string, supabase: SupabaseClient): Promise<void> {
  const setStep = (step: string) =>
    supabase.from('run_logs').update({ current_step: step }).eq('id', runId)

  const { data: runData, error: runError } = await supabase
    .from('run_logs')
    .select('raw_articles, run_at')
    .eq('id', runId)
    .single()
  if (runError || !runData) throw new Error('수집 원본을 읽지 못함')
  const raw = (runData.raw_articles ?? []) as RawArticle[]
  const config = await getConfig()

  // 2. AI 필터링 (앞서 검토하지 않은 새 기사만)
  const seenBefore = await consideredLinks(supabase, runId)
  const unseen = raw.filter(a => !seenBefore.has(a.link))
  console.log(`[처리] 수집 ${raw.length}건 중 새 기사 ${unseen.length}건`)
  const preference = await loadPreferenceText(supabase, runId)
  const filtered = await filterArticles(unseen, config.media_tiers, preference)

  // 3. 중복 제거: 이미 초안·발송에 들어간 기사(삭제한 것 포함)는 링크·제목으로 제외
  await setStep('selecting')
  const { data: prevArticles } = await supabase
    .from('articles')
    .select('link, title')
    .neq('run_id', runId)
    .order('collected_at', { ascending: false })
    .limit(1000)
  const prevLinks = new Set((prevArticles ?? []).map(a => a.link as string))
  const seenTitles = new Set((prevArticles ?? []).map(a => titleKey(a.title as string)))
  const candidates = filtered.filter(a => {
    if (a.link && prevLinks.has(a.link)) return false
    const key = titleKey(a.title ?? '')
    if (seenTitles.has(key)) return false
    seenTitles.add(key)
    return true
  })

  // 4. 선정: 편집장 AI, 실패하면 규칙 기반. 주말·휴일은 상한을 낮추고, 수를 채우려 늘리지 않는다.
  const max = isNonWorkingDay(new Date(runData.run_at)) ? HOLIDAY_MAX : WORKDAY_MAX
  const draftsBefore = await findOpenDrafts(supabase, runId)
  const included = (await loadArticles(supabase, draftsBefore.map(d => d.id))).map(a => a.title)
  const selected = await selectByEditor(candidates, preference, { max, included })
    ?? selectArticles(candidates).slice(0, max)

  // 5. 요약 + 번역
  await setStep('summarizing')
  const processed = await summarizeAndTranslate(selected)

  // 6. 저장. 처리하는 동안 바뀌었을 수 있으니 열린 초안을 다시 읽는다.
  await setStep('saving')
  const drafts = await findOpenDrafts(supabase, runId)
  const existing = await loadArticles(supabase, drafts.map(d => d.id))
  const existingLinks = new Set(existing.map(a => a.link))
  const existingTitles = new Set(existing.map(a => titleKey(a.title)))
  const fresh = processed.filter(a => !existingLinks.has(a.link!) && !existingTitles.has(titleKey(a.title ?? '')))
  const firstIndex = existing.reduce((max, a) => Math.max(max, (a.order_index ?? 0) + 1), 0)

  const articles = fresh.map((a, i) => ({
    id: uuidv4(),
    run_id: runId,
    excluded: false,
    collected_at: new Date().toISOString(),
    tag: a.tag ?? null,
    impact_level: a.impact_level ?? 'MEDIUM',
    why_it_matters_ko: a.why_it_matters_ko ?? null,
    why_it_matters_zh: a.why_it_matters_zh ?? null,
    ...a,
    order_index: firstIndex + i,
  }))

  if (articles.length > 0) {
    const { error } = await supabase.from('articles').insert(articles)
    if (error) throw new Error(`기사 저장 실패: ${error.message}`)
  }

  // Executive Brief: 누적 전체 기준. 담당자가 고친 하이라이트는 덮어쓰지 않는다.
  await setStep('briefing')
  const combined = [...existing.filter(a => a.excluded_by !== 'deleted'), ...fresh]
  const active = combined.filter(a => !a.excluded).length
  const edited = editedHighlight(drafts)
  const highlight = edited
    ? {
        insight_ko: edited.insight_ko,
        insight_zh: edited.insight_zh,
        key_takeaways: edited.key_takeaways,
        emerging_signals: edited.emerging_signals,
        tomorrow_watchlist: edited.tomorrow_watchlist,
        insight_generated_at: null,
      }
    : await buildHighlight(combined, active)

  // 수집 원본도 합쳐서 '수집 기사 보기'에 누적분이 모두 나오게 한다
  const mergedRaw = new Map<string, unknown>()
  for (const item of [...raw, ...drafts.flatMap(d => d.raw_articles ?? [])]) {
    const link = (item as { link?: string }).link
    if (link && !mergedRaw.has(link)) mergedRaw.set(link, item)
  }

  await absorbDrafts(supabase, runId, drafts.map(d => d.id))

  const now = new Date().toISOString()
  const { error } = await supabase.from('run_logs').update({
    status: 'completed',
    current_step: 'completed',
    total_collected: mergedRaw.size,
    total_after_filter: active,
    raw_articles: [...mergedRaw.values()],
    ...highlight,
    recipients: config.recipients,
    draft_saved_at: now,
  }).eq('id', runId)
  if (error) throw new Error(`초안 저장 실패: ${error.message}`)

  console.log(`[처리완료] runId=${runId}, 새 기사 ${fresh.length}건, 누적 ${active}건`)
}

async function buildHighlight(articles: Partial<Article>[], active: number) {
  const insight = active > 0
    ? await generateInsight(articles)
    : { ko: [], zh: [], keyTakeaways: [], emergingSignals: { positive: [], risk: [] }, tomorrowWatchlist: [] }
  return {
    insight_ko: insight.ko,
    insight_zh: insight.zh,
    key_takeaways: insight.keyTakeaways,
    emerging_signals: insight.emergingSignals,
    tomorrow_watchlist: insight.tomorrowWatchlist,
    insight_generated_at: new Date().toISOString(),
  }
}
