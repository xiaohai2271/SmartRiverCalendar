import test from 'node:test'
import assert from 'node:assert/strict'
import { validateBranchName } from './verify-branch.mjs'
import { parseSemver, verifyRelease } from './verify-release.mjs'

test('合法分支命名通过，临时/派生分支被拒绝', () => {
  assert.equal(validateBranchName('main'), null)
  assert.equal(validateBranchName('feature/appwrite-backend-migration'), null)
  assert.equal(validateBranchName('fix/refresh-token-race'), null)
  assert.equal(validateBranchName('hotfix/v0.3.1-crash'), null)
  assert.equal(validateBranchName('release/v0.3.0'), null)

  assert.notEqual(validateBranchName('master'), null)
  assert.notEqual(validateBranchName('develop'), null)
  assert.notEqual(validateBranchName('feature/foo-rebased'), null)
  assert.notEqual(validateBranchName('feature/test-engineering-v2'), null)
  assert.notEqual(validateBranchName('tmp/test'), null)
})

test('parseSemver 解析标准版本与预发布版本', () => {
  assert.deepEqual(parseSemver('v0.3.0'), { major: 0, minor: 3, patch: 0, prerelease: null })
  assert.deepEqual(parseSemver('0.10.0-beta.1'), { major: 0, minor: 10, patch: 0, prerelease: 'beta.1' })
  assert.equal(parseSemver('main'), null)
})

test('当前仓库版本号在所有清单与 CHANGELOG 中保持一致', () => {
  const { version, errors } = verifyRelease()
  assert.equal(errors.length, 0, errors.join('; '))
  assert.match(version, /^\d+\.\d+\.\d+$/)
})

test('tag 与代码版本不一致或缺少 v 前缀时拒绝发布', () => {
  const { version } = verifyRelease()
  const mismatch = verifyRelease({ tag: 'v9.9.9' })
  assert.ok(mismatch.errors.some((e) => e.includes('Git tag')))
  const noV = verifyRelease({ tag: version })
  assert.ok(noV.errors.some((e) => e.includes('v 开头')))
})
