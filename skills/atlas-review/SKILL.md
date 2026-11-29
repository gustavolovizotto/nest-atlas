---
name: atlas-review
description: Review the architecture of this NestJS app and produce an interactive HTML report with strengths, weaknesses and a fix plan, each tied to facts measured by nest-atlas. Use when the user asks for an architecture review, an architecture report, what to improve in the app's structure, or how healthy the module graph is.
---

# Architecture review

You are going to review the architecture of this NestJS app. nest-atlas measures the facts; your
job is the judgment: what they mean, which ones matter, and what to do first. The result is one
HTML report the user opens in a browser.

The rule that makes the review worth reading: **every point you make must rest on something
nest-atlas measured.** No general architecture advice. If you cannot point at a violation, a
module or a number from the facts, do not write the point.

## Steps

### 1. Get the facts

```bash
npx nest-atlas report --facts
```

This prints JSON: which apps and profiles start, the rule violations with their keys, and for
each app the most depended-on modules, the ones that depend on most, the largest, route
protection, and how modules spread over the layers. Read all of it.

If it fails because the project has no `atlas.config.json`, the review still works with the
default rules. Mention in the summary that declaring layers and rules
(`npx nest-atlas init --config`) would let the next review say more.

### 2. Look before you judge

The facts tell you where to look, not what is true. For the two or three things that seem most
important, check the code or ask the app before writing about them:

- `describe` on a module that many others import, to see what it actually exposes.
- `impact` on a provider at the centre of a cycle.
- Open the file of a violation when its fix is not obvious.

Do not read the whole codebase. A review of ten well-supported points beats thirty guesses.

### 3. Write the analysis

Write a JSON file at `.atlas/review.json` with exactly this shape:

```json
{
  "summary": "Two or three sentences: the overall state, and the one thing to do first.",
  "strengths": [
    { "title": "Short claim", "detail": "What is good and why it matters here.", "refs": ["no-circular-modules"] }
  ],
  "weaknesses": [
    {
      "title": "Short claim",
      "detail": "What is wrong, what it costs, in terms of this app.",
      "impact": "high",
      "refs": ["layer-imports|OrdersModule>PaymentsModule", "OrdersModule"]
    }
  ],
  "plan": [
    { "step": "Imperative, concrete, one change.", "why": "What it unblocks or removes.", "refs": ["handlers-registered"] }
  ]
}
```

Rules for the content:

- **`refs` is mandatory and checked.** Each entry must be copied exactly from the facts: a
  violation `key`, a rule name, a module name, a layer name, or an app label such as
  `worker / batch`. An entry that matches nothing makes the report command fail and name it.
- **`impact`** is `high` when it breaks something or blocks change (an app that cannot start, a
  cycle, a handler that never runs), `medium` when it erodes the design (a layer crossed, a class
  reaching past its service), `low` when it is cleanup.
- **Strengths are facts too.** A rule in `rulesClean` is a strength only if the rule is meaningful
  for this app: "no circular imports among 150 modules" is; "no duplicate providers" in a
  five-module app is not worth a line.
- **The plan is ordered.** First what makes an app start, then errors that are new, then what
  removes the most violations with one change. One step, one change. At most ten.
- **Say what you did not check.** If the facts list `violationsOmitted`, or an app could not be
  loaded and was read from source only, say so in the summary.
- Plain language. No scores, no grades, no "best practices" without the cost of breaking them
  in this app.
- Limits: at most 8 strengths, 12 weaknesses, 10 plan steps.

### 4. Build the report

```bash
npx nest-atlas report --analysis .atlas/review.json --out atlas-report.html
```

If it fails listing references that match nothing, fix those entries (copy the exact key or
name from the facts) and run it again. Do not remove a point just to make it pass: if the
reference cannot be fixed, the point was not supported and should go.

### 5. Hand it over

Tell the user where the report is, and give them the summary and the first step of the plan in
two or three sentences. Do not paste the whole analysis into the chat: the report is the
deliverable. Offer to start on the first step.

`.atlas/review.json` and `atlas-report.html` are generated files. Unless the user wants to keep
them, they do not belong in a commit.
