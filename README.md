# SPLTrack: super-admin console

The super-admin console of IMSOARING SPLTrack: a separate browser app
for the club master manual (Word export and import, folding mobile device edits, new
BGA editions read in the browser), the record card, clubs, BGA courses and people, students,
first solo notifications, AI tasks, privacy and consent, moderation of the
anonymous reviews of instructors and coaches, and housekeeping.

It is one static page served by its own Cloudflare Worker. It holds no data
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
