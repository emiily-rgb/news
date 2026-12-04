import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await req.json()
  const supabase = createServiceClient()

  const allowed = ['excluded', 'summary_ko', 'summary_zh', 'title', 'title_zh', 'why_it_matters_ko', 'why_it_matters_zh', 'image_url', 'order_index', 'category', 'media', 'tag']
  const update: Record<string, unknown> = {}
  for (const key of allowed) {
    if (key in body) update[key] = body[key]
  }

  if (body.excluded !== undefined) {
    update.excluded_at = body.excluded ? new Date().toISOString() : null
  }

  const { data, error } = await supabase
    .from('articles')
    .update(update)
    .eq('id', id)
    .select()
    .single()

  if (error) {
    console.error('[PATCH /api/articles/:id]', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json(data)
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = createServiceClient()

  // 완전 삭제하지 않고 숨김 처리: "담당자가 버린 기사"를 다음 선정에 참고하기 위해 남긴다.
  // excluded=true라 메일·하이라이트에서 빠지고, excluded_by='deleted'라 화면에도 나오지 않는다.
  const { error } = await supabase
    .from('articles')
    .update({ excluded: true, excluded_by: 'deleted', excluded_at: new Date().toISOString() })
    .eq('id', id)
  if (error) {
    console.error('[DELETE /api/articles/:id]', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
