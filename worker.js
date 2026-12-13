/* The super-admin console's Worker. It serves the console page (public/)
 * and, once CLUB_SERVER is set, passes the console's calls to the club
 * server, so the browser only ever talks to the console's own address.
 *
 * Put this address behind Cloudflare Access (Zero Trust → Access →
 * Applications), allowing only the super admins' own accounts with a second
 * factor. Cloudflare then adds each request's Access token
 * (Cf-Access-Jwt-Assertion), which is passed on; the club server checks it
 * (ACCESS_TEAM_DOMAIN and ACCESS_AUD there), so a stolen super-admin key is
 * useless without one of those accounts.
 *
 * Without CLUB_SERVER, the console asks for the club server's address and
 * calls it directly, as before. */
const PASS = ["content-type", "x-admin-key", "cf-access-jwt-assertion"];
const proxied = p => p.startsWith("/superadmin/") || p === "/app" || p === "/v1/privacy";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const server = String(env.CLUB_SERVER || "").replace(/\/+$/, "");
    if (url.pathname === "/console-config.json")
      return Response.json({ proxy: !!server, server: server || null }, { headers: { "cache-control": "no-store" } });
    if (server && proxied(url.pathname)) {
      const headers = new Headers();
      for (const h of PASS) { const v = request.headers.get(h); if (v) headers.set(h, v); }
      const init = { method: request.method, headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer() };
      const target = server + url.pathname + url.search;
      const res = env.CLUB ? await env.CLUB.fetch(new Request(target, init)) : await fetch(target, init);
      return new Response(res.body, { status: res.status, headers: {
        "content-type": res.headers.get("content-type") || "application/json",
        "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });
    }
    return env.ASSETS.fetch(request);
  },
};
