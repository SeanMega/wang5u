export type SearchField = {
  value: unknown;
  weight?: number;
  fuzzy?: boolean;
};

/**
 * Normalize visually equivalent text and ignore separators that people commonly
 * add while typing a short household-item query.
 */
export function normalizeSearchText(value: unknown) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function isWithinOneEdit(left: string[], right: string[]) {
  const lengthGap = left.length - right.length;
  if (Math.abs(lengthGap) > 1) return false;

  if (lengthGap === 0) {
    const mismatches: number[] = [];
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) mismatches.push(index);
      if (mismatches.length > 2) return false;
    }
    if (mismatches.length <= 1) return true;
    const [first, second] = mismatches;
    return second === first + 1
      && left[first] === right[second]
      && left[second] === right[first];
  }

  const longer = lengthGap > 0 ? left : right;
  const shorter = lengthGap > 0 ? right : left;
  let longIndex = 0;
  let shortIndex = 0;
  let skipped = false;

  while (longIndex < longer.length && shortIndex < shorter.length) {
    if (longer[longIndex] === shorter[shortIndex]) {
      longIndex += 1;
      shortIndex += 1;
      continue;
    }
    if (skipped) return false;
    skipped = true;
    longIndex += 1;
  }
  return true;
}

/**
 * Lower scores are better. Fuzzy matching is deliberately capped at one edit
 * (replace, add, omit, or swap adjacent characters) to avoid noisy results.
 */
export function searchTextScore(query: unknown, candidate: unknown, allowFuzzy = true): number | null {
  const normalizedQuery = normalizeSearchText(query);
  const normalizedCandidate = normalizeSearchText(candidate);
  if (!normalizedQuery || !normalizedCandidate) return null;

  if (normalizedCandidate === normalizedQuery) return 0;
  if (normalizedCandidate.startsWith(normalizedQuery)) return 10;
  const containedAt = normalizedCandidate.indexOf(normalizedQuery);
  if (containedAt >= 0) return 20 + Math.min(containedAt, 20);
  if (!allowFuzzy) return null;

  const queryCharacters = Array.from(normalizedQuery);
  const candidateCharacters = Array.from(normalizedCandidate);
  if (queryCharacters.length < 2 || candidateCharacters.length < 2) return null;

  let bestScore: number | null = null;
  const windowLengths = new Set([
    queryCharacters.length - 1,
    queryCharacters.length,
    queryCharacters.length + 1,
  ]);
  for (const windowLength of windowLengths) {
    if (windowLength < 2 || windowLength > candidateCharacters.length) continue;
    for (let start = 0; start + windowLength <= candidateCharacters.length; start += 1) {
      const window = candidateCharacters.slice(start, start + windowLength);
      if (!isWithinOneEdit(queryCharacters, window)) continue;
      const score = 50
        + Math.abs(queryCharacters.length - windowLength) * 2
        + Math.min(start, 20);
      bestScore = bestScore == null ? score : Math.min(bestScore, score);
    }
  }
  return bestScore;
}

export function scoreSearchFields(query: unknown, fields: SearchField[]): number | null {
  let bestScore: number | null = null;
  for (const field of fields) {
    const fieldScore = searchTextScore(query, field.value, field.fuzzy !== false);
    if (fieldScore == null) continue;
    const weightedScore = (field.weight ?? 0) + fieldScore;
    bestScore = bestScore == null ? weightedScore : Math.min(bestScore, weightedScore);
  }
  return bestScore;
}
