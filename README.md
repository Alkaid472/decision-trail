# Decision Trail — a Rovo agent that remembers what your team already decided

Teams lose hours re-debating settled questions and shipping work that quietly contradicts an earlier call.
Decision Trail is a Forge Rovo agent for Jira that, from any issue, pulls the context the Teamwork Graph already knows:

- **Brief me on this issue** — linked issues, similar past work (JQL keyword match), Confluence decision pages and `DECISION:` comments, summarized as *Already decided / Related work / Open questions / Next step*, every claim cited.
- **Has the team already decided anything about this?** — checks a proposal against past decisions: consistent, conflicts, or unclear.
- **Record a decision** — writes a structured `DECISION:` comment so the next person (or agent) finds it.

## Modules
`rovo:agent` + four reusable `action` modules (get-issue-context, find-related-work, find-decisions, record-decision) that other Rovo agents can call as tools.

## Run it
```
npm install -g @forge/cli
npm install
forge register
forge deploy
forge install --demo-site -p Jira
```
Open any Jira issue → Rovo Chat → Browse agents → **Decision Trail**.

Category: Apps for Software Teams · Bonus: Best Rovo Agents. License: MIT.
