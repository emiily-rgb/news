import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  const supabase = createServiceClient()

  const { data: runLog } = await supabase
    .from('run_logs')
    .select('*')
    .eq('id', runId)
    .single()

  if (!runLog) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const { data: articles } = await supabase
    .from('articles')
    .select('*')
    .eq('run_id', runId)
    .order('order_index')

  // 수집 원본은 용량이 커서 화면 응답에서 제외 (필요한 화면은 collected-articles API 사용)
  delete runLog.raw_articles

  // 삭제한 기사는 기록만 남기고 화면에는 보내지 않는다
  return NextResponse.json({ runLog, articles: (articles ?? []).filter(a => a.excluded_by !== 'deleted') })
}
