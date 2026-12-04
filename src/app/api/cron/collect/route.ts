import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { collectInto, createRun } from '@/services/pipeline'

export const maxDuration = 300

// 아침 초안 1단계(06시대 KST): 수집. 처리는 /api/cron/process가 이어서 한다. 주말·휴일에도 실행.
export async function GET() {
  const supabase = createServiceClient()
  const runId = await createRun(supabase, 'cron')
  await collectInto(runId, supabase)
  return NextResponse.json({ runId })
}
