#!/usr/bin/env node
/**
 * 单元测试入口：把 tests 目录下的 *.test.ts 用 esbuild 逐个 bundle 成 ESM，
 * 再交给 node 内置 test runner 执行，汇总退出码。
 *
 * 不新增任何依赖：esbuild 是 vite 自带的依赖，node >= 22 自带 node:test。
 * 用法：
 *   node scripts/test.mjs                 # 跑全部
 *   node scripts/test.mjs --test-name-pattern="图片"  # 透传给 node --test
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import esbuild from 'esbuild'

const root = process.cwd()
const testsDir = path.join(root, 'tests')
const TEST_FILE_RE = /\.test\.[cm]?[jt]sx?$/

/** 递归找出所有测试文件，排序保证输出稳定 */
async function findTests(dir) {
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const out = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await findTests(full)))
    else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) out.push(full)
  }
  return out.sort()
}

async function main() {
  const files = await findTests(testsDir)
  if (!files.length) {
    console.error(`[test:unit] 在 ${path.relative(root, testsDir) || 'tests'} 下没找到 *.test.ts`)
    process.exit(1)
  }

  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'inkspire-tests-'))
  const compiled = []
  let exitCode = 0
  try {
    for (const file of files) {
      const rel = path.relative(testsDir, file)
      const outfile = path.join(tmpRoot, rel).replace(/\.[cm]?[jt]sx?$/, '.mjs')
      await fsp.mkdir(path.dirname(outfile), { recursive: true })
      await esbuild.build({
        entryPoints: [file],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        sourcemap: 'inline',
        absWorkingDir: root,
        // 只把被测源码与 node 内置模块打进来，避免误打包整棵依赖树
        packages: 'external',
        logLevel: 'silent',
      })
      compiled.push(outfile)
    }

    const args = ['--test', ...process.argv.slice(2), ...compiled]
    console.log(`[test:unit] ${files.length} 个测试文件 -> node --test\n`)
    exitCode = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' })
      child.on('error', reject)
      child.on('close', (signal) => resolve(signal ?? 1))
    })
    if (exitCode !== 0) {
      console.error(`\n[test:unit] 失败：node --test 退出码 ${exitCode}`)
    } else {
      console.log(`\n[test:unit] 全部通过（${files.length} 个测试文件）`)
    }
  } finally {
    // 先清理临时目录再退出，避免失败时残留编译产物
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  }
  if (exitCode !== 0) process.exit(exitCode)
}

main().catch((err) => {
  console.error('[test:unit] 运行失败：', err)
  process.exit(1)
})
