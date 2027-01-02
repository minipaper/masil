import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (v: string) => Buffer.from(v),
    decryptString: (v: Buffer) => v.toString()
  }
}))

import Database from 'better-sqlite3'
import { migrate, type DB } from './db'
import { DEFAULT_SETTINGS, getSettings, updateSettings } from './settings'

let db: DB

beforeEach(() => {
  db = new Database(':memory:')
  migrate(db)
})

afterEach(() => db.close())

describe('buddyAdd 설정', () => {
  it('기본값을 채운다', () => {
    const s = getSettings(db)
    expect(s.buddyAdd).toEqual(DEFAULT_SETTINGS.buddyAdd)
    expect(s.buddyAdd.inviteMessage).toBe('안녕하세요! 글 잘 보고 서로이웃 신청드려요 :)')
    expect(s.buddyAdd.autoCollectBrowse).toBe(false)
  })

  it('저장할 때 신청 멘트를 400자로 자르고 그룹을 정리한다', () => {
    const s = updateSettings(db, {
      buddyAdd: {
        inviteMessage: '가'.repeat(500),
        groupId: ' 7 ',
        groupName: ' 서로이웃 ',
        knownGroups: [
          { id: '7', name: '서로이웃' },
          { id: '7', name: '중복' }
        ],
        autoCollectBrowse: true
      }
    })
    expect(s.buddyAdd.inviteMessage).toHaveLength(400)
    expect(s.buddyAdd.groupId).toBe('7')
    expect(s.buddyAdd.groupName).toBe('서로이웃')
    expect(s.buddyAdd.knownGroups).toEqual([{ id: '7', name: '서로이웃' }])
    expect(s.buddyAdd.autoCollectBrowse).toBe(true)
    // 다시 읽어도 같다
    expect(getSettings(db).buddyAdd).toEqual(s.buddyAdd)
  })

  it('webviewMode 기본값은 mobile, checkOncePerDay 기본값은 true다', () => {
    expect(getSettings(db).webviewMode).toBe('mobile')
    expect(getSettings(db).checkOncePerDay).toBe(true)
    expect(updateSettings(db, { webviewMode: 'pc', checkOncePerDay: false })).toMatchObject({
      webviewMode: 'pc',
      checkOncePerDay: false
    })
  })
})