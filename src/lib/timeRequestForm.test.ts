import { describe, expect, it } from 'vitest'
import { buildTaskIssuesFormUrl, selfFiledRequestForm, timeRequestFormFor } from './taskRequests'

describe('timeRequestFormFor', () => {
  it('picks the form from the project code', () => {
    expect(timeRequestFormFor({ name: 'Aloha OTS', code: 'aloha_data_collection_v1' })).toBe('scale')
    expect(timeRequestFormFor({ name: 'Aloha OTS Tasking (RST)', code: 'Aloha-OTS_Tasking' })).toBe('rst')
    expect(timeRequestFormFor({ name: 'Octet Mind', code: 'octet-mind' })).toBe('task_issues')
  })

  it('ignores case, spaces, dashes and underscores in the code', () => {
    expect(timeRequestFormFor({ name: '', code: ' aloha_ots-tasking ' })).toBe('rst')
    expect(timeRequestFormFor({ name: '', code: 'Octet_Mind' })).toBe('task_issues')
  })

  it('falls back to the name when the project has no code', () => {
    expect(timeRequestFormFor({ name: 'Octet Mind', code: null })).toBe('task_issues')
    expect(timeRequestFormFor({ name: 'Aloha OTS Tasking (RST)', code: null })).toBe('rst')
    expect(timeRequestFormFor({ name: 'Aloha OTS', code: null })).toBe('scale')
  })

  it('files Sweet Yam on the same Scale forms as Aloha OTS', () => {
    expect(timeRequestFormFor({ name: 'Sweet Yam', code: 'sweet_yam' })).toBe('scale')
    expect(timeRequestFormFor({ name: 'Sweet Yam', code: null })).toBe('scale')
  })

  it('uses the Scale form for any other project, or none', () => {
    expect(timeRequestFormFor({ name: 'Sweet Yam', code: 'sweet_yam' })).toBe('scale')
    expect(timeRequestFormFor(null)).toBe('scale')
  })

  it('files an RST team’s requests on the RST form, except Octet Mind', () => {
    expect(timeRequestFormFor({ name: 'Outset Copywriter', code: 'outset_copywriter' }, 'rst')).toBe('rst')
    expect(timeRequestFormFor({ name: 'Aloha OTS', code: null }, 'rst')).toBe('rst')
    expect(timeRequestFormFor(null, 'rst')).toBe('rst')
    expect(timeRequestFormFor({ name: 'Octet Mind', code: 'octet-mind' }, 'rst')).toBe('task_issues')
    expect(timeRequestFormFor({ name: 'Outset Copywriter', code: 'outset_copywriter' }, 'bootcamp')).toBe('scale')
  })
})

describe('selfFiledRequestForm', () => {
  it('lets an RST team file its own on the RST form, whatever the project', () => {
    expect(selfFiledRequestForm({ name: 'Outset Copywriter', code: 'outset_copywriter' }, 'rst')).toBe('rst')
    expect(selfFiledRequestForm({ name: 'Aloha OTS', code: null }, 'rst')).toBe('rst')
    expect(selfFiledRequestForm(null, 'rst')).toBe('rst')
  })

  it('keeps Octet Mind on TASK ISSUES, for any team', () => {
    expect(selfFiledRequestForm({ name: 'Octet Mind', code: 'octet-mind' }, 'rst')).toBe('task_issues')
    expect(selfFiledRequestForm({ name: 'Octet Mind', code: 'octet-mind' }, 'bootcamp')).toBe('task_issues')
  })

  it('files Aloha OTS Tasking (RST) on the RST form even before the team is known', () => {
    expect(selfFiledRequestForm({ name: 'Aloha OTS Tasking (RST)', code: 'Aloha-OTS_Tasking' }, null)).toBe('rst')
  })

  it('sends a Bootcamp team’s Scale projects to the lead', () => {
    expect(selfFiledRequestForm({ name: 'Sweet Yam', code: 'sweet_yam' }, 'bootcamp')).toBeNull()
    expect(selfFiledRequestForm({ name: 'Aloha OTS', code: null }, null)).toBeNull()
  })
})

describe('buildTaskIssuesFormUrl', () => {
  it('prefills the TASK ISSUES form, with the task ID as its Scene ID', () => {
    const url = new URL(
      buildTaskIssuesFormUrl({ requestType: 'Reclaim', taskId: 'abc123', cbEmail: 'cb@example.com', remotaskId: '632449317405934695', reason: 'Scene too big' }),
    )
    expect(url.pathname).toContain('1FAIpQLSdSToZndSe2yOh2bp2aGT07RByEwWsG-K_7Dih3J6oias5XRA')
    expect(url.searchParams.get('entry.386497914')).toBe('abc123')
    expect(url.searchParams.get('entry.673063933')).toBe('632449317405934695')
    expect(url.searchParams.get('entry.899316383')).toBe('cb@example.com')
    expect(url.searchParams.get('entry.1173139433')).toBe('Reclaim')
    expect(url.searchParams.get('entry.1706519998')).toBe('Scene too big')
    expect(url.searchParams.get('entry.949669351')).toBe('REMOTE - BOOTCAMP')
  })

  it('leaves out what it doesn’t have', () => {
    const url = new URL(buildTaskIssuesFormUrl({ requestType: 'Extend', taskId: null, cbEmail: null, remotaskId: null, reason: null }))
    expect(url.searchParams.has('entry.386497914')).toBe(false)
    expect(url.searchParams.get('entry.1173139433')).toBe('Extend')
  })

  it('files an unclaim under the form’s Other option, as the extension does', () => {
    const url = new URL(buildTaskIssuesFormUrl({ requestType: 'Unclaim', taskId: 'abc123', cbEmail: null, remotaskId: null, reason: 'Wrong queue' }))
    expect(url.searchParams.get('entry.1173139433')).toBe('__other_option__')
    expect(url.searchParams.get('entry.1173139433.other_option_response')).toBe('Unclaim')
    expect(url.searchParams.get('entry.1706519998')).toBe('Wrong queue')
  })
})
