---
name: verify-in-browser
description: Build and run the app to confirm a change works in a real browser. Serves a production build on a throwaway database, checks each changed page for status, page errors, layout shift, accessibility and placeholder text, then drives the change's own proof steps. Use after any change to a page, component, dialog, stylesheet or UI library, before reporting the change as done.
---

# Verify a change in the browser

Use this after any change a user can see: a page, component, dialog or stylesheet.
Use it also after upgrading a UI library (`@radix-ui/*`, React, Next.js, React Flow, react-hook-form, the editor packages), even when no page changed.

## 1. Start a production server

```bash
scripts/serve-production-build.sh up <port>
```

Pick a free port, and check it first with `ss -ltn` (the script refuses a port already in use).
The script builds the app, creates a new throwaway database on the test Postgres container, seeds it and starts the server.
The container is `tea_postgres_test` (port 5433) unless `TEA_TEST_DB_CONTAINER` names another; the script reads the port from the container, and `down` drops the database from the container that `up` used.
Wait for the `READY` line, and note the URL and the seed password it prints.
Start the test container first if it is not running: `docker compose -f docker-compose.local.yml up -d postgres-test`.

The app refuses a model server on this machine unless its address is allowed, and it cannot save a model key without an encryption key.
To check the Case Assistant or the model settings against a stand-in model, give both when you start the server:

```bash
TEA_MODELS_LOCAL_ADDRESSES=http://127.0.0.1:<model port> TOKEN_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
	scripts/serve-production-build.sh up <port>
```

The stand-in is a small server you write.
For a connection of the "OpenAI-compatible" type it answers `GET /models` and a streamed `POST /chat/completions`.

In the app, signed in as the seed user:

1. Under Settings, Plugins, turn on the Case Assistant.
   The "AI models" block then appears.
2. Add a connection with the same address, with the same host name and port, and a made-up key.
   Another name for the same machine, such as `localhost`, can be saved but is refused on "Test" and in a chat.
   Do not use "Quick setup", which takes a real key for an outside service.
3. Under Jobs, choose that connection and a model for Chat, and press "Save".
4. Open a case, choose "Case assistant" (the robot icon) in the toolbar and send a message.

Stop the stand-in yourself when you have finished: `serve-production-build.sh down` does not stop it.

## 2. Check the changed pages

```bash
SEED_USER_PASSWORD=<printed password> bun run tsx scripts/check-pages.ts --base-url <url> <path> [<path> ...]
```

List every page the change can affect, not only the one you edited.
For a UI-library upgrade, or a change to a shared component or layout, use `--all`.
Each page reports its status, page errors, console errors, layout shift, accessibility violations and placeholder text.
A page fails on a status of 400 or above, any page error, placeholder text, a redirect to the sign-in page, or an accessibility scan that did not run.
A page under `/docs` also fails without a visible `h1` and text in its `.prose` body.
`--all` visits every documentation page, listed from the files under `content/`.
`--write-baseline` refuses to write, exits non-zero and changes nothing when any page's scan did not run or any page did not load properly (no response, a status of 400 or above, a page error, or a redirect to the sign-in page).
Accessibility and layout shift are compared with `.a11y-baseline.json`, which records what each page has today.
The file lists, for each rule, the kinds of failing element, not the elements: repeated elements with the same tag, role and sorted class list (read from the element's full opening tag) are one kind, and for colour contrast a kind is a foreground and background colour pair with the large-text flag.
The raw element counts are reported as `axe.nodeCounts` and are not compared.
A page fails only on a new accessibility rule, a kind that is not in the list for a rule already recorded (the failure reason names it), or layout shift above the baseline plus 0.02 (with 0.1 as the floor).
A rule recorded as a number in place of a list passes any kinds up to that many.
Renaming a class on a listed element makes its kind new, so regenerate the entry.
Each result's `baselineDelta` shows what is new.
The five sign-in pages (`/login`, `/register`, `/forgot-password`, `/reset-password`, `/auth-error`) are checked signed out; every other page is checked signed in as the seed user.
Every page under `/docs` is compared with the shared `/docs` entry, unless the baseline has an entry for that exact path, which is used instead.
The curriculum page `/docs/curriculum/tea-trainee/01-first-sip/exploration` embeds a canvas and has its own entry.
The changelog page has its own entry because it sometimes shifts while loading; do not lower that figure after a run that shows no shift.
The server's database also holds one trashed case with an archived Discover copy, so those pages are measured populated.
If a change deliberately alters a page's accessibility or layout, regenerate the file from a fresh server with the command below (`5433` is the default container's port):

```bash
SEED_USER_PASSWORD=<printed password> DATABASE_URL=postgresql://tea_user:tea_password@localhost:5433/<printed db> bun run tsx scripts/check-pages.ts --base-url <url> --all --write-baseline
```

and include the diff in the change.
A documentation page with a fault of its own needs an entry under its exact path before the run (`{ "violations": {}, "cls": 0 }` is enough), or its fault is written to the shared `/docs` entry and allowed on every documentation page.
A run on a few pages with `--write-baseline` updates only the entries for the pages it checked and leaves every other entry as it was.
With `--all`, it also drops entries that no page file under `app/` can use; a page skipped for lack of sample data keeps its entry.
A recorded layout shift is raised when a run measures more and is otherwise kept; add `--lower-cls` to record lower figures as well.
For docs and other shared or dynamic routes the entry is rewritten from only the pages checked in that run, so rerun the full command above rather than a partial one.
A page is written to its own exact-path entry only when the file already has one; keep the existing entries when regenerating.

## 3. Prove the change itself

The page check shows a page loads cleanly; it does not show the change works.
Write a short Playwright script that performs the change's proof steps against the same server: the click, the saved value, the new text.
Put it in `.tmp/` inside the repository, which is gitignored, and run it with `bun run tsx .tmp/<name>.ts` so it can import `@playwright/test`.
A script outside the repository cannot resolve Playwright.
Attach `page.on("pageerror")` and fail on any error.
Scope locators to the element first (a dialog, a canvas node, a section), then query by role with an exact name.

When the change adds or alters a dialog, card, panel or row, try these states too:

- **Long text in a narrow window.** In each place that shows text from a user, a model or another service, put a value with no spaces, 200 characters long or as long as the field accepts.
  Load the screen 1280 and 390 pixels wide.
  The page does not scroll sideways, all the text can be read or is shortened with an ellipsis on purpose, and a short label beside it, such as an identifier, is still whole.
- **Focus after closing.** Close each dialog or panel in every way it offers, such as Escape, its cancel or close button and confirming, and read `document.activeElement` each time, once the closing animation has ended.
  Focus is on a visible control, or on a heading or labelled region that the code moves it to on purpose, and never on the page body, including when the action removed the button that opened the dialog.

## 4. Stop the server

```bash
scripts/serve-production-build.sh down <port>
```

This stops the server and drops that run's database.

## 5. Report

Report what you ran and what you saw: the pages checked and their results, the proof steps and their outcome.
For any defect, include the exact script or steps that reproduce it, the page, and the expected and actual result.
