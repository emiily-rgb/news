import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import type { Role } from '@/types'

// vercel.json 크론이 호출하는 경로: Authorization: Bearer ${CRON_SECRET} 또는 관리자 로그인
const CRON_PATHS = new Set([
  '/api/huawei-csv/holiday-alert',
  '/api/media-domains/weekly-report',
  '/api/cron/collect',
  '/api/cron/process',
])

// 화면에서 관리자에게만 보이는 동작. 여기 없는 API는 로그인한 사용자(관리자·컨텐츠 관리자) 모두 가능.
const ADMIN_ONLY: { methods?: string[]; path: RegExp }[] = [
  { methods: ['PUT'], path: /^\/api\/config$/ },                          // 설정 저장
  { path: /^\/api\/sender-info$/ },                                       // 설정 화면의 발신자 정보
  { path: /^\/api\/run$/ },                                               // 뉴스 수집 시작
  { methods: ['POST'], path: /^\/api\/run\/[^/]+\/(process|reprocess)$/ },
  { methods: ['POST'], path: /^\/api\/articles\/[^/]+\/reprocess$/ },     // 요약 재생성
  { methods: ['POST'], path: /^\/api\/send-email$/ },                     // 발송
  { path: /^\/api\/admin\// },
]

function isAdminOnly(method: string, pathname: string) {
  // Next.js는 HEAD 요청을 GET 핸들러로 처리한다
  const m = method === 'HEAD' ? 'GET' : method
  return CRON_PATHS.has(pathname)
    || ADMIN_ONLY.some(rule => rule.path.test(pathname) && (!rule.methods || rule.methods.includes(m)))
}

export async function proxy(req: NextRequest) {
  const res = NextResponse.next()
  const { pathname } = req.nextUrl
  // API 검사는 아래의 로그인 화면·이미지 확장자 예외보다 먼저 판단한다 (/api/.../x.png 우회 방지)
  const isApi = pathname === '/api' || pathname.startsWith('/api/')

  if (!isApi) {
    if (pathname.startsWith('/login')) return res
    if (pathname.match(/\.(png|jpg|jpeg|svg|ico|webp|gif)$/)) return res
  }

  const cronSecret = process.env.CRON_SECRET
  if (cronSecret && CRON_PATHS.has(pathname) && req.headers.get('authorization') === `Bearer ${cronSecret}`) {
    return res
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value, options }) => {
            res.cookies.set(name, value, options)
          })
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // API는 리다이렉트 대신 상태 코드로 거절한다. 갱신된 세션 쿠키는 거절 응답에도 실어 보낸다.
  const deny = (status: 401 | 403, error: string) => {
    const denied = NextResponse.json({ error }, { status })
    res.cookies.getAll().forEach(cookie => denied.cookies.set(cookie))
    return denied
  }

  if (!user) {
    if (isApi) return deny(401, '로그인이 필요합니다.')
    return NextResponse.redirect(new URL('/login', req.url))
  }

  if (isApi) {
    // 가입만 하고 profiles 역할이 없는 계정은 화면과 동일하게 사용할 수 없다
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    const role = profile?.role as Role | undefined

    if (role !== 'admin' && role !== 'content_manager') return deny(403, '사용 권한이 없습니다.')
    if (role !== 'admin' && isAdminOnly(req.method, pathname)) return deny(403, '관리자만 사용할 수 있습니다.')
  }

  return res
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
