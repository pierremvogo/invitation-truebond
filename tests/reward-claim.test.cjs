const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateStatus,
  eligibility,
  paid,
  devChannel,
  tokenOK,
} = require("../reward-claim.js");
const valid = {
  claimId: "claim-1",
  currency: "XAF",
  rewardAmount: "96333",
  status: "DESTINATION_VERIFIED",
  testStatus: "SUCCESS",
  payout: null,
  payoutEligibilityAvailable: true,
  eligiblePayoutOperators: ["MTN_MOMO_CMR"],
};
const payout = {
  payoutId: "payout-1",
  status: "CREATED",
  amount: "96333",
  currency: "XAF",
  operator: "MTN_MOMO_CMR",
  confirmedAt: null,
};
test("Opérateurs exclusivement issus de Truebond", () => {
  assert.deepEqual(eligibility(valid), ["MTN_MOMO_CMR"]);
  assert.deepEqual(
    eligibility({
      ...valid,
      eligiblePayoutOperators: ["MTN_MOMO_CMR", "UNKNOWN"],
    }),
    [],
  );
  assert.deepEqual(
    eligibility({ ...valid, payoutEligibilityAvailable: false }),
    [],
  );
  assert.deepEqual(eligibility({ ...valid, testStatus: "PAYOUT_PENDING" }), []);
});
test("Rejette les montants, identifiants et transitions incohérentes", () => {
  assert.equal(validateStatus(valid, "claim-1"), valid);
  for (const v of [
    { ...valid, claimId: "other" },
    { ...valid, rewardAmount: "1.2" },
    { ...valid, currency: "USD" },
    { ...valid, rewardAmount: "90000" },
    { ...valid, payout },
    { ...valid, status: "AUTHORIZED" },
  ])
    assert.throws(() => validateStatus(v, "claim-1", valid));
  const authorized = { ...valid, status: "AUTHORIZED", payout };
  assert.equal(validateStatus(authorized, "claim-1", valid), authorized);
  assert.deepEqual(eligibility(authorized), []);
  assert.throws(() =>
    validateStatus(
      { ...authorized, payout: { ...payout, payoutId: "other" } },
      "claim-1",
      authorized,
    ),
  );
});
test("Un paiement ne peut être annoncé reçu que sur triple confirmation", () => {
  const pending = {
    ...valid,
    status: "PAYOUT_PENDING",
    testStatus: "PAYOUT_PENDING",
    payout: { ...payout, status: "PENDING" },
  };
  assert.equal(paid(pending), false);
  assert.equal(
    paid({ ...pending, status: "PAID", testStatus: "COMPLETED" }),
    false,
  );
  assert.equal(
    paid({
      ...pending,
      status: "PAID",
      testStatus: "COMPLETED",
      payout: { ...payout, status: "SUCCEEDED" },
    }),
    true,
  );
});
test("Jeton de réclamation strict", () => {
  assert.equal(tokenOK("A".repeat(43)), true);
  assert.equal(tokenOK("A".repeat(42)), false);
});
test("Canal OTP : auth Socket.IO, heartbeat et événement de code", async () => {
  let ws, code;
  class FakeSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      ws = this;
    }
    send(v) {
      this.sent.push(v);
    }
    close() {}
    feed(data) {
      this.onmessage({ data });
    }
  }
  const c = devChannel(
    "https://example.test/api",
    "a".repeat(43),
    (r) => {
      code = r;
    },
    () => {},
    FakeSocket,
  );
  assert.match(
    ws.url,
    /^wss:\/\/example.test\/socket.io\/\?EIO=4&transport=websocket$/,
  );
  assert.ok(!ws.url.includes("a".repeat(43)));
  ws.feed('0{"sid":"x","pingInterval":25000,"pingTimeout":20000}');
  assert.equal(ws.sent[0], '40/otp-dev,{"token":"' + "a".repeat(43) + '"}');
  ws.feed("2");
  assert.equal(ws.sent[1], "3");
  ws.feed('40/otp-dev,{"sid":"n"}');
  ws.feed('42/otp-dev,["otp:ready",{"connected":true}]');
  await c.opened;
  ws.feed('42/otp-dev,["otp:received",{"challengeId":"abc","code":"123456"}]');
  assert.deepEqual(code, { challengeId: "abc", code: "123456" });
  c.close();
});

test("Parcours complet simulé : OTP, rotation du jeton, autorisation unique et confirmation", async () => {
  const { createClaim } = require("../reward-claim.js");
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: "",
        disabled: false,
        checked: false,
        textContent: "",
        classList: { toggle() {} },
        setAttribute() {},
      });
    return elements.get(id);
  };
  global.document = {
    getElementById: get,
    hidden: true,
    addEventListener() {},
  };
  global.window = { addEventListener() {} };
  const tokenA = "a".repeat(43),
    tokenB = "b".repeat(43),
    channelToken = "c".repeat(43);
  let sockets = [],
    calls = [],
    state = {
      ...valid,
      status: "PENDING_IDENTITY",
      payoutEligibilityAvailable: false,
      eligiblePayoutOperators: null,
    };
  let latest, screen;
  class FakeSocket {
    constructor() {
      sockets.push(this);
      queueMicrotask(() => this.onmessage({ data: '0{"sid":"x"}' }));
    }
    send(v) {
      if (v.startsWith("40"))
        queueMicrotask(() =>
          this.onmessage({ data: '42/otp-dev,["otp:ready",{}]' }),
        );
    }
    close() {}
  }
  global.WebSocket = FakeSocket;
  const request = async (path, options) => {
    const body = JSON.parse(options.body);
    calls.push({ path, body });
    if (path === "/auth/dev-otp/channel") return { channelToken };
    if (path.endsWith("/status")) return state;
    if (path.endsWith("/request-otp")) {
      const id = path.includes("/identity/")
        ? "identity-challenge"
        : "destination-challenge";
      if (path.includes("/destination/"))
        assert.equal(body.phone, "+237612345678");
      sockets.at(-1).onmessage({
        data:
          "42/otp-dev," +
          JSON.stringify(["otp:received", { challengeId: id, code: "123456" }]),
      });
      return { challengeId: id };
    }
    if (path.endsWith("/identity/verify-otp")) {
      assert.equal(body.accessToken, tokenA);
      state = { ...state, status: "IDENTITY_VERIFIED" };
      return { status: state.status, accessToken: tokenB };
    }
    if (path.endsWith("/destination/verify-otp")) {
      assert.equal(body.accessToken, tokenB);
      state = { ...valid };
      return { status: state.status };
    }
    if (path.endsWith("/authorize")) {
      assert.deepEqual(body, {
        accessToken: tokenB,
        operator: "MTN_MOMO_CMR",
        confirmed: true,
      });
      state = { ...valid, status: "AUTHORIZED", payout };
      return {
        claimId: "claim-1",
        currency: "XAF",
        operator: "MTN_MOMO_CMR",
        amount: "96333",
        payoutId: "payout-1",
        status: "AUTHORIZED",
        payoutStatus: "CREATED",
      };
    }
    throw new Error("Unexpected path");
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  createClaim({
    apiBase: "https://example.test/api",
    request,
    show: (v) => (screen = v),
    persist: (v) => (latest = v),
    initial: { claimId: "claim-1", accessToken: tokenA },
  });
  await tick();
  assert.equal(screen, "claimScreen");
  get("claimRequest").onclick();
  await tick();
  assert.match(get("claimDevCode").textContent, /123456/);
  get("claimCode").value = "123456";
  get("claimOtp").onsubmit({ preventDefault() {} });
  await tick();
  assert.equal(latest.accessToken, tokenB);
  // Simule le délai 30 s entre demandes OTP (sans modifier le temps réel).
  const oldNow = Date.now;
  Date.now = () => oldNow() + 31000;
  try {
    get("claimPhone").value = "612345678";
    get("claimRequest").onclick();
    await tick();
  } finally {
    Date.now = oldNow;
  }
  get("claimCode").value = "123456";
  get("claimOtp").onsubmit({ preventDefault() {} });
  await tick();
  assert.equal(get("ORANGE_CMR").disabled, true);
  get("MTN_MOMO_CMR").onchange();
  assert.equal(get("claimSend").disabled, true);
  get("claimConfirm").onchange({ target: { checked: true } });
  get("claimSend").onclick();
  get("claimSend").onclick();
  await tick();
  assert.equal(calls.filter((x) => x.path.endsWith("/authorize")).length, 1);
  assert.equal(get("claimTrackTitle").textContent, "Versement en cours");
  state = {
    ...state,
    status: "PAID",
    testStatus: "COMPLETED",
    payout: {
      ...payout,
      status: "SUCCEEDED",
      confirmedAt: "2026-12-20T10:00:00Z",
    },
  };
  get("claimRefresh").onclick();
  await tick();
  assert.equal(get("claimTrackTitle").textContent, "Récompense versée");
  delete global.document;
  delete global.window;
  delete global.WebSocket;
});

test("Timeout d’autorisation : aucun second POST, même après reprise de session", async () => {
  const { createClaim } = require("../reward-claim.js");
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: "",
        checked: false,
        disabled: false,
        textContent: "",
        classList: { toggle() {} },
        setAttribute() {},
      });
    return elements.get(id);
  };
  global.document = {
    getElementById: get,
    hidden: true,
    addEventListener() {},
  };
  global.window = { addEventListener() {} };
  let saved,
    posts = 0;
  const request = async (path) => {
    if (path.endsWith("/status")) return valid;
    if (path.endsWith("/authorize")) {
      posts++;
      throw Error("timeout");
    }
    throw Error("Unexpected path");
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const opts = {
    apiBase: "https://example.test/api",
    request,
    show() {},
    persist: (v) => (saved = v),
  };
  createClaim({
    ...opts,
    initial: { claimId: "claim-1", accessToken: "a".repeat(43) },
  });
  await tick();
  get("MTN_MOMO_CMR").onchange();
  get("claimConfirm").onchange({ target: { checked: true } });
  get("claimSend").onclick();
  await tick();
  assert.equal(posts, 1);
  assert.equal(saved.uncertain, true);
  assert.equal(get("claimSend").disabled, true);
  get("claimSend").onclick();
  await tick();
  assert.equal(posts, 1);
  createClaim({ ...opts, initial: saved });
  await tick();
  assert.equal(get("claimSend").disabled, true);
  assert.equal(get("claimTrackTitle").textContent, "Autorisation à vérifier");
  get("claimSend").onclick();
  await tick();
  assert.equal(posts, 1);
  delete global.document;
  delete global.window;
});
