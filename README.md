# Evolve Jobs

**Is this job posting still real?** Give it a Greenhouse, Lever or Ashby link. It asks the employer's own public job-board API whether the posting is still listed, when it was published, whether it has been open 90+ days, how many other openings at that company share its title, and whether the pay is a plain annual base range.

[![Check](https://github.com/anthony-firn/evolve-jobs/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/anthony-firn/evolve-jobs/actions/workflows/check.yml?query=branch%3Amain)

- In the browser: **Check a posting** at [evolvetech.dev/play/evolve-jobs](https://www.evolvetech.dev/play/evolve-jobs/). No account, and none of your searches go through a server of ours.
- From a clone: `node src/cli.js check <job link>` (exit code 2 if the posting is not listed).

[![The live page: search rules, employer board search and the posting check](docs/live-page.png)](https://www.evolvetech.dev/play/evolve-jobs/)

It also searches employer boards and the monthly Hacker News "Who is hiring?" thread against your rules: a pay floor, remote, title and location. It is conservative on purpose. A post whose annual pay it cannot read is shown for review, never counted as a match.

**Status: early.** Posting checks, search and pay reading are tested against recorded API responses. An optional Lever form-filling extension is a prototype. It fills a form and stops for your review; see [Optional: application assistant](#optional-application-assistant).

## Check a posting

It reads only what the employer's API says. It cannot tell whether a company is really hiring.

```sh
node src/cli.js check https://job-boards.greenhouse.io/<company>/jobs/<id>
```

Accepted links: `jobs.lever.co/<company>/<id>`, `boards.greenhouse.io/<company>/jobs/<id>`, `job-boards.greenhouse.io/<company>/jobs/<id>`, `jobs.ashbyhq.com/<company>/<id>` (a trailing `/apply` or `/application` is fine). Company-hosted career pages (`?gh_jid=`), Lever EU and other sites are rejected with a message.

- **Live or not found.** "Not found" means the posting is not in the board's current public listings: closed, filled, unlisted or a wrong link.
- **Posted and updated dates, with the API field each came from.** A date is shown only if the API supplied it; otherwise the tool says so and never estimates one.
  - Lever `createdAt`: when the posting was created. A reposted job is a new posting with a new date.
  - Greenhouse `first_published`: when the job was first published on the board. `updated_at`: the last time the job was changed; any edit counts, and one change can touch many postings on a board at once, so a recent value is not proof of a fresh opening.
  - Ashby `publishedAt`: when the posting was published. Ashby's public API has no last-updated date.
- **Posted pay**, read with the same conservative rules as discovery, **location and remote**, and **how many other open postings at that company have the same title**, counted separately for the same location (several hires, or possibly an evergreen or repeated opening; the listing does not say) and other locations (usually the same role elsewhere).
- **Plain flags:** "Open 90+ days"; "Updated recently but posted long ago" (updated within 14 days, posted 90+ days ago and more than 30 days apart; left out when 25% or more of the board, and at least 3 postings, share the same update day, because that is a board-wide change; the Updated line says so); the same title at the same location; and a pay note. The pay note distinguishes "Pay is posted but not as a plain annual base range" (the API has a pay range that is on-target earnings, commission, hourly and so on), "No pay in the API's pay field" and "No posting date". Pay-transparency rules differ by place; the tool does not check whether one applies and gives no legal advice.
- **Dates are UTC** in both the check and the listing cards, so the same posting shows the same day. Employer text is stripped of terminal control and direction-changing characters before it is printed.

Every listing from Lever, Greenhouse and Ashby also shows its posting age and the field name (hover for what it means). Listings in a file you made yourself keep their dates; listings received from Nostr relays carry none, because a peer could invent them. Region choice, `country`, `excludedTitleTerms` and grouping of country variants are CLI only for now.

**Hide postings older than N days** (search rule `maxAgeDays`, a whole number of days; blank/absent = off, the default): a listing whose API date is older than N days fails with "Posted over N days ago". A listing with no known date is never hidden by it. In the CLI config, set `"maxAgeDays": 90` inside `policy`.

## Search boards

Name each board as `provider:board`, taken from the employer's careers link (`job-boards.greenhouse.io/<board>`, `jobs.ashbyhq.com/<board>`, `jobs.lever.co/<board>`; a bare name means Lever). Discovery uses each provider's public API and needs no key. In the browser, type the boards into the search box. From a clone:

```sh
mkdir -m 700 private
cp config.example.json private/config.json    # set your pay floor, title terms, location rules
chmod 600 private/config.json                 # it can hold your profile; `private/` is git-ignored
node src/cli.js discover greenhouse:employer ashby:employer lever:employer > private/jobs.json
node src/cli.js match                          # reads private/config.json and private/jobs.json
```

- **Pay** counts only when it is unambiguous. Lever and Ashby must say the interval is annual. Greenhouse ranges carry no interval, so only base-salary ranges of 20,000 or more count. On-target earnings, bonus and equity are ignored. Mixed currencies count as unknown. Pay in the description text is read as a fallback and marked `source: "description"`.
- **Remote** comes from Lever's and Ashby's workplace fields and from the posted Greenhouse location ("Remote - USA").
- Hourly, missing and other-currency pay is excluded or shown for review; nothing is converted. Pay is advertised gross annual base pay, not take-home.
- Qualification keywords do not establish eligibility. Read the full posting.

These extra rules are CLI-only for now.

**More search rules** (all optional, in `policy`): `excludedTitleTerms` fails a title that has any of these words or phrases. Title terms match whole words, so `engineer` does not match "Engineering"; end a term with `*` (`engineer*`) to allow longer words. `country: "US"` fails a listing whose places are all outside the United States (for example "Japan" or "Remote - Canada"). `payRegions` picks the pay tier whose label names one of your places when a posting lists several. A state entry (`"CA"` or `"California"`) matches only that state's code and name in a label, never its cities, so it does not pick a tier for "SF, NYC, LA". List metros yourself: `"SF Bay Area"` (SF, San Francisco, Bay Area, Silicon Valley, San Jose), `"Los Angeles"` (LA), `"San Diego"`, `"NYC"`, `"Seattle"`, `"Austin"`, `"Boston"`, `"Denver"`, `"Chicago"`, `"Washington DC"`; for example `["CA", "SF Bay Area"]`. Text after "outside", "excluding" or "except" names no region, nor does a place a label gives as "New York (within the New York City area)" or "Los Angeles CA". "LA" as a state means Louisiana; for Los Angeles list "Los Angeles". Plain "New York" in a list of cities is not the state of NY. If several tiers match, the lowest is used and the result says so; if none matches, the lowest tier in your currency is used and the result says so. Pay is compared only in `currency` (other currencies are shown as "not compared"), and on-target-earnings ranges are never compared with a base-salary floor. Pay written only in the description is read as a fallback and marked `source: "description"`. `match` shows company, title, link, pay with its tier and source, and the posted date; board listings with no readable pay appear under "needs review", and the same posting listed per country is shown once with its `variants`.

## Hacker News "Who is hiring?"

Pull a month of the [Hacker News hiring thread](https://news.ycombinator.com/submitted?id=whoishiring) into the same matching flow. In the browser use **Load Hacker News thread** (month as `YYYY-MM`, blank for the latest). From the terminal:

```sh
node src/cli.js discover-hn 2026-12 > private/hn.json   # stats go to stderr
node src/cli.js match private/config.json private/hn.json
```

The story is found through Algolia and every top-level comment is read from the official Firebase API (Algolia drops some comments). Both allow browser requests, and nothing goes through an EvolveTech server.

- **One comment, one listing.** Company, roles, place, remote flag, apply link or email and posted time come from the pipe-separated first line (`Company | Role | Place | REMOTE | $150k-$190k`). The full text stays on the card ("Read the post"), shown as plain text only; HTML is never rendered. The source link is the comment itself.
- **Pay is read from the first line only,** and only for one annual range in one stated currency (`$150k–$190k`, `€80k–€95k`, `150-190k USD`). A single figure, `up to`, hourly or monthly pay, total compensation or OTE without a base, several ranges (other roles or regions), or no currency count as no pay. Nothing is converted or annualized. A bare `$` is read as USD unless the header names another dollar (CAD, Canada, Australia, Toronto...); letters before the `$` (`NT$`, `MX$`, `S$`, `R$`, `CA$`) mean another currency. Total pay (`TC`, `OTE`, `all-in`, commission) counts only when "base" sits right next to the range. If the header holds any other pay figure, a role qualifier like `(staff)`, or several roles with one range, pay counts as unknown, because one role's range must not be applied to all. Headers are cut at 1,000 characters before parsing.
- **Remote** is claimed only when the place text says remote and nowhere says on-site, hybrid, in person, "mostly" or "remote: no". "ONSITE / REMOTE (US)" and "Remote | ONSITE" are not remote. Where remote is allowed (US only, except some states) is not read; open the post.
- **Posts without pay do not weaken the pay floor.** A post that passes every other rule but names no annual pay appears under **needs review (pay not posted or not read)**, in the browser and in `match` output (`"group"`), never as a match. Pay that was posted but could not be read (several ranges, hourly figures, `/wk` in the header) lands there too, with a note to check it, so a post that does state pay below your floor can also appear there when its pay is unreadable. Only a pay range that was read and is below your floor stays excluded.
- **Old posts are excluded.** Each card shows the posted date; posts older than 45 days (for example an old month typed into the month field) fail with "Posted over 45 days ago". A post without a role in its header has no role to match, so it never matches your title rule.
- **Location:** a post that says `US`, `USA` or `North America` counts as "United States" in a location rule. A post that names no place does not match any location rule; clear the location field to see those.
- **Imported or relayed Hacker News listings are untrusted.** Relays cannot supply them, and an imported file's contact text is shown as plain text, not a link; only a thread you load in this session gets a "First link in the post" link (the first link in the post, often the company homepage).
- **Never applied or shared automatically.** There is no employer form adapter, so Hacker News listings link out; the extension and Node worker refuse them, and **Share matched public listings** and `relay-publish` skip them.
- Comments without a pipe header are kept but flagged "unstructured": nothing is read from them, so they rarely match. Roles are matched on the first-line text, so a post that names its roles only in the body shows "Role not stated". Dead and deleted comments are skipped. Posts are written by strangers and unverified; check the company yourself.
- Loading a thread makes about 200 small requests (eight at a time, a few seconds). `discover-hn` exits 1 and says how many comments failed when any do. Hosts must allow `connect-src 'self' https://api.lever.co https://boards-api.greenhouse.io https://api.ashbyhq.com https://hn.algolia.com https://hacker-news.firebaseio.com wss:`.

## Rank by pay and impact

Pay isn't the only thing a job pays you in. Add an `impact` section to `policy` and Evolve Jobs scores each listing
from -1 (the work does real harm) to +1 (it clearly helps), separately from pay and from how the company treats staff.

- **Vetoes.** Weapons that kill, tobacco and nicotine, oil, gas and coal, gambling and predatory lending are out at any
  salary. `apply` never submits a vetoed listing.
- **Company facts** in a companies file (`private/companies.json` by default) are the real evidence: your own judgment with sources, kept private.
  Postings only hint. Benefits boilerplate is ignored, and a positive category needs two different phrases. A veto
  needs one phrase, so expect the odd false alarm; a company entry with `"clears": ["gambling"]` settles it.
- **Karma-adjusted pay** = pay * (1 + `exchangeRate` * score). At the default 0.25, a +0.8 health-care role at $160K
  ranks above a -0.1 ad-tech role at $180K. Set `exchangeRate` to 0 to rank by pay alone.
- `minScore` (default -0.2) blocks low-impact work; `minWorkplace` (1 to 5, off by default) blocks companies whose
  recorded review rating is lower.

```json
{
  "examplehealth": {"impact": 0.6, "note": "scheduling software for community clinics", "sources": ["https://example.org/about"],
                    "workplace": {"rating": 3.9, "note": "review site, 40 ratings", "asOf": "2026-11-24"}},
  "defenseco": {"categories": ["weapons"], "note": "builds armed drones"}
}
```

```sh
npm run jobs -- rank private/config.json private/jobs.json   # eligible first, by karma-adjusted pay, with reasons
```

Categories, weights and phrases live in `src/impact.js` and can be overridden under `policy.impact.categories`.
Every number is a value judgment. Change them to match yours.

## Run it yourself

The browser app is a static site with a Rust/WASM matching engine. It needs Node.js 22.13+, rustup (it installs the Rust version and WASM target named in `rust-toolchain.toml`), and Python 3:

```sh
git clone https://github.com/anthony-firn/evolve-jobs.git
cd evolve-jobs
rustup toolchain install
npm ci
npm run build
python3 -m http.server 8080 --directory dist/site
```

`dist/site/_headers` carries the content security policy (Netlify or Cloudflare Pages format; set the same header elsewhere). `dist/site/BUILD.json` holds the SHA-256 of the extension ZIP. `THIRD-PARTY-LICENSES.txt` in `dist/site` and `dist/extension` holds the full licence text of each bundled npm package and of the Rust standard library in `matcher.wasm`; `RUST-COPYRIGHT-library.html` beside it is the Rust toolchain's own notice file. The build compiles `matcher.wasm` with the Rust version `rust-toolchain.toml` pins and stops if that toolchain or its notice files are missing. Open http://localhost:8080. Serve `dist/site` from any HTTPS static host with `connect-src 'self' https://api.lever.co https://boards-api.greenhouse.io https://api.ashbyhq.com https://hn.algolia.com https://hacker-news.firebaseio.com wss:` and `script-src 'self' 'wasm-unsafe-eval'`. There are no inline scripts, external fonts or cloud inference. Rules are kept in the browser's localStorage; listings are held in memory until exported. No request is made until you search, load a thread or connect to relays. The sample listing is visibly fictional. The page caches its own assets for offline use after the first load.

## Privacy

- Posting checks and board search go straight from your browser (or terminal) to Greenhouse, Lever and Ashby. Hacker News threads go to Algolia and the official Firebase API.
- Relays are optional and off until you connect; relays you choose see your IP address and your listing requests.
- There is no Evolve Jobs account, database or matching service.
- Optional sharing: **Share matched public listings** (and `relay-publish`) sends up to 25 public listing fields as signed Nostr events to relays you choose, using a session key in the web app (a new key each page load) or, for `relay-publish`, a key kept in `private/relay-key.json` that links everything you publish from that folder over time. It never sends rules, a profile or history, and it stays off until you tick a box confirming what follows. But the listings you share are the ones that matched your private rules, so a relay (or anyone reading it) can infer them: roughly your minimum pay, remote preference, location, role terms and employers of interest, and that someone is job hunting. Listings from one session share a signing key and a posting time, so they can be tied together, and the relay sees your IP address. If that matters, do not share. See [protocol and privacy](docs/protocol.md).

## Optional: application assistant

This part is a prototype, tested only against local fixtures. No real application was submitted during development. It is separate from checking and search, and none of the above needs it.

**What it does.** A Chromium extension (not in a store; build it with `npm run build` and load `dist/extension` unpacked, or download the ZIP from the workspace; unzip it, open `chrome://extensions`, turn on Developer mode, choose Load unpacked, and select the `extension` folder) fills the standard Lever hosted application form from a saved profile, PDF resume and exact-label answers, then stops and shows what the form will send. Evolve Jobs never clicks Submit in review mode. Until you click Fill the form, the page has none of your answers. After that, the employer's page holds them and its scripts can read or send them without your click; only enable employers you trust. The panel first lists every field it would fill and fills only when you click **Fill the form**. It skips fields hidden by common methods (display, visibility, low opacity, zero size, clipping, off-screen, covered by another element, closed `<details>`, `hidden`, `inert`, `aria-hidden`, `content-visibility`), but it cannot detect every trick; a hidden resume file input is still used, as many forms hide it. You submit with the form's own Submit button, or skip it. An optional Node worker (`node src/cli.js apply`, needs `npx playwright install chromium`) fills the form first, then waits for you in a visible browser window. Greenhouse and Ashby listings are search-only; apply to them by hand. Hacker News listings are never applied to.

**What you control.**
- You export an application plan from the workspace, import it into the extension, and enable specific employer boards. Nothing applies to a board you have not enabled.
- **Review is on by default.** Starting the queue (**Start application queue**, or running `apply`) opens one matching application at a time in a tab (or the worker's window). In the extension, a panel lists every answer and the attached file before anything is filled, and again after you click **Fill the form**; the Node worker has no such step and fills first. The panel sits in a closed shadow root and ignores fake click and submit events; a page that really submits the form itself is still recorded as submitted. Evolve Jobs never clicks **Submit application** in review mode; **Skip this job** or closing the tab sends nothing, and the queue moves on. A field covered by a floating placeholder, a full-page overlay such as a cookie wall, or a visually hidden input behind a custom widget is left empty, and a required one stops the attempt. Checkboxes, radio buttons and hidden dropdowns always stop the attempt, whatever their styling. A form waits as long as its tab stays open; the worker waits up to 30 minutes. There is a **Stop queue** button.
- **Submitting without review is a separate opt-in, off by default:** the extension's "Advanced: submit without review" box, or `"autoSubmit": true` under `automation` for the worker. With it on, starting the queue authorizes each matching application to be sent with no further confirmation. Only `true` turns it on; any other value is rejected.
- A daily cap of 1 to 25 attempts per UTC day is required (3 by default in the panel); every attempt counts, including ones that stop early.
- You must tick that your profile and answers are truthful. The profile stays in `chrome.storage.local` (the worker keeps it in a local config file); it goes only to the employer's form. The extension's host permissions are the Lever public API and Lever hosted forms.
- It has no external messaging bridge and opens fresh tabs for enabled employers only. Each job is fetched from the employer again just before its form is opened.
- The worker uses a fresh visible Chromium session; it does not read your personal browser's passwords or cookies.
- It stops on any unknown field, unanswered visible field, consent control, extra document request, CAPTCHA, unexpected URL or unrecognized submit control. It never retries an attempt: interrupted or unconfirmed ones are marked `uncertain`, so check the employer before trying again.
- Duplicate protection is kept in the extension's history (browser) or a local SQLite file (worker). Clearing it, or using a second client for the same search, loses that protection.

Employers may not welcome automated applications, and their terms may restrict them. Check before you enable one. Worker config fields are in `config.example.json`; keep `private/config.json` readable only by you (`chmod 600`), since it holds your profile.

## Development

```sh
rustup toolchain install
npm ci
npx playwright install chromium
npm test
npm run build
```

Tests cover pay reading, location and qualification exclusions, stale data, posting checks, signed events, privacy allowlists, duplicate and daily-cap reservations, form filling and refusal, and the review step (in review mode the extension never clicks Submit; skip and closed tabs send nothing; automatic submit only when opted in). No test sends a real application. Contributions should keep personal data local and say which application forms they support.

Apache 2.0. See [LICENSE](LICENSE).

Support development (optional): Evolve Jobs is free and stays free either way. Support pays for hosting and development time, with no rewards, perks or returns, and it is not tax-deductible. See [evolvetech.dev/support](https://www.evolvetech.dev/support/).
