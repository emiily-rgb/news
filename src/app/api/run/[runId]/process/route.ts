import { NextRequest, NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { claimForProcessing, processClaimed } from '@/services/pipeline'

export const maxDuration = 300

export async function POST(_req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  const supabase = createServiceClient()

  // collected/failed 상태에서만 시작 — running 중 재요청(폴링 레이스 등)은 무시해 중복 처리 방지
  if (!(await claimForProcessing(runId, supabase))) {
    return NextResponse.json({ message: '이미 처리 중이거나 완료됨' })
  }

  after(() => processClaimed(runId, supabase))

  return NextResponse.json({ ok: true })
}
