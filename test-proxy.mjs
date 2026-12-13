/**
 * test-proxy.mjs — the console's Worker: it serves the page, tells the page
 * whether calls go through it, and passes super-admin calls to the club
 * server with the key and the Cloudflare Access token, and nothing else.
 *   node test-proxy.mjs
 */
import console_ from "./worker.js";
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { (c ? pass++ : fail++); console.log(`${c ? " ok " : "FAIL"}  ${n}${c ? "" : "  <- " + x}`); };
const seen = [];
const env = {
  CLUB_SERVER: "https://spl-records.example.workers.dev/",
  ASSETS: { fetch: async r => new Response("<html>console</html>", { headers: { "content-type": "text/html" } }) },
  CLUB: { fetch: async r => { seen.push({ url: r.url, method: r.method, headers: Object.fromEntries(r.headers), body: await r.text() });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json", "set-cookie": "x=1" } }); } },
};
const call = (p, o = {}) => console_.fetch(new Request("https://console.example" + p, o), env);

let r = await call("/console-config.json");
let d = await r.json();
ok("the page is told calls go through the console", d.proxy === true && d.server === "https://spl-records.example.workers.dev");
r = await call("/");
ok("the page itself is served from the console's files", (await r.text()).includes("console"));
r = await call("/superadmin/clubs?x=1", { method: "POST", headers: { "x-admin-key": "sk", "cf-access-jwt-assertion": "jwt.token.here",
  "content-type": "application/json", cookie: "CF_Authorization=secret", "x-other": "no" }, body: JSON.stringify({ name: "Vale" }) });
const s = seen.at(-1);
ok("super-admin calls go to the club server, path and query kept", s.url === "https://spl-records.example.workers.dev/superadmin/clubs?x=1" && s.method === "POST");
ok("with the key, the Access token and the body", s.headers["x-admin-key"] === "sk" && s.headers["cf-access-jwt-assertion"] === "jwt.token.here" && s.body === '{"name":"Vale"}');
ok("and nothing else: no cookies, no other headers", !("cookie" in s.headers) && !("x-other" in s.headers));
ok("the reply isn't cached and sets no cookies", r.headers.get("cache-control") === "no-store" && !r.headers.get("set-cookie"));
await call("/student");
ok("only super-admin routes, /app and the privacy notice are passed on", seen.length === 1);
r = await console_.fetch(new Request("https://console.example/console-config.json"), { ...env, CLUB_SERVER: "" });
ok("without CLUB_SERVER the page calls the club server directly, as before", (await r.json()).proxy === false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
