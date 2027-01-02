import type { Placeholder } from './types'

/**
 * A live check of a template's text while it is typed, so HR sees a placeholder the server would refuse before pressing Save.
 * It mirrors the server's rules (backend/src/modules/hrms/documents-templates.js); the allowed list is the server's own catalogue,
 * passed in, and the server still checks again when the template is saved, and its message is shown.
 */
const TOKEN = /\{\{([^{}]*)\}\}/g
const SHAPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/
const EXTRA = /^[a-z][a-z0-9_]{0,29}$/

export type Found = { token: string; ok: boolean; kind: 'known' | 'extra' | 'salary' | 'unknown' | 'malformed'; problem?: string }

/** Every placeholder a text uses, once each, and whether it is allowed for this letter type. */
export function checkText(text: string, catalog: Placeholder[], salaryOk: boolean, where: string): { found: Found[]; problems: string[] } {
  const found: Found[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  for (const m of text.matchAll(TOKEN)) {
    const name = m[1].trim()
    const token = `{{${name}}}`
    if (seen.has(token)) continue
    seen.add(token)
    if (!SHAPE.test(name)) {
      const problem = `In the ${where}: ${token === '{{}}' ? 'an empty {{ }}' : token} is not a placeholder`
      found.push({ token, ok: false, kind: 'malformed', problem })
      problems.push(problem)
    } else if (name.startsWith('extra.')) {
      if (EXTRA.test(name.slice(6))) found.push({ token, ok: true, kind: 'extra' })
      else {
        const problem = `${token} is not allowed: a name after “extra.” uses lower case letters, digits and underscores (up to 30)`
        found.push({ token, ok: false, kind: 'malformed', problem })
        problems.push(problem)
      }
    } else {
      const known = catalog.find((p) => p.key === name)
      if (!known) {
        const problem = `Unknown placeholder ${token}`
        found.push({ token, ok: false, kind: 'unknown', problem })
        problems.push(problem)
      } else if (known.salary && !salaryOk) {
        const problem = `${token} is not allowed in this letter: only the offer letter, the appointment letter and the salary revision letter may print salary figures`
        found.push({ token, ok: false, kind: 'salary', problem })
        problems.push(problem)
      } else found.push({ token, ok: true, kind: known.salary ? 'salary' : 'known' })
    }
  }
  if (/\{\{|\}\}/.test(text.replace(TOKEN, ''))) problems.push(`In the ${where}: a {{ or }} is not closed`)
  return { found, problems }
}

export const EXTRA_NAME = EXTRA
