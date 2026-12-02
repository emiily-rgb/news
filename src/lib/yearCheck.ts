// AI가 "내년" 같은 표현을 임의의 연도로 바꾸는 오류를 걸러내기 위한 검사.
// 결과물의 연도(2025년, 2025年, '25년, 2025~2027년)가 원문에 없으면 잘못 지어낸 것으로 본다.

const OUTPUT_YEAR = /(?<![\d.,])(20\d{2}|['’‘]\d{2})(?=\s*(?:년|年)|\s*[~∼～\-–]\s*(?:20)?\d{2}\s*(?:년|年))/g

const toFullYear = (token: string) => (token.length === 4 ? token : `20${token.slice(-2)}`)

function sourceYears(source: string): Set<string> {
  const years = new Set<string>()
  for (const m of source.matchAll(/(?<!\d)20\d{2}(?!\d)/g)) years.add(m[0])
  // 원문의 줄임 표기: '27, 27년
  for (const m of source.matchAll(/['’‘](\d{2})(?!\d)/g)) years.add(`20${m[1]}`)
  for (const m of source.matchAll(/(?<!\d)(\d{2})\s*(?:년|年)/g)) years.add(`20${m[1]}`)
  return years
}

export function findUnsupportedYears(source: string, outputs: unknown[]): string[] {
  const allowed = sourceYears(source)
  const bad = new Set<string>()
  for (const m of outputs.flat().join('\n').matchAll(OUTPUT_YEAR)) {
    const year = toFullYear(m[1])
    if (!allowed.has(year)) bad.add(year)
  }
  return [...bad]
}

// 재시도 후에도 남은 연도는 ○○○○로 비워, 검토자가 눈으로 보고 채우게 한다.
export function maskYears(text: string, years: string[]): string {
  return text.replace(OUTPUT_YEAR, token => (years.includes(toFullYear(token)) ? '○○○○' : token))
}

export function yearFeedback(years: string[]): string {
  return `\n\n※ 직전 응답에 원문에 없는 연도(${years.join(', ')})가 들어갔음. 해당 연도를 쓰지 말고, 원문의 "내년", "올해" 같은 표현을 그대로 쓰거나 시점 언급을 빼고 다시 작성할 것.`
}
