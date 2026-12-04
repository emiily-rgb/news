import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'

// raw_articles(수집 원본)는 용량이 커서 읽지 않는다. 화면이 3초마다 부르므로 DB 전송량이 불어난다.
// 필요한 화면은 collected-articles API를 쓴다. run_logs에 컬럼을 추가하면 여기에도 넣을 것.
const RUN_COLUMNS = 'id, run_at, run_by, status, current_step, error, total_collected, total_after_filter, insight_ko, insight_zh, insight_generated_at, key_takeaways, emerging_signals, tomorrow_watchlist, recipients, draft_saved_at, sent_at, sent_by'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  const supabase = createServiceClient()

  const { data: runLog } = await supabase
    .from('run_logs')
    .select(RUN_COLUMNS)
    .eq('id', runId)
    .single()

  if (!runLog) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const { data: articles } = await supabase
    .from('articles')
    .select('*')
    .eq('run_id', runId)
    .order('order_index')

  // 삭제한 기사는 기록만 남기고 화면에는 보내지 않는다
  return NextResponse.json({ runLog, articles: (articles ?? []).filter(a => a.excluded_by !== 'deleted') })
}
