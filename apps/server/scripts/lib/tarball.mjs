/**
 * 纯 Node 实现的 tar / tar.gz 打包工具（ustar 格式，无外部进程依赖）
 * Appwrite Functions 部署仅接受 .tar.gz 归档
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function writeOctal(buf, offset, length, value) {
  const oct = value.toString(8).padStart(length - 1, '0') + '\0'
  buf.write(oct.slice(-length), offset, length, 'ascii')
}

function octalToInt(buf, offset, length) {
  const str = buf.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim()
  return str ? parseInt(str, 8) : 0
}

/** 构建单个 ustar 文件头（512 字节） */
function buildHeader(name, size, mode = 0o644, mtimeSec = Math.floor(Date.now() / 1000), typeflag = '0') {
  const header = Buffer.alloc(512, 0)
  const nameBuf = Buffer.from(name, 'utf8')
  let prefix = ''
  let entryName = nameBuf
  // 超长路径拆分 prefix/name（ustar 支持 prefix 最多 155 字节，name 最多 100 字节）
  if (nameBuf.length > 100) {
    const lastSlash = name.lastIndexOf('/')
    if (lastSlash > 0) {
      prefix = name.slice(0, lastSlash)
      entryName = Buffer.from(name.slice(lastSlash + 1), 'utf8')
    }
  }
  entryName.copy(header, 0, 0, Math.min(100, entryName.length))
  writeOctal(header, 100, 8, mode)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, mtimeSec)
  header.fill(0x20, 148, 156) // checksum 字段先填空格
  header.write('ustar', 257, 5, 'ascii')
  header[263] = 0
  header[264] = '0'.charCodeAt(0)
  header[265] = '0'.charCodeAt(0)
  header[263 + 0] = 0
  header[256] = typeflag.charCodeAt(0)
  if (prefix) {
    Buffer.from(prefix, 'utf8').copy(header, 345, 0, Math.min(155, Buffer.byteLength(prefix)))
  }
  let sum = 0
  for (let i = 0; i < 512; i++) sum += header[i]
  const chk = sum.toString(8).padStart(6, '0') + '\0 '
  header.write(chk, 148, 8, 'ascii')
  return header
}

function collectFiles(dir, baseDir = dir, ignore = ['node_modules', '.git', '.DS_Store']) {
  const result = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignore.includes(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...collectFiles(full, baseDir, ignore))
    } else if (entry.isFile()) {
      result.push(full)
    }
  }
  return result
}

/** 将目录打包为 tar.gz Buffer */
export function createTarGzFromDir(sourceDir, extraFiles = {}) {
  const files = collectFiles(sourceDir).map((full) => ({
    name: path.relative(sourceDir, full).split(path.sep).join('/'),
    data: fs.readFileSync(full),
    mtime: Math.floor(fs.statSync(full).mtimeMs / 1000),
  }))
  for (const [relName, content] of Object.entries(extraFiles)) {
    if (!files.some((f) => f.name === relName)) {
      files.push({ name: relName, data: Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'), mtime: Math.floor(Date.now() / 1000) })
    }
  }

  const chunks = []
  for (const f of files) {
    chunks.push(buildHeader(f.name, f.data.length, 0o644, f.mtime, '0'))
    chunks.push(f.data)
    const remainder = f.data.length % 512
    if (remainder !== 0) chunks.push(Buffer.alloc(512 - remainder, 0))
  }
  // tar 结束标记：两个全零 512 字节块
  chunks.push(Buffer.alloc(1024, 0))
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9 })
}

/** 简易 tar 解析（供单元测试验证归档完整性） */
export function parseTar(buffer) {
  const out = []
  let offset = 0
  while (offset + 512 <= buffer.length) {
    const block = buffer.subarray(offset, offset + 512)
    if (block.every((b) => b === 0)) break
    const nameEnd = block.indexOf(0, 0)
    const name = block.subarray(0, nameEnd === -1 ? 100 : nameEnd).toString('utf8')
    const size = octalToInt(block, 124, 12)
    const dataStart = offset + 512
    out.push({ name, size, data: Buffer.from(buffer.subarray(dataStart, dataStart + size)) })
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return out
}
