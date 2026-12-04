// 브리핑 문장은 명사형으로 끝내고 마침표를 붙이지 않는다.
// 지시문만으로는 모델이 바뀔 때 마침표가 다시 붙으므로, 결과에서 문장 끝의 '.'와 '。'를 직접 지운다.
export function trimPeriod(text: string): string {
  return text.replace(/[.。．]+(?=["'”’」』)）\]]*\s*$)/, '').trimEnd()
}
