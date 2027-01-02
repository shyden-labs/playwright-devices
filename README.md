# Playwright Devices

[![Shyden's coding progress](https://shyden-labs.github.io/hands-on/card.svg)](https://progress.shyden.co.uk)

Research into running one unchanged Playwright test on real phones, their simulators and
emulators, and desktop browsers, with real input.

**Progress:** [Playwright Devices progress page](https://claude.ai/artifact/A7uCrNS5QTmstQ3SCGU2ES),
updated at the end of every work session.

This repository started from the Shyden Labs repo template: CI and repository settings were
in place from day one (shyden-labs/repo-template#149).

## What is here

| File | What it does |
| --- | --- |
| `.github/workflows/pull-request.yml`, `daily.yml`, `release-library.yml`, `.github/workflows/actions.lock` | The entry workflows: each job calls repo-template's workflows at one release, v0.4.3, by its commit SHA, and Dependabot moves them to each new release (shyden-labs/repo-template#361, shyden-labs/playwright-devices#146; how: repo-template's [`docs/adopting.md`](https://github.com/shyden-labs/repo-template/blob/v0.4.3/docs/adopting.md)). Every pull request runs build, format, lint, typecheck, unit tests with coverage, integration tests, dependency review, the title rule, the workflow checks and SonarCloud. A `v*` tag runs `release-library.yml`, which calls the template's: the release gate (merged from a green pull request, with Shyden's device sign-off), the attested build, and a staged npm publish that Shyden approves on npmjs.com with 2FA. |
| `.github/dependabot.yml` | Version updates for npm, GitHub Actions and the Node pin, against `main`; patch and minor updates merge themselves when green. |
| `scripts/cli.ts`, `scripts/tools.ts`, `scripts/repo-setup.ts`, `scripts/dependabot-update.ts`, `scripts/release-notes.ts`, `scripts/device-signoff.ts` | The scripts a session runs by hand on the laptop, copied from the release the workflows call; the workflows find the template's own scripts themselves. |
| `tsconfig.json`, `eslint.config.js` (from `@shyden-labs/eslint-config`), `package.json` `prettier`, `.husky/pre-commit` | Strict typecheck, lint and format; before each commit, husky's hook formats and lints the staged files only (lint-staged). |
| `docker/node/Dockerfile` | CI's one exact Node version (`FROM node:<major>.<minor>.<patch>`, then `USER node` so it never runs as root), bumped by Dependabot as a pull request of its own (shyden-labs/repo-template#143). |
| `scripts/board-*.ts`, `scripts/file-story.ts`, `.github/ISSUE_TEMPLATE/story.yml`, `docs/project-board.md` | The project board: filing stories, Estimate and Priority fields, the next ticket, progress, and orphaned In Progress tickets. |
| `tests/unit/licences.test.ts`, `tests/unit/licences.ts` | Every package in `package-lock.json` has a licence the global rule accepts: permissive if shipped, LGPL or MPL also allowed for build and test tools, GPL, AGPL, SSPL and unknown refused (shyden-labs/repo-template#169). |
| `package.json` `overrides` | `minimatch` held at 11.0.3, past its ReDoS advisory GHSA-g3hv-75wg-m249, until eslint and typescript-eslint accept minimatch 11 themselves; then remove it (shyden-labs/repo-template#154). |
| `LICENSE`, `NOTICE` | Apache-2.0, the ASF's text verbatim in `LICENSE`; the copyright line in `NOTICE`, as the ASF advises (shyden-labs/repo-template#147). |

## Desktop browsers

`src/desktop/browsers.ts` (`@shyden-labs/playwright-devices/desktop` once installed, below) gives every project the same desktop browsers as Playwright projects (shyden-labs/playwright-devices#17): `chromium`, `chrome` (Google Chrome, the `chrome` channel), `firefox`, `webkit` and `msedge` (Microsoft Edge, the `msedge` channel). Each is a real desktop browser: no phone emulation, no touch. A project imports it into its `playwright.config.ts`:

```ts
import { defineConfig } from '@playwright/test';
import { desktopProjects } from '@shyden-labs/playwright-devices/desktop';

export default defineConfig({
  forbidOnly: true,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/desktop-report.json' }]],
  projects: desktopProjects(), // or a declared few, e.g. desktopProjects(['chromium', 'chrome', 'msedge'])
});
```

`playwright.config.ts` is this sample, run on every pull request by the `browsers` job (Chromium, Chrome, Firefox, Edge) and the `browsers-webkit` job (WebKit on macOS). The same names form the desktop group of the one-suite checks: `desktopGroup()` (or `desktopGroup(['chromium', 'chrome', 'msedge'])` for a declared few) is the `groups` value `checkOneSuite` takes, and on the CLI it is `--group desktop=chromium,chrome,firefox,webkit,msedge`. An unknown or repeated browser name is refused, naming it. A browser that cannot start fails the run, naming it and why (Playwright's launch error), and is never dropped from the group: the checks report it as having run no tests. Install the browsers with `npx playwright install --with-deps chromium chrome firefox webkit msedge`.

## Real phones

`@shyden-labs/playwright-devices/phones` runs a project's own Playwright tests on a real iPhone (Safari) and a real Android phone (Chrome, by two routes), with every tap and key sent by the phone itself (shyden-labs/playwright-devices#54). The simulators and emulators are still being measured (shyden-labs/playwright-devices#7, shyden-labs/playwright-devices#38) and are not part of this entry point yet.

The phone opens the project's pages over the Wi-Fi, so the project serves them on this Mac's LAN address: `lanBaseURL(port)` gives that address. A `playwright.config.ts`:

```ts
import { defineConfig } from '@playwright/test';
import { lanBaseURL, phoneProjects } from '@shyden-labs/playwright-devices/phones';

export default defineConfig({
  workers: 1, // one phone, one test at a time
  retries: 0,
  use: { baseURL: lanBaseURL(4173) },
  webServer: { command: 'npm run preview -- --host 0.0.0.0 --port 4173', port: 4173 },
  projects: phoneProjects(), // iphone, android-cdp, android-playwright; or a declared few
});
```

Make the phone projects with `phoneProjects()`: each one sets the `devicePage` option to the connected phone's page, so a phone run neither needs nor launches a desktop browser (shyden-labs/playwright-devices#157). A phone project written by hand would launch the config's desktop browser first.

On Android, Chrome refuses a page from a private LAN address (such as `lanBaseURL()`'s) unless the person allows local network access, which a run cannot do. So when `baseURL` is one, both Android routes open the project's pages at `http://localhost:<port>` through `adb reverse`, and remove the reverse when the test ends (shyden-labs/playwright-devices#169). Serve the project on every address (`0.0.0.0`, as Vite's `--host` does), not only the LAN address: a server that does not answer on this Mac's loopback is refused by name before the phone is touched. Any other `baseURL`, such as a made-up origin served through `page.route`, is left as it is. The iPhone keeps the LAN address.

On the iPhone, Safari can slide a banner over the page a few seconds after it loads (its "Try Adaptive Dark Mode" offer), which takes a tap or the keyboard. Before each real tap, key or swipe the run answers it the way a person would, with its "Not Now" button, found by Safari's own id, never a page label (shyden-labs/playwright-devices#170).

A test takes `test` and `expect` from the same entry point:

```ts
import { expect, test } from '@shyden-labs/playwright-devices/phones';

test('a brief is attached', async ({ page, nativeChooseFile }) => {
  await page.goto('/contact');
  await page.getByRole('button', { name: 'Attach a file' }).click(); // a real tap
  await nativeChooseFile(); // the phone's own file picker
  await expect(page.getByText('device-journey.txt')).toBeVisible();
});
```

`click` and `tap` on a locator become a real tap at its place on the screen, first dragging the page by finger until the target shows when it is off the screen or under the keyboard. `page.mouse.click(x, y)` and `page.touchscreen.tap(x, y)` become one real tap at that point of what shows (Playwright's own viewport coordinates); a point outside what shows fails naming it and the phone, and so do a right, double or held click, which one finger tap cannot make. `page.keyboard.type` becomes real keys, and `pressSequentially(text)` taps the field and types the text. `check()`, `uncheck()` and `setChecked()` tap a box once, only when it is not already so, and fail by name if the tap did not change it. `keyboard.press(key)`, and `press(key)` on a locator that already has focus, press the phone's own key: Enter, Space and single letters on both phones, and Escape on Android too (the iPhone's keyboard has no Escape key); Tab, which neither on-screen keyboard has, and any other key fail by name. `nativeChoose(option)`, `nativeChooseFile()` and `nativeChoosePhoto()` work the phone's own pickers, and `fingerScroll()` swipes with one finger. `page.setViewportSize(size)` fails at once, naming the phone and its own width in CSS pixels, since a real phone cannot change its width; on the desktop browsers it stays Playwright's own. Every read and assertion goes to the real page. Input that is not routed yet (`fill`, `hover`, `selectOption`, `setInputFiles` and the like) fails with `not routed to real input yet: <method>` and never falls back to synthetic events. The pickers offer the files in `phoneFiles` (`test.use({ phoneFiles: { document, photo } })`, absolute paths), by default a small text file and photo shipped with the package. On the iPhone, `nativeChoosePhoto` picks the Photo Library's first photo, so `photo` is used on Android only. The one-suite group for these projects is `phoneGroup()`.

These calls are Playwright's own and work the same on the phones, measured on a real iPhone Air and a real OnePlus (shyden-labs/playwright-devices#156):

| Call | `iphone` | `android-cdp` | `android-playwright` |
| --- | --- | --- | --- |
| `page.route`: `abort`, `fulfill`, `continue` | Works | Works | Works |
| `page.addInitScript`, with an argument, before the page's own scripts | Works | Works | Works |
| `page.on('pageerror')` | Works | Works | Works |
| `page.clock.setFixedTime` | Works | Works | Works |
| `page.emulateMedia`: `colorScheme`, `reducedMotion`, `contrast`, `media` (shyden-labs/playwright-devices#120) | Works | Works | Works |
| `page.emulateMedia`: `forcedColors: 'active'` | Fails at once, naming the setting and the phone: Safari ignores it | Works | Works |

On a phone project the test's `context` and `browser` are not the phone's, so anything asked of them fails at once by name, such as `not routed to the phone yet: context.addCookies` (shyden-labs/playwright-devices#132) or `not routed to the phone yet: browser.newPage` (shyden-labs/playwright-devices#207). `browser.newContext()` still answers, as Playwright itself calls it, but the context it gives refuses pages, cookies and the rest in the same way. On a desktop project both are Playwright's own.

On the iPhone, Safari asks for a named `http://` host over `https://` first, so a route that serves a page at a made-up host must match both schemes. Moving between two sites there can also hang `page.goto` (shyden-labs/playwright-devices#193).

A test can open more tabs, act on each with real input and close them, in Playwright's own words (shyden-labs/playwright-devices#158):

```ts
const opening = page.waitForEvent('popup'); // or page.on('popup', ...)
await page.getByRole('link', { name: 'Open a second tab' }).tap();
const second = await opening; // a page on real input, like `page`
await second.getByRole('button', { name: 'Sign out' }).tap();
await page.bringToFront(); // before touching the first tab again
await second.close();
```

| Target | How a tab opens, comes to the front and closes | What differs |
| --- | --- | --- |
| `iphone` | A tap on a link or a button opens it; `bringToFront()` taps Safari's own tab button, then the tab; `close()` closes it from its page | `document.visibilityState` is true to what shows |
| `android-cdp`, `android-playwright` | The tap opens it; Playwright's own `bringToFront()` and `close()` do the rest | Chrome reports every tab as visible, also one behind another, so a test cannot read from `document.visibilityState` which tab shows |
| Desktop browsers | Playwright's own popups and tabs | |

A phone's finger reaches only the tab in front. So a tap or a key on a page whose tab is behind another fails before it touches the screen, saying to call `bringToFront()` first; `fingerScroll()` and the native pickers belong to no page and act on the tab that shows. Every tab a test opened is closed when it ends, also one it never waited for, and the test fails naming a tab the browser will not close.

Run the tests through `playwright-devices start`, which starts the phone's side, runs the command, and stops everything it started, whether the tests pass, fail or are stopped with Ctrl-C:

```sh
npx playwright-devices start iphone <udid> -- npx playwright test --project iphone
npx playwright-devices start android <serial> -- npx playwright test --project android-cdp
```

A phone project run without `start`, or under `start` for the other phone, fails at once, naming both.

The same spec also runs on the desktop browsers (shyden-labs/playwright-devices#68): list `...desktopProjects()` beside `...phoneProjects()` in one config, and every test, file and total stays the same across both groups. On a desktop project nothing is connected and no `start` is needed. `page` is Playwright's own page, whose input is already real there, and a `tap` on a locator is a click (a desktop browser has no touch). Each phone step becomes its desktop equivalent:

- `nativeChooseFile()` and `nativeChoosePhoto()` set `phoneFiles`' document or photo in the file chooser that the test's previous click opened, waiting up to 60 s for it to open.
- `nativeChoose(option)` moves through the focused `<select>` with the arrow keys, then presses Enter.
- `fingerScroll()` turns the mouse wheel over the middle of the page.

Each phone project also gets Playwright's own page, unused there: one headless browser per worker (0.3 to 1.6 s to start and about 200 MB of memory) and 0.13 to 0.2 s per test, measured on the Mac that drives the phones, 27 November 2026.

### Setting up the Mac once

- Xcode, and from Homebrew `libimobiledevice` (`iproxy`, `idevice_id`) and `ios-webkit-debug-proxy`.
- The port rule in `mac-setup/`: `ios_webkit_debug_proxy` listens on every network address, and the rule keeps its ports to this Mac. Copy `mac-setup/pf.shyden.conf` to `/etc/` and `mac-setup/uk.co.shyden.pf.plist` to `/Library/LaunchDaemons/`, then load it with `sudo launchctl bootstrap system /Library/LaunchDaemons/uk.co.shyden.pf.plist`. `start iphone` refuses to run without it.
- WebDriverAgent, built and signed once for the iPhone from a WebDriverAgent checkout (Appium's `appium-webdriveragent`), with an Apple development team and a provisioning profile that covers the bundle id given:

  ```sh
  npx playwright-devices setup iphone <udid> --team <team id> --profile "<profile name>" --bundle <bundle id> --wda-source <checkout>
  ```

  The build lives in `~/Library/Caches/playwright-devices/wda` (or `PLAYWRIGHT_DEVICES_WDA_DIR`), with one log per launch in its `logs/` folder.

### Setting up the phones

- iPhone: Developer Mode on, this Mac trusted, Settings > Developer > Enable UI Automation on, and the phone unlocked for the run.
- Android phone: developer options and USB debugging on, this Mac allowed, and for the `android-playwright` route, Chrome chosen in developer options > Select debug app with "Wait for debugger" off.

### What a run puts on a phone, and what removes it

Every run removes what it put on a phone when it ends, whether it passes, fails or is stopped with Ctrl-C or SIGTERM to `playwright-devices start` (shyden-labs/playwright-devices#73). After Ctrl-C, Playwright cuts a test's own teardown at its first wait, so the Android cleanup runs in `start`, outside the test process: the session lists each file it puts on the phone in a file `start` names (`PLAYWRIGHT_DEVICES_CLEANUP_LIST`), and `start` removes everything on that list after the test command ends, and again before the next run starts if a crash left a list behind. Nothing else on the phone is touched: no browser data is cleared.

| Phone | What the run puts there | What removes it |
| --- | --- | --- |
| iPhone | The WebDriverAgent runner app, and the document copied into it for the file picker | `start` uninstalls the runner when the run ends, and also when a start fails after installing it |
| iPhone | Its own Safari tab | The next run closes every Safari tab before it opens its own (shyden-labs/playwright-devices#76) |
| iOS Simulator (`IOS_SIMULATOR=1`) | The document copied into the runner's Documents for the file picker | The session removes it when the test ends, even when Safari will not close; a copy that Ctrl-C or a crash left behind is replaced by the next run's copy, which has the same name |
| Android | The document in `/sdcard/Download` and the photo in `/sdcard/Pictures`, each indexed for the pickers | Listed before they are pushed; the session deletes both when the test ends, and `start` deletes whatever is still listed, updating the index |
| Android | `/data/local/tmp/dalvik-cache`, made by `uiautomator`, which reads the pickers | `start` removes it before and after every run |
| Android | `/data/local/tmp/chrome-command-line` and the DevTools port forward (CDP route) | Removed when Chrome is stopped; `start` removes the file before and after every run |
| Android | Playwright's two driver apps (`android-playwright` route) | Uninstalled when the route disconnects, and by `start` if still installed |

## Installing it in a project

The one-suite checks (shyden-labs/playwright-devices#16) and the desktop browsers are published to npm as `@shyden-labs/playwright-devices`, compiled to JavaScript with their types.

1. `npm install --save-dev --save-exact @shyden-labs/playwright-devices`. It needs `@playwright/test` 1.65.1 or later in the project, and runs no install script.
2. Count each test's assertions per target with the reporter, next to the JSON reporter: `reporter: [['json'], ['@shyden-labs/playwright-devices/assertion-counter', { outputFile: '<target>-assertions.json', unnamedTarget: '<target>' }]]` (`unnamedTarget` names a run whose project has no name, such as a device run).
3. Name the test and step a stopped run hung on: Playwright's `list` reporter prints no line as a test or step starts when its output is not a terminal, as on CI, so add the started-lines reporter beside it: `reporter: [['list'], ['@shyden-labs/playwright-devices/started-lines']]`. It writes `started: <test>` and `started step: <test> › <step>` as each begins (`test.step` steps only) (shyden-labs/playwright-devices#247).
4. Check the runs: `npx one-suite --group phones=<targets> --group desktop=<targets> --list <list.json>[=<target>] --report <report.json>[=<target>] --assertions <assertions.json>`. It prints one total per target and every problem, and exits 1 on any problem. Write the `--list` JSON outside any folder the run empties when it starts (such as Playwright's `outputDir`, or one a global setup clears): it is written before the run, so the run would delete it before `one-suite` reads it.
   Each test is named by its spec file's path from the folder `one-suite` runs in (the repository), read from each report's `config.rootDir`, so configs that keep their tests in different folders still name a test alike. A report written in another checkout (a container, another machine) names that checkout's paths, so `one-suite` finds the report's `config.configFile` here by the longest ending of its path and names the tests from there; if the config file is not found, it fails naming the report (shyden-labs/playwright-devices#93). The assertion counter names tests the same way. A report with no `config.rootDir` keeps the names its own config gives, and `one-suite` says so (shyden-labs/playwright-devices#85).
   A test that runs in one group only carries that group's tag (`@phones`, `@desktop`) and a `group-only` annotation giving the reason. The reason must name an input or feature that differs by device, one of these words (whole words, any case; `*` takes any ending): keyboard, key press, shortcut, mouse, wheel, hover, pointer, cursor, touch, tap, swipe, pinch, finger, orientation, rotat\*, portrait, landscape, fullscreen, full screen, file picker, download, back button, back key, safe area, notch, vibrat\*, camera, print\*. So "flaky on the laptop" excuses nothing (Shyden's ruling, 2026-11-29; shyden-labs/playwright-devices#88).
5. In code: `import { checkOneSuite, repoFolder, testsByTarget } from '@shyden-labs/playwright-devices'`, and `desktopProjects` and `desktopGroup` from `@shyden-labs/playwright-devices/desktop`. Name each report's tests from the repository, as the assertion counter does: `testsByTarget(report, target, repoFolder(process.cwd(), report.config.rootDir))`. Without the folder, a config that keeps its tests in a subfolder names them `golden-log.spec.ts` where the counter writes `tests/e2e/golden-log.spec.ts`, and every test fails with `counted no assertions` (shyden-labs/playwright-devices#109).

### Publishing a version

Publishing is paused while this repository moves to repo-template's CI (shyden-labs/playwright-devices#146): the old `publish.yml` is removed, and releases will go through the template's `release-library.yml`, published to npm by trusted publishing once Shyden approves on npmjs.com with 2FA.

## The rules

1. **Actions are locked by GitHub's workflow lockfile**: workflows name each action's exact version tag, and `.github/workflows/actions.lock` (`gh actions-lock`) holds the commits; the repository's "Require lockfile" policy refuses a workflow missing from it.
2. **Dependabot covers every ecosystem and `github-actions`, against `main`.**
3. **One branch, `main`**: nothing reaches it but a squash-merged pull request whose required checks pass, and a merge never publishes.
4. **Warnings are build failures**: a vite or node warning fails the unit run.
5. **A unit test runs in under 1 s and starts no process and opens no connection** (`tests/setup/unit-refusal.ts`).
6. **Comments and docs cite issues in full**, as `owner/repo#N`, never a bare `#N` (`tests/unit/issue-refs.test.ts`; shyden-labs/repo-template#146). A repository made from this template copies every file, so a template reference such as `shyden-labs/repo-template#115` keeps pointing at the template's issue, and the new repository cites its own issues the same way. Test titles and messages are strings and are left as they are.

## Using it

This repository follows repo-template's [`docs/adopting.md`](https://github.com/shyden-labs/repo-template/blob/v0.4.3/docs/adopting.md): its setup is `node scripts/repo-setup.ts <owner/repo> --kind starter --release-app <app id> --check <context>=<app id> ...`, run by the operator, plus the "Require lockfile" Actions policy by hand. Set up the project board as `docs/project-board.md` describes.
