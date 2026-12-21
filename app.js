'use strict';
// Le navigateur n'appelle jamais directement pawaPay.
(() => {
  const tokenOK = v => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
  const idOK = v => typeof v === 'string' && v.length > 0 && v.length <= 100;
  const amountOK = v => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v);
  const operators = { MTN_MOMO_CMR: 'MTN Mobile Money', ORANGE_CMR: 'Orange Money' };
  const operatorOK = v => Object.hasOwn(operators, v);
  const pre = ['PENDING_IDENTITY', 'IDENTITY_VERIFIED', 'DESTINATION_VERIFIED'];
  const post = ['AUTHORIZED', 'PAYOUT_PENDING', 'PAID'];
  const paid = s => s?.status === 'PAID' && s.testStatus === 'COMPLETED' && s.payout?.status === 'SUCCEEDED';
  function validateStatus(s, claimId, previous) {
    if (!s || s.claimId !== claimId || s.currency !== 'XAF' || !amountOK(s.rewardAmount) ||
        typeof s.status !== 'string' || typeof s.testStatus !== 'string' ||
        !Object.hasOwn(s, 'payout') || (previous && previous.rewardAmount !== s.rewardAmount)) throw Error('Statut incohérent');
    const p = s.payout;
    if (p !== null && (!p || !idOK(p.payoutId) || p.currency !== 'XAF' ||
        p.amount !== s.rewardAmount || !operatorOK(p.operator) || typeof p.status !== 'string')) throw Error('Versement incohérent');
    if ((pre.includes(s.status) && p !== null) || (post.includes(s.status) && p === null) ||
        (previous?.payout && previous.payout.payoutId !== p?.payoutId)) throw Error('Transition incohérente');
    return s;
  }
  function eligibility(s) {
    if (s?.status !== 'DESTINATION_VERIFIED' || s.testStatus !== 'SUCCESS' || s.payout !== null ||
        s.payoutEligibilityAvailable !== true || !Array.isArray(s.eligiblePayoutOperators) ||
        !s.eligiblePayoutOperators.every(operatorOK)) return [];
    return [...new Set(s.eligiblePayoutOperators)];
  }
  // Confirmation de saisie locale : aucun appel réseau avant l'accord.
  // Le numéro vérifié par OTP reste distinct du numéro proposé comme réponse.
  function confirmPhone(phone, purpose) {
    if (!/^\+2376\d{8}$/.test(phone) || !['answer','destination'].includes(purpose)) return Promise.resolve(false);
    const dialog = document.getElementById('phoneConfirmation');
    if (!dialog || typeof dialog.showModal !== 'function' || dialog.open) {
      return Promise.reject(Error('Confirmation indisponible'));
    }
    const $ = id => document.getElementById(id);
    const checkbox = $('phoneConfirmCheck'), confirmButton = $('phoneConfirmAccept');
    const isAnswer = purpose === 'answer';
    $('phoneConfirmTitle').textContent = isAnswer ? 'Confirmez votre réponse' : 'Confirmez le compte de réception';
    $('phoneConfirmLabel').textContent = isAnswer ? 'Numéro proposé comme réponse' : 'Numéro Mobile Money de réception';
    const national = phone.slice(4);
    $('phoneConfirmNumber').textContent = '+237 ' + national[0] + ' ' + national.slice(1,3) + ' ' + national.slice(3,5) + ' ' + national.slice(5,7) + ' ' + national.slice(7,9);
    $('phoneConfirmWarning').textContent = isAnswer
      ? 'Une seule réponse peut être enregistrée. Après confirmation, vous ne pourrez plus la modifier.'
      : 'Ce numéro sera vérifié par un code OTP avant de pouvoir recevoir votre récompense.';
    $('phoneConfirmCheckText').textContent = isAnswer
      ? 'J’ai vérifié ce numéro et je confirme ma réponse.'
      : 'J’ai vérifié ce numéro et je confirme qu’il s’agit de mon compte de réception.';
    confirmButton.textContent = isAnswer ? 'Confirmer ma réponse' : 'Confirmer et demander le code';
    checkbox.checked = false; confirmButton.disabled = true;
    return new Promise((resolve, reject) => {
      let accepted = false;
      const update = () => { confirmButton.disabled = !checkbox.checked; };
      const accept = () => { if (checkbox.checked) { accepted = true; dialog.close(); } };
      const cancel = () => { accepted = false; dialog.close(); };
      const cleanup = () => {
        checkbox.removeEventListener('change', update);
        confirmButton.removeEventListener('click', accept);
        $('phoneConfirmEdit').removeEventListener('click', cancel);
        dialog.removeEventListener('close', closed);
        checkbox.checked = false; confirmButton.disabled = true;
        $('phoneConfirmNumber').textContent = '';
      };
      const closed = () => { cleanup(); resolve(accepted); };
      checkbox.addEventListener('change', update);
      confirmButton.addEventListener('click', accept);
      $('phoneConfirmEdit').addEventListener('click', cancel);
      dialog.addEventListener('close', closed, {once:true});
      try { dialog.showModal(); } catch (e) { cleanup(); reject(e); }
    });
  }

  // Transport Engine.IO 4 / Socket.IO, websocket seul, namespace otp-dev.
  // Aucun token en query string. Pas de reconnexion ni de polling de transport.
  function devChannel(apiBase, channelToken, onCode, onLost, WebSocketImpl = WebSocket) {
    let ws, ready = false, disposed = false, timeout, heartbeat, heartbeatMs = 45000, rejectReady;
    const close = () => { disposed = true; clearTimeout(timeout); clearTimeout(heartbeat); if (ws) ws.close(); };
    const opened = new Promise((resolve, reject) => {
      rejectReady = reject;
      const url = new URL('/socket.io/', apiBase);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('EIO', '4'); url.searchParams.set('transport', 'websocket');
      ws = new WebSocketImpl(url.toString());
      const fail = () => {
        if (disposed) return;
        close();
        if (!ready) reject(Error('Canal OTP indisponible'));
        else onLost();
      };
      const pulse = () => { clearTimeout(heartbeat); heartbeat = setTimeout(fail, heartbeatMs); };
      timeout = setTimeout(fail, 15000);
      ws.onmessage = ({data}) => {
        if (disposed || typeof data !== 'string') return;
        try {
          if (data.startsWith('0')) {
            const handshake = JSON.parse(data.slice(1));
            if (!handshake.sid) throw Error();
            if (Number.isFinite(handshake.pingInterval) && Number.isFinite(handshake.pingTimeout)) heartbeatMs = handshake.pingInterval + handshake.pingTimeout + 2000;
            pulse();
            ws.send('40/otp-dev,' + JSON.stringify({token: channelToken}));
          } else if (data === '2') { ws.send('3'); pulse(); }
          else if (data.startsWith('44/otp-dev,') || data === '41/otp-dev,' || data === '1') fail();
          else if (data.startsWith('42/otp-dev,')) {
            const event = JSON.parse(data.slice('42/otp-dev,'.length));
            if (event[0] === 'otp:ready' && !ready) { ready = true; clearTimeout(timeout); resolve(); }
            else if (ready && event[0] === 'otp:received' && idOK(event[1]?.challengeId) && /^\d{6}$/.test(event[1]?.code)) onCode(event[1]);
          }
        } catch (_) { fail(); }
      };
      ws.onerror = fail; ws.onclose = fail;
    });
    return { opened, close() { if (!ready && !disposed) rejectReady(Error('Canal fermé')); close(); } };
  }
  function createClaim({apiBase, request, show, persist, initial, otpMode = 'socket'}) {
    const $ = id => document.getElementById(id);
    let accessToken = initial.accessToken, state = null, busy = false, expired = false, needsStatus = true,
      uncertain = initial.uncertain === true, challenge = null, channel = null, devCode = null,
      requestedPhone = null, verifiedPhone = initial.verifiedPhone || null, selected = null,
      timer = null, lastStatus = null, error = '', confirm = false, otpRetryAt = 0;
    const claimId = initial.claimId;
    const save = () => persist({claimId, accessToken, uncertain, verifiedPhone: mask(verifiedPhone)});
    const api = (path, body = {}) => request('/reward-claims/' + path, {method:'POST', body:JSON.stringify({accessToken, ...body})});
    const currentStep = () => state?.status === 'PENDING_IDENTITY' ? 'identity' : state?.status === 'IDENTITY_VERIFIED' ? 'destination' : null;
    const fmt = v => v.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f') + ' FCFA';
    const mask = phone => phone ? phone.replace(/^(\+237)(\d)(\d{5})(\d{3})$/, '$1 $2 ••••• $4') : null;
    const hide = (id, yes) => $(id).classList.toggle('hidden', yes);
    const stopSocket = () => { if (channel) channel.close(); channel = null; };
    function resetOtp() { stopSocket(); challenge = null; devCode = null; requestedPhone = null; $('claimCode').value = ''; }
    function apply(result) {
      const old = state?.status;
      state = validateStatus(result, claimId, state);
      lastStatus = new Date(); needsStatus = false;
      if (state.payout) uncertain = false;
      if (old && old !== state.status) resetOtp();
      if (!eligibility(state).includes(selected)) { selected = null; confirm = false; }
      save();
    }
    async function status() { apply(await api('status')); }
    function errorText(e) {
      if ([401,403,404,410].includes(e.status)) {
        expired = true; stopSocket();
        return 'Votre accès à cette réclamation a expiré ou est indisponible. Contactez TrueBond ; ne soumettez pas une nouvelle réponse.';
      }
      if (e.status === 429) return 'Trop de demandes. Patientez avant de réessayer.';
      if (e.status === 400) return 'Les informations ou le code sont invalides. Vérifiez-les.';
      return 'Impossible de vérifier cette opération. Actualisez son statut avant de continuer.';
    }
    async function run(fn) {
      if (busy || expired) return;
      busy = true; error = ''; render();
      try { await fn(); } catch (e) { error = errorText(e); }
      finally { busy = false; render(); schedule(); }
    }
    function schedule() {
      clearTimeout(timer);
      if (!expired && !paid(state) && !document.hidden && (uncertain || post.includes(state?.status)) &&
          !['FAILED','REJECTED','CANCELLED','REQUIRES_REVIEW'].includes(state?.payout?.status)) timer = setTimeout(refresh, 15000);
    }
    const refresh = () => run(status);
    function render() {
      const step = currentStep(), opts = eligibility(state), p = state?.payout;
      const done = paid(state), tracking = uncertain || p || post.includes(state?.status);
      $('claimAmount').textContent = state ? fmt(state.rewardAmount) : '—';
      $('claimProgress').textContent = done ? 'Versement confirmé' : tracking ? '4 / 4 · Suivi du versement' :
        step === 'identity' ? '1 / 4 · Identité' : step === 'destination' ? '2 / 4 · Réception' : state?.status === 'DESTINATION_VERIFIED' ? '3 / 4 · Confirmation' : 'Réclamation';
      const active = !expired && !needsStatus && !tracking && !!step && state?.testStatus === 'SUCCESS';
      hide('claimOtp', !active); hide('claimPhoneBlock', !(active && step === 'destination' && !challenge));
      hide('claimCodeBlock', !challenge); hide('claimRequest', !!challenge);
      hide('claimChange', !(challenge && step === 'destination'));
      hide('claimResend', !challenge);
      hide('claimDevCode', otpMode !== 'socket' || !devCode || !challenge);
      $('claimDevCode').textContent = devCode ? 'Simulation Sandbox · code : ' + devCode : '';
      $('claimOtpTitle').textContent = step === 'identity' ? 'Vérifiez votre identité' : 'Vérifiez votre compte de réception';
      $('claimOtpText').textContent = step === 'identity' ? 'Le code correspond au numéro initial de l’invitation.' : 'Indiquez votre compte Mobile Money. Ce numéro recevra la récompense.';
      $('claimRequest').textContent = busy ? 'Veuillez patienter…' : 'Demander le code';
      $('claimVerify').textContent = busy ? 'Vérification…' : 'Vérifier le code';
      $('claimPhone').disabled = busy; $('claimCode').disabled = busy;
      ['claimRequest','claimVerify','claimChange','claimResend'].forEach(id => $(id).disabled = busy || expired);
      const authorize = !expired && !needsStatus && !tracking && state?.status === 'DESTINATION_VERIFIED' && state.testStatus === 'SUCCESS';
      hide('claimAuthorize', !authorize);
      $('claimVerifiedPhone').textContent = verifiedPhone || 'Compte vérifié précédemment';
      $('claimEligibility').textContent = opts.length ? 'Sélectionnez un opérateur compatible.' :
        state?.payoutEligibilityAvailable === true ? 'Aucun opérateur compatible avec ce montant.' : 'Conditions de versement indisponibles. Actualisez le statut.';
      for (const op of Object.keys(operators)) {
        const input = $(op);
        input.disabled = busy || !opts.includes(op);
        input.checked = selected === op;
        $(op + '_label').textContent = opts.includes(op) ? 'Compatible' : 'Indisponible';
      }
      $('claimConfirm').checked = confirm; $('claimConfirm').disabled = busy || !opts.includes(selected);
      $('claimSend').disabled = busy || expired || !confirm || !opts.includes(selected) || uncertain;
      $('claimSend').textContent = busy ? 'Vérification…' : 'Autoriser le versement';
      hide('claimTracking', !tracking || expired);
      $('claimTrackTitle').textContent = done ? 'Récompense versée' : p?.status === 'REQUIRES_REVIEW' ? 'Vérification nécessaire' :
        ['FAILED','REJECTED','CANCELLED'].includes(p?.status) ? 'Versement non confirmé' : uncertain ? 'Autorisation à vérifier' : 'Versement en cours';
      $('claimTrackText').textContent = done ? 'Le backend a confirmé le versement intégral de la récompense.' :
        p?.status === 'REQUIRES_REVIEW' || ['FAILED','REJECTED','CANCELLED'].includes(p?.status) ? 'Contactez TrueBond. Ne demandez pas un deuxième versement.' :
        'Attendez la confirmation du fournisseur. Ne relancez pas la demande.';
      $('claimTrackIcon').textContent = done ? '✓' : '…';
      $('claimReference').textContent = p?.payoutId || '';
      $('claimOperator').textContent = p ? operators[p.operator] : '—';
      $('claimConfirmedAt').textContent = done && p.confirmedAt ? new Date(p.confirmedAt).toLocaleString('fr-CM') : '';
      hide('claimReferenceBlock', !p); hide('claimConfirmedAt', !done || !p?.confirmedAt); hide('claimConfirmedLabel', !done || !p?.confirmedAt);
      hide('claimRefresh', expired || done); $('claimRefresh').disabled = busy;
      $('claimRefresh').textContent = busy ? 'Vérification…' : 'Actualiser le statut';
      hide('claimError', !error); $('claimError').textContent = error;
      hide('claimLoading', !!state || !!error || expired);
      hide('claimInactive', expired || !state || tracking || active || authorize);
      $('claimLast').textContent = lastStatus ? 'Dernière vérification : ' + lastStatus.toLocaleTimeString('fr-CM') : '';
      $('claimScreen').setAttribute('aria-busy', String(busy));
    }
    async function requestOtp() {
      if (Date.now() < otpRetryAt) throw Object.assign(Error(), {status:429});
      const step = currentStep(); if (needsStatus || !step) return;
      const national = $('claimPhone').value.replace(/[\s().-]/g, '');
      const phone = step === 'destination' ? (requestedPhone || '+237' + national) : null;
      if (phone && !/^\+2376\d{8}$/.test(phone)) throw Object.assign(Error(), {status:400});
      // Une redemande du même code concerne déjà un numéro confirmé.
      if (phone && !requestedPhone && !(await confirmPhone(phone, 'destination'))) return;
      resetOtp();
      if (otpMode !== 'socket') throw Error('Mode OTP non pris en charge par ce backend');
      const token = await request('/auth/dev-otp/channel', {method:'POST', body:'{}'});
      if (!tokenOK(token.channelToken)) throw Error('Canal invalide');
      const codes = new Map();
      channel = devChannel(apiBase, token.channelToken, event => {
        codes.set(event.challengeId, event.code);
        if (challenge === event.challengeId) { devCode = event.code; render(); }
      }, () => { if (!devCode && challenge) { error = 'Canal de simulation déconnecté. Demandez un nouveau code si nécessaire.'; render(); } });
      try {
        await channel.opened;
        // Aucun OTP redemandé automatiquement après un délai réseau.
        otpRetryAt = Date.now() + 30000;
        const r = await api(step + '/request-otp', {channelToken:token.channelToken, ...(phone ? {phone} : {})});
        if (!idOK(r.challengeId)) throw Error('Challenge invalide');
        challenge = r.challengeId; devCode = codes.get(challenge) || null; requestedPhone = phone;
      } catch (e) { stopSocket(); throw e; }
    }
    async function verifyOtp() {
      const step = currentStep(), code = $('claimCode').value.trim();
      if (needsStatus || !step || !challenge || !/^\d{6}$/.test(code)) throw Object.assign(Error(), {status:400});
      let r;
      try { r = await api(step + '/verify-otp', {challengeId:challenge, code}); }
      catch (e) {
        if (![400,429].includes(e.status)) { needsStatus = true; resetOtp(); }
        throw e;
      }
      const expected = step === 'identity' ? 'IDENTITY_VERIFIED' : 'DESTINATION_VERIFIED';
      if (r.status !== expected) { needsStatus = true; resetOtp(); throw Error('Réponse OTP incohérente'); }
      if (step === 'identity') {
        if (!tokenOK(r.accessToken)) { needsStatus = true; resetOtp(); throw Error('Jeton renouvelé invalide'); }
        accessToken = r.accessToken;
      } else verifiedPhone = requestedPhone;
      needsStatus = true; otpRetryAt = 0; save(); resetOtp(); await status();
    }
    async function authorizePayout() {
      if (needsStatus || uncertain || !confirm || !eligibility(state).includes(selected)) return;
      const op = selected;
      // Précontrôle serveur : aucune autorisation si le montant/opérateur a changé.
      await status();
      if (!eligibility(state).includes(op)) { error = 'Les conditions de versement ont changé. Choisissez à nouveau votre opérateur.'; return; }
      uncertain = true; save(); render();
      try {
        const r = await api('authorize', {operator:op, confirmed:true});
        if (r.claimId !== claimId || r.currency !== 'XAF' || r.operator !== op || r.amount !== state.rewardAmount ||
            !idOK(r.payoutId) || !post.includes(r.status) || typeof r.payoutStatus !== 'string') throw Error('Autorisation à vérifier');
      } catch (e) {
        // Seuls ces refus explicites du backend prouvent que le POST n'a pas créé de payout.
        if (e.data?.provider === op && e.data.operation === 'PAYOUT' &&
            ((e.status === 409 && e.data.code === 'PAWAPAY_AMOUNT_OUT_OF_RANGE') ||
             (e.status === 503 && e.data.code === 'PAWAPAY_OPERATION_UNAVAILABLE'))) { uncertain = false; selected = null; confirm = false; save(); }
        if ([401,403,404,410].includes(e.status)) { error = errorText(e); return; }
        error = 'Autorisation à vérifier. Ne relancez pas le versement.';
      }
      await status();
      if (uncertain) error = 'Le résultat de l’autorisation reste incertain. Ne renvoyez pas de demande.';
    }
    $('claimRequest').onclick = () => run(requestOtp);
    $('claimResend').onclick = () => run(requestOtp);
    $('claimChange').onclick = () => { if (!busy) { resetOtp(); error = ''; render(); } };
    $('claimOtp').onsubmit = e => { e.preventDefault(); run(verifyOtp); };
    for (const op of Object.keys(operators)) $(op).onchange = () => { selected = op; confirm = false; render(); };
    $('claimConfirm').onchange = e => { confirm = e.target.checked; render(); };
    $('claimSend').onclick = () => run(authorizePayout);
    $('claimRefresh').onclick = refresh;
    document.addEventListener('visibilitychange', () => { clearTimeout(timer); if (!document.hidden && (uncertain || post.includes(state?.status))) refresh(); });
    window.addEventListener('pagehide', () => { clearTimeout(timer); stopSocket(); });
    window.addEventListener('pageshow', e => { if (e.persisted) refresh(); });
    show('claimScreen'); save(); render(); refresh();
  }
  const api = {createClaim, validateStatus, eligibility, paid, devChannel, tokenOK, idOK, confirmPhone};
  if (typeof window !== 'undefined') window.TrueBondReward = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();


// Démarrage de l’invitation après initialisation du module de réclamation.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  $('year').textContent = new Date().getFullYear();
  const screens = ['loading','formScreen','resultScreen','errorScreen','uncertainScreen','claimScreen'];
  const show = id => screens.forEach(s => $(s).classList.toggle('hidden', s !== id));
  const params = new URLSearchParams(location.search);
  const routeMatch = location.pathname.match(/^\/(?:i|test-recipient)\/([A-Za-z0-9_-]{43})\/?$/);
  const token = routeMatch?.[1] || params.get('token');
  const reward = window.TrueBondReward;
  const validToken = /^[A-Za-z0-9_-]{43}$/.test(token || '');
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
    reward.createClaim({apiBase, request, show, initial:record, otpMode:window.TRUEBOND_CONFIG?.otpMode || 'socket',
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
    if (!reward || typeof reward.createClaim !== 'function') return fail('Service temporairement indisponible', 'Le module de réclamation n’a pas pu démarrer. Actualisez la page.', true);
    if (!validToken) return fail('Lien incomplet ou invalide', 'Demandez un nouveau lien à la personne qui vous a invité.', false);
    if (!/^https:\/\//.test(apiBase)) return fail('Service en cours de configuration', 'La connexion sécurisée au service TrueBond est indisponible.', false);
    if (!storageKey && window.crypto?.subtle) {
      try {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        storageKey = 'truebond:invitation:' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
      } catch (_) { /* session volatile si stockage indisponible */ }
    }
    const saved = read();
    if (saved?.kind === 'claim' && reward.tokenOK(saved.accessToken) && reward.idOK(saved.claimId)) return openClaim(saved);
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
  const start = () => load().catch(() => fail('Chargement impossible', 'Une erreur de démarrage est survenue. Actualisez la page et réessayez.'));
  $('retryBtn').addEventListener('click', start);
  $('answerForm').addEventListener('submit', async e => {
    e.preventDefault(); if (submitted || busy) return;
    const national = $('phone').value.replace(/[\s().-]/g, '');
    const msg = $('formMessage'); msg.classList.add('hidden');
    if (!/^6\d{8}$/.test(national)) { msg.textContent = 'Saisissez un numéro camerounais valide à 9 chiffres commençant par 6.'; msg.classList.remove('hidden'); return; }
    const btn = $('submitBtn'); busy = true; btn.disabled = true;
    // Capturer exactement le numéro affiché et le transmettre seulement après confirmation.
    const confirmedPhone = '+237' + national;
    try {
      if (!(await reward.confirmPhone(confirmedPhone, 'answer'))) {
        busy = false; btn.disabled = false; $('phone').focus(); return;
      }
    } catch (_) {
      busy = false; btn.disabled = false;
      msg.textContent = 'La confirmation du numéro est indisponible. Actualisez la page.';
      msg.classList.remove('hidden'); return;
    }
    btn.textContent = 'Vérification en cours…';
    save({kind:'uncertain'});
    try {
      const data = await request('/invitations/submit-answer', {method:'POST', body:JSON.stringify({token,phone:confirmedPhone})});
      const success = data.result === 'SUCCESS' && data.isCorrect === true && data.status === 'SUCCESS';
      const failure = data.result === 'FAILURE' && data.isCorrect === false && ['FAILURE','REFUND_PENDING'].includes(data.status);
      if (!reward.idOK(data.testId) || (!success && !failure)) throw Error('Uncertain server response');
      submitted = true;
      if (success) {
        const claim = data.rewardClaim;
        if (reward.idOK(claim?.claimId) && reward.tokenOK(claim?.accessToken)) {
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
  start();
})();
