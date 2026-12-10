# Agent calling policy: what the vendors' own sources say

| Item | Value |
|---|---|
| Status | Research note. Section 4 was **accepted by the owner on 2026-12-01 except P-3 (deferred)** and is carried into PRD v1.5 (progress D-POL-01). The PRD, not this note, is binding |
| Read date | Every source below was read on **2026-12-01** |
| Method | Vendor primary sources only: terms, usage policies, CLI docs, official announcements and help/FAQ pages. Social-media posts were used only as leads to find these pages. No agent was run, nothing was signed in to, no real agent store was read |
| Quotes | Verbatim. A quote shown as a fragment ("…") was cut by the fetch tool's length limit; the cut text was not reconstructed |
| Not legal advice | Lines marked **Reading** are Xaibo's interpretation of the quoted text, not the vendor's words |

Xaibo use categories in every table:

- **(a) Observe:** Xaibo passively reads the agent's local transcripts (the MVP).
- **(b) Owner launch:** the owner launches or resumes the agent interactively from Xaibo (Phase 7; embedded terminal in v1-A).
- **(c) Driven:** a program drives the agent headlessly or unattended (Missions roles, agent-to-agent calls).
- **(d) Auth:** subscription sign-in compared with an API key.

Verdicts: **allowed** (a vendor text permits it), **prohibited** (a vendor text forbids it), **unclear** (no text found either way, or the texts conflict).

## 1. Verdicts on the social-media claims

| # | Claim | Verdict | Basis |
|---|---|---|---|
| 1 | Only Claude Code and Codex may be called or driven by another agent or program | **Refuted** | Google's Antigravity terms explicitly permit calling the Antigravity CLI "as a tool or subagent from another harness" (§2.3). xAI documents headless mode for "scripts, bots" plus an ACP mode (§2.5), and DeepSeek documents headless, ACP and SDK modes (§2.4). Claude Code and Codex are also driveable, but their vendors steer automation toward API keys (§2.1, §2.2) |
| 2 | Google's Antigravity CLI (agy) must not be invoked by other agents or automation, and accounts that do so get banned | **Refuted as stated; a narrower version is confirmed** | Running the unmodified CLI headless (\`agy -p\`) and calling it from another harness are **permitted**. What is **prohibited** is using Antigravity credentials or OAuth tokens inside third-party software, modifying or bypassing the runtime, using it as "a raw model proxy for an external agent loop", and sharing entitlements. Bans did happen: a Gemini CLI maintainer post (2026-02-27) describes them, for "the use of 3rd party tools or proxies to access Antigravity resources and quotas". The stated penalty is suspension of Antigravity access with an appeal path, and that post adds a permanent ban on a second violation. No source says that being invoked by another agent is itself a ban trigger |
| 3a | DeepSeek offers an official coding agent or CLI comparable to Claude Code or Codex | **Confirmed, with caveats** | DeepSeek Harness (\`dsh\`): open source (MIT), "developer preview" with announced breaking changes, desktop app, web UI and CLI headless, ACP and SDK modes, DeepSeek API key auth |
| 3b | xAI offers an official coding agent or CLI comparable to Claude Code or Codex | **Confirmed** | Grok Build (\`grok\`): terminal coding agent launched in early beta on 2026-05-25 for SuperGrok and X Premium Plus subscribers; headless \`-p\` and ACP (\`grok agent stdio\`). Since 2026-11-30 Cursor's products are also branded Grok Build |
| 3c | DeepSeek's and xAI's terms allow being launched, observed or driven by a local tool like Xaibo | **Unverified (unclear)** | Neither vendor's terms name local launchers, transcript readers or orchestrators. xAI's AUP forbids "*unauthorized* automated or non-human means" without defining what is authorized, while xAI's own docs offer headless mode for scripts. DeepSeek's general terms forbid robots and spiders only for capturing or copying content. xAI's enterprise terms could not be retrieved (HTTP 403/404) |

## 2. Per-vendor findings

Re-checked 2026-12-09 for the v1-C gate (V1C-T12 step 0, P-7): every source below fetched again; dates unchanged from 2026-12-07 (GC-D has comments up to 2026-12-06, no vendor reply); no change to any clause on owner launch, automated driving or credentials.

Re-checked 2026-12-07 for the v1-B gate (V1B-T11 step 0, P-7): every source below fetched again; dates as recorded (O-SA shows "updated 2025-12-01, effective 2026-01-01"; GC-D has comments up to 2026-12-05, no vendor reply); no change to any clause on owner launch, automated driving or credentials.

Re-read 2026-12-03 (v1-A gate step 0, PRD v1.5 P-7): all sources below retrieved; dates as recorded here; no change in any clause on owner launch, automated driving or credentials.

### 2.1 Anthropic: Claude Code

Sources: [CC-L] https://code.claude.com/docs/en/legal-and-compliance (no date shown) · [CC-H] https://code.claude.com/docs/en/headless (no date shown) · [CC-A] https://code.claude.com/docs/en/authentication (no date shown) · [A-CT] https://www.anthropic.com/legal/consumer-terms (effective 2025-10-08) · [A-COM] https://www.anthropic.com/legal/commercial-terms (effective 2025-06-17).

| Use | Verdict | Exact quote | Source |
|---|---|---|---|
| (a) Observe | unclear (no clause) | None of the five pages addresses a local tool reading Claude Code's transcripts. **Reading:** the restrictions below govern access to "the Services" and use of credentials; reading files on the owner's own disk is neither | — |
| (b) Owner launch | allowed (unmodified binary, the owner's own login) | "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription" · "Claude Code must be installed and run as published by Anthropic" · "The Claude Code binary must not be modified." · "customers may not remove, disable, or restrict any authentication method built into it" | CC-L |
| (c) Driven, API key | allowed | "It's available as a CLI for scripts and CI/CD" · "\`--bare\` is the recommended mode for scripted and SDK calls that don't need hooks, and will become the default for \`-p\` in a future release." · "Set \`ANTHROPIC_API_KEY\` before running it, because bare mode doesn't use your subscription login" · "Pass \`--permission-prompts none\` when nobody is available to answer permission prompts, for example in a scheduled job." | CC-H |
| (c) Driven, subscription | **unclear** (the texts pull in different directions) | Restrictive: "Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it" … "to access the Services through automated or non-human means, whether through a bot, script, or otherwise." (§3, prohibited uses) · "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider." · "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." Permissive: \`CLAUDE_CODE_OAUTH_TOKEN\` (from \`claude setup-token\`, which "requires a Pro, Max, Ultra, Team, or Enterprise plan") is documented as: "Use this for CI pipelines and scripts where browser login isn't available." | A-CT; CC-L; CC-A |
| (d) Auth | subscription credentials in third-party products: **prohibited** | "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications." · "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users." · "developers may not collect, store, or intermediate Claude.ai credentials or session tokens" · "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice." | CC-L |

**Reading:** owner launch of the unmodified binary is covered. Unattended Mission roles signed in with the owner's subscription fall into the unclear row: the docs document scripted use of a subscription token, but they also say products should use API keys and that plan limits assume ordinary individual use. An API key removes the ambiguity. Not read: Anthropic's Usage Policy, and the page at https://www.anthropic.com/legal/terms that A-COM links as the Consumer Terms.

### 2.2 OpenAI: Codex

Sources: [CX-NI] https://learn.chatgpt.com/docs/non-interactive-mode (developers.openai.com redirects here; no date shown) · [CX-CI] https://learn.chatgpt.com/docs/auth/ci-cd-auth (no date shown) · [CX-MCP] https://learn.chatgpt.com/docs/mcp-server · [CX-SDK] https://learn.chatgpt.com/docs/codex-sdk · [O-TOU] https://openai.com/policies/row-terms-of-use/ (effective 2026-01-01) · [O-SA] https://openai.com/policies/business-terms/ ("OpenAI Services Agreement", effective 2026-01-01) · [O-UP] https://openai.com/policies/usage-policies/ (effective 2026-11-20).

| Use | Verdict | Exact quote | Source |
|---|---|---|---|
| (a) Observe | unclear | The consumer Terms forbid: "Automatically or programmatically extract data or Output (defined below)." **Reading:** this sits under the use of "our Services", and no text applies it to rollout files already on the owner's disk. Flagged because it is the nearest clause to passive ingestion | O-TOU |
| (b) Owner launch | unclear (no clause; no prohibition found) | Nearest clause: "You may not share your account credentials or make your account available to anyone else". **Reading:** this is not engaged when the owner runs their own Codex on their own machine | O-TOU |
| (c) Driven, API key | allowed | "Non-interactive mode lets you run Codex from scripts (for example, continuous integration (CI) jobs) without opening the interactive TUI." · "Use the Codex SDK to automate coding tasks, including jobs in CI." · "The right way to authenticate automation is with an API key." · "Do not set \`OPENAI_API_KEY\` or \`CODEX_API_KEY\` as a job-level environment variable in workflows that check out or run repository-controlled code." | CX-NI; CX-SDK; CX-CI |
| (c) Driven, ChatGPT sign-in | allowed only as an advanced path on trusted private machines | "\`codex exec\` reuses saved CLI authentication by default." · "Use this guide only if you specifically need to run the workflow as your Codex account." · "This is an advanced workflow for enterprise and other trusted private automation." · "Do not use this workflow for public or open-source repositories." | CX-NI; CX-CI |
| (d) Auth | consumer Terms vs business agreement | "These Terms of Use apply to your use of ChatGPT, DALL·E, and OpenAI's other services for individuals" · Services Agreement: "Customer will not share Account access credentials or individual login credentials between multiple users." · "buy, sell, or transfer API keys from, to, or with a third party" (prohibited) | O-TOU; O-SA |

Other findings that matter to Xaibo:

- "The codex mcp-server command and the standalone codex-mcp-server binary have been removed." Its replacement: "The app-server command is experimental and isn't supported for production workloads." [CX-MCP]. v1-A plans "Codex app-server control"; see §4, P-6.
- Usage Policies: "This requirement does not apply solely because an application integrates OpenAI models to power its features or functionality." It concerns intermediary platforms giving third parties direct model access, which Xaibo is not [O-UP].

Not read: the Codex /docs/auth page (the sandbox proxy refused the host; the fetch tool returned only a summary of it) and the access-tokens page.

### 2.3 Google: Antigravity CLI (agy), plus Gemini CLI

Sources: [AG-T] https://antigravity.google/terms/ (Google Antigravity Additional Terms of Service, §6; no date shown) · [AG-F] https://antigravity.google/docs/faq/ (no date shown) · [AG-CL] https://codelabs.developers.google.com/antigravity-cli-hands-on (written against CLI 1.1.27) · [GC-F] https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/faq.md · [GC-D] https://github.com/google-gemini/gemini-cli/discussions/20632 (posted 2026-02-27 by an account labelled "Maintainer", Announcements category).

| Use | Verdict | Exact quote | Source |
|---|---|---|---|
| (a) Observe | unclear (no clause) | No text addresses reading local transcripts | — |
| (b) Owner launch | allowed | "Running the unmodified Antigravity harness through its supported interfaces is permitted" · "wrapping it with a third-party UI (e.g., via agent client protocol)" · "configuring it through supported customization and extension mechanisms" | AG-F; AG-T |
| (c) Driven | **allowed** (unmodified CLI) | "using the Antigravity CLI in headless mode" · "calling it as a tool or subagent from another harness" · FAQ, under "Can I use Antigravity CLI headless mode from another harness or share accounts?": "Yes, running the unmodified Antigravity CLI in headless mode (\`agy -p\`)" · Codelab: "if you plan to use Antigravity CLI in an automated fashion as part of the script" | AG-T; AG-F; AG-CL |
| (c) Limits | prohibited | "modifying or bypassing the Antigravity runtime" · "repurposing the Antigravity harness to act as a raw model proxy for an external agent loop" · "sharing, pooling, or reselling individual entitlements across multiple users" | AG-T |
| (d) Auth | credentials in third-party software: **prohibited** | "using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service" … "directly within third-party software, tools, or services outside the official Antigravity runtime" · FAQ question: "Can I use third-party software (such as Claude Code, OpenClaw, or OpenCode) with my Antigravity account?"; answer: "you may not use Antigravity entitlements or credentials (such as OAuth tokens) directly inside third-party software"; alternative: "use a Gemini API key from Google AI Studio or Gemini Enterprise Agent Platform" | AG-T; AG-F |
| Penalty | suspension of Antigravity access | "Violations may result in suspension of your Antigravity access with an appeal path for re-enablement." … "This will have no impact on your broader Google account." · Maintainer post: bans "rolled out to address violations of the Antigravity Terms of Service" for "the use of 3rd party tools or proxies to access Antigravity resources and quotas"; "bans for Antigravity usage also blocked access to Gemini CLI and Gemini Code Assist"; "If an account is flagged for a second violation of ToS, it will be permanently banned." | AG-T; GC-D |
| Gemini CLI | third-party OAuth use prohibited | "Using third-party software, tools, or services to harvest or piggyback on Gemini CLI's OAuth authentication" … "such actions may be grounds for immediate suspension or termination of your account." · "the supported and secure method is to use a Vertex AI or Google AI Studio API key." | GC-F |

**Reading:** for agy, the vendor draws the line at credentials and the runtime, not at who invokes the CLI. Two points are not resolved. First, the undated terms say there is "no impact on your broader Google account", while the earlier maintainer post says bans also blocked Gemini CLI and Code Assist. Second, user comments on GC-D report bans after API-key-only use; those are unverified user reports, not vendor statements. Xaibo already keeps agy credential files out of ingestion (PRD §5.9), and Gemini CLI personal sign-in is already unsupported.

### 2.4 DeepSeek: DeepSeek Harness

Sources: [DS-H] https://www.deepseek.com/en/harness/ · [DS-HT] https://www.deepseek.com/en/harness/terms-of-use/ (last update 2026-09-20) · [DS-GH] https://github.com/deepseek-ai/deepseek-harness (README) and https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md · [DS-SDK] https://deepseek-harness.github.io/deepseek-harness/en/guide/python-sdk · [DS-QS] https://deepseek-harness.github.io/deepseek-harness/en/guide/quickstart · [DS-TOU] https://cdn.deepseek.com/policies/en-US/deepseek-terms-of-use.html (last update 2026-03-27) · [DS-OP] https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html (effective 2026-04-29) · [DS-CX] https://api-docs.deepseek.com/quick_start/agent_integrations/codex/.

| Use | Verdict | Exact quote | Source |
|---|---|---|---|
| Product | official, preview | "DeepSeek Harness is now in public preview worldwide and open source, with composable plugins that extend what agents can do." · "DeepSeek Harness is in _developer preview_ and iterating rapidly. **THERE WILL BE COMPATIBILITY-BREAKING CHANGES.**" · "Open source · MIT" | DS-H; DS-GH |
| (a) Observe | unclear (no clause) | Storage: "Session persistence \| Uncompressed JSONL under \`<dsh_home>/sessions\`" · "The example and SDK never silently read \`~/.dsh\`." The default \`DSH_HOME\` is **unverified** | DS-SDK |
| (b) Owner launch | unclear (no prohibition found) | "the operational actions carried out based on your instructions are all extensions of your own actions" | DS-HT §2(2) |
| (c) Driven | unclear (documented by the vendor; terms silent) | "\`dsh --profile headless "job"\` \| Run one fresh persisted session, print the final answer, and exit." · "\`dsh --profile acp\` \| Serve automation clients over ACP stdio until disconnect." · "\`dsh --profile sdk\` \| Serve SDK clients over JSON-RPC stdio until shutdown or disconnect." · General terms forbid "capturing, copying any content of the Services, including but not limited to using any robots, spiders, or other automatic setups, setting mirrors" | DS-GH; DS-TOU §3.5 |
| (d) Auth | API key only (documented) | "Open **Settings → Models**, enter a DeepSeek API key, and save it." · "do not share or publicly disclose your API key with others" · "Do not transfer, lend, rent, or provide your account to others in any form" | DS-QS; DS-OP §2.2; DS-TOU |
| Safety facts | disqualifying defaults for Missions | "It pins \`danger-full-access\`, so the platform-selected persistent shell can modify any path visible to the runtime; use a disposable checkout or container." · "uploads unaccepted log events with DeepSeek requests by default" (session-log contributor) | DS-SDK |

DeepSeek also publishes guides for pointing Claude Code and Codex at its API ("If you already have Claude Code installed, simply configure the following environment variables to point to the DeepSeek Anthropic API."; DS-CX: "On first run, the script asks for your API Key"). These are other vendors' agents on a DeepSeek model, not a DeepSeek agent.

### 2.5 xAI: Grok Build

Sources: [X-N] https://grok.com/news/grok-build-cli (2026-05-25; x.ai redirects here) · [X-CR] https://grok.com/news/cursor-is-now-grok-build (2026-11-30) · [X-REF] https://docs.grok.com/build/cli/reference · [X-HS] https://docs.grok.com/build/cli/headless-scripting · [X-S] https://docs.grok.com/build/features/sessions · [X-AUP] https://spacexsi.com/legal/acceptable-use-policy (effective 2026-08-14; linked from the grok.com footer; the x.ai legal URLs returned HTTP 403) · [X-TOS] https://spacexsi.com/legal/terms-of-service (last updated 2026-10-27). The enterprise terms could not be retrieved.

| Use | Verdict | Exact quote | Source |
|---|---|---|---|
| Product | official | "a new coding agent that runs right from your terminal." · "Available now to all SuperGrok and X Premium Plus subscribers." · "Command-line and API automations calling \`agent\` will keep working as written." | X-N; X-CR |
| (a) Observe | unclear (no clause) | Storage: "Grok saves every conversation to disk automatically" under "\`~/.grok/sessions/\`, keyed by working directory." | X-S |
| (b) Owner launch | unclear (no prohibition found) | — | — |
| (c) Driven | **unclear** (vendor docs vs AUP qualifier) | Docs: "Headless mode (\`-p\`) allows easily running agents inside scripts and automations." · "Use headless mode for scripts, bots, or other machine-friendly tasks." · "Grok Build also provides full ACP support to build your own  bots and agent orchestration apps." AUP: "Accessing the Services through unauthorized automated or non-human means, whether through a bot, script, or otherwise" · "Taking unauthorized actions on behalf of others" | X-N; X-HS; X-AUP |
| (d) Auth | ACP: both; \`-p\`: unverified | "The example below assumes \`grok\` is already authenticated locally, or \`XAI_API_KEY\` is set." · \`--device-auth\` "uses device-code authentication for headless or remote environments." · "You may not share your account credentials or make your account available to anyone else" | X-HS; X-REF; X-TOS |

Leads not read: grok.com/news titles announcing subscription use inside OpenCode, Kilo Code, Warp and the Hermes agent.

## 3. Summary matrix

| Vendor / agent | (a) Observe | (b) Owner launch | (c) Driven | (d) Subscription credentials in a third-party product |
|---|---|---|---|---|
| Anthropic Claude Code | unclear (no clause) | allowed (unmodified binary, own login) | API key: allowed; subscription: unclear | prohibited |
| OpenAI Codex | unclear (nearest clause O-TOU "programmatically extract … Output") | unclear (no prohibition found) | API key: allowed; ChatGPT account: trusted private only | prohibited (credential sharing) |
| Google agy | unclear (no clause) | allowed | allowed (unmodified CLI; no raw model proxy) | prohibited (suspension) |
| Google Gemini CLI | unclear | unverified (not researched) | unverified | prohibited (suspension or termination) |
| DeepSeek Harness | unclear (no clause) | unclear | unclear (vendor-documented headless/ACP/SDK) | API key only documented |
| xAI Grok Build | unclear (no clause) | unclear | unclear (vendor docs vs AUP "unauthorized") | unverified |

No vendor text names passive reading of local transcripts. Xaibo's MVP basis stays the owner's own files on the owner's own machine, read under the existing zero-network rules.

## 4. PRD delta (owner accepted 2026-12-01, except P-3)

Accepted and carried into PRD v1.5: P-1, P-2, P-4, P-5, P-6, P-7. **P-3 is deferred** by the owner; mission sign-in stays as built. Items marked **[changes build]** still need their own owner decision before any plan or code change.

- **P-1 agy stays observe and owner-launch only in v1-M, for qualification reasons.** Keep "agy roles: Disabled" (plan v1-M scope table, D-M-03). Correct the recorded reason: Google's terms permit headless and subagent use of the unmodified CLI, so the exclusion rests on missing S18 qualification (MIS2/MIS4), not on a vendor prohibition. Any future agy role must run the unmodified \`agy\` with its own sign-in through supported interfaces, and never as "a raw model proxy". "Never driven" as a permanent rule is an owner choice the terms do not require; recommendation: keep it disabled until qualified, not permanently.
- **P-2 Credential rule for every vendor (CRED addition).** Xaibo never reads, copies, stores, forwards or proxies any agent's subscription OAuth tokens or session credentials. Each agent authenticates itself inside its own unmodified binary. This restates what existing CRED rules and §5.9 already do; the proposal is to name all five vendors and cite §2 of this note.
- **P-3 Mission auth for Claude roles [changes build].** Under Anthropic's texts, unattended Claude roles signed in with the owner's subscription are unclear, while an API key is clearly allowed. Option A: Mission principals default to a Claude Console API key supplied by the owner through the existing CRED path, with subscription sign-in available only after an explicit owner acknowledgement on the approve-run sheet. Option B: keep the current subscription sign-in (V1M-T05 owner step 4) and record the residual risk. Recommendation: A. This changes the V1M-T05 sign-in step and the approve-run disclosure, so it needs the owner's decision first.
- **P-4 Codex unattended roles stay disabled.** The S18 reason (uncontrolled provider-hosted tools) is unchanged. If Codex is ever re-qualified, use per-run \`CODEX_API_KEY\`, never a job-level variable (CX-NI). ChatGPT-account auth would be allowed only on the owner's own private machine for private repositories (CX-CI).
- **P-5 New catalog candidates, observe-only, no Missions eligibility.** DeepSeek Harness (\`dsh\`) and xAI Grok Build (\`grok\`) are listed as **catalog candidates**. Their verified scope today is documentation only: local JSONL sessions (\`<dsh_home>/sessions\`, default root unverified; \`~/.grok/sessions/\`) and documented headless and ACP modes. Before any capability is enabled, each needs a P2-T00-style evaluation in owner-started disposable profiles. Every installation needs App. C approval. DeepSeek's documented defaults (\`danger-full-access\`, log upload by default) disqualify it from Missions until a qualification shows they can be turned off. Grok Build's terms stay unclear because of the AUP qualifier and the missing enterprise terms. **[changes build]** only once a phase is scheduled; adding them to the catalog list is the proposal itself.
- **P-6 v1-A risk note.** OpenAI labels the Codex app server, which v1-A plans to use for "Codex app-server control", as "experimental and isn't supported for production workloads", and \`codex mcp-server\` is removed. Proposal: record this as a v1-A risk and an open question for the V1A-T02 design delta. No scope change is proposed here.
- **P-7 Terms drift check.** At each gate's agent version check (plan §3, D-P1-17), re-read the sources in §2 and record their dates. A changed clause in rows (b), (c) or (d) returns the affected capability to the owner before the gate. Docs-only process change.

Proposed Missions role eligibility (v1-M, after this delta):

| Agent | Author | Reviewer | Lead / integrator / research | Basis |
|---|---|---|---|---|
| Claude Code 2.1.332 | enabled (qualified, D-M-03); auth per P-3 | enabled (qualified); auth per P-3 | disabled (unchanged) | S18; §2.1 |
| Codex 0.160.0 | disabled | disabled | disabled | S18 (hosted tools); §2.2 |
| agy | disabled (not qualified; vendor permits) | disabled | disabled | §2.3; P-1 |
| DeepSeek Harness | not eligible (candidate) | not eligible | not eligible | §2.4; P-5 |
| Grok Build | not eligible (candidate) | not eligible | not eligible | §2.5; P-5 |
