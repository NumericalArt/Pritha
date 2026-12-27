// Recognize explicit format requests and numbered plans locally. Only the two
// labels cross the switch API for an unsent draft.
export function dialogueNeeds(text) {
  const sample=typeof text==='string'?text.slice(0,16000):'';
  const hints=[];
  if(/(?:return|respond|output|response|format|schema|верн|ответ|формат|схем)[^\n]{0,80}\bjson\b|\bjson\b[^\n]{0,60}(?:object|schema|only|объект|формат|схем)/iu.test(sample))hints.push('json');
  if(/(?:^|\n)\s*1[.)]\s+[^\n]+[\s\S]*\n\s*2[.)]\s+/u.test(sample))hints.push('chain');
  return hints;
}
