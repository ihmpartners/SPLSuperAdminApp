# SPLTrack: super-admin console

The super-admin console of IMSOARING SPLTrack: a separate browser app
for the club master manual (Word export and import, folding mobile device edits, new
BGA editions read in the browser), the record card, clubs, BGA courses and people, students,
first solo notifications, AI tasks, privacy and consent, moderation of the
anonymous reviews of instructors and coaches, and housekeeping.

It is one page served by its own small Cloudflare Worker (`worker.js`). It holds no data
and no secrets: it talks to the club server with the `SUPER_ADMIN_KEY` typed
in at sign-in, kept for that browser tab only.

## Set up

This app needs the main repository,
[IMsoaringInstruct](https://github.com/ihmpartners/IMsoaringInstruct),
checked out beside it (or `SPL_MAIN` set to its folder): the build takes
`corrections.json` from it, and the tests run against its club server, built
content and mobile device app.

```bash
git clone https://github.com/ihmpartners/IMsoaringInstruct
git clone https://github.com/ihmpartners/SPLSuperAdminApp
cd SPLSuperAdminApp
npm install
node build.mjs            # writes public/index.html
npx wrangler deploy       # prints the console's address
```

## A club's join QR code and poster

*Clubs & people → Join QR code & students* (or *Join QR code & requests* for a
course) shows the club's join QR code and **Print a poster**, so a new club
can put its poster up before any of its instructors has the app. The club
server draws both. For a phone's own camera to open the app from the poster,
upload the app under *App version* or set `APP_URL` in the club server's
`wrangler.toml`; otherwise the QR works only when scanned from inside the app.

## API licences

*API licences* issues and manages licences for other organisations' systems
(training organisations, logbook or club software, the BGA) to read pilots'
learning records from the club server's `/api/v2`, read only, as signed
SPL-TDIF files. Issue one only under a signed licence or data sharing
agreement: record its reference, terms version and the purpose it allows,
which clubs' pilots it covers, what it may read (list pilots, read learning
records, include the change history), its dates, an hourly limit and, if
wanted, the addresses it may call from. Pilots under 18 are left out unless
ticked. The licence key is shown once; a licence can hold several keys, so one
can be replaced and the old one withdrawn. Suspend, resume, change, revoke,
and see each licence's access log. The club server's
`/api/v2/openapi.json` describes the API for the licensee's developers.

## Sign-ins with someone's CAA reference

A sign-in issued with a CAA reference that already belongs to someone starts
as a separate person. *Clubs & people* lists them (with a badge on the tab):
join one only when you know it's the same person. The person can also confirm
it in the app, from a sign-in that's already theirs.

## Cloudflare Access

Super-admin access should sit behind Cloudflare Access, so each super admin
signs in with their own account and a second factor:

1. Set `CLUB_SERVER` in `wrangler.toml` to the club server's address and
   deploy. The console's Worker then passes the console's calls on (only
   `/superadmin/*`, `/app` and `/v1/privacy`, with just the key, the Access
   token and the body), so the browser talks only to the console's address,
   and the sign-in screen no longer asks for the server address.
2. Put the console's address behind a Cloudflare Access application allowing
   only the super admins, with two-factor sign-in.
3. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` on the club server, as its
   README describes. It then refuses super-admin calls without a valid
   Access token, and the audit log names who did what.

The console's two libraries (JSZip and PDF.js) are bundled into `public/vendor/`
by `build.mjs`, not loaded from a public CDN, because this page holds the
super-admin key.

## Tests

```bash
npm test                  # Word in/out, PDF reader, card, the console end to end, a new BGA edition
npm run test:bga          # both readers against the real BGA files in IMsoaringInstruct/bga/
```

The console test also needs the mobile device app built in the main repository
(`npm run build` there, which writes `spl-training-record.html`).

| File | What it is |
|---|---|
| `src/index.html` | The console page. |
| `manual-core.cjs` | The manual as rows: Word out and in, three-way comparison. |
| `pdf-extract.cjs` | The BGA manual PDF reader (a port of the Python pipeline). |
| `build.mjs` | Inlines the above into `public/index.html`. |
| `main-repo.mjs` | Where the main repository is (`SPL_MAIN`, or `../IMsoaringInstruct`). |
| `testdata/` | Sample PDFs and cards, and the Python side of the comparison tests. |
