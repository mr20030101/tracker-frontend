import { describe, expect, it } from 'vitest'
import { calendarWeeks, formatHours, isMissingEod, isRestDay, monthBounds, shiftMonth, validOvertimeHours, wasEdited } from './dailyUpdates'

describe('isRestDay', () => {
  it('is Sunday and Monday only', () => {
    // 2026-12-13 is a Sunday.
    expect(isRestDay('2026-12-13')).toBe(true)
    expect(isRestDay('2026-12-14')).toBe(true)
    for (const day of ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']) expect(isRestDay(day)).toBe(false)
  })
})

describe('months', () => {
  it('finds the first and last day', () => {
    expect(monthBounds('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(monthBounds('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })

  it('steps across years', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2027-01', -1)).toBe('2026-12')
  })
})

describe('calendarWeeks', () => {
  it('lays a month out in Tuesday–Monday rows', () => {
    // December 2026 starts on a Tuesday and ends on a Thursday.
    const weeks = calendarWeeks('2026-12')
    expect(weeks[0]).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'])
    expect(weeks.at(-1)).toEqual(['2026-12-29', '2026-12-30', '2026-12-31', null, null, null, null])
    expect(weeks).toHaveLength(5)
  })

  it('pads before the 1st', () => {
    // November 2026 starts on a Sunday: five blanks, then Sun 1 and Mon 2.
    const first = calendarWeeks('2026-11')[0]
    expect(first).toEqual([null, null, null, null, null, '2026-11-01', '2026-11-02'])
  })

  it('puts the rest days in the last two columns', () => {
    for (const week of calendarWeeks('2027-03')) {
      week.forEach((day, i) => {
        if (day) expect(isRestDay(day)).toBe(i >= 5)
      })
    }
  })
})

describe('validOvertimeHours', () => {
  it('takes quarter hours above 0 up to 24', () => {
    expect(validOvertimeHours(0.25)).toBe(true)
    expect(validOvertimeHours(7.5)).toBe(true)
    expect(validOvertimeHours(24)).toBe(true)
    expect(validOvertimeHours(0)).toBe(false)
    expect(validOvertimeHours(24.25)).toBe(false)
    expect(validOvertimeHours(1.1)).toBe(false)
    expect(validOvertimeHours(Number.NaN)).toBe(false)
  })
})

it('formats hours without trailing zeros', () => {
  expect(formatHours(8)).toBe('8 h')
  expect(formatHours(1.5)).toBe('1.5 h')
  expect(formatHours(2.25)).toBe('2.25 h')
})

it('counts an entry as edited a minute after it was saved', () => {
  expect(wasEdited({ created_at: '2026-12-15T10:00:00Z', updated_at: '2026-12-15T10:00:30Z' })).toBe(false)
  expect(wasEdited({ created_at: '2026-12-15T10:00:00Z', updated_at: '2026-12-15T12:00:00Z' })).toBe(true)
})

describe('isMissingEod', () => {
  const today = '2026-12-17'
  it('flags a past workday without an EOD, from the first EOD on', () => {
    expect(isMissingEod('2026-12-16', today, '2026-12-15', false)).toBe(true)
    expect(isMissingEod('2026-12-16', today, '2026-12-15', true)).toBe(false)
  })
  it("doesn't flag before the first EOD, without any EOD, on rest days today or in the future", () => {
    expect(isMissingEod('2026-12-12', today, '2026-12-15', false)).toBe(false)
    expect(isMissingEod('2026-12-16', today, null, false)).toBe(false)
    expect(isMissingEod('2026-12-14', '2026-12-20', '2026-12-01', false)).toBe(false)
    expect(isMissingEod('2026-12-18', today, '2026-12-15', false)).toBe(false)
    expect(isMissingEod(today, today, '2026-12-15', false)).toBe(false)
  })
})
