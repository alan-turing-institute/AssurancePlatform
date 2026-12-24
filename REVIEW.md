# Review checklist

This file lists what a reviewer checks on every pull request to this repository.
It adds to `AGENTS.md`, which holds the conventions, so read that first.
Style the linter enforces is not a review finding.

Each rule below guards against a kind of defect that the automatic checks can miss.
For each finding, give the file and line, the problem, why it matters, and a fix or a script that shows it.
Judge what the change adds or alters; code that already broke a rule is not a finding on it.

Most rules can be checked by reading the diff.
Rules marked **(run)** need a test, CI or command result, so ask the author for the evidence or run it yourself.

## 1. Authorisation on every data path

- Every route, action or service that reads or changes a resource checks the actor's permission on that specific resource before any side effect.
  Parsing a body, storing a file or writing a row before the check is a defect, even if the check later fails.
- A resource referenced by ID inside a request body (a cited element, a linked case, an uploaded file) is checked as belonging to the resource the caller has access to.
  Checking only the outer case is not enough.
- A missing resource and an inaccessible one return the same status and the same body.
- A new or changed secured operation has integration tests for owner, direct permission levels, team permission, no permission, unauthenticated and missing resource.
  A missing test for any of these is a finding.

## 2. Data leaving the system

- Anything copied into a snapshot, export, public page, log entry or test report uses an explicit list of fields, not the whole object.
  Check for user-written text, email addresses, internal IDs and private case names passing through.
- Tests and fixtures never type or print real credentials.
  Use obvious placeholders, or the seed password read from the environment.
  Playwright's failure artefacts record typed form values.
  CI strips traces and error context before uploading artefacts, but that is a backstop, not a reason to relax this rule.
- Error messages returned to clients do not reveal whether a resource exists or who owns it.
- An outside service's failure (a model provider, a sign-in provider, file storage, email) is logged by its error class and its status or code, never by its message and never as the whole error object.
  The message is the service's own text, and it can quote a key, an address or a person's data.
- Text written by a user or a model is drawn as plain text, or through the shared rendering settings in `lib/plugins/assistant/reply-markdown.ts`.
  For a new renderer, or a new plugin in that one, check each step that runs after the sanitiser (diagrams, formulae, code) for requests to other sites, raw HTML and links that open without confirmation, and ask for a test with hostile input for each.
  A field that holds an address, such as an evidence node's sources, is the exception and may be drawn as a link.
  Check that the link opens in a new tab with `rel="noopener noreferrer"`, and that a `javascript:` address does not run when it is pressed.

## 3. Values that are validated but not saved

- When a schema accepts a new field, trace it through every hand-written object or allowlist between validation and the database write.
  Schema acceptance does not prove persistence.
- In forms, check that new controls forward `ref` and are registered, so focus and validation reach them.
- Saving a form that edits stored data leaves unchanged every stored value it does not show or cannot offer as a choice.
  A test loads such a value, saves without an edit and finds the stored data the same.
  Where Save stays disabled until something changes, the test changes one unrelated field first and finds the rest the same.
- A number or duration that comes from outside TEA and is used in date arithmetic has an upper limit in its schema, and a test at the limit and just above it.

## 4. Database transactions and queries

- Inside `prisma.$transaction(async (tx) => ...)`, every query goes through `tx`, never the global client.
- A caught error inside a transaction leaves Postgres in an aborted state.
  Retrying inside the same transaction needs a savepoint, not only a JavaScript `try`/`catch`.
- A foreign-key or unique-constraint failure inside a transaction must produce a clear error, not a generic rollback.
- A new or re-pointed foreign key has an index that begins with its column.
  Postgres does not index a foreign key by itself, and without one each delete of the referenced row reads the whole table.
- For a new query that runs for every request, session or batch on a table that grows, the pull request names the index the query uses.
  Ask for the `EXPLAIN` output, taken on a table of realistic size or with `enable_seqscan` off **(run)**: on a small table Postgres often reads the whole table even when an index exists.
  In the plan, a column the index looks up is listed under `Index Cond`; a column under `Filter` is checked row by row.

## 5. Tests that can fail

- **(run)** Every test for a failure path fails against the code before the change.
  Ask for the evidence when it is not obvious.
- Watch for three patterns that pass without testing anything:
  - a spy on the global Prisma client, which a transaction bypasses
  - a malformed-input fixture that trips an earlier check than the one under test
  - a jsdom test of native browser behaviour (focus, key capture, outside-click dismissal), which jsdom does not reproduce
- Browser behaviour that jsdom cannot reproduce needs a Playwright test or a recorded browser check.
- A new error a service returns (a new failure case or message) has a test that exercises the route or action that delivers it, not only the service.
  Check the status code and the body the client actually gets; a service-level test alone can pass while the route maps the error to the wrong status or drops it.
- A panel that loads data shows a failed load as a failure, not as an empty list or a "none" message.
  A test makes the request fail, once with a refused answer and once with a network error, and checks what the panel says.
- Clean-up that deletes by a value read from a response checks the value first.
  `deleteMany` with an undefined id deletes every row.

## 6. Canvas accessibility and end-to-end locators

- React Flow node wrappers have `role="button"` and no label of their own, so their accessible name is the text of everything inside them.
  Adding or changing an `aria-label` or visible text inside a node changes the wrapper's name too.
- End-to-end locators on the canvas or in dialogs are scoped first (to the node, dialog or section), then queried by role with an exact name.
  Unscoped `getByText` or `getByLabel`, or `getByRole` without `exact`, can match an unrelated element such as the node wrapper, and give false evidence.
- On a page that streams its content under a `loading.tsx`, React first sends the content inside a hidden holding element and reveals it a moment later, so for a short time the page can hold a hidden copy of the content.
  Locate content there by role, or add `.filter({ visible: true })`; a `getByText` or `getByTestId` lookup also counts the hidden copy, so it can match more than one element and fail Playwright's strict mode.
  A "not visible" assertion (`not.toBeVisible()`, `toBeHidden()`, `toHaveCount(0)`) passes while the content is still loading, so it must come after a check that something the loaded content always contains, such as its list or heading, is visible.
- **(run)** Any change to a name, role or label on the canvas means running the canvas end-to-end specs on the branch.

## 7. Structural quality and coverage

- **(run)** CI's `structural-quality` job runs fallow with the merged coverage map, so complexity on untested code fails it.
  An extraction or small edit in a function with no test coverage can fail the job even when a local run without coverage passes.
- For any function the change touches or extracts, ask which test reaches it directly.
- Only findings the change introduced count.
  Existing findings are out of scope.
- A change that raises a file's cap in `biome.json`, or adds a cap for a file that had none, is refused.
  When the change shrinks a capped file, check that its cap was lowered, or deleted once the file is within the limit; a cap may move with its file at the same number.

## 8. What goes into a public repository

- No partner names, internal project codenames, private design records or infrastructure identifiers in code, UI copy, placeholder text, demo content, fixtures, comments, docs or commit messages.
  Check the names the diff adds.
  An existing name that the diff only sits near is not a new finding.
- Code comments, docs and generated files state behaviour and do not cite internal rulings, people's decisions, internal design records or their dates.
- A new example name (an organisation, a domain, a case) must already be public and not tied to a partner.
- Product documentation in `content/` describes how the product works.
  It does not list open software defects or planned bug fixes.
  Design records in `docs/specs/`, which record accepted limitations, are the exception.
- A change to what is kept, deleted or shown to other people is checked against every statement about it in the interface text, emails and docs.
  Search for the old behaviour's words, such as "never", "permanently" and "only you", and correct what the change makes false.
- The product is neutral between ethical frameworks.
  Do not add content that presents one framework as the product's own.

## 9. The assistant's reply time

- The timeout passed to `streamText` covers the whole reply, tool calls included.
  A tool's own wait must fit inside what is left of it.
  `createCaseTools` receives the reply's cut-off time in its options as `replyDeadline`, in epoch milliseconds.
  A tool that waits must be given it.
