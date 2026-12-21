'use strict';
(() => {
  const $ = id => document.getElementById(id);
  $('year').textContent = new Date().getFullYear();
  const screens = ['loading','formScreen','resultScreen','errorScreen','uncertainScreen','claimScreen'];
  const show = id => screens.forEach(s => $(s).classList.toggle('hidden', s !== id));
  const params = new URLSearchParams(location.search);
  const routeMatch = location.pathname.match(/^\/(?:i|test-recipient)\/([A-Za-z0-9_-]{43})\/?$/);
  const token = routeMatch?.[1] || params.get('token');
  const validToken = TrueBondReward.tokenOK(token);
  const apiBase = (window.TRUEBOND_CONFIG?.apiBaseUrl || '').replace(/\/$/, '');
  let submitted = false, busy = false, storageKey = null;
  const fail = (title, detail, retry = true) => { $('errorTitle').textContent = title; $('errorText').textContent = detail; $('retryBtn').classList.toggle('hidden', !retry); show('errorScreen'); };
  // Uniquement la session de l'onglet ; jamais localStorage, URL, console ou cookie.
  function save(record) { try { if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(record)); } catch (_) {} }
  function read() { try { return storageKey && JSON.parse(sessionStorage.getItem(storageKey)); } catch (_) { return null; } }
  function clear() { try { if (storageKey) sessionStorage.removeItem(storageKey); } catch (_) {} }
  const request = async (path, options = {}) => {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(apiBase + path, {...options, signal:controller.signal, cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer', headers:{'Accept':'application/json', ...(options.body ? {'Content-Type':'application/json'} : {})}});
      let data = null; try { data = await response.json(); } catch (_) {}
      if (!response.ok) { const e = Error('API request failed'); e.status = response.status; e.data = data; throw e; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid API response');
      return data;
    } finally { clearTimeout(timeout); }
  };
  function openClaim(record) {
    submitted = true;
    TrueBondReward.createClaim({apiBase, request, show, initial:record, otpMode:window.TRUEBOND_CONFIG?.otpMode || 'socket',
      persist:claim => save({kind:'claim', ...claim})});
  }
  function result(correct, missingClaim = false) {
    $('resultIcon').textContent = correct ? '✓' : '×';
    $('resultIcon').classList.toggle('error', !correct);
    $('resultTitle').textContent = correct ? 'Bonne réponse !' : 'Réponse incorrecte';
    $('resultText').textContent = correct
      ? 'Votre réponse est validée. ' + (missingClaim ? 'L’accès à la réclamation est indisponible. Contactez TrueBond sans soumettre à nouveau.' : '')
      : 'Le numéro saisi ne correspond à aucun des numéros attendus.';
    show('resultScreen');
  }
  const load = async () => {
    show('loading');
    if (!validToken) return fail('Lien incomplet ou invalide', 'Demandez un nouveau lien à la personne qui vous a invité.', false);
    if (!/^https:\/\//.test(apiBase)) return fail('Service en cours de configuration', 'La connexion sécurisée au service TrueBond est indisponible.', false);
    if (!storageKey && window.crypto?.subtle) {
      try {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        storageKey = 'truebond:invitation:' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
      } catch (_) { /* session volatile si stockage indisponible */ }
    }
    const saved = read();
    if (saved?.kind === 'claim' && TrueBondReward.tokenOK(saved.accessToken) && TrueBondReward.idOK(saved.claimId)) return openClaim(saved);
    if (saved?.kind === 'incorrect') { submitted = true; return result(false); }
    if (saved?.kind === 'missingClaim') { submitted = true; return result(true,true); }
    if (saved?.kind === 'uncertain') { submitted = true; return show('uncertainScreen'); }
    try {
      const data = await request('/invitations/resolve?token=' + encodeURIComponent(token));
      if (!Number.isSafeInteger(data.rewardXaf) || data.rewardXaf < 0 || data.currency !== 'XAF') throw Error('Invalid reward');
      $('reward').textContent = new Intl.NumberFormat('fr-CM').format(data.rewardXaf) + ' FCFA';
      show('formScreen');
    } catch (e) {
      if ([400,403,404,410].includes(e.status)) fail('Invitation invalide ou expirée', 'Ce lien n’est plus accessible. Contactez la personne qui vous a invité.', false);
      else if (e.status === 409) fail('Test déjà terminé', 'Cette invitation ne peut plus recevoir de réponse.', false);
      else fail('Vérification impossible', 'Vérifiez votre connexion et réessayez.');
    }
  };
  $('retryBtn').addEventListener('click', load);
  $('answerForm').addEventListener('submit', async e => {
    e.preventDefault(); if (submitted || busy) return;
    const national = $('phone').value.replace(/[\s().-]/g, '');
    const msg = $('formMessage'); msg.classList.add('hidden');
    if (!/^6\d{8}$/.test(national)) { msg.textContent = 'Saisissez un numéro camerounais valide à 9 chiffres commençant par 6.'; msg.classList.remove('hidden'); return; }
    const btn = $('submitBtn'); busy = true; btn.disabled = true; btn.textContent = 'Vérification en cours…';
    save({kind:'uncertain'});
    try {
      const data = await request('/invitations/submit-answer', {method:'POST', body:JSON.stringify({token,phone:'+237'+national})});
      const success = data.result === 'SUCCESS' && data.isCorrect === true && data.status === 'SUCCESS';
      const failure = data.result === 'FAILURE' && data.isCorrect === false && ['FAILURE','REFUND_PENDING'].includes(data.status);
      if (!TrueBondReward.idOK(data.testId) || (!success && !failure)) throw Error('Uncertain server response');
      submitted = true;
      if (success) {
        const claim = data.rewardClaim;
        if (TrueBondReward.idOK(claim?.claimId) && TrueBondReward.tokenOK(claim?.accessToken)) {
          openClaim({claimId:claim.claimId, accessToken:claim.accessToken, uncertain:false});
        } else { save({kind:'missingClaim'}); result(true,true); }
      } else { save({kind:'incorrect'}); result(false); }
    } catch (err) {
      if (!submitted && [400,429].includes(err.status)) {
        clear();
        msg.textContent = err.status === 400 ? 'Le numéro ou le lien est invalide.' : 'Trop de tentatives. Veuillez patienter.';
        msg.classList.remove('hidden');
      } else { submitted = true; show('uncertainScreen'); }
    } finally { busy = false; btn.textContent = 'Valider ma réponse →'; btn.disabled = submitted; }
  });
  load();
})();
