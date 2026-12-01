import { describe, expect, it } from 'vitest'
import { formatTimer, isTimerRunning, parseTaskTime, taskTimeFields, timeEditMode, timerSeconds } from './taskTimer'

describe('timerSeconds', () => {
  const start = '2026-10-24T01:00:00.000Z'
  const now = new Date(start).getTime()

  it('is the banked time while paused', () => {
    expect(timerSeconds({ timer_started_at: null, timer_elapsed_seconds: 90 }, now)).toBe(90)
    expect(timerSeconds({}, now)).toBe(0)
  })

  it('adds the current run while running', () => {
    expect(timerSeconds({ timer_started_at: start, timer_elapsed_seconds: 90 }, now + 65_500)).toBe(155)
  })

  it('never counts back when the device clock is behind', () => {
    expect(timerSeconds({ timer_started_at: start, timer_elapsed_seconds: 10 }, now - 5_000)).toBe(10)
  })

  it('has no limit', () => {
    expect(timerSeconds({ timer_started_at: start, timer_elapsed_seconds: 10_000 }, now + 3_600_000)).toBe(13_600)
  })

  it('runs while a start time is set', () => {
    expect(isTimerRunning({ timer_started_at: start })).toBe(true)
    expect(isTimerRunning({ timer_started_at: null })).toBe(false)
  })
})

describe('formatTimer', () => {
  it('shows minutes and seconds, and hours once there are any', () => {
    expect(formatTimer(0)).toBe('0:00')
    expect(formatTimer(75)).toBe('1:15')
    expect(formatTimer(3725)).toBe('1:02:05')
  })
})

describe('timeEditMode', () => {
  const lead = { id: 'lead', role: 'lead' }
  it('lets an admin set any time, even on an unmatched task', () => {
    expect(timeEditMode({ id: 'a', role: 'admin' }, null)).toBe('any')
  })
  it('lets a lead set any time on someone else, but only lower their own', () => {
    expect(timeEditMode(lead, 'cb')).toBe('any')
    expect(timeEditMode(lead, 'lead')).toBe('lower')
  })
  it('lets a contributor only lower their own time', () => {
    expect(timeEditMode({ id: 'cb', role: 'contributor' }, 'cb')).toBe('lower')
    expect(timeEditMode({ id: 'cb', role: 'contributor' }, 'other')).toBeUndefined()
    expect(timeEditMode(null, 'cb')).toBeUndefined()
  })
  it('lets an RST contributor set any time on their own tasks only', () => {
    expect(timeEditMode({ id: 'cb', role: 'contributor' }, 'cb', 'rst')).toBe('any')
    expect(timeEditMode({ id: 'cb', role: 'contributor' }, 'cb', 'bootcamp')).toBe('lower')
    expect(timeEditMode({ id: 'cb', role: 'contributor' }, 'other', 'rst')).toBeUndefined()
    expect(timeEditMode(lead, 'lead', 'rst')).toBe('lower')
  })
})

describe('parseTaskTime', () => {
  it('reads hours and minutes, with a blank field as 0', () => {
    expect(parseTaskTime('1', '15')).toBe(4500)
    expect(parseTaskTime('', '45')).toBe(2700)
    expect(parseTaskTime('2', '')).toBe(7200)
    expect(parseTaskTime('24', '0')).toBe(86400)
  })
  it('refuses anything but whole hours and minutes 0 to 59, up to 24 hours', () => {
    expect(parseTaskTime('1.5', '0')).toBeNull()
    expect(parseTaskTime('-1', '0')).toBeNull()
    expect(parseTaskTime('0', '60')).toBeNull()
    expect(parseTaskTime('24', '1')).toBeNull()
    expect(parseTaskTime('abc', '0')).toBeNull()
  })
})

describe('taskTimeFields', () => {
  it('splits seconds into the form fields, leaving no time blank', () => {
    expect(taskTimeFields(4530)).toEqual({ time_hours: '1', time_minutes: '15' })
    expect(taskTimeFields(0)).toEqual({ time_hours: '', time_minutes: '' })
  })
})
