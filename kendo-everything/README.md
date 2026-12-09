# Kendo Everything

Taikai and shinsa for one federation, on Cloudflare's free tier: one Worker serves the page and the API, D1 holds the data. Boards are public; organisers and scorers sign in with Google.

The old Google Sheets app (repo root and `apps-script/`) keeps running until this one replaces it.

## Who can do what

| Role | Can |
| --- | --- |
| Public | See every event that isn't a draft, at `/` and `/e/<event>`. No sign-in. |
| Scorer | Enter match results (taikai) or judges' circles and crosses (shinsa), only for events they're assigned to. |
| Organiser | Create, edit and delete any event, make draws, assign scorers. |
| Site admin | All of that, plus add and remove people under Admin > People. |

Site admins in the `ADMIN_EMAILS` secret are always admins, so the first one can sign in before anyone is in the database. Roles are read on every request, so removing someone takes effect at once.

## Sign-in

`/auth/login` sends the browser to Google. Google posts a signed ID token back to `/auth/callback`; the Worker checks it against Google's public keys (signature, audience = our client ID, issuer, expiry, nonce, verified email), looks the email up in `users`, and sets its own signed `HttpOnly` cookie for 12 hours. No Google script runs on the page, and nothing needs a client secret.

Why not Cloudflare Access: Access locks paths at the edge, but here the same pages serve the public, scorers and organisers, and the Worker needs to know who is calling to apply roles anyway. Google sign-in gives that with one tap and no emailed codes.

## Data

- `users` (email, name, role), `events` (one row per taikai or shinsa, with all its data as JSON), `event_scorers`, `audit`.
- Saves are compare-and-set on `events.rev`. If someone else saved first the API answers 409 and the page reloads.
- `src/core.js` is the taikai logic from the old app (pools, knockout, team matches, trials formats), generated from `apps-script/Code.gs` by `scripts/extract-core.sh`. The Worker computes boards from it, so pages stay thin.
- Shinsa (`src/shinsa.js`): panels (grades + judges), candidates, a circle or cross per judge per part. A part passes with a majority of the panel's circles. Whether kata only follows a jitsugi pass is a setting.

## Develop

```sh
cd kendo-everything
npm test       # end-to-end checks with a fake Google and node:sqlite standing in for D1
npm run dev    # local preview at http://localhost:8787 ; /dev-login signs you in as admin (local only)
```

## One-time setup (on a Mac with Node)

1. `npx wrangler@4 login`
2. `npx wrangler@4 d1 create kendo-everything` and put the printed `database_id` into `wrangler.toml`.
3. `npx wrangler@4 deploy` once to get the URL (`https://kendo-everything.<your-subdomain>.workers.dev`).
4. Google sign-in: in Google Cloud Console > APIs & Services > Credentials, create an **OAuth client ID** of type **Web application**. Authorised redirect URI: `https://kendo-everything.<your-subdomain>.workers.dev/auth/callback`. (Set up the OAuth consent screen first if asked: External, app name Kendo Everything.)
5. Secrets (paste each value when asked, never on the command line):
   - `npx wrangler@4 secret put GOOGLE_CLIENT_ID`
   - `npx wrangler@4 secret put SESSION_SECRET` (any long random string, e.g. from `openssl rand -base64 32`)
   - `npx wrangler@4 secret put ADMIN_EMAILS` (comma-separated site admins' Google emails)
6. `npx wrangler@4 d1 migrations apply kendo-everything --remote`

## Automatic deploys

The **Kendo Everything** action tests every change. On `main` it also applies new migrations and deploys, once these repository secrets exist:

- `CLOUDFLARE_API_TOKEN`: Cloudflare dashboard > My Profile > API Tokens > Create Token > "Edit Cloudflare Workers" template, plus Account > D1 > Edit.
- `CLOUDFLARE_ACCOUNT_ID`: shown on the Workers & Pages overview page.

Until then it skips the deploy step with a notice.
