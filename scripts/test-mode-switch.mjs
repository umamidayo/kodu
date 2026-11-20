// Standalone check of the switch_mode approval logic (mirrors askModeSwitch in src/agent.ts).
// Run with: node scripts/test-mode-switch.mjs
const SECONDS = 15;
const MS = Number(process.env.MODE_SWITCH_MS ?? SECONDS * 1000);

function makeCtx() {
  return { approval: null };
}

function askModeSwitch(ctx, callId) {
  return new Promise((resolve) => {
    let timer;
    const finish = (v) => {
      clearTimeout(timer);
      resolve(typeof v === "object" ? v : { ok: v });
    };
    timer = setTimeout(() => finish(true), MS);
    ctx.approval = { id: callId, resolve: finish };
  }).then((ok) => {
    ctx.approval = null;
    return ok.ok;
  });
}

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
  if (!cond) failures++;
}

{
  const ctx = makeCtx();
  const start = Date.now();
  const granted = await askModeSwitch(ctx, "c1");
  const took = Date.now() - start;
  check("no click: resolves true after the countdown", granted === true);
  check(`no click: waited for the countdown (${took} ms)`, took >= MS - 50);
  check("no click: approval slot cleared", ctx.approval === null);
}

{
  const ctx = makeCtx();
  const p = askModeSwitch(ctx, "c2");
  ctx.approval.resolve(false);
  check("decline: resolves false immediately", (await p) === false);
}

{
  const ctx = makeCtx();
  const start = Date.now();
  const p = askModeSwitch(ctx, "c3");
  ctx.approval.resolve(true);
  const granted = await p;
  check("switch now: resolves true without waiting", granted === true && Date.now() - start < MS);
}

console.log(failures ? `\n${failures} failing` : "\nall passing");
process.exit(failures ? 1 : 0);
