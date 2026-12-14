import { describe, expect, it } from 'vitest'
import { addDays, bankChoices, chequeProblem, dateState, tabOf } from './cheque'

const today = '2026-12-14'
const ok = { no: '123456', bank: 'SBI', date: today, party: '' }

describe('cheque', () => {
  it('needs 6 digits, a bank and a date within 90 days back / 180 ahead (same as the database)', () => {
    expect(chequeProblem(ok, today)).toBeNull()
    expect(chequeProblem({ ...ok, no: '12345' }, today)).toBe('cheque.err.no')
    expect(chequeProblem({ ...ok, no: '12345a' }, today)).toBe('cheque.err.no')
    expect(chequeProblem({ ...ok, bank: ' ' }, today)).toBe('cheque.err.bank')
    expect(chequeProblem({ ...ok, date: '' }, today)).toBe('cheque.err.date')
    expect(chequeProblem({ ...ok, date: addDays(today, -91) }, today)).toBe('cheque.err.old')
    expect(chequeProblem({ ...ok, date: addDays(today, 181) }, today)).toBe('cheque.err.far')
    expect(chequeProblem({ ...ok, date: addDays(today, 30) }, today)).toBeNull()
  })
  it('adds days across a month end', () => { expect(addDays('2026-12-25', 15)).toBe('2027-01-09') })
  it('urgency of the date', () => {
    expect(dateState({ status: 'in_hand', days: -3 })).toMatchObject({ key: 'cheque.d.overdue', n: 3, tone: 'red' })
    expect(dateState({ status: 'in_hand', days: 0 }).key).toBe('cheque.d.today')
    expect(dateState({ status: 'in_hand', days: 2 }).tone).toBe('amber')
    expect(dateState({ status: 'in_hand', days: 9 }).tone).toBe('blue')
    expect(dateState({ status: 'in_hand', days: -85 }).key).toBe('cheque.d.expiring')
    expect(dateState({ status: 'bounced', days: -3 }).tone).toBe('red')
  })
  it('tabs: due today or past, upcoming, deposited, bounced (and returned), cleared', () => {
    expect(tabOf({ status: 'in_hand', days: 0 })).toBe('due')
    expect(tabOf({ status: 'in_hand', days: 1 })).toBe('upcoming')
    expect(tabOf({ status: 'returned', days: 5 })).toBe('bounced')
    expect(tabOf({ status: 'cleared', days: -5 })).toBe('cleared')
  })
  it("the shop's own banks first, most used first, then the common list without repeats", () => {
    const b = bankChoices([{ shop_id: 's', bank: 'Kotak' }, { shop_id: 's', bank: 'sbi' }, { shop_id: 's', bank: 'sbi' }, { shop_id: 'x', bank: 'HDFC' }], 's')
    expect(b.own).toEqual(['sbi', 'Kotak'])
    expect(b.all.slice(0, 3)).toEqual(['sbi', 'Kotak', 'HDFC'])
    expect(b.all.filter((x) => x.toLowerCase() === 'sbi')).toHaveLength(1)
  })
})
