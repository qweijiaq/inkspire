import test from 'node:test'
import assert from 'node:assert/strict'
import { adoptsDiskContent, decideDiskMerge, diskDiverged } from '../src/lib/diskSync'

const base = { hasMemory: true, sameContent: false, awaitingChoice: false, hasSaveError: false, saving: false }

test('内存与磁盘一致：不需要动，lastDisk 可以跟着写', () => {
  const action = decideDiskMerge({ ...base, sameContent: true })
  assert.equal(action, 'keep-equal')
  assert.equal(adoptsDiskContent(action), true)
})

test('磁盘上有更新、内存干净：收下磁盘版本', () => {
  const action = decideDiskMerge(base)
  assert.equal(action, 'adopt')
  assert.equal(adoptsDiskContent(action), true)
})

test('内存里还没有这篇：按新增收进来', () => {
  const action = decideDiskMerge({ ...base, hasMemory: false })
  assert.equal(action, 'adopt-new')
  assert.equal(adoptsDiskContent(action), true)
})

test('等用户决定「留谁的」时不动内存，也不认磁盘新版', () => {
  const action = decideDiskMerge({ ...base, awaitingChoice: true })
  assert.equal(action, 'keep-awaiting-choice')
  // 关键：内存还是旧版本，lastDisk 不能记成磁盘上的新内容，
  // 否则下一次自动保存会以为没人改过，把外部改动盖掉。
  assert.equal(adoptsDiskContent(action), false)
})

test('上次保存失败 / 正在写盘：同样不认磁盘新版', () => {
  assert.equal(adoptsDiskContent(decideDiskMerge({ ...base, hasSaveError: true })), false)
  assert.equal(adoptsDiskContent(decideDiskMerge({ ...base, saving: true })), false)
})

test('写盘前比对：磁盘内容变了就报冲突', () => {
  assert.equal(diskDiverged('a', 'b', 'c'), true)
})

test('写盘前比对：磁盘没变、或者要写的正是磁盘那版，都不报冲突', () => {
  assert.equal(diskDiverged('a', 'a', 'c'), false)
  assert.equal(diskDiverged('a', 'b', 'b'), false)
})

test('写盘前比对：没有基准或读不到磁盘时先不拦', () => {
  assert.equal(diskDiverged(undefined, 'b', 'c'), false)
  assert.equal(diskDiverged('a', null, 'c'), false)
})

test('写盘前比对：CRLF 与 LF 不算改动', () => {
  assert.equal(diskDiverged('甲\n乙', '甲\r\n乙', '丙'), false)
})
