// "Call me now": the AI call-back box on the training forms (owner 2026-12-10). The calls run in the
// separate lead-calls app (repo dsm_lead_calls); this page only asks it whether calls are on and, when
// they are, shows an UNTICKED box under the phone field with the exact words the app returns. Nothing is
// shown when the app's address isn't set (data-calls-url empty), when calls are switched off, or when the
// app can't be reached. A ticked box needs a phone number. The request goes to the app with the words'
// version, so the app stores the very words the person saw.
// PENDING LAWYER REVIEW: the consent wording itself lives in the app (dsm_lead_calls
// src/LeadCalls/Rules/ConsentWording.cs) and must be approved before calls are switched on.
// The same file is served by dentshopmanager.com and ai.dentshopmanager.com: keep the copies in step.
;(function () {
  var script = document.currentScript
  var base = ((script && script.getAttribute('data-calls-url')) || window.dsmCallsUrl || '').replace(/\/$/, '')
  var api = { ready: Promise.resolve(false), send: function () { return Promise.resolve(null) } }
  window.dsmCallBack = api
  if (!base || !window.fetch || !window.Promise) return

  function forms() {
    return Array.prototype.filter.call(document.querySelectorAll('form[data-webflow-form]'), function (f) {
      return !!f.querySelector('[name="Phone"]')
    })
  }

  function addBox(f, status) {
    if (f.querySelector('[data-callme]')) return
    var phone = f.querySelector('[name="Phone"]')
    var wrap = document.createElement('label')
    wrap.className = 'dsm-callme'
    wrap.setAttribute('data-callme-label', '')
    wrap.style.cssText = 'display:flex;gap:10px;align-items:flex-start;margin:6px 0 14px;font-size:13px;line-height:1.45;cursor:pointer'
    var box = document.createElement('input')
    box.type = 'checkbox'
    box.setAttribute('data-callme', '')
    box.checked = false
    box.style.cssText = 'margin-top:2px;flex:none;width:18px;height:18px'
    var text = document.createElement('span')
    text.setAttribute('data-callme-text', '')
    text.style.fontWeight = '400' // the words read as body text, not a bold field label
    text.textContent = status.consentText // text only: never HTML from the network
    wrap.appendChild(box)
    wrap.appendChild(text)
    f.setAttribute('data-callme-version', status.consentVersion)
    phone.insertAdjacentElement('afterend', wrap)
    box.addEventListener('change', function () {
      phone.required = box.checked
      phone.setCustomValidity('')
    })
    phone.addEventListener('input', function () { phone.setCustomValidity('') })
    // A ticked box needs a number: stop the submit before the page's own handler runs.
    f.addEventListener('submit', function (e) {
      if (box.checked && !String(phone.value || '').trim()) {
        e.preventDefault()
        e.stopImmediatePropagation()
        phone.setCustomValidity('Enter your phone number so we can call you.')
        phone.reportValidity && phone.reportValidity()
      }
    }, true)
  }

  function fetchWithin(url, opts, ms) {
    var ctrl = window.AbortController ? new AbortController() : null
    var timer = setTimeout(function () { if (ctrl) ctrl.abort() }, ms)
    opts = opts || {}
    if (ctrl) opts.signal = ctrl.signal
    return fetch(url, opts).then(function (r) { clearTimeout(timer); return r }, function (e) { clearTimeout(timer); throw e })
  }

  function attribution() {
    var q = new URLSearchParams(location.search)
    var src = q.get('utm_source') || '', camp = q.get('utm_campaign') || ''
    if (!src) {
      try {
        var saved = JSON.parse(localStorage.getItem('dsm_attr') || 'null')
        var p = saved && saved.q ? new URLSearchParams(saved.q) : null
        if (p) { src = p.get('utm_source') || p.get('dsm_click') || ''; camp = camp || p.get('utm_campaign') || '' }
      } catch (e) { /* nothing kept */ }
    }
    return { utmSource: src || null, utmCampaign: camp || null }
  }

  if (!forms().length) return // no form with a phone field on this page: nothing to ask

  api.ready = fetchWithin(base + '/api/public/status', { credentials: 'omit' }, 2500)
    .then(function (r) { return r.ok ? r.json() : null })
    .then(function (s) {
      if (!s || s.callsOn !== true || typeof s.consentText !== 'string' || typeof s.consentVersion !== 'string') return false
      forms().forEach(function (f) { addBox(f, s) })
      return true
    })
    .catch(function () { return false })

  // Called by the page's submit handler: sends the call request only when the box is ticked.
  // Resolves to the app's answer ({ accepted, message }) or null; never rejects.
  api.send = function (f) {
    var box = f.querySelector('[data-callme]')
    if (!box || !box.checked) return Promise.resolve(null)
    function val(n) { var el = f.querySelector('[name="' + n + '"]'); return el ? String(el.value || '').trim() : '' }
    var a = attribution()
    var body = {
      name: val('Name'), email: val('Email'), phone: val('Phone'), shop: val('Shop') || null,
      consent: true, consentVersion: f.getAttribute('data-callme-version'),
      page: location.origin + location.pathname, utmSource: a.utmSource, utmCampaign: a.utmCampaign,
      website: val('website') || null,
    }
    return fetchWithin(base + '/api/public/call-requests', {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, 2800)
      .then(function (r) { return r.json().catch(function () { return null }) })
      .catch(function () { return null })
  }
})()
