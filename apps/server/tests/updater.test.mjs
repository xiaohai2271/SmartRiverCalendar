import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildFileDownloadUrl,
  buildReleaseRowData,
  buildUpdaterPlatformsEntry,
  mergeReleasePlatforms,
  parseArgs,
  resolveArtifactPlatformKey,
  resolvePlatformKey,
} from '../scripts/publish-release.mjs'

test('resolvePlatformKey 按扩展名推断默认平台 key', () => {
  assert.equal(resolvePlatformKey('SmartRiverCalendar_0.2.1_x64-setup.exe'), 'windows-x86_64')
  assert.equal(resolvePlatformKey('SmartRiverCalendar_0.2.1_x64_en-US.msi'), 'windows-x86_64')
  assert.equal(resolvePlatformKey('SmartRiverCalendar_0.2.1_amd64.AppImage'), 'linux-x86_64')
  assert.equal(resolvePlatformKey('SmartRiverCalendar_0.2.1_aarch64.dmg'), 'darwin-aarch64')
  assert.equal(resolvePlatformKey('SmartRiverCalendar_0.2.1.dmg'), 'darwin-aarch64')
})

test('resolvePlatformKey 支持 target/arch 覆盖与文件名架构识别', () => {
  assert.equal(resolvePlatformKey('app.dmg', { arch: 'x86_64' }), 'darwin-x86_64')
  assert.equal(resolvePlatformKey('app_aarch64.dmg'), 'darwin-aarch64')
  assert.equal(resolvePlatformKey('app.dmg', { target: 'darwin', arch: 'arm64' }), 'darwin-aarch64')
  assert.equal(resolvePlatformKey('pkg.bin', { platform: 'linux-x86_64' }), 'linux-x86_64')
  assert.equal(resolvePlatformKey('app.msi', { target: 'windows', arch: 'x86_64' }), 'windows-x86_64')
  assert.throws(() => resolvePlatformKey('readme.txt'), /无法推断/)
})

test('resolveArtifactPlatformKey 优先 NSIS .exe，避免 .msi 覆盖主 key', () => {
  const files = ['app_0.2.1_x64-setup.exe', 'app_0.2.1_x64.msi', 'app_0.2.1_amd64.AppImage']
  assert.equal(resolveArtifactPlatformKey(files[0], files), 'windows-x86_64')
  assert.equal(resolveArtifactPlatformKey(files[1], files), 'windows-x86_64-msi')
  assert.equal(resolveArtifactPlatformKey(files[2], files), 'linux-x86_64')
  // 只有 msi 时直接占用主 key
  assert.equal(resolveArtifactPlatformKey('app.msi', ['app.msi']), 'windows-x86_64')
})

test('buildUpdaterPlatformsEntry 生成契约要求的平台条目结构', () => {
  const entry = buildUpdaterPlatformsEntry({
    fileId: 'file123',
    url: buildFileDownloadUrl('https://app.menghuan.life/v1/', '6b32593800118b039205', 'file123'),
    signature: '  sig-content\n',
    format: 'exe',
  })
  assert.deepEqual(entry, {
    file_id: 'file123',
    url: 'https://app.menghuan.life/v1/storage/buckets/releases/files/file123/download?project=6b32593800118b039205',
    signature: 'sig-content',
    format: 'exe',
  })
})

test('mergeReleasePlatforms 合并 JSON 字符串与对象且不覆盖已有平台', () => {
  const existing = JSON.stringify({
    'windows-x86_64': { url: 'https://example/win', signature: 'sig-win', file_id: '1', format: 'exe' },
  })
  const incoming = {
    'linux-x86_64': { url: 'https://example/linux', signature: 'sig-lin', file_id: '2', format: 'appimage' },
  }
  const merged = mergeReleasePlatforms(existing, incoming)
  assert.deepEqual(Object.keys(merged).sort(), ['linux-x86_64', 'windows-x86_64'])
  assert.equal(merged['windows-x86_64'].url, 'https://example/win')
  assert.equal(merged['linux-x86_64'].url, 'https://example/linux')
  // 异常 JSON 容错
  assert.deepEqual(mergeReleasePlatforms('{bad json', incoming), incoming)
})

test('buildReleaseRowData 输出符合 app_releases 表契约的行数据', () => {
  const row = buildReleaseRowData({
    version: 'v0.2.1',
    notes: '修复若干问题',
    platforms: { 'windows-x86_64': { url: 'u', signature: 's', file_id: 'id', format: 'exe' } },
    pubDate: '2026-12-28T13:00:00.000Z',
    createdAt: 1798549200000,
  })
  assert.equal(row.version, '0.2.1')
  assert.equal(row.notes, '修复若干问题')
  assert.equal(row.channel, 'stable')
  assert.equal(row.published, true)
  assert.equal(row.pub_date, '2026-12-28T13:00:00.000Z')
  assert.equal(row.created_at, 1798549200000)
  assert.equal(typeof row.platforms, 'string')
  assert.equal(JSON.parse(row.platforms)['windows-x86_64'].signature, 's')
})

test('parseArgs 解析命令行参数', () => {
  const parsed = parseArgs(['--file', 'a.exe', '--sig', 'a.exe.sig', '--version', '0.2.1', '--dry-run'])
  assert.equal(parsed.file, 'a.exe')
  assert.equal(parsed.sig, 'a.exe.sig')
  assert.equal(parsed.version, '0.2.1')
  assert.equal(parsed['dry-run'], true)
})
