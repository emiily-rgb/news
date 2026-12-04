import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { claimForProcessing, processClaimed } from '@/services/pipeline'

export const maxDuration = 300

// 아침 초안 2단계(07시대 KST): 1단계가 모은 기사를 요약해 발송 전 초안에 누적.
export async function GET() {
  const supabase = createServiceClient()
  const { data } = await supabase
    .from('run_logs')
    .select('id')
    .eq('run_by', 'cron')
    .eq('status', 'collected')
    .gt('run_at', new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString())
    .order('run_at', { ascending: false })
    .limit(1)

  const runId = data?.[0]?.id as string | undefined
  if (!runId || !(await claimForProcessing(runId, supabase))) {
    return NextResponse.json({ skipped: true, reason: '처리할 아침 수집 없음' })
  }

  await processClaimed(runId, supabase)
  return NextResponse.json({ runId })
}
