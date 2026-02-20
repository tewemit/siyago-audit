/**
 * Minimal date utility helpers — keeps siyago-audit dependency-free
 * (no date-fns import needed in the audit service).
 */

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date)
  d.setMonth(d.getMonth() + months)
  return d
}

export function format(date: Date, fmt: string): string {
  const y  = date.getFullYear()
  const m  = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return fmt.replace('yyyy', String(y)).replace('MM', m).replace('dd', dd)
}
