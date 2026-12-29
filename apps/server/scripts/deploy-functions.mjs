/**
 * 打包并部署 API Function 到 Appwrite，等待构建完成并激活
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { requireConfig, SERVER_DIR } from './env.mjs'
import { createTarGzFromDir } from './lib/tarball.mjs'
import { ensureFunctionMetadata, ensureProxyDomain, syncFunctionVariables } from './provision.mjs'
import { API_FUNCTION_ID, API_FUNCTION_DOMAIN } from '../schema.mjs'

const require = createRequire(import.meta.url)
const { Client, Functions } = require('node-appwrite')
const { InputFile } = require('node-appwrite/file')

export async function deployApiFunction({ activate = true } = {}) {
  const cfg = requireConfig()
  const client = new Client().setEndpoint(cfg.endpoint).setProject(cfg.projectId).setKey(cfg.apiKey)
  const functions = new Functions(client)

  await ensureFunctionMetadata(functions)
  await syncFunctionVariables(functions, cfg)

  const fnDir = path.join(SERVER_DIR, 'functions', 'api')
  console.log(`[deploy] 正在打包 ${fnDir} ...`)
  const archive = createTarGzFromDir(fnDir)
  const outDir = path.join(SERVER_DIR, '.cache')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'api-code.tar.gz'), archive)
  console.log(`[deploy] 压缩包大小: ${(archive.length / 1024).toFixed(1)} KB`)

  const deployment = await functions.createDeployment({
    functionId: API_FUNCTION_ID,
    code: InputFile.fromBuffer(archive, 'code.tar.gz'),
    activate,
    entrypoint: 'src/main.js',
    commands: '',
  })
  console.log(`[deploy] 已创建部署 ${deployment.$id}，等待构建完成...`)

  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    const status = await functions.getDeployment({ functionId: API_FUNCTION_ID, deploymentId: deployment.$id })
    if (status.status === 'ready') {
      console.log(`[deploy] 部署就绪并已激活: ${status.$id}`)
      await ensureProxyDomain(client, API_FUNCTION_DOMAIN)
      return status
    }
    if (status.status === 'failed') {
      throw new Error(`Function 构建失败: ${status.buildLogs || JSON.stringify(status)}`)
    }
    process.stdout.write('.')
  }
  throw new Error('Function 部署超时')
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  deployApiFunction().then(() => {
    console.log(`\n[deploy] 完成！接口地址: https://${API_FUNCTION_DOMAIN}/v1`)
  }).catch((e) => {
    console.error('\n[deploy] 失败:', e.message)
    process.exit(1)
  })
}
