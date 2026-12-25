import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { MESSAGES, getLocale, setLocale, toggleLocale, t } from '../src/panel/i18n.js'
import { stackedBars, donut } from '../src/panel/charts.mjs'
import { pixelBanner } from '../src/panel/art.mjs'
import { BUCKET_INFO, REASON_INFO, FINDING_INFO, headline, tree, findings, notAnalysed, priceLine } from '../src/panel/breakdown.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const placeholders = (s) => (typeof s === 'string' ? [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort() : [])

test('zh-CN dictionary matches every en key and placeholder', () => {
  const enKeys = Object.keys(MESSAGES.en).sort()
  const zhKeys = Object.keys(MESSAGES['zh-CN']).sort()
  assert.deepEqual(zhKeys, enKeys)
  for (const k of enKeys) {
    if (Array.isArray(MESSAGES.en[k])) {
      assert.ok(Array.isArray(MESSAGES['zh-CN'][k]), `${k} should be an array`)
      assert.equal(MESSAGES['zh-CN'][k].length, MESSAGES.en[k].length, `${k} length mismatch`)
    } else {
      assert.deepEqual(placeholders(MESSAGES['zh-CN'][k]), placeholders(MESSAGES.en[k]), `placeholders mismatch for ${k}`)
    }
  }
})

test('every data-i18n key in panel.html exists in MESSAGES', () => {
  const html = readFileSync(new URL('../src/panel/panel.html', import.meta.url), 'utf8')
  const keys = [...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map((m) => m[1])
  assert.ok(keys.length > 0)
  for (const k of keys) {
    assert.ok(k in MESSAGES.en, `missing en key: ${k}`)
    assert.ok(k in MESSAGES['zh-CN'], `missing zh-CN key: ${k}`)
  }
})

test('every breakdown bucket, reason and finding key has en and zh-CN entries', () => {
  for (const [key, info] of Object.entries(BUCKET_INFO)) {
    assert.equal(MESSAGES.en[`bucket.${key}.label`], info.label, `en mismatch for bucket.${key}.label`)
    assert.equal(MESSAGES.en[`bucket.${key}.tip`], info.tip, `en mismatch for bucket.${key}.tip`)
    assert.ok(`bucket.${key}.label` in MESSAGES['zh-CN'], `missing zh bucket.${key}.label`)
    assert.ok(`bucket.${key}.tip` in MESSAGES['zh-CN'], `missing zh bucket.${key}.tip`)
  }
  for (const [key, info] of Object.entries(REASON_INFO)) {
    assert.equal(MESSAGES.en[`reason.${key}.label`], info.label, `en mismatch for reason.${key}.label`)
    assert.equal(MESSAGES.en[`reason.${key}.next`], info.next, `en mismatch for reason.${key}.next`)
    assert.ok(`reason.${key}.label` in MESSAGES['zh-CN'], `missing zh reason.${key}.label`)
    assert.ok(`reason.${key}.next` in MESSAGES['zh-CN'], `missing zh reason.${key}.next`)
  }
  for (const [key, info] of Object.entries(FINDING_INFO)) {
    assert.equal(MESSAGES.en[`finding.${key}.title`], info.title, `en mismatch for finding.${key}.title`)
    assert.equal(MESSAGES.en[`finding.${key}.what`], info.what, `en mismatch for finding.${key}.what`)
    assert.ok(`finding.${key}.title` in MESSAGES['zh-CN'], `missing zh finding.${key}.title`)
    assert.ok(`finding.${key}.what` in MESSAGES['zh-CN'], `missing zh finding.${key}.what`)
  }
})

test('setLocale, toggleLocale and t translate and fall back cleanly', () => {
  const prev = getLocale()
  try {
    setLocale('en', { persist: false })
    assert.equal(t('view.usage'), 'Usage')
    assert.equal(toggleLocale(), 'zh-CN')
    assert.equal(t('view.usage'), '用量')
    assert.equal(t('hero.updated', { time: '12:00' }), '更新于 12:00')
    assert.equal(t('nonexistent.key'), 'nonexistent.key')
  } finally {
    setLocale(prev, { persist: false })
  }
})

test('charts, banner and breakdown builders render Chinese when locale is zh-CN', () => {
  const prev = getLocale()
  try {
    setLocale('zh-CN', { persist: false })
    assert.match(stackedBars([]), /暂无用量数据/)
    assert.match(donut([]), /tokens/)
    assert.match(pixelBanner({}), /像素风天际线/)
    const view = {
      totals: {
        usageUsd: 14,
        analysedUsd: 8,
        notAnalysed: [
          { reason: 'ssh', usd: 2, turns: 3 },
          { reason: 'opencode', usd: 2, turns: 2 },
          { reason: 'antigravity', usd: 2, turns: 4 },
        ],
        unpricedModels: [],
      },
      buckets: [{ key: 'tools', usd: 8, share: 1, est: false }],
      path: ['(unknown)', 'group:(commands)'],
      nodes: [
        { key: 'group:(commands)', label: '(commands)', kind: 'group', usd: 5, share: 0.625, est: false, children: true },
        { key: 'group:(other tools)', label: '(other tools)', kind: 'group', usd: 3, share: 0.375, est: false, children: true },
      ],
      findings: [],
    }
    assert.match(headline(view), /总花费/)
    assert.match(headline(view), /工具返回/)
    assert.match(tree(view).crumbs, /（未知）/)
    assert.match(tree(view).crumbs, /（命令）/)
    assert.match(tree(view).rows, /（命令）/)
    assert.match(tree(view).rows, /（其他工具）/)
    assert.match(findings(view), /没有超过 \$1/)
    const notHtml = notAnalysed(view)
    assert.match(notHtml, /未拆解部分/)
    assert.match(notHtml, /Antigravity 会话/)
    assert.match(notHtml, /Claude Code、Codex、Pi 与 Antigravity/)
    assert.match(notHtml, /node:sqlite（Node 22\.5 或更高版本）及本地 Antigravity 对话数据库/)
    assert.match(priceLine({ asOf: '2026-11-11', overlay: null, canUndo: false, overrides: null }), /内置版本/)
  } finally {
    setLocale(prev, { persist: false })
  }
})

test('built panel defaults to zh-CN under zh navigator, toggles language and persists choice', async () => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root })
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  assert.match(html, /id="lang-toggle"/)
  assert.match(html, /Antigravity 会话/)
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]

  const store = new Map()
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  }
  const els = new Map()
  const make = (id) => ({
    id, innerHTML: '', textContent: '', value: '', focus() {}, hidden: false, checked: true, dataset: {}, style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, getAttribute(k) { return this.attrs[k] },
    listeners: {}, addEventListener(t, f) { this.listeners[t] = f },
    querySelector() { return null }, querySelectorAll() { return [] }, getBoundingClientRect: () => ({ width: 100, height: 40 }),
  })
  const document = {
    documentElement: { lang: 'en' },
    getElementById: (id) => (els.has(id) ? els.get(id) : (els.set(id, make(id)), els.get(id))),
    querySelectorAll: () => [],
    addEventListener() {},
  }
  const report = {
    includeCache: true, startDate: '2026-10-28', endDate: '2026-11-03', models: ['gemini-2.5-pro'],
    byDayModel: [{ day: '2026-11-03', provider: 'antigravity', model: 'gemini-2.5-pro', input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, total: 1500, costUsd: null }],
    generatedAt: '2026-11-03T20:23:29.000Z', range: '7d', providers: ['antigravity', 'pi'],
    totals: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, total: 1500, costUsd: 0, hasUnpriced: true, sessions: 1, turns: 2, cacheReuseRate: 0 },
    today: { total: 1500, costUsd: 0 },
    daily: [{ day: '2026-11-03', input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, total: 1500, costUsd: 0 }],
    calendar: [{ day: '2026-11-03', total: 1500 }],
    punchCard: Array.from({ length: 168 }, () => 0),
    byModel: [{ model: 'gemini-2.5-pro', provider: 'antigravity', total: 1500, costUsd: null, share: 1 }],
    byProject: [{ project: 'demo', total: 1500, share: 1 }],
    byProvider: [{ provider: 'antigravity', total: 1500, costUsd: null, share: 1, sessions: 1 }],
    streak: { current: 1, longest: 1 },
    hosts: ['local'],
    byHost: [{ host: 'local', total: 1500, costUsd: 0, share: 1, sessions: 1, turns: 2 }],
    sources: [
      { id: 'local', kind: 'local', label: 'This machine', state: 'ok', files: 1, records: 2, lastScanAt: new Date().toISOString(), ms: 10 },
      { id: 'folder:ag', kind: 'folder', label: '/home/u/.gemini/antigravity-cli/conversations', path: '/home/u/.gemini/antigravity-cli/conversations', provider: 'antigravity', source: 'default', state: 'empty', files: 0, records: 0 },
      { id: 'folder:ag-orca', kind: 'folder', label: '/home/u/.config/orca/agy-sessions', path: '/home/u/.config/orca/agy-sessions', provider: 'antigravity', source: 'orca', state: 'ok', files: 2, records: 2 },
      { id: 'folder:ag-warn', kind: 'folder', label: '/home/u/bad', path: '/home/u/bad', provider: 'antigravity', source: 'extra', state: 'warning', files: 0, records: 0, message: 'Some Antigravity data could not be read' },
    ],
    peakDay: { day: '2026-11-03', total: 1500 },
  }
  const orca = {
    plugin: { request: async (name) => (name.startsWith('prices.') ? null : report), on() {} },
    on() {},
  }
  const ctx = vm.createContext({
    document,
    navigator: { language: 'zh-CN' },
    localStorage,
    orca,
    window: { innerWidth: 800, innerHeight: 600 },
    console, Date, Intl, JSON, Math, setTimeout, clearTimeout,
  })
  vm.runInContext(script, ctx)
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(document.documentElement.lang, 'zh-CN')
  assert.match(els.get('tiles').innerHTML, /缓存命中率/)
  assert.match(els.get('sources').innerHTML, /无数据库/)
  assert.match(els.get('sources').innerHTML, /Antigravity · 默认目录 · antigravity-cli\/conversations/)
  assert.match(els.get('sources').innerHTML, /Antigravity · [^<]*Orca[^<]* · agy-sessions</)
  assert.match(els.get('notice').textContent, /部分 Antigravity 数据无法读取/)

  els.get('lang-toggle').listeners.click()
  assert.equal(document.documentElement.lang, 'en')
  assert.equal(store.get('usage-insights.locale'), 'en')
  assert.match(els.get('tiles').innerHTML, /Cache hit rate/)
  assert.match(els.get('sources').innerHTML, /no database/)

  els.get('lang-toggle').listeners.click()
  assert.equal(document.documentElement.lang, 'zh-CN')
  assert.equal(store.get('usage-insights.locale'), 'zh-CN')
  assert.match(els.get('tiles').innerHTML, /缓存命中率/)
})
