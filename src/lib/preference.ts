// 발송 이력에서 담당자의 선택 경향을 뽑아 자동선정에 반영한다.
// 모델을 훈련하는 것이 아니라, 최근에 직접 추가·유지·삭제한 기사 제목을 필터 프롬프트의 예시로 넣는 방식.
import type { SupabaseClient } from '@supabase/supabase-js'

const RECENT_SENDS = 30

type Row = { title: string; excluded: boolean; is_manual: boolean | null; keyword: string }

export async function loadPreferenceText(supabase: SupabaseClient, excludeRunId: string): Promise<string> {
  const { data: runs } = await supabase
    .from('run_logs')
    .select('id')
    .not('sent_at', 'is', null)
    .neq('id', excludeRunId)
    .order('run_at', { ascending: false })
    .limit(RECENT_SENDS)
  if (!runs?.length) return ''

  const { data } = await supabase
    .from('articles')
    .select('title, excluded, is_manual, keyword')
    .in('run_id', runs.map(r => r.id))
    .order('collected_at', { ascending: false })
    .limit(1000)
  return buildPreferenceText((data ?? []) as Row[])
}

export function buildPreferenceText(rows: Row[]): string {
  const list = (items: Row[], max: number) =>
    [...new Set(items.map(r => r.title.replace(/\s+/g, ' ').trim()))].slice(0, max).map(t => `- ${t}`).join('\n')
  const isManual = (r: Row) => r.is_manual || r.keyword === '수동입력'

  const added = list(rows.filter(r => !r.excluded && isManual(r)), 50)
  const kept = list(rows.filter(r => !r.excluded && !isManual(r)), 30)
  const removed = list(rows.filter(r => r.excluded), 40)
  if (!added && !kept) return ''

  return [
    '담당자 선호 (최근 실제 발송 이력)',
    added && `[담당자가 직접 찾아 추가한 기사 — 이런 주제·유형은 절대 놓치지 말 것]\n${added}`,
    kept && `[자동선정 중 담당자가 남긴 기사]\n${kept}`,
    removed && `[담당자가 삭제한 기사 — 중복·후순위로 뺀 것도 섞여 있음. 위의 추가·유지 기사와 겹치지 않는 유형만 relevance_score를 낮게]\n${removed}`,
    '위의 추가·유지 기사와 주제·유형이 비슷하면 relevant:true, relevance_score 0.8 이상으로 판단할 것. 예시는 판단 참고용이며 응답에 포함하지 말 것.',
  ].filter(Boolean).join('\n\n')
}
