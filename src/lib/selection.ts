// 필터를 통과한 기사 중 브리핑에 올릴 기사를 고른다.
import type { ArticleTag, ImpactLevel } from '@/types'

const MIN_TOTAL = 15
const MAX_TOTAL = 30

type Candidate = { finalCategory: string; tag: ArticleTag; impactLevel: ImpactLevel; mediaTier: number; relevanceScore: number }

export function selectArticles<T extends Candidate>(filtered: T[]): T[] {
  const impactOrder: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }
  const sorted = [...filtered].sort((a, b) => {
    const impactDiff = (impactOrder[a.impactLevel] ?? 2) - (impactOrder[b.impactLevel] ?? 2)
    if (impactDiff !== 0) return impactDiff
    if (a.mediaTier !== b.mediaTier) return a.mediaTier - b.mediaTier
    return b.relevanceScore - a.relevanceScore
  })

  const selected: T[] = []
  const catCount: Record<string, number> = {}
  const maxPerCat: Record<string, number> = { '자사': 10, '업계': 10, '정책': 10, '위기이슈': 10 }

  // 정책 최소 보장: 임팩트가 낮아도 정책 기사가 자사·업계에 밀려 탈락하지 않도록
  // 정렬 상위 정책 기사 일정 수를 먼저 확보한다 (정책 컷오프 완화)
  const minPerCat: Record<string, number> = { '정책': 5 }
  for (const [cat, min] of Object.entries(minPerCat)) {
    for (const article of sorted) {
      if ((catCount[cat] ?? 0) >= min) break
      if (article.finalCategory !== cat || selected.includes(article)) continue
      selected.push(article)
      catCount[cat] = (catCount[cat] ?? 0) + 1
    }
  }

  for (const article of sorted) {
    if (selected.includes(article)) continue
    if (selected.length >= MAX_TOTAL) break
    const cat = article.finalCategory
    if ((catCount[cat] ?? 0) >= (maxPerCat[cat] ?? 6)) continue
    selected.push(article)
    catCount[cat] = (catCount[cat] ?? 0) + 1
  }

  if (selected.length < MIN_TOTAL) {
    for (const article of sorted) {
      if (selected.length >= MAX_TOTAL) break
      if (selected.includes(article)) continue
      selected.push(article)
    }
  }
  return selected
}
