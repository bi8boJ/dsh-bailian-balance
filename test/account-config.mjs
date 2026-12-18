// 账号配置与配置热更新（纯函数 + 临时 DSH_HOME，不发外部请求）
// 背景：0.4.0 有两个坑——
//   ① readConfig 首次读文件后永久缓存，手工改 config.json 完全不生效，
//      而且随后在设置页点一次保存就会把旧值写回磁盘（覆盖外部修改）；
//   ② 「+ 添加账号」产生的空壳账号会让 normalizeAccounts 不再回退到顶层单账号配置，
//      面板直接空掉。
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = pathToFileURL(path.resolve(here, '..', 'lib', 'index.js')).href

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra ? ' -> ' + extra : '')) }
}

// 隔离：run-all 已经给了临时 DSH_HOME，这里再确认一次
const home = process.env.DSH_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'dshbl-acc-'))
fs.mkdirSync(path.join(home, 'bailian-balance'), { recursive: true })

const mod = await import(SRC)
const T = mod.__test
const { normalizeAccounts, activeAccountOf, readConfig, CONFIG_PATH } = T

// ── 空账号过滤 ──
{
  const cfg = { accounts: [{ id: 'empty', label: '账号 1', keyRef: '', bss: { enabled: false, idRef: '', secretRef: '' } }] }
  const list = normalizeAccounts(cfg)
  ok('全是空壳账号时会回退到顶层单账号迁移', list.length === 1 && list[0].id === 'main',
    JSON.stringify(list.map((x) => x.id)))
}
{
  const cfg = {
    apiKeyRef: 'ALIYUN_DASHSCOPE_API_KEY',
    bss: { enabled: true, idRef: 'BSS_ACCESS_KEY_ID', secretRef: 'BSS_ACCESS_KEY_SECRET' },
    accounts: [{ id: 'empty', label: '账号 1', keyRef: '', bss: { enabled: false, idRef: '', secretRef: '' } }],
  }
  const list = normalizeAccounts(cfg)
  ok('空壳被跳过、旧配置照常迁移（这是用户踩到的那个场景）',
    list.length === 1 && list[0].id === 'main' && list[0].keyRef === 'ALIYUN_DASHSCOPE_API_KEY' &&
    list[0].bss.enabled === true && list[0].bss.idRef === 'BSS_ACCESS_KEY_ID',
    JSON.stringify(list[0] || null))
}
{
  const good = { id: 'a1', keyRef: 'K', bss: { enabled: true, idRef: 'I', secretRef: 'S' } }
  const cfg = { accounts: [{ id: 'empty', label: 'x', keyRef: '', bss: {} }, good] }
  const list = normalizeAccounts(cfg)
  ok('空壳与有效账号混排时只留有效账号', list.length === 1 && list[0].id === 'a1',
    JSON.stringify(list.map((x) => x.id)))
}
{
  // 只填了 keyRef（没有 AK/SK）也算有效账号：配额照样能查
  const cfg = { accounts: [{ id: 'k1', keyRef: 'ONLY_KEY', bss: {} }] }
  const list = normalizeAccounts(cfg)
  ok('只有 keyRef 的账号不被当成空壳', list.length === 1 && list[0].id === 'k1',
    JSON.stringify(list.map((x) => x.id)))
}
{
  // activeAccount 指向被跳过的空账号时，应回退到第一个有效账号
  const cfg = {
    activeAccount: 'empty',
    accounts: [{ id: 'empty', keyRef: '', bss: {} },
               { id: 'a2', keyRef: 'K', bss: { enabled: true, idRef: 'I', secretRef: 'S' } }],
  }
  const a = activeAccountOf(cfg)
  ok('activeAccount 指向空壳时回退到有效账号', a && a.id === 'a2', a ? a.id : 'null')
}

// ── readConfig 跟随文件变化 ──
{
  ok('配置路径落在临时 DSH_HOME 内（测试不会碰到真实配置）',
    String(CONFIG_PATH).indexOf(path.join(home, 'bailian-balance')) === 0, String(CONFIG_PATH))
}
{
  const base = readConfig()
  ok('没有配置文件时返回默认值', base && base.refreshMs === 30000, String(base && base.refreshMs))

  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ refreshMs: 12345 }), 'utf8')
  const a = readConfig()
  ok('外部改文件后能读到新值（0.4.0 这里读不到）', a.refreshMs === 12345, String(a.refreshMs))

  // 等一拍再写，确保 mtime 不同（同毫秒内的两次写 Windows 上可能无法区分）
  await new Promise((r) => setTimeout(r, 20))
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ refreshMs: 67890, accounts: [{ id: 'x', keyRef: 'K', bss: {} }] }), 'utf8')
  const b = readConfig()
  ok('再改一次也跟随', b.refreshMs === 67890, String(b.refreshMs))
  ok('新配置里的账号被正确读取', normalizeAccounts(b).length === 1, JSON.stringify(normalizeAccounts(b).map((x) => x.id)))

  // 文件被删掉时要回到默认值，而不是死抱着旧内存值
  fs.rmSync(CONFIG_PATH, { force: true })
  const c = readConfig()
  ok('配置文件被删除后回到默认值', c.refreshMs === 30000, String(c.refreshMs))
}

console.log('\n' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
