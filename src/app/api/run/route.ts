import { NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { collectInto, createRun } from '@/services/pipeline'

// 이미 돌고 있는 수집이 있으면 새로 만들지 않는 시간 (함수 제한 5분 + 여유)
const IN_PROGRESS_MS = 6 * 60 * 1000

// 화면의 수집 버튼. 새 기사는 발송 전 초안에 누적된다.
export async function POST() {
  const supabase = createServiceClient()

  const { data: inProgress } = await supabase
    .from('run_logs')
    .select('id')
    .in('status', ['running', 'collected'])
    .gt('run_at', new Date(Date.now() - IN_PROGRESS_MS).toISOString())
    .order('run_at', { ascending: false })
    .limit(1)
  if (inProgress?.[0]) return NextResponse.json({ runId: inProgress[0].id })

  let runId: string
  try {
    runId = await createRun(supabase, 'user')
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: 'DB 연결 실패' }, { status: 500 })
  }

  // 응답 후에도 계속 실행. 수집이 끝나면 화면이 처리 단계를 이어서 호출한다.
  after(() => collectInto(runId, supabase))

  return NextResponse.json({ runId })
}
