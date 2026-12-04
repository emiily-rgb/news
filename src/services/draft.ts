// 발송 전 초안 누적: 새로 수집한 run이 아직 발송하지 않은 이전 초안을 흡수한다.
// 이전 초안의 기사 행을 그대로 옮기므로 편집·삭제 내용이 유지된다.
import type { SupabaseClient } from '@supabase/supabase-js'

// 앱에서 발송하지 않는 날이 길어져도 초안이 끝없이 커지지 않게 한다
const MAX_DRAFT_AGE_DAYS = 10

export type OpenDraft = {
  id: string
  run_at: string
  insight_ko: string[]
  insight_zh: string[]
  insight_generated_at: string | null
  key_takeaways: unknown
  emerging_signals: unknown
  tomorrow_watchlist: unknown
  raw_articles: { link?: string }[] | null
}

// 열린 초안 = 마지막으로 발송한 run 이후에 만들어졌고 아직 발송하지 않은 완료 run (최신순)
export async function findOpenDrafts(supabase: SupabaseClient, excludeRunId: string): Promise<OpenDraft[]> {
  const { data: lastSent, error: sentError } = await supabase
    .from('run_logs')
    .select('run_at')
    .not('sent_at', 'is', null)
    .order('run_at', { ascending: false })
    .limit(1)
  if (sentError) throw new Error(`발송 이력 조회 실패: ${sentError.message}`)

  const oldest = new Date(Date.now() - MAX_DRAFT_AGE_DAYS * 24 * 60 * 60 * 1000)
  const lastSentAt = lastSent?.[0] ? new Date(lastSent[0].run_at) : oldest
  const since = new Date(Math.max(oldest.getTime(), lastSentAt.getTime())).toISOString()

  const { data, error } = await supabase
    .from('run_logs')
    .select('id, run_at, insight_ko, insight_zh, insight_generated_at, key_takeaways, emerging_signals, tomorrow_watchlist, raw_articles')
    .eq('status', 'completed')
    .is('sent_at', null)
    .neq('id', excludeRunId)
    .gt('run_at', since)
    .order('run_at', { ascending: false })
  if (error) throw new Error(`이전 초안 조회 실패: ${error.message}`)
  return (data ?? []) as OpenDraft[]
}

// 담당자가 직접 고친 하이라이트 (직접 저장하면 insight_generated_at을 비운다)
export function editedHighlight(drafts: OpenDraft[]): OpenDraft | undefined {
  return drafts.find(d => d.insight_ko?.length > 0 && !d.insight_generated_at)
}

export const titleKey = (title: string) => title.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()

// 이전 초안을 닫고 기사를 새 run으로 옮긴다. 그 사이 발송된 초안은 옮기지 않는다.
export async function absorbDrafts(supabase: SupabaseClient, runId: string, draftIds: string[]): Promise<void> {
  if (draftIds.length === 0) return
  const { data: closed, error } = await supabase
    .from('run_logs')
    .update({ status: 'merged' })
    .in('id', draftIds)
    .is('sent_at', null)
    .select('id')
  if (error) throw new Error(`이전 초안 정리 실패: ${error.message}`)
  const ids = (closed ?? []).map(r => r.id as string)
  if (ids.length === 0) return

  const { error: moveError } = await supabase.from('articles').update({ run_id: runId }).in('run_id', ids)
  if (moveError) {
    await supabase.from('run_logs').update({ status: 'completed' }).in('id', ids)
    throw new Error(`이전 초안 기사 이동 실패: ${moveError.message}`)
  }
  await supabase.from('run_logs').update({ raw_articles: null }).in('id', ids)
}
