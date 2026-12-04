import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'

export async function GET() {
  const supabase = createServiceClient()
  const { data } = await supabase
    .from('run_logs')
    .select('id, run_at, status, total_collected, total_after_filter, sent_at, insight_ko, insight_zh, draft_saved_at')
    .neq('status', 'merged') // 다음 초안에 합쳐진 run은 목록에서 숨김
    .order('run_at', { ascending: false })
    .limit(20)

  return NextResponse.json(data ?? [])
}
