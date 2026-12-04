# Taikai Time

A live board and scoring tools for a kendo shiai, run from a Google Sheet.

- **The board** (`index.html`) is a plain web page, hosted here with GitHub Pages. It reads the sheet directly every 15 seconds, so the sheet must be shared as "Anyone with the link: Viewer".
- **The admin app** lives in Google Apps Script (`apps-script/`). It is deployed for "Only myself", so only your Google account can score. There is no admin code.

## Set up

1. Upload `apps-script/Shiai_template.xlsx` to Google Drive and open it with Google Sheets (File > Save as Google Sheets).
2. In the sheet, go to Extensions > Apps Script. Replace `Code.gs` with `apps-script/Code.gs`. Add an HTML file named `Admin` with `apps-script/Admin.html`. Save. (Later updates can be automatic, see below.)
3. Reload the sheet and run **Shiai > Set up sheets**. Allow the permissions.
4. Deploy > New deployment > Web app. Execute as *Me*, Who has access *Only myself*. The `/exec` link is the admin app.
5. Share the sheet: Share > General access > *Anyone with the link* > *Viewer*.
6. Run **Shiai > Update public board** once. The Board tab then updates itself whenever a score changes. Don't type in it.
7. Paste the sheet's link into `config.js` here, between the quotes. The board now shows the real scores.

## Automatic deploys

Once the one-time steps below are done, every push to `main` that changes `apps-script/` updates the admin app by itself (the **Deploy admin app** action). It pushes `Code.gs` and `Admin.html` to the Apps Script project and puts a new version on the existing web app deployment, so the `/exec` link stays the same and access stays *Only myself*. You can also run it by hand from the Actions tab.

One-time setup:

1. Turn on the Apps Script API for your Google account: https://script.google.com/home/usersettings
2. On your computer (needs Node.js), run `npx @google/clasp@2.4.2 login` and sign in with the Google account that owns the sheet. This writes `~/.clasprc.json`. Use this exact version so the file matches the action.
3. Find the script ID: open the sheet, Extensions > Apps Script, then Project Settings (gear icon) > IDs > Script ID.
4. In GitHub, go to Settings > Secrets and variables > Actions > New repository secret, and add:
   - `SCRIPT_ID`: the script ID from step 3.
   - `CLASPRC_JSON`: the whole contents of `~/.clasprc.json` from step 2.
5. Go to Actions > Deploy admin app > Run workflow to check it works.

`~/.clasprc.json` lets anyone who has it edit your Apps Script projects, so keep it out of the repo and only paste it into the secret. If the action ever says the login expired, repeat step 2 and update the secret.

Without the action, update by hand: paste the files in, then Deploy > Manage deployments > Edit > New version. The link stays the same.

Only the account that deployed the web app can score. For more scorers, sign in to that account on the scoring laptop, or redeploy with Who has access *Anyone with a Google account* and share the sheet with them as Editor.

The board never shows demo data. Until `config.js` has a sheet link, it says it is not connected yet.

## More than one taikai

Each taikai has its own Google Sheet. The home sheet (the one this script is bound to) has a **Taikai** tab listing them all: Slug, Name, Date, Sheet ID, Board tab, Format. A blank Sheet ID means the home sheet.

- Admin app: pick the taikai at the top, or open `/exec?t=<slug>`. Settings > New taikai makes a new sheet in your Drive and adds it to the list.
- Board: `https://blcoskey.github.io/taikai-time/?t=<slug>`. With no `?t=` it shows the list. Every taikai's board data is written to a `Board <slug>` tab on the home sheet, so only the home sheet needs to be shared.

## National team trials

New taikai with format *National team trials* gets two competitions:

- **Men** (Format: Shadow pool): the draw makes the whole tournament: pools, the 3rd places pool (pool 3rd places, round robin), the shadow pool (pool 2nds plus the 3rd places pool winner: semis, 3rd place, final) and the semi-finals (pool winners plus the shadow pool winner), 3rd place and final. Names fill in as results come in. Ties at 1st, 2nd or 3rd in a pool need a play-off.
- **Ladies** (Format: Ghost matches): one round robin, then ghost matches by round robin place: 1st v Men pool A 3rd, 2nd v Men pool B 3rd, 3rd v Men pool A 4th, 4th v Men pool B 4th (make the men's draw first). Ghost matches count in the ladies' standings like round robin fights.

**Shinpan who also fight**: when anyone on the Shinpan tab is also entered in a competition, every competition runs on one court in one order: pools (one men's fight, one ladies' fight, in turn), then ghost matches, then the men's knockout. The Score tab numbers fights in that order and shows what's next on the court. Each match gets the three highest-weighted shinpan who are free, shushin first. Someone who fights isn't used for the 2 matches before their fight (to put on bogu) or the 2 after it. The shinpan for fights still to come are redone each time a result is saved, so knockout names count as they fill in. If fewer than three are free, the empty seat is left for you to fill.

**Schedule**: edit it in the admin app (Settings > Schedule). It's an ordered list of events (Arrive, Warm up, Lunch, anything you name, each with its minutes) and the competitions. Each item starts when the one before ends; the first needs a time, and any other item can have a time meaning *not before then*. Competitions last as long as their fights (Minutes per fight) and the times move on the day as fights finish. Drag the ⠿ handle, or use ↑ ↓, to change the order, then Save schedule. Competitions run one after the other in schedule order, and when shinpan also fight the court numbering and shinpan follow that order. Ladies' ghost matches always come after the men's pools. Sheets in the older layout (an Arrive and a Start time) keep working until the schedule is saved from the editor.

**Men, 2 pools of 4 (Qualify per pool 4)**: crossed quarter-finals (A1 v B4, B2 v A3, B1 v A4, A2 v B3), then the **shadow pool** (the four quarter-final losers, one round robin), then semi-finals, 3rd place and final. The men end with a full ranking: 1st to 4th from the final and 3rd place fight, 5th to 8th from the shadow pool, then anyone who didn't reach the quarter-finals by pool place and points. A tie in the shadow pool needs a play-off. The ranking shows on the board, in admin and on the Men Standings tab.

In every pool, nobody fights more than two fights in a row.

**Edit fights** (admin app, Pools tab, individual competitions): drag a fight (⠿) or use ↑ ↓ to change the order, ⇄ swaps red and white, and dragging one name onto another (same fight or any other) swaps the two players, name and colour. On a phone, tap one name then the other. Fights with scores keep their fighters, and fights fed from other results keep their sources. It warns when someone fights 3 in a row or a pool's round robin no longer adds up, and won't save a fight against yourself or with someone from another pool. Saving redoes the shinpan for the fights still to come; the schedule follows by itself.

**Ranking and Stats tabs** (board, every competition): Ranking lists everyone from the start with wins, draws, losses, matches and ippon, ordered by how far they got; places fill in as each stage is decided (men: the trials ranking; ladies: round robin places). Stats appears once every fight is done: most men, kote, dou and tsuki, most ippon, most variety and most fancy (any tsuki first, then most tsuki, dou, kote). Only a competition's own entrants count, so the men's side of the ladies' ghost matches counts nowhere, while the ladies' side counts for them.

Pools > **Add fights by hand** adds a pool, a knockout or single fights (names, or A1, B3, TP1, W:SF1, L:SF1) for anything the numbers on the day need. Any added stage can be removed while it has no scores. Entries & draw > **Clear pools and fights** empties a competition so its draw can be made again.
