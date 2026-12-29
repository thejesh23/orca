// Throwaway check; never merged.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { cleanupTestRepository } from '../global-teardown'

const root = mkdtempSync(path.join(os.tmpdir(), 'orca-ultracode-ci-'))
const log = path.join(root, 'claude.jsonl')
function wrapper(version: string): string {
  const dir = path.join(root, `bin-${version}`)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'claude')
  const stub = path.join(process.cwd(), 'tests/e2e/fixtures/ultracode-claude-stub.cjs')
  writeFileSync(
    file,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stub)} ${JSON.stringify(log)} ${version} "$@"\n`
  )
  chmodSync(file, 0o755)
  return file
}
let mark = 0
const since = (): string[] => {
  const lines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []
  const fresh = lines.slice(mark)
  mark = lines.length
  return fresh
    .filter((line) => /"(sent|turn|launched|setModel)"/.test(line))
    .map((line) => line.replace(/"pid":\d+,/, ''))
}
const failures: string[] = []
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` | got ${JSON.stringify(actual)} | want ${JSON.stringify(expected)}`}`
  )
  if (!ok) {
    failures.push(name)
  }
}

// oxlint-disable-next-line eslint/no-empty-pattern -- the app is launched by hand here
test('ultracode in the real app', async ({}, testInfo) => {
  test.setTimeout(600_000)
  const shotDir = testInfo.outputDir
  mkdirSync(shotDir, { recursive: true })
  const fresh = wrapper('2.1.358')
  const repo = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo, {
    PATH: `${path.dirname(fresh)}${path.delimiter}${process.env.PATH ?? ''}`
  })
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  let page!: Page
  let n = 0
  const shot = (name: string) =>
    page
      .screenshot({ path: path.join(shotDir, `${String(++n).padStart(2, '0')}-${name}.png`) })
      .catch(() => {})
  const wait = (ms: number) => page.waitForTimeout(ms)
  const part = async (name: string, run: () => Promise<void>): Promise<void> => {
    console.log(`\n### ${name}`)
    try {
      await run()
    } catch (error) {
      failures.push(name)
      console.log(`FAIL ${name} threw: ${String(error).split('\n').slice(0, 6).join(' / ')}`)
      await shot(`threw-${name.replace(/\W+/g, '-').slice(0, 40)}`)
    }
    for (const line of since()) {
      console.log('   claude', line)
    }
  }
  const settings = (value: unknown) =>
    page.evaluate(async (v) => {
      await window.__store!.getState().updateSettings(v as never)
    }, value)
  const ucode = (): Locator =>
    page
      .getByRole('switch', { name: 'Ultracode' })
      .or(page.getByRole('button', { name: 'Ultracode', exact: true }))
      .last()
  const on = async (): Promise<string> => {
    const c = ucode()
    if (!(await c.count())) {
      return 'absent'
    }
    return (await c.getAttribute('aria-checked')) ?? (await c.getAttribute('aria-pressed')) ?? '?'
  }
  const trigger = () => page.locator('[data-start-page-box] [data-agent-launch-picker-trigger]')
  const menu = () => page.locator('[role=menu]')
  const card = () => page.locator('[data-agent-model-setup-card]')
  const row = (name: RegExp) => menu().locator('[cmdk-item]', { hasText: name }).first()
  const slider = () => card().locator('[role=slider]').first()
  const cardState = async () => ({
    level: await slider().getAttribute('aria-valuetext'),
    ultracode: await on(),
    pill: (await trigger().innerText()).replace(/\s+/g, ' ').trim()
  })
  const openStart = async () => {
    await page
      .getByRole('button', { name: /^New( |$)/ })
      .first()
      .click({ force: true })
    await expect(trigger()).toBeVisible({ timeout: 30_000 })
    await wait(1500)
  }
  const openCard = async () => {
    await trigger().click({ force: true })
    await expect(row(/Opus/)).toBeVisible({ timeout: 30_000 })
    await wait(800)
    console.log('   menu open:', await menu().count(), 'card:', await card().count())
    const terminal = card().getByRole('switch', { name: 'Open in terminal' })
    if ((await terminal.count()) && (await terminal.getAttribute('aria-checked')) === 'true') {
      await terminal.click()
      await wait(500)
    }
  }
  const cardPlace = async (when: string) => {
    const seen = await page.evaluate(async () => {
      const box = (el: Element | null | undefined) => {
        const r = el?.getBoundingClientRect()
        return r ? [r.left, r.top, r.width, r.height].map(Math.round).join(',') : null
      }
      const frames = await new Promise<string>((resolve) => {
        const began = performance.now()
        requestAnimationFrame(() => resolve(`${Math.round(performance.now() - began)}ms`))
        setTimeout(() => resolve('none in 1s'), 1000)
      })
      const el = document.querySelector<HTMLElement>('[data-agent-model-setup-card]')
      const wrap = el?.closest<HTMLElement>('[data-radix-popper-content-wrapper]')
      return {
        visibility: document.visibilityState,
        nextFrame: frames,
        view: `${innerWidth}x${innerHeight}`,
        menu: box(document.querySelector('[role=menu]')),
        card: box(el),
        cardTransform: el?.style.transform,
        opacity: el ? getComputedStyle(el).opacity : null,
        wrapper: wrap?.style.transform
      }
    })
    console.log(`   card ${when}`, JSON.stringify(seen))
  }
  const cardOnRow = async (when: string) => {
    let off: number | null = null
    await expect
      .poll(
        async () => {
          // This machine paints rarely, and a slide only advances with a paint.
          await page.screenshot()
          off = await page.evaluate(() => {
            const top = (el: Element | null | undefined) => el?.getBoundingClientRect().top
            const cardEl = document.querySelector('[data-agent-model-setup-card]')
            const lit = document.querySelector('[role=menu] [cmdk-item][aria-selected=true]')
            const a = top(cardEl)
            const b = top(lit)
            return a === undefined || b === undefined || getComputedStyle(cardEl!).opacity !== '1'
              ? null
              : Math.round(a - b)
          })
          return off
        },
        { timeout: 15_000 }
      )
      .toBe(-6)
      .catch(() => {})
    check(`card on its row, ${when}`, off, -6)
  }
  const closeCard = async () => {
    const focus = await page.evaluate(() => {
      const el = document.activeElement
      return `${el?.tagName} ${el?.getAttribute('role') ?? ''} ${el?.getAttribute('data-slot') ?? ''}`
    })
    await page.keyboard.press('Escape')
    const began = Date.now()
    await expect
      .poll(() => menu().count(), { timeout: 5000 })
      .toBe(0)
      .catch(() => {})
    const open = await menu().count()
    console.log(`   Escape from ${focus}: menu open ${open} after ${Date.now() - began}ms`)
    check('Escape closes the menu', open, 0)
    if (open) {
      await page.keyboard.press('Escape')
    }
    await wait(500)
  }
  const setLevel = async (presses: number) => {
    await slider().focus()
    await page.keyboard.press('Home')
    for (let i = 0; i < presses; i += 1) {
      await page.keyboard.press('ArrowRight')
    }
    await wait(400)
  }
  const chat = () => page.locator('[data-native-chat-root="true"]:visible').last()
  const ran = async (count: number): Promise<string> => {
    const replies = chat().getByText(/^RAN model=/)
    let text = ''
    await expect
      .poll(
        async () => {
          text = (await replies.count()) >= count ? await replies.nth(count - 1).innerText() : ''
          return /ultracode=(true|false)$/.test(text.trim())
        },
        { timeout: 60_000 }
      )
      .toBe(true)
    return text.trim().replace(/^RAN model=\S+ /, '')
  }
  const send = async (text: string) => {
    await chat().getByRole('textbox').last().click()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
  const sendFromStart = async (text: string) => {
    await page.locator('[data-start-page-box] .ProseMirror').click()
    await page.keyboard.type(text)
    await page.locator('[data-start-page-box]').getByRole('button').last().click()
    await expect(chat().getByRole('textbox').last()).toBeVisible({ timeout: 90_000 })
  }
  const chatPill = () =>
    chat()
      .getByRole('button', { name: /Opus|Sonnet|model/i })
      .last()
  const inChat = async () => {
    await chatPill().click()
    await wait(900)
    const level = await page.locator('[role=slider]').last().getAttribute('aria-valuetext')
    return { level, ultracode: await on() }
  }
  const pickLevel = async (key: string) => {
    await page.locator('[role=slider]').last().focus()
    await page.keyboard.press(key)
    await wait(900)
  }
  const closeChatMenu = async () => {
    await page.keyboard.press('Escape')
    await wait(400)
    await page.keyboard.press('Escape')
    await wait(300)
  }
  const start = async () => {
    const launched = await session.launch()
    app = launched.app
    page = launched.page
    await waitForSessionReady(page)
  }

  try {
    await start()
    await attachRepoAndOpenTerminal(page, repo)
    await waitForActiveWorktree(page)
    await settings({
      experimentalUnifiedSidebar: true,
      nativeChatProviders: { claude: true, codex: false },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      agentCmdOverrides: { claude: fresh }
    })
    await wait(3000)

    await part('start page: every level keeps, on and off', async () => {
      await openStart()
      await openCard()
      if ((await row(/^Opus/).getAttribute('data-current')) !== 'true') {
        await row(/^Opus/).click()
        await wait(500)
      }
      await cardPlace('just open')
      await cardOnRow('just open')
      await shot('start-card')
      await row(/^Sonnet/).hover()
      await wait(700)
      await cardPlace('after hovering Sonnet')
      await shot('start-card-hover')
      await row(/^Opus/).hover()
      await wait(700)
      console.log('   untouched', JSON.stringify(await cardState()))
      for (let i = 0; i < 6; i += 1) {
        await setLevel(i)
        const before = await cardState()
        await ucode().click()
        await wait(450)
        const turnedOn = await cardState()
        await ucode().click()
        await wait(450)
        const off = await cardState()
        console.log('  ', JSON.stringify([before, turnedOn, off]))
        check(
          `level ${before.level} stays`,
          [turnedOn.level, off.level],
          [before.level, before.level]
        )
        check(
          `level ${before.level} switch`,
          [before.ultracode, turnedOn.ultracode, off.ultracode],
          ['false', 'true', 'false']
        )
      }
      await setLevel(0)
      await ucode().click()
      await wait(400)
      await page.keyboard.press('Shift+Tab')
      await slider().focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await wait(500)
      console.log('   moved with it on', JSON.stringify(await cardState()))
      check('moving the level keeps it on', await on(), 'true')
      const terminal = card().getByRole('switch', { name: 'Open in terminal' })
      await terminal.click()
      await wait(500)
      check('terminal hides it', await on(), 'absent')
      await terminal.click()
      await wait(500)
      check('back in chat it is on', await on(), 'true')
      await shot('start-on')
      await closeCard()
    })

    let level = ''
    await part('start page chat runs what the card shows', async () => {
      await openCard()
      level = String((await cardState()).level)
      await closeCard()
      await sendFromStart('first message')
      const reply = await ran(1)
      console.log('   card said', level, '| reply', reply)
      check(
        'first message',
        reply,
        `effort=${level.toLowerCase().replace('extra high', 'xhigh')} ultracode=true`
      )
      await shot('chat-first')
    })

    await part('running chat: off shows off at once and is sent', async () => {
      console.log('   pill', await chatPill().innerText())
      const before = await inChat()
      console.log('   open', JSON.stringify(before))
      await shot('chat-picker')
      check('chat shows it on', before.ultracode, 'true')
      await ucode().click()
      await wait(2500)
      const after = (await ucode().count())
        ? { ultracode: await on() }
        : { ultracode: (await inChat()).ultracode }
      check('off stays off before the next message', after.ultracode, 'false')
      await closeChatMenu()
      check('reopened still off', (await inChat()).ultracode, 'false')
      await closeChatMenu()
      await send('second message')
      check('second message', (await ran(2)).split(' ')[1], 'ultracode=false')
    })

    await part('running chat: on, then a new level', async () => {
      await inChat()
      await ucode().click()
      await wait(1200)
      await closeChatMenu()
      await inChat()
      await pickLevel('End')
      await closeChatMenu()
      const now = await inChat()
      check('max with it on', now, { level: 'Max', ultracode: 'true' })
      await shot('chat-max')
      await closeChatMenu()
      await send('third message')
      check('third message', await ran(3), 'effort=max ultracode=true')
    })

    await part('restart keeps it, and a switch made just before a restart counts', async () => {
      await inChat()
      await ucode().click()
      await wait(1500)
      await closeChatMenu()
      await session.close(app!)
      await start()
      await wait(4000)
      await shot('after-restart')
      await expect(chat().getByRole('textbox').last()).toBeVisible({ timeout: 60_000 })
      const now = await inChat()
      console.log('   after restart', JSON.stringify(now))
      check('after restart', now, { level: 'Max', ultracode: 'false' })
      await closeChatMenu()
      const count = await chat()
        .getByText(/^RAN model=/)
        .count()
      await send('after restart')
      check('message after restart', await ran(count + 1), 'effort=max ultracode=false')
    })

    await part('an older phone turns it on as the level, after it was switched off', async () => {
      const sessionId = await page.evaluate(() => {
        const tabs = Object.values(window.__store!.getState().unifiedTabsByWorktree).flat()
        return tabs.find((tab) => tab.contentType === 'agent-session')?.entityId ?? ''
      })
      const fields = { key: 'effort', value: 'ultracode' }
      let answer = ''
      for (let fence = 1; fence <= 40 && !answer.includes('"value"'); fence += 1) {
        const params = {
          envelope: {
            sessionId,
            clientOperationId: createStructuredAgentSessionOperationId(() => crypto.randomUUID()),
            expectedRuntimeFence: fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.setOption',
              sessionId,
              fields
            })
          },
          ...fields
        }
        answer = await page.evaluate(
          async (p) =>
            JSON.stringify(
              await window.api.runtime.call({ method: 'agentSession.setOption', params: p })
            ),
          params
        )
      }
      console.log('   older client pick:', answer.slice(0, 400))
      await wait(3000)
      check('older pick shows Extra high with it on', await inChat(), {
        level: 'Extra high',
        ultracode: 'true'
      })
      await closeChatMenu()
      const count = await chat()
        .getByText(/^RAN model=/)
        .count()
      await send('from an older phone')
      check('older pick runs with it on', await ran(count + 1), 'effort=xhigh ultracode=true')
      await inChat()
      await ucode().click()
      await wait(2000)
      await closeChatMenu()
      await send('off again')
      check('off again keeps Extra high', await ran(count + 2), 'effort=xhigh ultracode=false')
    })

    await part('no level chosen: on, then off', async () => {
      await openStart()
      await openCard()
      if ((await row(/^Sonnet/).getAttribute('data-current')) !== 'true') {
        await row(/^Sonnet/).click()
        await wait(600)
      }
      const untouched = await cardState()
      await ucode().click()
      await wait(500)
      console.log('  ', JSON.stringify([untouched, await cardState()]))
      await closeCard()
      await sendFromStart('no level')
      check('runs at its own level with it on', await ran(1), 'effort=medium ultracode=true')
      await inChat()
      await ucode().click()
      await wait(2500)
      await closeChatMenu()
      check('off shows off', (await inChat()).ultracode, 'false')
      await closeChatMenu()
      await send('no level, off')
      check('runs with it off', await ran(2), 'effort=medium ultracode=false')
    })

    await part('settings saved the old way', async () => {
      await settings({
        agentLaunchChoices: { claude: { model: 'opus', options: { effort: 'ultracode' } } }
      })
      await wait(800)
      await openStart()
      await openCard()
      const shown = await cardState()
      console.log('  ', JSON.stringify(shown))
      await cardPlace('old settings')
      await cardOnRow('old settings')
      await shot('legacy-card')
      check('shows Extra high with it on', [shown.level, shown.ultracode], ['Extra high', 'true'])
      await closeCard()
      await sendFromStart('old settings')
      check('runs Extra high with it on', await ran(1), 'effort=xhigh ultracode=true')
      const chatShows = await inChat()
      check('chat shows Extra high with it on', chatShows, {
        level: 'Extra high',
        ultracode: 'true'
      })
      await ucode().click()
      await wait(1500)
      await closeChatMenu()
      await send('old settings, off')
      check('off keeps Extra high', await ran(2), 'effort=xhigh ultracode=false')
      await settings({ agentLaunchChoices: {} })
    })

    await part('a bot keeps it', async () => {
      const made = await page.evaluate(async () =>
        JSON.stringify(
          await window.api.runtime.call({
            method: 'bots.create',
            params: {
              name: 'Ultra bot',
              agent: 'claude',
              launch: { model: 'opus', options: { effort: 'high', ultracode: 'true' } }
            }
          })
        )
      )
      console.log('   created', made.slice(0, 500))
      await wait(12_000)
      const turns = since()
      for (const line of turns) {
        console.log('   claude', line)
      }
      check(
        'bot home chat ran high with it on',
        turns.some((line) => line.includes('effort=high ultracode=true')),
        true
      )
      await shot('bot')
    })

    await part('Claude before 2.1.284: still a level', async () => {
      await settings({ agentCmdOverrides: { claude: wrapper('2.1.283') } })
      await wait(5000)
      await openStart()
      await openCard()
      if ((await row(/^Opus/).getAttribute('data-current')) !== 'true') {
        await row(/^Opus/).click()
        await wait(500)
      }
      await setLevel(2)
      const before = await cardState()
      await ucode().click()
      await wait(500)
      const turnedOn = await cardState()
      console.log('  ', JSON.stringify([before, turnedOn]))
      check(
        'old Claude jumps to Extra high, as it runs',
        [turnedOn.level, turnedOn.ultracode],
        ['Extra high', 'true']
      )
      await closeCard()
      await sendFromStart('old claude')
      check('old Claude runs it', await ran(1), 'effort=xhigh ultracode=true')
    })
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repo)
  }
  console.log(`\nRESULT ${failures.length ? `FAILED: ${failures.join('; ')}` : 'ALL PASS'}`)
  // Fails on purpose so the screenshots are uploaded.
  throw new Error(`collected ${n} screenshots; failures: ${failures.length}`)
})
