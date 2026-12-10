import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import welcomeHtml from '../public/welcome.html?raw'
import boxScript from '../public/welcome-assets/callback-box.js?raw'
import formScript from '../public/welcome-assets/welcome-2.js?raw'

// "Call me now" (owner 2026-12-10): the AI call-back box under the phone field. It shows only when the
// call-back app's address is set AND that app says calls are on, starts unticked, shows the app's exact
// words, needs a phone when ticked, and sends the call request only when ticked.

const CALLS = 'https://calls.test'
const LEADS_URL = 'https://api.dentshopmanager.com/api/public/leads'
const WORDS = 'Call me now. I agree that Dent Shop Manager may call me … <b>not html</b>'

type Answer = { ok: boolean; json: () => Promise<unknown> }
const reply = (body: unknown, ok = true): Answer => ({ ok, json: async () => body })

function setUp(opts: { url?: string; status?: unknown; statusFails?: boolean; callAnswer?: unknown } = {}) {
  const page = new DOMParser().parseFromString(welcomeHtml, 'text/html')
  document.body.innerHTML = page.querySelector<HTMLFormElement>('form[data-webflow-form]')!.outerHTML
  const fetch = vi.fn(async (url: string, _init?: RequestInit): Promise<Answer> => {
    if (url.endsWith('/api/public/status')) {
      if (opts.statusFails) throw new TypeError('Failed to fetch')
      return reply(opts.status ?? { callsOn: false, consentText: null, consentVersion: null })
    }
    if (url.endsWith('/api/public/call-requests')) return reply(opts.callAnswer ?? { accepted: true, message: "Thanks! We'll call you in about a minute." })
    return reply({})
  })
  const location = { href: 'https://ai.dentshopmanager.com/', pathname: '/', origin: 'https://ai.dentshopmanager.com', search: '' }
  const win: Record<string, unknown> = { fetch, AbortController, Promise, dsmCallsUrl: opts.url ?? CALLS }
  new Function('window', 'location', 'fetch', boxScript)(win, location, fetch)
  new Function('window', 'location', 'fetch', formScript)(win, location, fetch)
  const form = document.querySelector<HTMLFormElement>('form[data-webflow-form]')!
  const fill = (name: string, value: string) => {
    form.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value
  }
  const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
  const ready = (win.dsmCallBack as { ready: Promise<boolean> }).ready
  return { form, fetch, location, fill, submit, ready }
}

const ON = { callsOn: true, consentText: WORDS, consentVersion: 'v-test' }

describe('call me now box', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('shows nothing and asks nothing when no app address is set', async () => {
    const { form, fetch, ready } = setUp({ url: '' })
    expect(await ready).toBe(false)
    expect(form.querySelector('[data-callme]')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows nothing while calls are switched off or the app is down', async () => {
    for (const o of [{ status: { callsOn: false } }, { statusFails: true }, { status: { callsOn: true } }]) {
      const { form, ready } = setUp(o)
      expect(await ready).toBe(false)
      expect(form.querySelector('[data-callme]')).toBeNull()
    }
  })

  it('when on: an unticked box right under the phone field with the exact words as text', async () => {
    const { form, ready } = setUp({ status: ON })
    expect(await ready).toBe(true)
    const box = form.querySelector<HTMLInputElement>('[data-callme]')!
    expect(box.type).toBe('checkbox')
    expect(box.checked).toBe(false)
    expect(form.querySelector('[data-callme-text]')!.textContent).toBe(WORDS)
    expect(form.querySelector('[data-callme-text] b')).toBeNull() // never HTML
    expect(form.querySelector('[name="Phone"]')!.nextElementSibling).toBe(box.closest('label'))
  })

  it('unticked: only the lead goes out, nothing to the call app', async () => {
    const { fetch, fill, submit, ready, location } = setUp({ status: ON })
    await ready
    fill('Email', 'pat@shop.test')
    fill('Phone', '512-222-3333')
    submit()
    await vi.runAllTimersAsync()
    const urls = fetch.mock.calls.map((c) => c[0])
    expect(urls).toContain(LEADS_URL)
    expect(urls.filter((u) => u.endsWith('/call-requests'))).toHaveLength(0)
    expect(location.href).toBe('https://dentshopmanager.com/total-loss-watch')
  })

  it('ticked without a phone: the form is stopped and nothing is sent', async () => {
    const { form, fetch, fill, submit, ready } = setUp({ status: ON })
    await ready
    fill('Email', 'pat@shop.test')
    form.querySelector<HTMLInputElement>('[data-callme]')!.click()
    fetch.mockClear()
    submit()
    expect(fetch).not.toHaveBeenCalled()
    expect(form.querySelector<HTMLInputElement>('[name="Phone"]')!.validationMessage).toContain('phone number')
  })

  it('ticked with a phone: the call request carries the words version, then the answer shows before the video', async () => {
    const { form, fetch, fill, submit, ready, location } = setUp({ status: ON })
    await ready
    fill('Name', 'Pat Doe')
    fill('Email', 'pat@shop.test')
    fill('Phone', '512-222-3333')
    fill('Shop', 'Pat PDR')
    form.querySelector<HTMLInputElement>('[data-callme]')!.click()
    submit()
    await vi.advanceTimersByTimeAsync(0)
    const call = fetch.mock.calls.find((c) => c[0] === `${CALLS}/api/public/call-requests`)!
    expect(JSON.parse(call[1]!.body as string)).toEqual({
      name: 'Pat Doe', email: 'pat@shop.test', phone: '512-222-3333', shop: 'Pat PDR', consent: true, consentVersion: 'v-test',
      page: 'https://ai.dentshopmanager.com/', utmSource: null, utmCampaign: null, website: null,
    })
    expect(fetch.mock.calls.some((c) => c[0] === LEADS_URL)).toBe(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(form.querySelector('[data-callme-answer]')!.textContent).toBe("Thanks! We'll call you in about a minute.")
    expect(location.href).toBe('https://ai.dentshopmanager.com/')
    await vi.runAllTimersAsync()
    expect(location.href).toBe('https://dentshopmanager.com/total-loss-watch')
  })
})
