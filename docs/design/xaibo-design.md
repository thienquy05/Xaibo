# Xaibo design system

Gate D baseline approved (2026-11-14, progress gate record); owner amendments D-PD-01–D-PD-03 and design delta 1 applied.

Design delta 2 **rev 3, approved by the owner 2026-11-14, applied**; its implementation review and runtime checks ran in Phase 4 (Gate 4). Applied deltas are folded into this document; their proposal tables and verification notes are in git history (`docs/design/deltas/`, removed 2026-11-25).

Design delta 1 (D-P4-04, 2026-11-14) is applied; DD1-07 ships only after its visual comparison.

Design delta 3 rev 2 (Missions, v1-M) **approved by the owner 2026-11-25** and folded into §6.14; it applies from v1-M, after the MVP.

Design delta 4 (v1-A) **approved by the owner 2026-12-01**; §6.15 and the marked v1-A amendments are approved design. Implementation and runtime qualification remain separate.

Design delta 5 **Simplify rev 2 — approved by the owner 2026-12-01**. §1.3 and marked DD5 amendments replace earlier presentation prose; delta 4 follows DD5. The owner kept visible ownership words on every row: FR-23 is unchanged; no icon-only ownership. Review mock: `.handoff/ui-simplify-mock.html`.

Design delta 6 **approved by the owner 2026-12-04**. §6.16 and the marked DD6 amendments cover v1-B usage insight, telemetry opt-ins and diagnostics. Codex authors; Claude reviews without editing design content; the owner approves. Review mock: `.handoff/v1b-t02-mock.html`.

This document specifies the original Xaibo interface for implementation. The approved baseline is recorded in the Gate D record; later delta status is listed above. Binding sources: PRD v1.3 §§3.1, 4.1–4.3, 5.11–5.12, 6.1–6.5, 6.9 and 9.3; the implementation plan's Phase D and Phase 4; later owner-approved decisions where newer. **The newest owner approval wins.** Ordinarily the approved PRD overrides the brief/design; owner decision **D-PD-01 (2026-11-14)** explicitly supersedes the original screen list and its FR-49 navigation interpretation: exactly Dashboard, Session, Agent Map and Settings, with no separate usage/context/cost area. **D-PD-02 (2026-11-14)** makes Agent Map repository-first, with integrations in a separate Agents list on that screen; **D-PD-03 (2026-11-14)** names the Session sections Conversation, Timeline, Tools, Subagents, Files, Context and Cost. All other PRD and original-brief constraints remain binding. These amendments are owner changes, not Gate D approval. A further conflict returns to design review rather than becoming an implementation guess. The current `src/renderer/*.tsx` supplies data and evidence constraints, not a layout to preserve.

Xaibo is a local macOS Electron observer with one window and a tray icon for Claude Code, Codex, Antigravity CLI (`agy`) and contract-reporting custom agents. It records session activity, lifecycle and evidence confidence, available usage and quota, context and estimated cost, and searchable local history; it connects through previewed reversible configuration and launches or resumes in an external terminal. It serves one owner on one machine. Passive collection uses zero network and zero tokens; the approved later opt-in usage broker is a separately disclosed exception, absent from MVP. Partial data is normal: unavailable, estimated, stale and unknown are explicit information, never disguised as zero.

## Contents

1. [Identity and principles](#1-identity-and-principles)
2. [Tokens](#2-tokens)
3. [Status semantics](#3-status-semantics)
4. [Iconography](#4-iconography)
5. [Components and interaction](#5-components-and-interaction)
6. [Screens and surface states](#6-screens-and-surface-states)
7. [Formats and fixed labels](#7-formats-and-fixed-labels)
8. [Accessibility and pair inventory](#8-accessibility-and-pair-inventory)
9. [Coverage matrix](#9-coverage-matrix)
10. [Originality and open points](#10-originality-and-open-points)

## 1. Identity and principles

### 1.1 The observation ledger

Xaibo uses an original modern observation desk: flat navy/white tonal surfaces, blue/cyan emphasis, left-aligned numeric readouts, subtle decorative 1 px dividers and a small evidence margin. Four factual Dashboard tiles sit above the work panels; sessions remain readable records. No vendor logos, colored-square context grid, glowing activity dots or decorative graph background. A session is a ruled record with a readable title and evidence, not a tile: compact on Dashboard at normal/wide widths, three-line at narrow widths and in full detail. Headings use sentence case; labels use ordinary words. System UI sets headings, navigation, view controls, values, body, status and evidence; system mono is reserved for code and paths. Quantities use tabular numerals.

The mark is owner-selected refined A / Field lens (§4.1): low fedora, paired negative-space lenses, compact coat and a separated cyan cut-corner lens ring/diagonal handle. It is the only pixel element, at 32 px beside plain system-UI text Xaibo, with accessible name Xaibo detective. The 16×16 grid remains legible at 24 px. Tray adoption is separately reviewed; agent identity stays text without vendor colors.

| Principle | Implementation consequence |
|---|---|
| Evidence stays beside the claim | Status spells out confidence; context, quota and cost place source/time/coverage immediately below the value, not only in a tooltip. |
| The collection can fail independently | Collection health has its own persistent band. Collector loss qualifies every last-known live record without converting it to Ended. |
| Different quantities remain different | Quota is per usage scope; tokens and cost are consumption; context is current occupancy. No shared score, blended quota or sum of overlapping scopes. |
| Live work takes precedence | Render the live first page while other regions load independently; retain focus and scroll position during deltas. |
| Readable uncertainty | Unknown, unavailable and stale have words and distinct glyphs. Nothing missing is a blank, dash or invented zero. |
| Local content is readable, untrusted text | Plain text with visible escapes; no markdown renderer, HTML, syntax highlighter or automatically active transcript links. |
| Actions describe their reach | Trash and purge affect Xaibo's copy; launch origin does not grant control; Connect is distinct from detection. |

### 1.2 Scope and reach

The Gate D baseline was document-only. Delta 2 also updates existing renderer presentation and tests under the owner’s end-to-end brief. Its consumers are Phase 4's tokens, status presentation, virtual list, Dashboard and Session UI/tests; Phase 5's session-history/retention features and Dashboard monthly accounting; Phase 6's integration panel inside Agent Map; Phase 7's Session launch/ownership patterns. These are placements, not authorization to implement a later phase early. Delta 2 adds only a pure chart geometry/scaling module with unit tests and changes no data flow, IPC, service, existing pure logic, exports, application config or dependencies; Agent Map and later surfaces remain design-only. Phase 4 imports one bundled stylesheet; later surfaces reuse it. Exactly four areas exist now; a fifth requires a later owner decision and fits the same wrapping navigation pattern. Later notes introduce no hidden area.

### 1.3 Simplify (design delta 5; approved by the owner 2026-12-01)

Applies to every shipped surface (§6.0–6.11, §6.14) and proposed terminal/control surfaces (§6.15), including dialogs, menus, empty states and Details. Where older prose specifies repeated labels, outlined status, Apply for search or text universal actions, these marked DD5 rules replace that presentation **under the owner approval 2026-12-01**. Behavior, source authority, bounded fetching, privacy, validation and confirmations remain unchanged. No new service, configuration, export or product feature is proposed. Rev 2 uses the already installed, owner-approved lucide-react (D-A-04); no install is requested. Implementation reaches shared controls/tokens, their screen callers, synthetic fixtures and visual/accessibility tests; this authoring change reaches only this document and the review HTML.

| Rule | Proposed shared contract |
|---|---|
| DD5-01 Exceptions, not defaults | Omit the printed suffix **confirmed** and normal row health **Connected**; retain their evidence glyph and full accessible confidence/health plus Details. Non-default **inferred**, **Probably waiting**, **Unknown**, **unavailable**, **Stale**, **~est**, **Waiting for permission**, **Controlled here**, and dimension-qualified **Detached** remain words beside the claim. Heuristic non-waits read `[state] · inferred` with a dashed evidence glyph and full `heuristic evidence` accessible text/Details; heuristic waits stay **Probably waiting**, never Waiting for permission. Missing evidence never inherits the hidden confirmed default. This changes presentation, never evidence tier or notification eligibility (US-1/US-2, M8, FR-04/55). Ownership retains visible words under FR-23 below. |
| DD5-02 Icon button | Real Lucide §4 16 px SVG, shared 24-unit viewBox, stroke 2 (1.75 at 20 px); minimum 32×32 px hit area (36 px in normal toolbar flow), existing radius/control/focus tokens. Accessible name = former action label; add destination context only to disambiguate repeats. SVG aria-hidden. Tooltip has the same label, visible on **hover and keyboard focus**, associated by aria-describedby, dismissible with Escape, persistent while trigger/tooltip is hovered, not a title attribute alone. Use a small inverse bubble: ink background with surface text in light mode, explicit light `#F4F7FF` background with dark `#102443` text in dark mode (including terminal tooltips; ≥4.5:1 contrast); 12–13 px text, 4–6 px radius, a small pointer and no button border styling, placed above or below the control by default, flipping only when clipped; never cover neighbouring content in the mock. Show at most one tooltip per mock scene and label its caption `tooltip shown on hover/focus`. Focus never requires a mouse. Disabled action and its reason remain readable without hover; use an adjacent reason and a focusable labeled wrapper when native disabled prevents focus. No shrink by opacity. |
| DD5-03 Action hierarchy | At most **one filled primary per active view**; none when no meaningful next action. Modal makes background inert and owns that primary. Segmented selections use ink/accent on tint, never a second filled primary (proposes replacing the selected-section fill under D-P4-06). Clickable card/row has one named primary link/button and a distinct sibling Details/More control; no nested interactive elements or repeated Open button. Whole-row hit region preserves text selection and separate actions. |
| DD5-04 Details | Paths, IDs, origin, normal health, retention and complete provenance go in one **Details drawer**, not repeated row lines. A tooltip can expose a short path but never be the only way to read/copy it. Drawer is a named nonmodal complementary region, 320 px on wide layouts, in-flow below the invoker when narrow; Close/Escape returns focus to the invoker, preserving anchor. Long facts wrap and page within existing bounds. Opening focuses its heading; it never executes a command. Safety previews/request scope are exceptions: affected paths, writes/deletions, destination and consequences stay inspectable **before consent**, in the dialog itself. No unseen drawer may supply consent. |
| DD5-05 Status and filters | Static lifecycle/status = soft semantic tinted pill + one leading Lucide status icon (12–14 px, status colour) + coloured word, no extra dot, border or button affordance. Pills hug content: inline-flex, width auto, no flex/grid stretch or fixed width; padding ~3×10 px, gap 6 px. Never use a text bullet as a dot. Ownership/reason labels remain inline glyph + words. Ownership icon is not an action. Outlined enclosing shapes denote actionable controls only. Filters use named segmented groups with existing manual arrow/Enter selection semantics; complex filters retain labeled fields and one explicit Apply. |
| DD5-06 Less helper text | One short helper line per control/block; put extended explanation behind ⓘ/Details. At narrow widths/scaled text that sentence may wrap naturally. Errors, disabled reasons, uncertainty, escape help, destructive consequences and grant scope are never hidden to meet a line budget. No end-of-list sentence or free-floating footnote under lists; keep Missions cost qualification in its row (for example, `~$18.40 known subtotal` with an ⓘ tooltip `Total unavailable · 5/6 records priced`). No repeated read-only sentence, zero notification badges or zero progress columns. A valid measured zero in an expressly displayed quantity/table remains **0** (or **~$0.00**); absence remains **unavailable**. Optional zero counters disappear; counts/values required to interpret a metric do not. |
| DD5-07 Plain words | Never print **ACP** in product copy. Use **Agent protocol** for the destination; disabled reason `No verified agent protocol support`. Technical prose/API identifiers may still use ACP. Replace primary **Coverage** with **Data completeness**, **Membership evidence** with **Why grouped**, and **Lifecycle receipt / Content coverage** with **Activity received / Conversation available**, preserving separate facts and exact states. Details may explain technical evidence, never conceal a gap. **Coverage gap** C26 remains an exception banner until separately approved; avoid jargon in all new primary copy. |

Universal actions become icon-only: **Close**, **Back** (including Back to map/list/source), **More actions**, **Details** (including About ownership), **Search**, **Filters**, **Copy visible text**, **Refresh / Rescan**, **Go to first turn / Go to latest**, **Expand / Collapse**, **Hide terminal / Show terminal**, **Open in new view** (including Open in Session/Open in VS Code), and **Set path…**. Preserve the old specific label as accessible name and tooltip; do not rename every Details action identically if its former name distinguishes purpose. Search retains a persistent programmatic label; its icon is decorative inside the field, not an extra submit button. Domain verbs retain icon + one word: **Resume**, **Fork**, **Launch**, **Approve**, **Stop**, **End**. Precise old accessible names and scope remain, e.g. visible End → accessible **End terminal**. Protocol choices **Allow once**, **Deny**, and destructive confirmations **Quit Xaibo**, **Remove worktree**, **Purge** keep literal words; an ambiguous icon is not consent.

Rev 2 replaces proposed hand-written icons with real Lucide paths from §4 (D-A-04). First/latest use chevrons-up/chevrons-down in round ghost buttons, never bar-ended arrows (upload/download). One icon per meaning across the app; only the existing logo uses hand-authored pixels. Semantic colour follows §2/§3/§5; wording and safety exceptions above are unchanged.

**Owner disposition DD5-Q1 (2026-12-01; FR-23 unchanged).** Keep icon + visible Observed externally / Controlled here / Ownership: Detached on every session row, including the mock. Headers and Details retain full words. The owner kept visible ownership words; no icon-only ownership.

**Honesty exceptions, not owner questions.** US-1 requires evidence confidence, not the literal suffix confirmed: keep evidence glyph + accessible tier on every state and visible inferred/Probably waiting for non-confirmed states. US-16/FR-46/47 require source/time on readings: keep compact source/time **beside each usage/context reading**, including C18, rather than moving all provenance to a drawer. PRD §5.12/US-18/FR-48 require **~**, Estimated cost accessible labeling, known subtotal and priced/eligible counts on partial totals; retain these visibly where the baseline requires them. FR-08/EC content gaps, C26, unavailable model/context/cost, source drift, health loss, partial worktree, missing verification and disabled reasons remain visible. FR-13 **Transcript only, not resumable**, FR-22 concurrency warning, FR-24 Quit warning, FR-25 grants, FR-26 complete write/removal preview and MIS authority/Stop disclosures survive intact. FR-52 expired-detail labels and measured zero values remain. Hiding a whole optional metric is allowed; showing its value without its required qualifications is not.

## 2. Tokens

### 2.1 Color and permitted compositions

All names below are CSS custom properties. Light/dark values are selected by OS `nativeTheme`; no theme switch or persisted theme preference (D7, Q-4.6). Settings reports the current appearance read-only. Theme changes preserve geometry, focus and scroll and use no crossfade.

| Token | Light | Dark |
|---|---|---|
| `--x-canvas` | `#EDF3FC` | `#080F21` |
| `--x-surface` | `#FFFFFF` | `#111F38` |
| `--x-tint` | `#DDE8F8` | `#1A2E4B` |
| `--x-ink` | `#102443` | `#F4F7FF` |
| `--x-muted` | `#435773` | `#B9C9E2` |
| `--x-accent` | `#204FA8` | `#93B8FF` |
| `--x-cyan` | `#006879` | `#63E6F5` |
| `--x-success` | `#205E50` | `#8DDFC0` |
| `--x-warning` | `#775500` | `#FFD166` |
| `--x-danger` | `#993744` | `#FFACB9` |
| `--x-line` | `#617896` | `#7188AD` |
| `--x-divider` | `#D7E0ED` | `#293B56` |

**Proposed DD5 rev 2 semantic pairs:** opaque sRGB literals, rounded once from 12% semantic colour over light surface and 22% over dark surface. Foregrounds alias the existing semantic literals; no alpha on text/icons.

| Token | Light | Dark |
|---|---|---|
| `--x-accent-tint` | `#E4EAF5` | `#2E4164` |
| `--x-accent-fg` | `#204FA8` | `#93B8FF` |
| `--x-cyan-tint` | `#E0EDEF` | `#234B62` |
| `--x-cyan-fg` | `#006879` | `#63E6F5` |
| `--x-success-tint` | `#E4ECEA` | `#2C4956` |
| `--x-success-fg` | `#205E50` | `#8DDFC0` |
| `--x-warning-tint` | `#EFEBE0` | `#454642` |
| `--x-warning-fg` | `#775500` | `#FFD166` |
| `--x-danger-tint` | `#F3E7E9` | `#453E54` |
| `--x-danger-fg` | `#993744` | `#FFACB9` |


**Terminal theme (DD4/DD5, approved by the owner 2026-12-01):** identical in both app themes. Deep navy derives from the dark canvas/ink family; light foregrounds and panel/tint/line reuse dark-theme literals. These closed terminal pairs are additional exceptions to the general neutral composition rule below.

| Token | Light app | Dark app |
|---|---|---|
| `--x-terminal-bg` | `#0B1526` | `#0B1526` |
| `--x-terminal-fg` | `#F4F7FF` | `#F4F7FF` |
| `--x-terminal-muted` | `#B9C9E2` | `#B9C9E2` |
| `--x-terminal-red` | `#FFACB9` | `#FFACB9` |
| `--x-terminal-green` | `#8DDFC0` | `#8DDFC0` |
| `--x-terminal-yellow` | `#FFD166` | `#FFD166` |
| `--x-terminal-blue` | `#93B8FF` | `#93B8FF` |
| `--x-terminal-cyan` | `#63E6F5` | `#63E6F5` |
| `--x-terminal-panel` | `#1A2E4B` | `#1A2E4B` |
| `--x-terminal-tint` | `#2E4164` | `#2E4164` |
| `--x-terminal-line` | `#B9C9E2` | `#B9C9E2` |

Aliases: focus→accent, chart→cyan, selected→tint, inset→canvas. Meaningful foregrounds appear on **canvas/surface/tint**, plus surface text on accent for filled primary buttons and the selected Session section tab (owner decision D-P4-06; pair in §8.2), plus opaque chart marks on the explicitly inventoried translucent-area composite. All text and status glyphs use ink/muted/accent/cyan/success/warning/danger; all meet 4.5:1 even where large text would permit 3:1. Meaningful boundaries/axes/empty-outline/arc tracks use line (≥3:1); focus uses accent and charts cyan. Baseline excludes semantic badge fills; proposed DD5 rev 2 adds only the five tint/foreground pairs and surface-on-success/danger filled actions inventoried in §8.2. No opacity-dimmed disabled fields or overlapping data series. Selection uses ink/accent on tint. The decorative history area uses cyan at 12% fill opacity over surface; the line is opaque cyan at 2 px, and observation dots stay opaque. Both preserve every evidence gap. Baseline labels remain on neutral backgrounds; DD5 rev 2 status words/icon chips may use their matching semantic tint/foreground. In addition to neutral pairs, the opaque chart marks are checked against the composited area below. Runtime opacity is permitted only for this non-informational area, never text, status, axes, tracks or data marks; semantic tints use opaque literals. Neutral gaps separate axes/track outlines from cyan data and control borders from focus; do not rely on cyan-vs-line contrast.

`divider` is decorative only (panel separators/grid guides), not a control outline, chart scale, state indicator or the only boundary of a named region. It carries no information requiring a contrast threshold. Panel identity comes from headings/spacing; meaningful boundaries use line. Ink/cyan logo fills and negative space use the same neutral compositions; no accent touches ink. Original comparison A’s cutouts are surface. No new meaningful pair beyond this complete inventory (including chart/area-composite) is allowed without adding/checking it.


### 2.2 Type

| Token | Value | Use |
|---|---|---|
| `--x-font-ui` | `-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif` | All UI text, headings, navigation and values; system fonts only |
| `--x-font-mono` | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | Code and paths only |
| `--x-text-small` / `--x-leading-small` | `0.8125rem` / `1.25rem` | Secondary metadata (13/20 px at default root) |
| `--x-text-body` / `--x-leading-body` | `0.875rem` / `1.375rem` | Body and controls (14/22 px) |
| `--x-text-section` / `--x-leading-section` | `1.125rem` / `1.625rem` | Section headings (18/26 px) |
| `--x-text-title` / `--x-leading-title` | `1.75rem` / `2.125rem` | Page title (28/34 px) |
| `--x-text-value` / `--x-leading-value` | `1.75rem` / `2.125rem` | Summary values (28/34 px) |
| `--x-weight-normal` / `--x-weight-strong` | `400` / `600` | Body / headings, primary actions, selected items |
| `--x-tracking` | `0` | No uppercase tracking or condensed type |

Root default is 16 px; rem type and line height grow with text scaling. Use tabular numerals on numeric columns, no letter spacing. No text below small. No contrast exception is taken for large text: all text pairs meet 4.5:1. Paths/IDs wrap anywhere in details; title rows may ellipsize only if a keyboard reachable disclosure exposes the full text in place. Confidence, health, unavailable and coverage words never ellipsize.

After visual comparison (§8.3), cap only message/reasoning text bodies at 65ch and the available width, aligned to the existing leading edge (§6.3). This is a CSS reading-measure cap, not an exact character-count guarantee; no default type token changes.

### 2.3 Geometry, motion and stacking

| Tokens | Exact values / rules |
|---|---|
| `--x-space-1`, `--x-space-2`, `--x-space-3`, `--x-space-4`, `--x-space-5`, `--x-space-6`, `--x-space-8`, `--x-space-10` | `4px`, `8px`, `12px`, `16px`, `20px`, `24px`, `32px`, `40px` |
| `--x-radius-control`, `--x-radius-panel`, `--x-radius-badge` | `8px`, `12px`, `6px`; modern controls, panels and small status labels |
| `--x-border`, `--x-selected-border` | `1px solid var(--x-line)`, `2px solid var(--x-accent)` |
| `--x-focus-width`, `--x-focus-offset` | `2px`, `2px`; solid outline in `--x-focus`; reserve 4 px clearance inside scrolling edges |
| `--x-shadow-flat`, `--x-shadow-raised` | `none`, `none`; no card/panel shadows |
| `--x-control-height`, `--x-target-min`, `--x-row-min` | `36px`, `32px`, `104px`; Dashboard compact records override `--x-row-min` to `64px` at normal/wide widths (§6.1); all are minima, grow with wrapping/text scaling |
| `--x-chrome-height`, `--x-health-height` | `56px`, `36px` minimum; native title bar remains standard, outside content geometry |
| `--x-content-max`, `--x-panel-gap`, `--x-evidence-margin` | `1440px`, `24px`, `28px` |
| `--x-duration-state`, `--x-duration-disclosure`, `--x-ease` | `80ms`, `120ms`, `ease-out`; state background transition / disclosure opacity only |
| `--x-z-base`, `--x-z-sticky`, `--x-z-menu`, `--x-z-toast`, `--x-z-dialog`, `--x-z-tooltip` | `0`, `10`, `20`, `30`, `40`, `50` |
| `--x-break-narrow`, `--x-break-wide` | `800px`, `1200px`; CSS media queries repeat these literal values (custom properties cannot drive media queries) |
| `--x-window-min-width`, `--x-window-min-height` | `640px`, `560px` outer BrowserWindow minimum |
| `--x-window-default-width`, `--x-window-default-height` | `960px`, `640px` outer BrowserWindow initial size |

Normal: 800–1199 CSS px content width. Narrow: below 800; wide: at least 1200. Breakpoints use actual content viewport, not outer OS size. Below the minimum effective width (zoom/text testing), the narrow single column continues to reflow to 320 CSS px without horizontal page scrolling. No minimum-width table forces window overflow. Modal width is `min(640px, viewport minus 32px)`; wide diff preview uses `min(880px, viewport minus 32px)`, height at most viewport minus 32 px. Dialog body scrolls; title/footer remain visible and may wrap.

Use opaque canvas/surface/tint backgrounds, 4 px spacing base, 24 px panel gaps and main gutters (16 px narrow). Controls have 8 px corners, panels 12 px, small status labels 6 px. Panels are separated by tonal contrast and headings; a decorative 1 px divider may reinforce grouping. Controls/selection/meaningful chart boundaries retain the ≥3:1 line/accent ink. No hard/offset shadows, drop-shadow cards, stepped clip paths, bevels, checker strips, textures, glow or gradients. Default panel/card shadow is **none**. Menus/dialogs may remain shadowless too; this mock uses no elevation.


Focus is immediate: 2 px accent outline with a 2 px neutral gap and ≥4 px unclipped clearance. Hover changes only opaque tint. Retain 80/120 ms user-state/disclosure transitions; under reduced motion all transitions are zero. No animated graph, count-up, spinner, blink, pulse, smooth scroll or reorder animation, with one exception (D-P4-10): the `loading` glyph (§4) turns once per 900 ms, linear, while something the user is waiting for is in progress (Collection Starting/Restarting, Loading lines, a Retry in progress); under reduced motion it stands still. No checker trim, bevels, stepped corners, pixel UI icons, block charts, hard/offset/drop shadows, textures, glow or gradients. Only the logo keeps pixels.

### 2.4 Baseline viewports (D10)

Darwin Playwright `_electron` captures at outer sizes **960×640**, **720×640**, **640×560**, **1280×800**, in both light and dark. Record actual content dimensions in the test; force OS appearance through the test harness. 720 and 640 exercise narrow; 1280 exercises wide. Fixed synthetic clock, system fonts, deterministic data, animations off, and 1× device scale for comparison. Include 200% text and 320 CSS px reflow as accessibility cases, not new product window sizes. Baselines come from the approved implementation after Gate D; none are created by this document. Every screen and Session section includes complete, empty, loading, error, stale, unavailable and estimate fixtures where §6.13 applies. Review actual renders and console, not just PNG diffs.

Text-spacing verification applies these overrides together: line height **1.5 times font size**, paragraph spacing **2 times font size**, letter spacing **0.12em**, word spacing **0.16em**. Test both themes, including 320 CSS px and 200% text, through the existing same-origin stylesheet/CSSOM route. All content/actions remain available without overlap or clipping; wrapped navigation, dialog footer, records and virtual text remeasure and preserve focus/anchor. These are test overrides, not default tokens or a type redesign.

## 3. Status semantics

### 3.1 Lifecycle × confidence

**Proposed DD5 presentation override:** §1.3 DD5-01 replaces only the printed confirmed/heuristic suffix rules below; evidence mappings, glyphs, accessible confidence and non-default honesty remain. Rev 2 additionally applies the tint map below and §4 Lucide replacements. Until approval the baseline table remains binding.

The following 21 labels are exhaustive presentation mappings, not permission to synthesize unsupported states. Use the lifecycle icon in each row, plus the confidence icon in the column; both are 16 px. Accessible text equals the visible status string. Icons are hidden from assistive technology when text supplies the same meaning. All use the named semantic foreground on a neutral background, never a colored dot alone.

| Lifecycle / icon / color | Confirmed (`evidence-solid`) | Inferred (`evidence-open`) | Heuristic (`evidence-dashed`) |
|---|---|---|---|
| idle / `idle` / muted | Idle · confirmed | Idle · inferred | Idle · heuristic |
| busy / `busy` / accent | Busy · confirmed | Busy · inferred | Busy · heuristic |
| waiting-for-permission / `permission` / warning | Waiting for permission · confirmed | Waiting for permission · inferred | Probably waiting · heuristic |
| needs-input / `input` / warning | Needs input · confirmed | Needs input · inferred | Probably waiting · heuristic |
| error / `error` / danger | Error · confirmed | Error · inferred | Error · heuristic |
| ended / `ended` / muted | Ended · confirmed | Ended · inferred | Ended · heuristic |
| unknown / `unknown` / muted | Unknown · confirmed | Unknown · inferred | Unknown · heuristic |

For either heuristic wait, evidence details name the underlying lifecycle and reason; do not imply an observed permission prompt. Confidence is always spelled out, never reduced to a tooltip or glyph. Missing lifecycle/evidence renders `Unknown · heuristic`, with `No eligible state evidence`; it does not become Idle. Ended can be displayed only when supplied by eligible end/exit evidence, never an elapsed-time rule; the inferred/heuristic slots are defined for total presentation coverage and cannot authorize silence-based ending.

**Proposed DD5 rev 2 status palette (supersedes baseline colour/shape prose after approval):** Busy / Mission awaiting approval → accent; Waiting for permission / Needs input / Probably waiting → warning; Error / Failed → danger; Ended / Passed → success. Idle / Unknown / unavailable / Stale → neutral muted on tint, with the distinct §4 glyph; Stale keeps its time and last-known qualification. Every lifecycle pill includes one leading Lucide status icon and word; inferred/heuristic adds circle-dashed with the existing visible inferred/Probably waiting wording. Accessible evidence tier always remains. Neutral ownership labels keep the FR-23 words under Q1. Health Stale is neutral in rev 2; collection Restarting/Paused remains warning because collection is an independent operational state. Colour never replaces evidence or words.

### 3.2 Health, ownership and reasons

**Proposed DD5 presentation override:** §1.3 hides healthy row Connected text, retains abnormal states and applies the FR-23 Q1 visible-ownership fallback. Full facts remain accessible and in Details.

| Dimension | Encoding and words | Placement / behavior |
|---|---|---|
| Health connected | `link` + Connected, success | After lifecycle/confidence on every row and header |
| Health stale | `clock-gap` + Stale + last observed absolute time, warning | Last-known lifecycle remains, prefixed `Last known:` when collector is unavailable; no unqualified live label |
| Health detached | `unlink` + **Health: Detached**, muted | Visible dimension label on every occurrence, even when ownership is absent; separate from lifecycle, not Ended |
| Observed externally | `external` + Observed externally, muted | Every session row/header; includes external-terminal launches initiated here |
| Controlled here | `control` + Controlled here, accent | Only authoritative ownership evidence; never inferred from launch origin |
| Detached ownership | `unlink` + **Ownership: Detached**, muted | Visible dimension label on every occurrence, even when health is absent; ownership value remains exactly Detached (C27) |
| Finishing… | `settle` + Finishing…, muted | Reason after lifecycle, without changing its confidence; visible immediately during turn settle |
| Background work | `branch` + Background work, accent | Reason on settled busy, never a new lifecycle |
| Pending durability | `save-pending` + Pending durability, muted | Evidence margin while service reports uncommitted live data; receipt is not claimed durable |

Accessible compound order: `Status: Busy, confirmed. Reason: Finishing…. Health: Stale, last observed [time]. Ownership: Observed externally.` Health and ownership Detached may coexist; each field visibly names its dimension, and its accessible name matches that visible text. Unknown lifecycle uses a broken enclosure; Ended uses a closed square; Stale uses a clock with a missing segment. They remain distinguishable in monochrome.

### 3.3 Findings and attention

| Rule | Badge (warning + `finding`) | Evidence disclosure |
|---|---|---|
| R1 | R1 Possibly inactive | Time since progress, excluded suspended time, configured threshold; expected-work alternative `R1 expected inactivity` |
| R2 | R2 Repeated tool | Tool identity and repeated pattern count; raw args/results stay in the local item detail |
| R3 | R3 Repeated error | Error pattern, repetition count, linked occurrences |
| R4 | R4 Possible loop | Ordered repeated sequence and cycle count |
| R5 | R5 Long-running tool | Tool, start time, duration, threshold; expected-work alternative `R5 long-running tool` |

Badges are disclosure buttons named `Show evidence for R2 Repeated tool` (substitute exact badge). Disclosure is inline under that record; Escape closes and focuses its trigger. Evidence uses paged source items; show the service's finding identity/deduplication, never accumulate duplicate warnings. Progress clears a finding according to service evidence. A finding never terminates, answers a permission request or converts legitimate long work into confirmed error. Settings defaults follow PRD: R1 5 min; R2 4 repeats; R3 3 repeats; R4 2–3 tool sequence repeated 3 times; R5 10 min; turn settle 4 s. UI displays service-validated settings, not an independent timer-based classifier.

## 4. Iconography

**DD5 rev 2 — approved by the owner 2026-12-01.** Replace earlier hand-written status/navigation/action vectors with Lucide only (lucide-react 1.85.0, owner-approved D-A-04). Real nodes come from `node_modules/lucide-react/dist/esm/icons/<name>.mjs` (follow local alias exports to their canonical module); never redraw or approximate paths. Shared viewBox `0 0 24 24`, fill none, stroke currentColor, round caps/joins; stroke-width 2 at 16 px and 1.75 at 20 px (24 px empty states retain 1.75). SVG is aria-hidden when text/control names supply meaning. Existing §4.1 pixel logo is the sole hand-authored icon exception; preserve its geometry. No other package, vendor marks or emoji icons.

One icon per meaning across screens; semantic reuse (conversation navigation/count, approval/success) is intentional. Never use target for ownership, a branch for Settings, or bar-ended arrows for conversation navigation. Domain verbs and destructive consent retain words. Historical approved icon meanings/evidence distinctions remain governed by §1.3/§3 until approval. §10 records attribution and license notices.

| Action / state (legacy ID where applicable) | Lucide name | Why it reads correctly |
|---|---|---|
| Dashboard navigation | layout-dashboard | Distinct panel layout |
| Session navigation | messages-square | Conversation workspace |
| Agent Map navigation | network | Hierarchy, distinct from Fork |
| Settings navigation | settings | Familiar configuration gear |
| Missions navigation | target | Goal destination |
| Busy (busy) | activity | Work activity, no pause/stop shape |
| Waiting for permission (permission) | shield-alert | Explicit permission boundary |
| Needs input (input) | message-circle-question-mark | An answer is requested |
| Idle (idle) / mission Paused | circle-pause | Inactive/paused state, paired with exact state word |
| Mission awaiting approval | clipboard-check | Accent; run approval, distinct from an agent permission request |
| Pending task | hourglass | Waiting to start, without claiming a measured run |
| Ended (ended) | circle-check | Completed lifecycle, distinct from Stop |
| Error / Failed (error) | circle-x | Failure, distinct from Close |
| Unknown / unavailable (unknown) | circle-help | Missing knowledge, never zero |
| Stale (clock-gap) | clock-alert | Aging evidence with visible time |
| Confirmed (evidence-solid) | dot | Evidence dot, accessible tier retained |
| Inferred / heuristic (evidence-open/evidence-dashed) | circle-dashed | Uncertain evidence, explicit word/tier distinguishes them |
| Passed / succeeded (check) | check | Successful result |
| Connected (link) | link | Established connection |
| Collection rail indicator | 8 px CSS dot | One line: green dot + Collecting; Paused/Restarting use warning, Stopped uses danger. Full words (e.g. Collection: Running) in tooltip and accessible name; no link icon |
| Health / Ownership Detached (unlink) | unlink | Broken connection, dimension words remain |
| Observed externally / open external view (external) | square-arrow-out-up-right | External destination, never Launch |
| Controlled here (control) | shield-check | Verified local authority, never inferred |
| Finishing (settle) | list-end | Settling at end of work |
| Background work / subagent (branch) | git-branch | Branching work |
| Pending durability (save-pending) | save | Pending storage, with words |
| Finding / warning (finding) | triangle-alert | Caution with evidence access |
| Close (close) | x | Universal dismissal |
| Back (back) | arrow-left | Previous view |
| More (more) | ellipsis | Overflow actions |
| Details / information (information) | info | Explanation rather than mutation |
| Search (search) | search | Familiar magnifier |
| Filter | list-filter | Filter a list |
| Copy | copy | Duplicated sheets |
| Refresh / Rescan | rotate-cw | Repeat observation |
| Go to first turn | chevrons-up | Conversation navigation, no upload bar |
| Go to latest | chevrons-down | Conversation navigation, no download bar |
| Expand / Collapse (chevron) | chevron-right / chevron-down | Disclosure direction |
| Hide / Show terminal | panel-bottom-close / panel-bottom-open | Panel visibility, distinct from output navigation |
| Accessible output | accessibility | Alternate accessible reading mode |
| Enter terminal | terminal | Explicit input destination |
| Launch (launch) | rocket | Start new process |
| Resume | play | Continue existing work |
| Fork | git-fork | Create distinct work branch |
| Approve / Allow once | check | Affirm exactly the named scope |
| Stop / End terminal | square | Stop a process; words remain |
| Deny | ban | Refuse permission, distinct from dismissal |
| Interrupt (owned turn) | circle-pause | Pause the running turn; the word remains (§6.15.4, mock D-A-14) |
| Send prompt | play | Send the owner's prompt to an owned session (§6.15.4, mock D-A-14) |
| Quit Xaibo | power | Exit application with confirmation |
| New worktree | git-branch-plus | Create checkout branch |
| Add (plus) | plus | Add an item |
| Remove (minus) | minus | Remove an item |
| Folder / Set path (folder) | folder | Choose directory |
| File (file) | file | File, distinct from Session navigation |
| Pin (pin) | pin | Keep an item pinned |
| Archive (archive) | archive | Archive storage |
| Trash (trash) | trash-2 | Deletion keeps explicit scope words |
| Restore / Undo (restore) | undo-2 | Reverse named action |
| History (history) | history | Prior events |
| Monthly chart (compare) | chart-column | Usage bars, not a Compare screen |
| Loading (hourglass/loading) | hourglass / loader-circle | Static wait / progress under existing motion rule |
| Agents metric | bot | Agent count |
| Sessions metric | messages-square | Same conversation meaning as navigation |
| Tokens metric | coins | Measured consumption, label retained |
| Cost metric | dollar-sign | Estimated currency, ~ and qualifiers retained |

### 4.1 Refined A / Field lens brand mark (DD2-05)

The only pixel element. Exact owner-approved 16×16 rect grid; negative space is neutral, cyan never covers ink. Plain system-UI text Xaibo follows it. Status/nav/action icons retain the round-stroke §4 geometry.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="32" height="32" role="img" aria-label="Xaibo detective" shape-rendering="crispEdges"><rect x="6" y="1" width="4" height="1" fill="var(--x-ink)"/><rect x="5" y="2" width="6" height="1" fill="var(--x-ink)"/><rect x="4" y="3" width="8" height="1" fill="var(--x-ink)"/><rect x="4" y="4" width="1" height="1" fill="var(--x-ink)"/><rect x="9" y="4" width="3" height="1" fill="var(--x-ink)"/><rect x="2" y="5" width="12" height="1" fill="var(--x-ink)"/><rect x="3" y="6" width="10" height="1" fill="var(--x-ink)"/><rect x="4" y="7" width="1" height="1" fill="var(--x-ink)"/><rect x="7" y="7" width="2" height="1" fill="var(--x-ink)"/><rect x="11" y="7" width="1" height="1" fill="var(--x-ink)"/><rect x="4" y="8" width="1" height="1" fill="var(--x-ink)"/><rect x="7" y="8" width="2" height="1" fill="var(--x-ink)"/><rect x="11" y="8" width="1" height="1" fill="var(--x-ink)"/><rect x="5" y="9" width="5" height="1" fill="var(--x-ink)"/><rect x="3" y="10" width="3" height="1" fill="var(--x-ink)"/><rect x="7" y="10" width="2" height="1" fill="var(--x-ink)"/><rect x="12" y="10" width="3" height="1" fill="var(--x-cyan)"/><rect x="2" y="11" width="4" height="1" fill="var(--x-ink)"/><rect x="7" y="11" width="2" height="1" fill="var(--x-ink)"/><rect x="11" y="11" width="1" height="1" fill="var(--x-cyan)"/><rect x="15" y="11" width="1" height="1" fill="var(--x-cyan)"/><rect x="2" y="12" width="5" height="1" fill="var(--x-ink)"/><rect x="8" y="12" width="1" height="1" fill="var(--x-ink)"/><rect x="11" y="12" width="1" height="1" fill="var(--x-cyan)"/><rect x="15" y="12" width="1" height="1" fill="var(--x-cyan)"/><rect x="1" y="13" width="6" height="1" fill="var(--x-ink)"/><rect x="8" y="13" width="1" height="1" fill="var(--x-ink)"/><rect x="11" y="13" width="1" height="1" fill="var(--x-cyan)"/><rect x="15" y="13" width="1" height="1" fill="var(--x-cyan)"/><rect x="1" y="14" width="6" height="1" fill="var(--x-ink)"/><rect x="8" y="14" width="2" height="1" fill="var(--x-ink)"/><rect x="12" y="14" width="3" height="1" fill="var(--x-cyan)"/><rect x="2" y="15" width="8" height="1" fill="var(--x-ink)"/><rect x="15" y="15" width="1" height="1" fill="var(--x-cyan)"/></svg>
```

## 5. Components and interaction

### 5.1 Common state contract

**Proposed DD5 rev 2 component override:** primary = surface on accent; **Approve / Allow once = surface on success**; destructive confirmation (**End terminal, Stop, Quit Xaibo, Remove worktree, Deny**) = surface on danger. Only the active next action is filled. Permission request therefore has green Allow once and danger-outline Deny; Deny opens a Cancel-default confirmation with the red filled action. Toolbar destruction uses danger ghost/outline and retains its confirmation. Secondary stays outline. Filled hover retains its colours and underlines the label; semantic ghost hover uses matching foreground/tint. Generic icon hover uses accent-fg/accent-tint. Focus always uses accent with a 2 px neutral offset; never ring directly against an unlisted semantic fill. Static lifecycle badges have no hover/border: tinted pill + dot/glyph + word. Ownership/reasons stay inline.

Stat tiles: a 36 px rounded-square chip with a 20 px Lucide icon: agents bot/accent, sessions messages-square/cyan, tokens coins/warning, cost dollar-sign/success. Values/qualifiers stay outside on neutral. Directional delta badges require a measured comparison with its baseline/time; omit them in these specimens because no comparison is supplied. Navigation retains visible area names, distinct icons and a semantic active pill: Dashboard accent, Session cyan, Agent Map success, Settings neutral, Missions warning. Inactive icons may use the same semantic foreground on neutral; active words use its matching tint/foreground (Settings muted/tint). No shadows, new typography or dependencies.


All components use §2. Enabled default: ink on surface, line boundary. Hover: tint, same text. Focus-visible: §2 ring, never removed by selection. Active/pressed: tint plus 2 px inset accent outline (no movement). Selected: tint, 2 px leading accent rule, check glyph and selected/current semantic attribute (the selected Session section tab is surface on accent instead, D-P4-06). Disabled: muted on tint, line border, visible reason; never reduced opacity. Where an element has no action (badge, heading, meter), hover/active/disabled/selected are **not applicable** and do not create false affordances; selection of text still works. Error: danger glyph + explanation, `aria-invalid` for fields; warning: warning glyph + text. Controls always retain focus outline in error and selected states. Native form widgets use explicit neutral surfaces and line outlines; default browser blue is not a new palette token.

| Pattern | Construction / content | States and keyboard |
|---|---|---|
| Action button / icon button | 36 px minimum height, 12 px horizontal padding; text action; icon-only 36×36 with accessible name. Primary = surface text on accent fill (D-P4-06); secondary = ink/line; destructive = danger text with explicit verb. | Common states. Space/Enter activate; Tab traverses. Disabled uses native disabled plus adjacent readable reason; no tooltip-only explanation. |
| Link | Underlined accent text; internal navigation uses an actual link with current-page state; no transcript autolinks. | Hover tint; focus ring; Enter navigates. Visited color unchanged. |
| Text/search/number field | Visible label above; hint/error below, associated through `aria-describedby`; 36 px minimum; surface background/line border; text 14 px. Clear search is named `Clear search`. | Common field states and validation below; native editing keys. Search submits on Enter; Escape clears only when field nonempty, otherwise returns to prior result anchor; no global interception during editing. |
| Select, checkbox, radio | Native semantics, label plus explanation; checkbox square 18 px within 32 px target; check mark ink/accent on surface. | Tab, Space; native select/radio arrows. Selected checkbox adds check, not color alone. Invalid numbers retain typed text plus range hint. |
| Scope/filter group | Fieldset + legend; native selects/date inputs; Apply and Reset buttons; selection summary text. | DOM order matches visual. Changes commit on Apply (prevents focus jump or expensive repeated queries); Reset clears applicable filters. |
| Status/ownership/reason badge | Inline glyph + full words; no pill fill; 4 px icon gap. 13 px text with wrapping. | Static labels have no hover/action. Evidence trigger is a separate labeled disclosure button. Selected state belongs to containing row only. |
| Banner | Surface, 2 px line border, 4 px leading semantic rule, 20 px glyph, heading + explanation + action; no content hidden behind hover. | New urgent collection loss `role=alert` once; normal updates `role=status` polite; Retry/Review named. No dismissal for an ongoing gap; resolved banners move to available evidence history. |
| Virtualized record list | Semantic list of records; each record's primary button contains title plus concise agent/project/state; secondary detail is a sibling, never nested inside a button. §5.2. | One roving primary record tab stop; Arrow Up/Down, Home/End within loaded range; Enter opens. Tab reaches selected record actions, then continuation. |
| Detail table | Semantic table with caption and column headers; only currently fetched page; data left, numeric values right. No interactive grid role. | Static cells readable in normal reading order; controls Tab in row order. Below 800 px, each row becomes a labeled definition record preserving header names. |
| Disclosure / evidence detail | Text button + chevron, `aria-expanded`/`aria-controls`, immediately following content; content on canvas. | Enter/Space toggles; Escape closes nearest disclosure containing focus; restore trigger. No focus trap. |
| Section selector | Wrapping native text buttons in a programmatically named group; `aria-pressed` for active view/section/mode; `aria-controls` references mounted controlled-body container with corresponding visible heading. | Tab to selected button; Left/Right changes roving focus in DOM order across wrapped lines, Home/End endpoints; Enter/Space commits. Tab/Shift+Tab exits into the existing page sequence; Up/Down scrolls normally. Arrows alone neither fetch another section nor move focus into it. No hover activation. |
| Conversation record | Plain-text role-labeled message block, neutral surface; no bubble tails, avatars or vendor colors. Owner/agent geometry, reasoning and tool disclosures in §6.3. | Static message text; one roving item control for details; Tab to selected item's disclosures/actions, then continuation. Reasoning/tool content collapsed initially; explicit Enter/Space expands. |
| Hierarchy outline | Agent Map ARIA tree, §6.5.1; chevron, file/folder/branch glyphs, text/status/counts; node/connector appearance using a single semantic tree, with bounded decorative SVG curves and the existing palette (§6.5.1); no interactive graphical canvas. | Roving treeitem focus; Up/Down, Left/Right, Home/End, Enter selection, Space expansion; separate integration actions outside tree. Common hover/focus/selected/disabled states; collapse does not imply disconnection. |
| Menu | More actions button opens a bordered surface, max-height 320 px, scrolls; each item ≥32 px. | First enabled item focused; Up/Down, Home/End, typeahead; Enter/Space runs; Escape restores trigger. Click outside closes; no implicit action. Disabled entries remain explained in adjacent text. |
| Dialog | HTML `dialog` opened with `showModal()`, named by visible heading, with description, neutral background, solid border and no shadow; transparent backdrop; no open/close animation. Browser modality supplies top layer, inert outside content and focus containment; no second manual focus trap. Close/Cancel always visible. | Escape = Cancel before submission. Initial focus is first field for forms, Cancel for destructive/conflict warnings. Known active transaction blocks dismissal, labels `Applying changes…` and keeps keyboard access to status; terminal failure/lost result provides Close as below. §5.4 restoration. |
| Confirmation | Scope text, concrete consequence, Cancel + verb naming action. No typed-name challenge. Never treat Return anywhere as default destructive submit. | Cancel initially focused; explicit click/Space/Enter on destructive button required. Dialog transaction states below and §5.4 restoration apply. |
| Undo notice | Surface bordered inline notice fixed bottom trailing, at most 360 px wide, one at a time; stacking actions updates `Undo latest Trash`. Remains until dismissed, undone, next Trash action or navigation. | Polite announcement without focus theft; Tab-accessible Undo/Dismiss; no timer expiry. Unavailable Undo after purge gives explanation and Session list link. |
| Meter | Hand-written horizontal SVG: 12 px high track, 2 px line outline, accent used segment; separate visible value and exact text. No segments for unmeasured composition. | Static meter is not a tab stop; Details button is. `role=meter` with named quantity and value text only with valid domain; otherwise descriptive text, no invented `aria-valuenow`. |
| Chart | Hand-written SVG + visible numeric labels + paged text table, Dashboard §6.1.1. No canvas or chart library. | Month controls reachable via roving buttons beside the SVG; Arrow Left/Right and Home/End within fetched months; Enter opens detail; Tab reaches table and paging. Values never tooltip-only. |
| Diff preview | Unified one-column plain text, line numbers, `+`/`−`/unchanged prefixes; additions success, removals danger, unchanged ink on canvas. Item checkbox/title above each change; syntax is not color-dependent. | Tab item checkboxes, scrollable diff (`tabindex=0`, named), conflict details, Cancel/Apply. Native arrows scroll text; Escape cancels. Unchecked changes are excluded and preview recalculated before Apply. |
| Empty/loading/error block | 24 px glyph, heading, one explanatory sentence, action where useful. No mascot or artificial skeleton data. | First empty is not a tab stop; action is. `aria-busy` on loading region only; error Retry keeps existing data. Estimate/unavailable are text states, not skeletons. |

Labeled facts name each quantity once. Render complete fallbacks **Model unavailable** and **Context unavailable** once, without prepending a second Model/Context label or repeating it in the accessible name. Keep **Estimated cost** visibly labeling **~$ unavailable**, which does not name its quantity. Source-specific reasons and all fixed-label wording remain; **Unavailable from passive sources** still needs its quantity label. Available values retain normal field labels (§7.2).

Field validation associates each visible hint and currently displayed error through `aria-describedby`; `aria-invalid` matches the displayed validation state. Untouched fields must not announce an error merely on initial focus. On blur/committed change or attempted Save/Apply, show the relevant error and corrective constraint without discarding the edit. Announce a newly displayed non-submit error once through the active surface's polite announcer. Failed submission focuses the first invalid field so its associated error is read there, without a duplicate live announcement. Correction removes stale error references and retains ordinary hints. Service schema validation remains authoritative; browser validity alone cannot approve a write.

Dialog transactions distinguish **Applying changes…**, terminal failure and **Outcome unavailable** after a lost connection/result. Keep dismissal blocked during a known active transaction. On terminal failure or loss of result, stop indefinite progress, show the known reason and provide **Close**. For an unknown outcome explain: **The result is unavailable. Closing this dialog does not cancel the operation.** Disable resubmission until existing service reconciliation establishes the outcome; absence of a result never means success, rollback or cancellation. No automatic retry, guessed timeout, new status API or new cancellation capability is implied. Use the bundled stylesheet and existing neutral/line tokens. A dialog-local status/error announcer handles its transaction while the outside page is inert; avoid duplicate announcements when it closes.

Selector group names are **Dashboard view**, **Session section**, **Session list mode** and **Agent Map mode** (§6.1, §6.3–6.5). Preserve native buttons and manual activation; do not add icon navigation or tablist/tab roles piecemeal. Do not leave `aria-controls` references to unmounted content.

### 5.2 Paging, long content and live change

All session/attention/history/search/transcript/timeline/tool/subagent/file/Agents lists and the flattened expanded Agent Map outline use the same Phase 4 `@tanstack/react-virtual` primitive, variable heights, overscan 3 records each side. Default page request 50 records, hard service cap 100; smaller Map root/child and Agents pages are specified in §6.5–6.5.1. Content slice request is at most 16 KiB of UTF-8-safe source text. Conversation message text initially expands the first 4 KiB; **tool inputs/results and available reasoning start collapsed**, showing only their bounded metadata summary until explicit expansion. Thereafter `Show more` reveals the remainder of the fetched slice, then `Load more text` requests the next slice. Cuts never split a code point. Explicit `Load more` below each list remains available; reaching a loaded edge by arrow may fetch once and announces `Loading next page`. No endless scroll-only flow. DOM holds viewport records plus overscan and at most one focused record; changing focus scrolls/mounts its target before focus assignment. Do not set `aria-activedescendant` to an unmounted node.

Keep at most 3 pages of detailed list data and 4 fetched text slices per open item in renderer memory; evict farthest from viewport, retain cursor/scroll anchor, and provide `Load previous` to return. Selection, its pending focus target and anchor cannot be evicted before safe focus handoff. Long text is itself chunk-virtualized, so a single long tool output cannot defeat list virtualization. Byte offsets/cursors and counts come from the service; no renderer full scan. DOM order is reading order; recycled rows have stable record keys and exact accessible ordinal when supplied. Home/End mean loaded range, not the entire archive; `Load more` explicitly reaches the next range. Never announce an invented total. Continuation text reads `More records available` / `End of available records` / `More content available`.

Page fetches do not obscure the live list. Successful pagination keeps focus on continuation and announces `[count] more records loaded`; `Go to first new record` focuses the first appended primary control when requested. Failed pagination keeps the cursor and focus on Retry; partial pages remain visible. Live insertion preserves the current scroll anchor and focused record, and offers `New activity available` to intentionally jump to the top. Live reordering is held while focus or pointer is within the list; reconcile when leaving or activating that control. Do not auto-scroll the transcript; `Go to latest` is explicit. Virtual offsets/spacers must work under the existing CSP using the bundled same-origin stylesheet's CSSOM; do not require inline style blocks, `unsafe-inline`, a second stylesheet or an injected style library.

Untrusted text is React text, rendered in `pre`-style whitespace with wrapping (`pre-wrap`, overflow-wrap anywhere). Ordinary newline/tab remain layout whitespace; ESC, NUL, other nonprinting controls and bidi formatting controls use visible escaped forms such as `\u001B`, `\u0000`. ANSI sequences remain escaped literal characters, with no terminal interpretation. No markdown, rich link preview, HTML, syntax color or content-derived CSS/attributes. Copy content copies the visible escaped text, explicitly labeled `Copy visible text`. Native source remains local and untouched. Details for each item include source kind, source/observation times, evidence completeness, model where applicable, and source locator only in local UI; logs and test artifacts stay content-free or synthetic.

### 5.3 Keyboard and navigation foundation

First Tab reveals `Skip to main content`. Then: window navigation links → persistent health Review button if present → area primary action → area controls → main records/details → continuation. Top navigation is a semantic nav, ordinary Tab links; no global single-letter shortcuts. Standard macOS copy/select/find editing behavior stays intact; Command+F focuses Session's FTS search, navigating to Session's list first if necessary and preserving the open conversation. Escape closes the innermost menu/dialog/disclosure, never destroys a session or quits. Choosing an area link focuses its h1 (`tabindex=-1`) and announces its name once; choosing a session from Dashboard, Session list or Agent Map focuses that selected conversation's title instead (§6.3). `Back to session list` restores the selected list record/filter/page/scroll; `Return to Dashboard` or `Return to Agent Map` restores the cross-area invoker and its expansion/scroll state. If gone, use nearest following record, then previous, then the relevant list/tree heading. Refreshing a background page never steals focus. No focus changes for numeric/status updates. Area navigation preserves each area's last query, selection and bounded cursor/anchor state; it does not retain an unbounded DOM or page cache.

### 5.4 Confirmation and restoration inventory

| Action / close path | Confirmation content | Return target on completion / cancellation |
|---|---|---|
| Trash | Immediate reversible action, no confirmation; Undo notice names Xaibo copy | Following primary record; if none previous; if empty list heading. Undo restores item and focuses its primary control. |
| Restore from Trash | Immediate; removal from current Trash list announced | Following/previous record then Trash heading; optional `Open restored session` link. |
| Purge / Trash purge | `Purge Xaibo copy?` + selected item count + suppression/Re-import effect; `Native files are untouched. This is logical deletion, not forensic secure erasure.` | Cancel → exact Purge trigger. Success → following/previous record then list heading; session purge → source list heading if no adjacent row. |
| Clear usage history | Removes monthly totals and excludes all consumption already observed at confirmation from future calculation/settlement; afterwards new usage can appear. Separate from session deletion. | Cancel/success → Clear usage history button; success status nearby. Do not imply account snapshots or session content are deleted by this FR-52 action. |
| Disconnect | Preview exact owned changes; `Existing history remains available`; unresolved conflicts listed | Cancel → Disconnect trigger in Agent Map's integration panel; success → same profile panel heading because button may become Connect. |
| Full Uninstall | Preview all manifest-owned removal/restoration; conflicts preserved; history deletion is separate, never preselected | Cancel → Uninstall trigger; success → remaining profile/agent integration heading, or originating Agents list row, then its list heading if removed. |
| Connect/config preview | Apply only checked items after hash recheck/self-check; no silent config write | Cancel → Connect/opt-in trigger in integration panel; success → profile panel heading + receipt status; failure → error heading in dialog, Retry only after fresh preview. |
| Move to project/folder | Select target; Save updates Xaibo overlay, not cwd/native files | Cancel → Move trigger; success → moved record if visible, otherwise source list heading with `View moved session` link. |
| Launch / concurrency | §6.7–6.8 | Cancel → Launch/Resume trigger. Successful launch → provisional row; bound session keeps same focus anchor. |
| Inline scope history / evidence / full title | No mutation | Close → its disclosure trigger; if removed, containing row or section heading. |
| Open integration / close integration panel | Agents list Open integration selects that agent/profile; no mutation until an explicit action | Open → panel heading; Back to map/Close → originating Agents row/action with Agents mode and scroll restored; next/previous row then Agents heading if removed. Dashboard invocations restore prior Map mode/anchor on Back to map and their Dashboard invoker on Return to Dashboard (§6.5.1). Tree collapse first moves descendant focus to the surviving ancestor. |
| Open session across areas / return | No mutation; preserve source and Session browser states independently | Open → conversation title; Return to Dashboard/Agent Map → exact source record/treeitem, then following/previous/ancestor/heading fallback. Session list paging never resets on return. |
| v1-A Hide terminal (proposed DD4) | No termination, no confirmation; explicit End terminal is separate (§6.15.2) | Move focus to Show terminal in the retained heading row before hiding; restore terminal input only on explicit Enter terminal. |
| v1-A End terminal / Quit (proposed DD4) | Named live processes and loss of unsaved work; Cancel default; Quit is one main-owned warning before any teardown | Cancel → exact invoker or prior window focus; End success → terminal heading; confirmed Quit exits only after coordinated teardown. |
| v1-A protocol request (proposed DD4) | Exact request and scope; no automatic response or blanket approval | Keep focus on request outcome; dismissal returns its trigger; expired request keeps readable outcome with disabled responses. |
| v1-A worktree create/remove (proposed DD4) | One current write preview and creation confirmation; removal separately confirmed; grant renewal separate | Cancel → New worktree/Remove worktree trigger; result → worktree result heading with explicit Launch/Review/Remove choices. |
| Generic menu/dialog close | No mutation or Cancel; terminal failure/lost-result Close follows §5.1 and does not cancel the operation | Exact invoker; if deleted/disabled, nearest enabled sibling action, then containing heading. |

Pin/Unpin, Archive/Unarchive and Keep are reversible toggles with `aria-pressed` and immediate polite success/failure; if a filter removes the record, use following/previous/list-heading fallback. If Undo restores an item that no longer qualifies for the current list/filter, focus that list heading and offer `Open restored session`; never force a filter change. Re-import asks confirmation that suppression will be removed and available native content may be read again; source absence keeps `Transcript only, not resumable` and unavailable reason. Success returns to the reimported row if available, otherwise the suppression list heading. Focus restoration uses stable record identity internally, never titles as selectors.

Native dialog focus return suffices for a surviving visible invoker. If it disappeared, became disabled or moved into a hidden pane, explicitly restore the specified fallback and expose its correct narrow pane. Terminal failure and Outcome unavailable Close use these same restoration targets; closing never establishes a mutation outcome or enables resubmission before existing service reconciliation.

## 6. Screens and surface states

### 6.0 Shared window frame

**Proposed DD5 amendment — §1.3:** Keep the rail, five shipped destinations, system appearance and persistent collection band. Universal Review/Details/Close actions use §1.3 icons. Rev 2 uses §4 distinct nav icons and §5 semantic active pills. Collection dot: Running success, Paused/Restarting warning, Stopped danger; exact words remain. Collection: Running remains visible: collection health is an independent operational fact, not a session default. Running mission strips retain scoped Stop, expiry and uncertainty words; hide only optional zero badges. No global Launch or extra navigation.

Standard native macOS title bar and traffic lights. At ≥1200 CSS px content width a 184 px leading surface rail contains the mark/name, vertical text links; the wrapping persistent collection band leads the content column. Rail padding 16 px; it scrolls with the document so text scaling never hides links. Main occupies the remaining width. Below 1200 use a surface navigation band, minimum 56 px: Xaibo mark/name at leading 24 px gutter; ordinary links in order **Dashboard**, **Session**, **Agent Map**, **Settings**. Session is the retained owner name, not a contextual fifth destination. In the top band use a wrapping flex list, 16 px gap, minimum 36 px link height, natural text widths, no equal-width four-column assumption. A later owner-approved fifth link appends in the same list and wraps without reducing text or target size; no fifth placeholder or empty slot is rendered now. Below 800 px the wordmark occupies the first line and navigation follows on as many lines as needed. At effective widths below 640 px the same text links continue wrapping. No icon-only rail, hamburger or horizontal scrolling. Mark/name is static; Launch is **inside Session**, not a global navigation action. Current area has aria-current=page, tint and leading accent/check selection treatment. Internal Session sections/history/Trash, Dashboard history/chart and Agent Map integration panel are never extra top-level areas.

After navigation in DOM order and above main quantities, the persistent collection band (minimum 36 px): `Collection: Starting / Running / Restarting / Stopped / Paused (disk full)`, glyph, last service observation and Review action for problems. Running gets link/success; Starting loading/muted; Restarting loading/warning (animated, D-P4-10); the glyph's box is centered on the text line; Stopped ended/danger; Paused (disk full) finding/warning (D-P4-09: the service runs but cannot store, so it is never shown as Running; the band shows it in every area, and live labels are qualified as last known since the pause began, as for a stopped or restarting collector). Read-only recovery shows its own explanatory banner and disables writes with a reason, while readable history remains usable. The band can grow, never overlap main. On restart retain already painted data as last-known, qualify health, cancel orphan pending requests, rebind/resync from the service, and preserve anchors. A stopped/restarting collector has **no** unqualified live indicator anywhere, including tray, counts or rows.

The remaining main region has 24 px padding normal/wide, 16 px narrow, centered at maximum 1440 px, border-box and min-width:0. Each page uses one main vertical scroll plus explicitly named virtual-list/detail scrollports; Dashboard instead uses its main scrollport directly for the active list (§6.1), with no nested monitoring scrollport. No horizontal page scroll. Sticky elements stay within their named scrollport, never cover the focus ring. Page titles precede their controls. Every screen uses §5.3 navigation and §5.4 restoration; the following sections name its local order and layout.

| Current area | In-area surfaces; no separate top-level link |
|---|---|
| Dashboard | Live observation/attention, usage scopes and their 45-day day-paged history, monthly usage chart/quota peaks |
| Session | Live/past session list, FTS/projects/folders/organization/Trash/suppression, read-only chat and details, Phase 7 launch/resume patterns |
| Agent Map | Repository/worktree/session hierarchy, separate Agents list and selected agent/profile integration/Add agent panel |
| Settings | Existing retention/storage/prices/startup/threshold/notification settings |

### 6.1 Dashboard (A1, A2, A4 monthly chart)

**Proposed DD5 amendment — §1.3:** Use §1.3 for all rows and quantities. Live session cards open through the card/title hit region; remove every repeated filled Open session. Details and More are sibling icons. Show title, agent/project, lifecycle, non-default confidence/health, model and last activity; path/origin/retention go to Details. Keep ownership words under Q1. No confirmed suffix, Coverage — or end-of-records text. Summary quantities retain names, denominator/partial warnings and source/time; measured zero is still zero. Segmented Live sessions / Needs attention / Usage and history uses tint selection. No primary is necessary here. Rev 2 adds §5 metric icon chips; no invented comparison deltas. Set path… uses a folder icon with its old accessible name; integration remains an explicit action.

**DD6 amendment — approved by the owner 2026-12-04 (§6.16.1):** append Compare after Usage and history in the local view controls. Compare keeps collection health and coverage notices, replaces the active body and omits the four live-set tiles; the order below continues to apply to the other views. Preserve each view’s filters, selection and scroll anchor.

Dashboard order: h1 and wrapping local view controls **Live sessions**, **Needs attention [n]**, **Usage and history** → coverage notices → four shared fact tiles → active view. Live sessions starts selected. Only the active view mounts/fetches charts. Keep count, Last known/time, focus, bounded paging and restoration semantics. Four tiles use 4/2/1 columns at ≥1200 / 800–1199 / <800; system UI 28 px values, exact text and coverage. Slim categorical microbars describe the loaded deduplicated live set, never a time trend. Loading/error has no bars. Panels use tonal surfaces, 12 px radii, 24 px gaps, decorative 1 px dividers and no shadows. No greeting, performance score or inferred total.

Usage and history has one selected scope/stream/window history panel beside its continuous quota arc (1.85:1 at wide widths; stack below 800). Scope selection never merges readings or curves; existing scope labels/readings remain available. The lower row contains current-state summary, Agents and monthly empty state; stack naturally at narrow widths. Live/attention retain the available main monitoring space; Agents follows those lists. The chart → source and evidence contract is:

| Chart | Real source | Ships now or later | Honesty / empty state |
|---|---|---|---|
| Active agents tile microbars | `SessionRow.agent`, `live.lifecycle`; same ACTIVE set as `liveSetSummary()` | Phase 4: counts by agent for loaded, deduplicated live set; not history. No profile claim; active bars count only busy/waiting-for-permission/needs-input sessions, not idle/error members. | Loaded subset if `more`; loading/error has no bars. |
| Sessions tile discrete microbars / live-state distribution | `SessionRow.live.lifecycle` from `liveSet` + deltas | Phase 4: idle/busy/permission/input/error/unknown counts. Null live → Unknown. Include every lifecycle if supplied. | Exact counts + text legend/table; capped feed says loaded subset, never global percentage. |
| Observed tokens tile microbars | `SessionRow.tokens`, `tokensComplete`; `overview/totals.ts` | Phase 4: one discrete slim rounded bar per displayed session, same consumed input+output basis; total remains `liveSetSummary`. | Null stays unavailable, not zero; incomplete known subtotal, eligible/observed coverage beside value. |
| Estimated cost tile microbars | `SessionRow.costUsd`, `costCoverage`; `overview/totals.ts` | Phase 4: discrete slim rounded bars for per-session estimates of the displayed rows, no time trend. | Always `~$`, known subtotal/provenance/coverage; unavailable sessions have no bar; exclude overlapping parent/child scopes per existing policy. |
| Large observed-quota history + optional quota sparkline | `UsageApi.history()` → `usageHistory` port → `answerUsageHistory()` in `src/service/api.ts`; `UsageRecord` | Phase 4: selected scope+stream/day only, existing cursor pages (≤100/page). MeasuredAt x-axis, usedPercent y-axis. | Round observation points with straight joins only between adjacent observed minutes of the same window/reset. Joins indicate sequence, not measured intermediate values. Break at missing minutes, null, transition, reset/window changes; no data carry-forward or interpolated measurements. Any translucent area is decorative sequence emphasis and has the same breaks; no smoothing, forecast or filled missing intervals. Explicit loaded time range and Load more. |
| Continuous arc quota gauge | `UsageApi.usage()` → `usage` port → `usageScopes()`; `UsageScope`, `usageView()` | Phase 4: one selected scope/stream/window. Continuous 0–100% arc with exact percentage alongside. | Clamp art to 100, retain >100% text/Above displayed scale. Reset passed hides current meter; stale/time unknown/account-scope labels retained. No observations yet / source-specific unavailable. Never overall score or remaining quota. |
| Monthly consumed-token / ~$ bar ledger | Approved design §6.1.1; monthly ledger query is absent from current `PortRequest` | Phase 5 design only: use approved disjoint settled monthly totals when service contract exists. | App until then: No observations yet — monthly totals are not available in this phase. No synthetic bars, count-derived totals, forecast or new endpoint implied. |


Every graph has a visible title, scope, unit, range, source/observation time, exact values and a semantic table/list alternative. Decorative microbars are aria-hidden beside the same exact textual facts; chart SVG gets one concise accessible summary, not one node per pixel. No hover-only facts. Cap marks to the loaded page/window; explicit Load more keeps current chart and focus, never silently fetch all 45 days. Empty/loading/error retain words and prior evidence where available; no empty 0% gauge. Known missing minutes are visual breaks, not a measured zero. Different scopes/streams never form one curve or blended gauge.

Live sessions and Needs attention each use the **entire remaining main viewport**, rather than fixed 320/160 px boxes or two competing scroll regions. Their virtualizer observes the Dashboard main scrollport and measures the preceding header/summary as its scroll offset; the active list fills at least the remaining height and grows with its bounded loaded pages. Header, agent strip, notices and summary scroll away in that same scrollport, so tall notices or text scaling cannot leave a clipped list below fixed chrome. No list minimum forces an outer scrollbar. Named list headings remain in reading order. Switching views preserves each view's bounded pages, selection and scroll anchor; inactive views are inert/unmounted. Left/Right, Home/End rove view buttons, Enter/Space selects and keeps focus on the button; Tab enters that view's controls/list. There is no focus jump on attention-count changes. The selected view and anchor restore on Return to Dashboard; if its source record vanished use §5.3 fallback.

Normal/wide live records are compact two-line records, minimum 64 px including padding; they may grow to wrap words and focusable controls, never clamp status or metadata. Narrow keeps the full three-line record at the 104 px minimum. All 50 concurrent sessions remain reachable through §5.2 paging/virtualization and explicit continuation. Default live order is last activity descending, unknown last, stable service key tie-break; fixed anchors and deferred live reorder in §5.2 still apply. Usage/chart failures do not block switching back to either monitoring list. In Usage and history, the main scrollport contains the scopes/chart; only an explicitly expanded day-paged history retains its named bounded inner scrollport.

| Region | Exact content / layout |
|---|---|
| Agent strip | In the Agents side panel (stacked below the active view at <1200), one wrapping text row per agent registration/profile: name, detection/connection state, lifecycle/content coverage separately, current model · effort for each running session (up to 3 visible, `Show all models` paged disclosure for more). Multiple models are never collapsed into an invented agent-wide model. `Review integration` opens the matching profile. |
| Coverage/drift | Before any apparently live quantities. `Source format drift detected` plus affected agent, observation time, known parsing limitation, `Review evidence`. Coverage rows include spool overflow/saturated count unknown/damaged spool, disk full, Claude hooks blocked by policy or policy unknown, Codex awaiting trust, missing/rejected/truncated content and report sequence gaps. Group by reason and agent (current service cap 64 groups); say `Showing up to 64 groups; additional groups may be omitted` whenever capped/unknown completeness, never imply exhaustive coverage. Detail shows interval, count only if known, source and remedy; sequence-gap detail is registration/producer-scoped and reconciles late arrivals (D-P3-26). Disk full reads `Disk full: collection paused`; hooks blocked reads `[agent]: hooks blocked by policy (files only)`; awaiting trust links to §6.5 steps. |
| Live-set summary | Visible label `Live-session set: [n] currently tracked, non-ended sessions`; excludes Trash/suppressed and historical sessions without live projection. Includes idle, busy, waits, error and unknown members; archive/pin overlays do not prove an end. A historical native record outside the existing 24 h feed eligibility window alone does not create a live member (D-P3-09). Show `Active agents [n]` (distinct registrations with busy/waiting/needs-input, including background work), `Sessions [n]`, `Observed tokens [value]`, `Estimated cost [~$value]`. Tokens = service-normalized consumed input plus output; use disjoint parent/child coverage only. Each metric has eligible/observed or priced counts and source time; below 80% eligible coverage adds warning icon/words, never imputation. No eligible denominator means coverage unavailable. No model/context tokens are invented to fill gaps. |
| Live records | Evidence margin 28 px + content. Normal/wide line 1: native title/Untitled as primary Open button; agent/profile · project/worktree; lifecycle + full confidence; last activity. Line 2: visibly qualified health, ownership, model · effort, reasons and findings; a sibling **Session details** disclosure exposes entrypoint/verification, full wrapped cwd, context %, estimated cost/coverage and full title in place. All fields are reachable by keyboard/click without hover or opening another screen; expanded detail stays attached to that row and preserves its anchor. Status/confidence/health/ownership/reasons/findings remain visible when collapsed. Narrow full record: line 1 agent/profile · entrypoint · project/worktree and title/Open; line 2 lifecycle/confidence/health/reasons/findings; line 3 ownership, model · effort, context %, ~$ and last activity, with cwd/full-title disclosure. Wrapping may add lines in either layout; no fixed line clamp or unreachable field. |
| Missing data on a record | Entrypoint Unknown; project unapproved displays local label if available but notifications use Project; title Untitled; **Model unavailable** and **Context unavailable** are complete phrases, each naming its quantity once in visible and accessible text; **Estimated cost** visibly labels **~$ unavailable** (§5.1). Source-specific reasons and quantity labels for values such as **Unavailable from passive sources** remain. `Compressed, not imported`, quarantined-line evidence and format-drift markers remain visible if provided. Ownership defaults only from authoritative projection; when unknown show `Ownership unavailable`, not Controlled here. |
| Usage scopes | Agent heading then per-profile/evidenced-scope ruled blocks. Always show profile label, scope verification/epoch boundary, sign-in method with source/time; plan, credits and each window label/duration, utilization %, reset clock and countdown when supplied. Subscription leads with windows. API key/cloud provider/gateway lead with estimated cost and tokens **for that scope's attributable observed sessions**, separate from credit/spend-limit values. Mixed has distinct quota and consumption rows, never summed. Unknown has neither emphasis lead; all available fields plus Unknown. No account total is inferred from equal readings. |

If an owner declaration disagrees with agent-output sign-in evidence, show both values, sources and times, with `Using owner declaration`; changing sign-in declaration opens the relevant profile integration panel in Agent Map. Scope uncertainty shows `Account scope unverified`; Claude readings remain separate by session/source, no merged account curve. Gateway spend windows/credit balances carry their source currency/unit and label `Reported spend limit` / `Reported credits`, visually separate from Estimated cost. Utilization above 100% remains the reported number; a continuous arc gauge caps its drawn extent only and adds `Above displayed scale`, without capping text.

Every scope has `Observed history` disclosure directly below its current readings. It expands **in Dashboard**, maximum 320 px scrollport: day heading, date control, Previous day/Next day, paged observation records and Load more. Initially show the latest observed day; expose the entire retained 45 elapsed days via day paging, not a 45-day DOM or prefetch. Record time, window, utilization/reset, source and scope are visible. Insert labeled collection gaps and epoch boundaries between observations; no interpolation or zero before tee collection. Absent days say `No observations yet`, with known gap reason, not 0%. Retention is fixed even when session Keep/Never is enabled. Opening keeps focus on the disclosure, Tab enters date/day controls; Close/Escape returns to that scope's Observed history button. Day changes keep focus on Previous day/Next day and announce the date; failed day/page loads retain the prior observations plus Retry. Narrow stacks these controls, preserves the same 320 px maximum scrollport and wraps every source/scope label.

Freshness uses §7: Claude always `Source time unknown; observed …`; unchanged cached re-emission does not renew age. Older than 15 min without an eligible newer measurement shows clock-gap + Stale + timestamp. Explicit expired source reads `Expired · last observation [time]`. At reset, replace current utilization and countdown with `Reset passed; awaiting observation`, retaining historical reading in detail. agy quota and Gemini quota cells show exactly `Unavailable from passive sources`, with no fabricated percentage/reset/countdown. Claude quota before an eligible tee reading says `Unavailable — no statusLine quota observation`; tee is a separate default-off opt-in, not a prerequisite for file-only connection. No Refresh quota button or active polling is introduced.

Keyboard order after shared frame: local view selector → Review integration buttons → active banner actions → summary coverage disclosures → selected view controls: live records/Session details/actions/continuation, attention records/actions/continuation, or usage-scope disclosures/expanded controls then monthly ledger controls. Static summary numbers are readable, not spurious tab stops. Review integration navigates to Agent Map's selected profile panel and saves this invoker; Return to Dashboard restores it. Opening any session navigates to Session chat, saving Dashboard list/filter/focus/scroll anchor; Return to Dashboard restores it. Narrow: the same local view selector wraps above a full-width active view, using the same single main scrollport; each live record uses the full three-line layout and each scope becomes one full-width block; summary is a 1-column definition list below 800 px, values wrap with coverage. No column or disclosure is removed.

#### 6.1.1 Monthly usage ledger (A4 chart, D9)

Phase 5 implementation only. Until its service query exists, Phase 4 shows only `No observations yet — monthly totals are not available in this phase.` No synthetic bars or new endpoint.

Hand-written **vertical SVG bars**, single series per selected metric: Observed tokens (default), Estimated cost, Sessions, or Turns. Filters by agent and model; no multi-series color legend. Fetch at most 12 calendar months, latest first page but plot left-to-right chronological within that page; Previous months / Next months fetch bounded pages. Never construct all-history totals in renderer: request service MonthlyUsageTotal summaries. No month before first observation appears. Within observed range a missing bucket is `No observations` and no bar, not an inferred zero; valid evidenced zero is `0` with an outlined baseline marker.

Each month occupies at least 80 px plot width, chart height 220 px including numeric labels above each mark and month below; normal Dashboard viewport shows 6 months, wide 12, narrow 3 by chart-page subdivision of the fetched page. No horizontal drag-only chart. Labels wrap, chart extends vertically if needed rather than clipping. Axis line is line color, bars accent fill on canvas, labels ink; no gridlines required. Scale is local to the displayed subset, starts at zero, and is spelled out in a caption; text table contains exact values. Every bar/point has its visible number (cost includes ~$/known subtotal). Unavailable has its words at the month position and no mark. Current month visibly appends month to date. Detail-retention labels are per month from retained records: some details expired / details expired, totals only, honoring Keep and active sessions rather than age alone. Do not relabel retained detail as expired merely after 45 calendar days.

Under SVG: month controls (roving focus) and a semantic table with month, exact sessions/turns/token components, cost/coverage, price revisions and detail state. Enter on a month opens inline detail/provenance and a filtered retained-session link if available; totals-only months explain why there is no detail link. Cost respects disjoint month/model attribution; never prorate an opaque session estimate across filters. Existing amounts retain original prices; multiple revisions accessible from every cost month. No eligible cost stays unavailable even if token bars exist.

**Quota peaks** is a separate section/table below consumption: month, opaque scope presented as local scope label/epoch, limit/window identity, peak observed %, verification/gaps. Never grouped by model or summed. Model filter affects consumption only; text reads `Quota peaks are per usage scope; model filter does not apply`. No carried-forward reading creates a new month's peak. Uncertain scopes remain separate without user-specific profile labels resurrected from expired accounting rows; fallback labels `Scope 1`, `Scope 2` are view-local ordinals, not account identity.

This ledger lives in Dashboard’s Usage and history view below usage scopes, not in Session’s history browser. Its agent/model filters are local to this ledger and do not silently filter live-set totals or current quota readings. Tab order: metric → agent/model filters → Apply/Reset → month paging → month controls → table/detail controls → quota peaks paging. Changing chart pages leaves focus on the page control and announces the month range; selecting a month keeps focus on its control and Tab enters inline detail. Opening retained sessions from a month navigates to Session with that month/agent/model query, focuses the result heading and saves Return to Dashboard at this month control. No retained details means a totals-only explanation, not an empty fabricated session list. Narrow keeps all numeric labels visible through the three-month subdivision; at effective width below 320 px use one month per subdivision.

The view controls form the programmatically named **Dashboard view** group (§5.1). Buttons use `aria-pressed` and `aria-controls` for their mounted controlled-body container, which has its corresponding visible heading; omit references to unmounted views. Left/Right follows DOM order across wrapped lines; Up/Down scrolls; Tab/Shift+Tab exits through the existing sequence. Arrows alone never fetch a view or move focus into it.

### 6.2 Attention queue (A2)

**Proposed DD5 amendment — §1.3:** Use clickable records and icon Details under §1.3. Keep group order, evidence separation, since-time, uncertainty and notification restrictions. Visible group headings use Requests / Errors / Unconfirmed requests / Probably waiting / Findings; Confirmed requests becomes Requests with accessible confirmed evidence retained. No zero count or repeated Open session. Waiting for permission remains full words. Unknown/unavailable onset stays explicit; quiet defaults never imply resolved requests.

Dashboard view titled **Needs attention**, with total from service if supplied (otherwise `Observed items`). It uses the same available-height main scrollport as Live sessions (§6.1), at every width; no fixed-height inner queue. Each record minimum 64 px, growing with wrapping. One session appears once, containing all its findings. Groups, in order: **Confirmed requests** (waiting-for-permission then needs-input), **Errors**, **Probably waiting** (heuristic waits), **Findings** (R1–R5). Inferred request states without confirmed request evidence go in a separate **Unconfirmed requests** subgroup after Errors and before Probably waiting. Within groups oldest unresolved since-time first, stable service identity tie-break; findings use first active finding time. Service-supplied onset missing means `Since Unknown`, sorted after known times. No fabricated age from last activity.

Each record: agent, approved project label or Project, full state/confidence/health, `Since [time]` + elapsed duration, rule badges, Open session button. Heuristic waiting is in-app only. Errors/findings do not create OS notifications. The same session can remain indexed in Live sessions; queue inclusion is a different index, not another count added to live totals. On resolution remove from queue without moving keyboard focus unexpectedly: if the focused record resolves, retain it until focus leaves and label `Resolved`; then following/previous/heading restoration. Empty reads `Nothing needs attention. View Live sessions to continue monitoring.` with a Live sessions button that selects that view and focuses its list heading. On collector loss keep `Last known needs attention`, Stale time; do not clear unresolved waits on silence. Tab/roving list rules §5.2 apply; Open navigates to Session; Return to Dashboard restores the same queue anchor. Narrow retains every word and uses a vertical record.

### 6.3 Session: browser and read-only chat (A3, A4 history)

**Proposed DD5 amendment — §1.3:** Use §1.3 across all seven sections. Header shows title, agent/project, model, status and full ownership; Resume/Fork are icon + word, About ownership and Details become icon controls with old names. Move Active; retention paused, Keep/purge dates, origin, raw IDs and cwd to Details; Keep remains available there and under More. Remove Read-only observation and end-of-records sentences. Retain role labels, content gaps, tool result evidence and message timestamps; subagent title/type replaces raw ID with ID in Details. First/latest controls become icons; selected section uses tint rather than filled accent. Transcript stays read-only. Context/Cost keep visible source/time, unavailable reasons, estimates and partial qualifications per §1.3.

Session h1 and its primary **Launch** button (Phase 7) precede a two-region workspace: **Session list** (§6.4) and **Open session**. At 800–1199 px the list is 280 px wide; at ≥1200 px it is 320 px; gap 24 px; conversation takes remaining width, with no third column. Both regions have independent named scrollports: list at least 288 px high, conversation at least 288 px, each up to the remaining content viewport height after area heading/controls. Main scroll handles headers taller than the viewport rather than clipping either pane. At <800 px show one region at a time: list until selection, then conversation with **Back to session list**. List query/cursors/anchor and selected conversation state persist; hidden pane is inert and absent from Tab order/DOM virtualization. At effective widths <480 px controls and fields stack. There is no draggable split, hidden horizontal panel or fixed transcript width.

Selecting a list, Dashboard or Agent Map session opens its conversation and focuses its title h2. Keep the area h1 Session. `Back to session list` is available in every conversation header, restores the selected row and its list scroll/filter, and at narrow switches back to the list. For Dashboard/Agent Map invocations also show `Return to Dashboard` / `Return to Agent Map`; preserve that source independently of the existing Session browser query. If the selected session is outside that query, leave filters unchanged and show `Opened from Dashboard/Agent Map; outside current list filters`; do not load all sessions or invent a matching row. Return restores the source record/treeitem path; missing target uses §5.3 fallback. Switching away through top navigation does not discard the selection. First visit without a selected session shows `Choose a session to read its conversation` and focuses the list heading; if no records, Add agent opens Agent Map.

Open-session header, in reading order: Back to session list → optional Return to source → native title/Untitled → agent/profile/project → worktree + full wrapped cwd → lifecycle/confidence/health/reasons/findings → ownership → model · effort → last activity → retention `Purge scheduled [date]` or `Kept` / `Active; retention paused` → Keep toggle → native-availability warning. `Transcript only, not resumable` disables Resume with explanation. Native state can additionally show `native deleted/archived`; Xaibo content remains readable. A newer model/effort updates the header and creates timestamped inline Conversation and Timeline markers; old evidence never silently reverts it.

Header actions: Resume, Fork, Open in VS Code, then More actions (Move, Pin/Unpin, Archive/Unarchive, Trash; Purge only through confirmation). Disabled capabilities remain visible with reason. Open in VS Code is enabled only for verified agent/version/entrypoint support; current unverified Claude link says `VS Code opening is not verified for this version`; do not claim it works merely because the URI can be assembled. No permission-answer/control UI for externally observed sessions. Header is in main scroll, not fixed above a long transcript.

Below the header, a wrapping section index spans the conversation pane: **Conversation**, **Timeline**, **Tools**, **Subagents**, **Files**, **Context**, **Cost**. It never consumes a third side column. These switch one body within the open session; they are not top-level areas. On first opening select Conversation. A live (non-ended) session opens on the bounded latest page, anchored at its latest retained item as of that request; later activity never auto-scrolls. An ended session or historical session without a live projection opens at the first retained turn. Returning to an already open session restores its saved section/page/anchor instead of resetting it. **Go to first turn** and **Go to latest** explicitly request the bounded first/final page without fetching intervening history; unavailable/failed targets retain the current page/anchor with reason/Retry. `New activity available` offers an intentional Go to latest; new activity never silently moves the anchor. First/latest navigation keeps focus on its initiating control and announces the loaded range after anchoring; no transcript item receives surprise focus. Each body scrollport is `max(288px, content viewport height minus measured area/header/index height)`; the header can scroll in the outer conversation region if long. Preserve section pages/anchors while switching. Left/Right roves index controls in DOM order even when wrapped; Enter/Space selects, focus remains on that button, Tab reaches the selected section's first control. Opening source links to Tools/Subagents/Files focuses the destination item heading; a local Back to Conversation restores the exact source item/disclosure.

Conversation is a **chat-style conversation, read-only in MVP**: full-width agent responses alternate with owner prompt blocks indented 28 px from the leading edge (16 px narrow), width capped only by available pane width and 880 px maximum. Both align text left, use surface background and a 2 px leading line, and use modern flat geometry with 8 px code/control and 12 px panel corners, no enclosing bubble, tail, avatar or vendor-specific header. Owner block role label **Owner prompt**, agent block **Agent response**, then time and that item's model · effort; do not infer an old turn's model from today's header. Role labels and indentation convey speakers without vendor colors. Space between messages 16 px, label/body gap 8 px, content inset 12 px; agent messages do not alternate arbitrary colored fills. Plain text uses §5.2 wrapping/escaped controls; no rendered markdown or syntax highlighting.

The section index is the programmatically named **Session section** group (§5.1); buttons use `aria-pressed` and `aria-controls` for their mounted controlled-body container with its corresponding visible heading, with no references to unmounted sections. Home/End roves endpoints; Up/Down keeps normal scrolling; Tab/Shift+Tab exits into the existing sequence. Arrows alone never fetch a different section or move focus into it.

Only after its P4-T16 visual comparison, apply the §2.2 CSS cap of **65ch** and available width to message/reasoning **text bodies**, aligned to the existing leading edge. Keep approved outer message widths, owner indentation, metadata, tool blocks and ledger geometry. Retain pre-wrap, source whitespace, visible escaping, chunk bounds and overflow-wrap; never parse prose/markdown to obtain paragraph styling. The cap is a reading measure, not an exact character count. Rows remeasure and preserve anchors after wrapping.

Within the causal conversation sequence, **Available reasoning** is an explicitly labeled collapsed disclosure; show no reasoning text or fetch its content until expanded. Tool cards are collapsed **Tool call — [name]** with approval/result state and duration metadata; expansion exposes plain-text input and its corresponding result/error, independently chunk-paged. Long output is never auto-expanded on completion. Subagent work appears as an inline **Subagent — [name/type]** summary with its own model · effort, lifecycle/confidence/health, ownership where it is a session, and expansion to its paged work; never substitute parent's model. Model/effort switch and compaction markers are separate inline ruled rows with timestamp/glyph; findings attach at their evidenced occurrence with evidence disclosure; Content incomplete is an inline gap, not only a header banner. Available records remain readable on either side of gaps. No prompt text is used as the control's accessible name.

There is **no composer, text input for prompts, Send action or implicit control gesture**. At the end of the conversation pane, after transcript continuation/Go to first turn/Go to latest, place a normal 36 px-minimum utility row reading `Read-only observation`, with coverage/provenance action if present. This is the attachment boundary for a later S-20 terminal/input region: it can become an additional bottom layout row with a resizable body above it, without relocating list, header or section navigation. No empty fake input or reserved blank composer is rendered now; future input and control require their own approved design delta. Tool expansion/Find/Copy remain observation, not execution. **Proposed DD4, v1-A:** §6.15 attaches the terminal and owned protocol controls below this utility row. The transcript remains read-only; the section index and observation actions stay in place.

Local keyboard order after shared frame: Launch → list modes/search/filters/navigator/records/continuation (§6.4) → open-session Back/Return → header Keep/actions/evidence → section index → current body item/disclosure/actions → continuation/Go to first turn/Go to latest → read-only utility action. The title receives programmatic focus when a session opens; Tab proceeds from there into header actions. A conversation Trash/purge that removes it selects no unrelated conversation automatically: restore focus to following/previous list record, then list heading; narrow shows that list. Undo can reopen/focus the restored session when it was the invoked conversation, except an active filter exclusion uses §5.4 fallback.

| Section / visible detail heading | Required body and evidence |
|---|---|
| Conversation / Conversation record | Chat message geometry and inline records above; paged/virtualized source/causal order. Reasoning exists only if source-exposed and is collapsed by default, otherwise `Reasoning unavailable from this source`. Tools/results and subagents expand in place or link to their item detail without losing the source anchor. Missing/truncated/rejected/lost channels show inline Content incomplete gaps and persistent section coverage notice; never pretend missing content is successful empty output. Every item has its own model/effort where evidenced, timestamp and Provenance disclosure. |
| Timeline / Activity sequence | Paged vertical event ledger with a 28 px glyph margin and a single line connecting only adjacent known-order items. Turns, tools, subagent events, compaction, timestamped model/effort switches, findings and interruption/resolution markers. Gaps break the line, labeled Content incomplete. Source order, causal relationships and deduplication come from normalized evidence, not renderer clock sorting of raw hooks. |
| Tools / Tool ledger | Tool name, approval/resolution state, args as plain text, start/duration, result/error and provenance. Nested results use bounded text slices. Unknown duration/result says unavailable with known reason, never success. Findings link to occurrences; file evidence links to Files. |
| Subagents / Subagent records | Name/type where available, lifecycle/confidence/health, its own model · effort, start/end, linked turns/tools, provenance and coverage. No inheritance of parent's model or double addition of its cost. Open detail is inline with its own paged records, not a new workspace. |
| Files / Files touched | Paged file records grouped by path, visible labels **Read**, **Write attempted**, **Write confirmed** with file glyph and explicit FileTouch evidence. No write success from invocation alone; a single file may have multiple kinds. Path wraps; evidence links to corresponding call/result. Only read native source through normal collection, never open or modify files to verify touches. |
| Context / Current context | §6.3.1. Current usage separate from cumulative consumption. |
| Cost / Estimated cost | §6.3.2. USD estimate separate from plan, credits or gateway spend. |

#### 6.3.1 Current context

Order: current model · effort → percentage + abbreviated used/window tokens → 12 px horizontal used/unoccupied meter → source, measurement/observation time and Stale if needed → context generation → category ledger → deferred ledger. Accessible text gives exact used and window integers, percent and estimate state, e.g. `Context: 20 percent; 40,000 of 200,000 tokens; source [source]; generation [generation]`. This is a synthetic numeric example only. Generation is a source generation number if available, otherwise `Generation unavailable`; never substitute a native session identifier.

Meter uses a single solid accent used segment, neutral unoccupied segment with line outline, not a colored category grid. If percentage/domain is invalid/unavailable, replace meter with `Context meter unavailable` and reason; retain individually evidenced token values. Any out-of-domain reading shows its exact number with a warning and no falsely valid meter. Used/window must belong to one eligible generation. Compaction invalidates old occupancy: show Awaiting next usage, no old meter. Eligible post-compaction postTokens can appear as `Interim after compaction` with source/estimate qualification, never a new guessed window. Model/window change starts a new generation; no old numerator with a new denominator. Claude transcript-only window and % remain unavailable until tee window evidence; agy context unavailable; Gemini stays runtime-disabled until S11, then only its tested estimate rules apply. The bundled model window cannot fill a missing Claude window.

**DD6 amendment — approved by the owner 2026-12-04 (§6.16.2).** Replaces the reserved v1-B rows and blanket future-feature explanation; the meter/generation contract above remains. All rows stay present, with a specific reason for each unavailable field. Category evidence is generation-bound, ordered and deduplicated; UTF-8 bytes / 4 is a heuristic, never billable tokens or a promised accuracy.

| Group / row order (D2) | v1-B value and evidence rules |
|---|---|
| Used context: 1 Messages | `Messages/residual ~est` only with sufficient non-message coverage and compatible used total. Otherwise `Unattributed used` remainder, explicitly qualified `~est` when derived from estimates; neither is measured messages. |
| 2 System prompt | `~est [tokens]` from eligible current request text; otherwise `unavailable — current system text incomplete`. |
| 3 Memory files | `~est [tokens]` plus `Exact [n] files`, `Observed [n] files` or `Partial [n] files`; otherwise `unavailable — loaded memory evidence incomplete`. Configuration alone is insufficient. |
| 4 Skills | `~est [tokens]` and evidence-qualified count; otherwise `unavailable — loaded skill text incomplete`. Activation remains a separate inspector fact. |
| 5 MCP server instructions | Separate from schemas; `~est [tokens]` or `unavailable — server instructions not observed`. |
| 6 System tool definitions | `~est [tokens]` plus inventory completeness, or `unavailable — system definitions incomplete`. |
| 7 MCP tool definitions | `~est [tokens]` and exact/observed/partial tool count, or `unavailable — tool definitions not observed`. |
| 8 Custom agents | `~est [tokens]` and exact/observed/partial count, or `unavailable — agent definitions incomplete`. |
| Outside used context: 9 Compaction buffer | `unavailable — buffer inputs not observed` under current evidence; only a version-tested formula with all inputs may yield `~est [tokens]`. |
| 10 Free space | Only used/window/buffer together permit a derived value; propagate `~est` if any input estimated. Otherwise `unavailable — compaction buffer unavailable` or exact missing input. Meter may say `Unoccupied; buffer unknown`, never usable before compaction. |
| Deferred definitions: 11 Deferred MCP tool definitions | Separate ledger, excluded from occupied context; qualified count and `~est` size only with eligible evidence, otherwise `unavailable — deferred inventory incomplete`. |
| 12 Deferred system tool definitions | Same separate ledger and reason; deferred and loaded copies never both enter used context. |

A count is Exact only for the complete relevant inventory in this generation; Observed names the seen subset without claiming completeness, Partial names known omissions. Configured counts never become loaded counts. Unavailable row sizes do not become zero. If a non-overlapping known subset fits used context, show those estimates with Unattributed used and visible incomplete rows. Without a compatible used total, retain eligible individual rows but omit composition/remainder. If estimates exceed used, show **Composition mismatch**, omit the entire composition graphic and residual, keep the reported meter/total and retain source rows in Details as diagnostic estimates outside the composition. Never normalize, clamp or fabricate agreement. Deferred sizes are not included in the sum. Specific evidence limits and state handling: §6.16.2/.6.

#### 6.3.2 Estimated cost

Top: Estimated cost heading, session ~$ or ~$ unavailable, covered scope, basis `Agent-reported estimate` or `Calculated from tokens`, source/time, coverage eligible/priced counts and gaps. Prefer eligible agent-reported estimate for its covered scope; never add it to a calculated copy or already-included subagents. Unknown inclusion adds `Aggregate coverage uncertain`; exclude ambiguous addition. A reported zero stays ~$0.00.

Then component table: input (uncached), output, cache-read, cache-write; Claude cache-write expands into 5 min and 1 h rows. Each row shows exact tokens, model/qualifier, applicable rate per million, component ~$ if calculable, coverage and source. Unknown price-affecting qualifiers make the affected component unavailable. Codex inclusive cached input is not priced twice; reasoning included in output is not added again. Codex cache-write and agy cost remain unavailable under their unverified relationships. `server_tool_use` and unestablished fields are not priced. Category ~est counts never become billable tokens.

Eligible agent-reported opaque totals may lack a token-component split: show the total, and `Component cost unavailable — agent estimate has no split`, without manufacturing rates. Next, a **Price provenance** list, one row per applied immutable revision: revision label, Prices as of [date], source references as text, affected scope/model/period and Owner-set fallback where applicable. Multiple revisions remain separate; editing today's table does not reprice old usage. If reported estimate carries no local revision, say `Agent-reported basis; local price revision not applied`. Coverage disclosures enumerate missing components and eligible/priced sessions; partial aggregate reads ~$… known subtotal. No eligible cost reads ~$ unavailable while tokens stay readable. Price source references do not trigger remote fetching.

### 6.4 Session list and history tools (A4 inside Session)

**Proposed DD5 amendment — §1.3:** Replace the five-chip toolbar with labeled search and All / Live / Archived segmented control; Trash and Suppressed move under More actions. Search applies the settled query after 300 ms or Enter, without moving focus; invalidate older responses, bound requests/pages as before, and announce the settled result once. Clearing restores query anchor. Filters icon opens agent/project/worktree/cwd/date/state/model and Projects and folders controls in one collapsed region; complex changes still commit on Apply, with Reset. No separate initial Projects row or Apply next to search. Remove end-of-records and healthy retention text from rows; native absence/Trash timers and suppressed-state reasons remain visible where relevant. Full path, ID and normal retention live in Details. Search limitations move to its information disclosure; known incomplete search still shows Content incomplete.

This is the browsing pane of **Session**, never a History navigation area. Order: Session list h2 → mode controls **All sessions**, **Live**, **Archived**, **Trash**, **Suppressed** → FTS search/Apply → Filters disclosure → Projects and folders disclosure → result records/continuation. All sessions includes live and past, including archived, but excludes Trash/suppressed; other modes restrict that scope. Live uses the same evidenced live membership as Dashboard. Pane width/stacking is §6.3; mode controls wrap, fieldsets always stack inside the 280/320 px pane. Result list has a named 288 px minimum scrollport; page main scroll handles form growth. Narrow initially uses full-width list, then opens chat as the sole visible pane. There is **no monthly chart here**; it lives only in Dashboard §6.1.1.

Projects and folders uses a paged nested semantic list with disclosures (no new tree-editing abstraction). Repository-linked projects retain worktree labels from verified common git directory per FR-53; unsupported layout retains cwd grouping with `Repository grouping unavailable`, never a guessed repository. Manual project moves win; old rows are not silently regrouped. Filters: agent, project, worktree, cwd, date range, state and model when arriving from Dashboard month detail. Cwd input is labeled and wraps in summaries. Search submits bounded FTS snippets as text, maximum 200 characters initially, with explicit continuation. `Search covers retained indexed content; incomplete sources may have gaps` remains below results. Zero matches reads `No matches. Change filters or clear search.` Applying filters/search resets only this list's cursor and focuses its result heading with count if supplied; it does not clear an open conversation outside that query. Reset keeps focus on Reset and announces changed results. Selecting a project/folder applies that filter and keeps focus on its trigger; Tab enters results. Loading never requires the whole project inventory.

Each session record retains Dashboard identity/model/status/ownership and adds folder, pin/archive, Keep/purge date and native deleted/archived markers. Title and snippet wrap within the pane; numeric values and state form stacked labeled lines, no table with hidden columns. Selecting the primary control opens the chat view. Default order is pinned first, then last activity descending with stable service key tie-break; explicit search relevance comes from the service and is labeled `Search relevance`. More actions: Move, Pin, Archive, Trash; multi-selection is not required. Trash shows deletion time and `Auto-empty [date]`, Restore and Purge; session policy Never/Keep does not stop the separate Trash timer. Opening a Trash row displays its retained read-only conversation with Restore/Purge actions and explicit Trash banner; ordinary Resume/Trash actions are disabled/not offered as appropriate to that state. Purge confirmation §5.4; Undo for Trash persists with no deadline. Suppressed mode lists locally eligible suppression metadata with Re-import; opening shows metadata/reason and Re-import, never a fabricated purged transcript. Label/count comes only from available suppression metadata with Unknown/Unavailable fallbacks. Native deleted/archived is not Xaibo Trash. Logical purge and all overlays leave native agent files untouched.

Mode controls use roving focus Left/Right, Home/End, Enter/Space to apply, aria-pressed; activation keeps focus and announces mode/count. Tab then reaches Search → Apply → Filters and expanded fields/Apply/Reset → Projects and folders and selected path → primary record/actions → Load previous/Load more. §5.2 record arrows and explicit page continuation apply. Search typing never steals focus. Selection focuses chat title; Back to session list restores the same record and scroll. Trash/restore/purge/Undo/move follow §5.4, including filters that remove a row and a deleted open conversation. On narrow, returning from a dialog to a list record also exposes the list pane; returning to a conversation action exposes the conversation pane. No restoration target may remain in the hidden pane.

Mode controls form the programmatically named **Session list mode** group (§5.1), with `aria-controls` references only to mounted controlled-body containers with corresponding visible headings. Left/Right follows DOM order across wrapped lines; Up/Down scrolls normally; Tab/Shift+Tab exits through the existing page sequence. Arrows alone neither fetch a mode nor move focus into it; Enter/Space remains the manual activation.

### 6.5 Agent Map: hierarchy and integrations (A5, S-37)

**Proposed DD5 amendment — §1.3:** Apply §1.3 to both modes and integration panes. Add agent is the one primary; Rescan, Back to map, Set path…, Close and selected-leaf Open in Session are icon actions with their prior names. Repository/worktree labels replace repeated cwd lines in nodes; Paths and Why grouped live in selected Details. Retain actual fallback/grouping-unavailable reasons and distinguish duplicate names by short project/parent label with full path available. Static session/live totals have no chips; omit known zero live counts only, never unknown counts. Session leaves remain agent/profile + title + status, with Q1 ownership words. Preserve one semantic tree, bounds, connectors and keyboard behavior. Agents rows are clickable rather than repeated Open integration; integration shows exact FR-06 state and separate Activity received / Conversation available facts. Safety configuration diffs, trust steps and disabled reasons stay explicit.

Agent Map h1, Add agent and Rescan precede a leading pane with two wrapping local mode controls **Repositories** (initial) and **Agents**, beside the existing integration-detail pane. Repositories contains the original **node-and-connector semantic tree** (§6.5.1); Agents contains a separate agent/profile list, never tree roots. At ≥1200 px the tree pane takes 2fr and detail 1fr, gap 24 px, min-width:0 on both. At 800–1199 px tree and detail stack full width. Selected repository/worktree/cwd/override provenance uses this detail pane on wide screens, below the tree otherwise. Each pane has a named scrollport minimum 288 px high; outer main scroll handles tall headings/forms. At <800 px initially show the full-width leading pane in its saved mode; Open integration in Agents opens full-width integration detail with **Back to map**. Hidden pane/mode is inert and absent from Tab order/DOM virtualization. Integration detail has no separate top-level link, page or navigation area. Selecting a session always opens Session, not an embedded second chat in the map.

Mode buttons use roving Left/Right, Home/End, Enter/Space to select, aria-pressed; focus stays on the selected button, Tab enters its tree/list. Switching modes retains each mode's bounded cursor/anchor and selection, without retaining a hidden DOM. The integration selection remains scoped to its agent/profile when modes change. Agents has one row per agent/profile: agent name, profile label (mandatory when more than one), its exact FR-06 state/icon/text, separate **Lifecycle receipt** and **Content coverage**, and **Open integration**. No profile inherits another profile's Connected state. Known Not detected catalog entries can remain, with no invented profile. Rows wrap; each Open integration is named with agent/profile, opens the unchanged §6.5.2 panel and focuses its heading. The list is paged/virtualized per §5.2: 10 agent/profile rows per page, at most 3 resident pages, explicit Load previous/Load more. No agent filter or agent-specific color is added to the outline.

Mode controls form the programmatically named **Agent Map mode** group (§5.1), with `aria-controls` references only to mounted controlled-body containers with corresponding visible headings. Left/Right follows DOM order across wrapped lines; Up/Down scrolls normally; Tab/Shift+Tab exits through the existing page sequence. Arrows alone neither fetch a mode nor move focus into it; Enter/Space remains the manual activation.

#### 6.5.1 Evidenced hierarchy, counts and tree behavior

Use a single semantic ARIA tree, **repository → worktree → sessions**, with sessions from different agents together under their evidenced shared worktree. DD2-04 supersedes the former text-outline-only/no-connectors restriction in visual arrangement only. Wide tree rows place the root leading, worktree and exact count chips centrally, session leaves trailing, with selected detail to the right. A repository appears once semantically, never duplicated per leaf. Use rounded 10–12 px nodes and smooth cubic line-token SVG connectors through whitespace from source right-edge center to target left-edge center, never through node boxes/text; derive endpoints only from mounted bounds. Draw connectors between mounted expanded nodes only, aria-hidden, pointer-inert, bounded by resident row count; discard/recompute decoration on virtualization and resize. Off-page edges stop at the paging item, never imply fetched descendants. No second graph accessibility tree, graphical canvas widget, dragging, pan/zoom or vendor colors. Below 1200 retain the indented rows without connectors: existing chevron/file/folder/branch icons, 16 px indent per depth normal, 12 px narrow, capped at 48 px; explicit level label/breadcrumb past the cap. Treeitem text/status/counts wrap; chips use exact service totals or unavailable words, never loaded-leaf sums. Role tree with accessible name `Repositories, worktrees and sessions`; aria-level, aria-expanded only on expandable nodes, aria-selected only for selected item, stable service keys. The tree itself is its text equivalent. Agent identity/connection setup is not a tree level.

| Level / node | Evidenced content and identity |
|---|---|
| Repository root | Common git directory verification per FR-53 supplies identity; visible label is evidenced repository folder name, e.g. example-app, with project overlay label separately if different. Main checkout and linked worktrees belong to one repository only when common-directory evidence verifies. Duplicate folder names distinguished by local wrapped cwd/path detail, not guessed merging. Bare-repository worktrees use verified common directory and its folder label. No native-source writes or git commands for grouping. |
| Worktree | Main checkout or linked worktree label, full home-relative cwd and verified membership. Main checkout is a worktree-level node too. Missing label says `Worktree label unavailable` and retains cwd; a label is not inferred from a branch title. Show service-supplied unique session total, live count (same membership as Dashboard) and distinct agent names, e.g. synthetic `3 sessions · 2 live · Claude Code, Codex`. Exact totals and agent inventory come from bounded service aggregates for this worktree across agents/profiles, never loaded children. Missing evidence says Session count unavailable / Live count unavailable / Agents unavailable independently; incomplete agent inventory is unavailable, never completed from loaded leaves. No new warning rule or lifecycle is introduced. |
| Cwd fallback root | At the repository level, when no git directory or unsupported/missing/unreadable metadata, use `Folder: [cwd]` instead of repository/worktree assertions. Show `Repository grouping unavailable — [reason]` (or `No git directory observed`), sessions directly beneath; never create a guessed repository node. A missing cwd is `Cwd unavailable`, with provenance reason; do not merge unrelated missing-cwd sessions into an inferred repository. |
| Project override root | At the repository level, `Project override: [owner-set label]` is owner organization, not native repository evidence. Children are evidenced worktrees, each visibly qualified by its repository, or cwd-fallback groups; different repositories/worktrees never merge just because labels match. Actual repository/cwd provenance remains visible and unchanged. |
| Session leaf | Native title/Untitled, **agent name in text and profile when more than one**, lifecycle + spelled confidence + health, ownership, model · effort, last activity, project/cwd detail and findings. Agent is never inferred from cwd/model. Enter/Open in Session navigates to §6.3 chat. No connection buttons are nested in the treeitem. |

Manual project moves win over automatic grouping: explicitly moved sessions appear once under their root-level Project override and its evidenced worktree/cwd child. Do not also count/display the moved session under its former automatic project branch; aggregate counts use this same displayed scope. Existing rows retain their approved pre-change grouping per FR-53/Q24; no retroactive guess or session identity change. Collapsed nodes distinguish `Sessions [exact total]` from `Observed [loaded count]; more available`; totals come from bounded service aggregate queries, not summing loaded children. Unknown count is `Session count unavailable`. Parents count unique descendant sessions in their scope, never add repository/worktree counts as sessions.

Bounded expansion: fetch **10 repository-level roots per page**, including repository, cwd-fallback and Project override groups; **20 worktree/cwd children per branch page**; **50 session leaves per page** (hard service cap 100). All descendants collapsed initially. At most **four expanded leafward paths**, each with at most **three resident child pages per node**, retained in renderer; the root page cache is also limited to three pages. Expanding a fifth path first collapses/evicts the least recently visited path that contains neither focus nor the new path's ancestors, announcing its label; if no such path exists, require `Collapse another branch to expand this one` rather than dropping focus. Branches share ancestor pages instead of duplicating them. Depth is bounded by the fixed schema: repository/worktree/session, cwd-fallback/session, or Project override/repository-qualified worktree-or-cwd/session; no arbitrary recursive catalog input. Virtualize flattened visible nodes per §5.2; never recursively fetch all descendants or aggregate all history in renderer. Collapse discards child rows/pages after caching bounded cursor/anchor metadata; prior child cursor can be loaded explicitly. Root/branch paging ends in an explicit synthetic treeitem `Load more [groups/worktrees/sessions]` and, after eviction, `Load previous …`; it has a button-like action but **no nested button**. Enter/Space fetches, focus stays there, announcement gives new count; next Down reaches the first appended node. On failure same item becomes `Retry loading …`, no lost cursor. It never contributes to counts.

Keyboard: Tab enters the one roving treeitem. Up/Down moves between loaded visible nodes; Right expands a collapsed branch (bounded page fetch) or moves to first child; Left collapses an expanded branch or moves to parent. Home/End move to first/last loaded visible item, not unloaded archive. Space toggles branch expansion without selecting; Enter selects a repository/worktree/cwd/override group in place to expose its provenance/count summary, or opens a session in Session. Group detail stays in the wide right detail pane (below the tree at smaller widths); Tab reaches its detail controls; no new panel/workspace. Visible **Open in Session** outside the tree applies only to a selected session leaf and offers the same behavior to pointer users; **Open integration** belongs only to Agents list rows. Clicking chevron only expands; clicking node label selects/opens as Enter. Loading expanded node keeps focus on node; failed child page shows named Retry and preserves siblings. Typeahead matches loaded labels only, never downloads a whole tree. Escape closes a node's open provenance disclosure, otherwise no destructive action.

Back to map/Close integration restores Agents mode and its exact originating agent/profile row/action and scroll; when removed use next/previous row then Agents heading. A panel opened from Dashboard instead preserves its Dashboard invoker and prior Map mode/anchor independently; Back to map restores that prior Map state, Return to Dashboard restores that invoker. Return from Session restores Repositories mode, source leaf and path; if deleted, parent worktree/cwd/override node; if moved, same leaf at its newly evidenced path only when service can resolve it boundedly, otherwise prior surviving parent with an explanatory notice. Before collapsing a focused descendant or evicting a path, focus its surviving ancestor; selection remains distinguished from keyboard focus. Service restart retains cached hierarchy/Agents rows with Last known/Stale time, no unqualified Connected/live claim. Narrow keeps the same mode controls, arrow model and word labels, caps indent and wraps cwd/status, with no horizontal canvas scrolling.

#### 6.5.2 Selected integration panel and Add agent (A5)

Panel heading `Integration: [agent]` and selected profile, Back to map, then agent/profile ruled sections (not logo cards). Each: name/version/profile; state; **Lifecycle receipt** and **Content coverage** separate; last receipt/source/time; Connect, Disconnect and Full Uninstall as applicable; separate default-off Claude statusLine tee and Codex notify-wrapper actions; sign-in method declaration fieldset. A multi-profile agent panel uses a labeled native Profile select, preserving scoped declarations/previews; it never applies one profile's edits to every profile. At panel width ≥640 px facts/actions may use two columns; otherwise stack, including every narrow case. No selection reads `Choose an agent to review its integration`; Add agent/Rescan remain usable. Real-profile Connect is unavailable until Gate 6 authorization; design approval is not permission to install.

| Integration state | Glyph / foreground | Meaning and next step |
|---|---|---|
| Detected | file / muted | Executable evidence only; Review setup, not Connected |
| Setup required | settings / warning | Show unmet prerequisites; copy-only hints |
| Awaiting trust | permission / warning | Hooks configured but not trusted in Codex; guided step below |
| Connected | link / success | Eligible test event receipt verified; content coverage still stated independently |
| Partial coverage | finding / warning | Receipt present with named content/lifecycle gaps; review coverage. Also a known hooks block by policy: "Hooks blocked by policy (files only)", Lifecycle receipt: none observed (D-P6-19) |
| Unsupported version | unknown / warning | Tested capabilities unavailable; version evidence and copy-only instructions |
| Not detected | unknown / muted | Rescan or Set path; configuration existence is not executable proof |

**Add agent** opens within Agent Map's integration-detail pane as a labeled wizard region: (1) Rescan and candidates, detected first, then Not detected; (2) prerequisites and capability coverage; (3) select profile/path and requested grants; (4) config diff preview; (5) receipt test; (6) result. Narrow switches to that pane with Back to map. A Next/Back footer stays in the region, no new workspace. On step change focus its heading; cancellation restores Add agent. Success focuses the selected agent/profile integration heading, with its matching Agents row selected but no automatic repository expansion; Back to map exposes that row. Imported catalog-entry action uses a native file picker for a private local data file; validation errors list field/reason, never run code. Imported entries cannot shadow bundled IDs; executable probes, profile roots, config writes and launch each require their corresponding grant. Copy install hint copies text only; no Install button, package runner or shell execution. Set path field errors retain edit text and prevent probes until validation.

Before **every** Connect/Disconnect/Uninstall/tee/notify or other integration config write, show §5 diff dialog: change item selection, source profile, unchanged/added/removed lines, conflict list, effects, Cancel and Apply selected changes. Claude cleanupPeriodDays increase is default checked but deselectable, target max(effective,45), never lower or override managed policy; explanation notes native availability is separate and not guaranteed. agy has no retention-setting offer. Gemini retention offer remains hidden until API-key/Vertex S11 verification; all Gemini runtime capabilities remain disabled until their own checks. Tee and notify wrappers are separate explicit opt-ins, never bundled into Connect. Preview confirms existing foreign commands stay preserved; invalid configuration refuses before Apply; hash mismatch requires fresh preview, no overwrite. Backups/manifest are private and not exposed as transcript content.

Codex guided trust state: `Hooks installed, awaiting trust` + numbered instructions: open Codex's own hook review for this profile, review the listed Xaibo hooks there, approve there, then return and test receipt. Xaibo offers `Test receipt` (wait for eligible local hook/report event, never invoke a model or synthesize success). No trust bypass button, trust-hash write or automatic approval. Changed command requires renewed native trust. While no receipt: `Waiting for test receipt…`, status Awaiting trust/Setup required as evidenced; timeout `No receipt observed. Check trust and profile, then retry.` Detection or config write alone never sets Connected.

Sign-in fieldset: Use agent evidence (default when no declaration), or owner declaration select Subscription / API key / Cloud provider / Gateway / Mixed / Unknown; Save declaration and `Declare account change`. Show evidenced value/source/time and owner-declared value/time simultaneously if they disagree. Owner declaration wins until changed; explicit account change starts a new epoch and separates history. This reads no credential/auth/config files or environment for sign-in detection and never merges scopes. No key input exists in MVP.

Tab order: Add agent → Rescan → Repositories/Agents mode control → active outline roving treeitem then selected-leaf action/group provenance, or Agents list roving row then Open integration/continuation → panel Back to map/Profile select → per-profile coverage disclosures → Connect/Disconnect/Uninstall → opt-ins → declaration controls. Wizard follows step order; preview follows item checkboxes → named diff scrollport → conflicts → Cancel/Apply. Modal and success focus targets §5.4. Dashboard Review integration opens the matching panel, preserving Dashboard source and map state, with Return to Dashboard beside Back to map. Narrow: full-width wizard/panel/preview, one-column unified diff with wrapped lines; no side-by-side diff requiring horizontal scroll.

Integration, path, sign-in and Add agent fields follow §5.1 validation: visible hints/current errors associated with `aria-describedby`, matching `aria-invalid`, no untouched error on initial focus, edit retained on blur/committed change or Save/Apply. Non-submit errors announce once on the active surface; failed submission focuses the first invalid field without a duplicate live announcement. Remove corrected error references, retain ordinary hints; service schema validation remains authoritative.

### 6.6 Settings (A6)

**Proposed DD5 amendment — §1.3:** Use §1.3 throughout every existing section, including Autonomy §6.14.6. One short helper sentence per field/block, longer explanation behind an information icon; visible validation errors and consequential warnings remain. Reveal override, Reload and Details become named icons; Validate/Save retain words. Each section keeps independent Save; only the active edited section has the filled primary, others are secondary. No new global Save. Never hide unsaved state, active-policy tightening consequences, missing finite thresholds, overshoot or PR-only qualification. Appearance remains system-controlled, with no product theme toggle.

Single column main scroll; heading, then grouped ruled form sections in order below. Labels above fields, explanations adjacent; content maximum 880 px. At ≥800 px labels/explanation use 240 px leading column and controls remaining width; narrow stack. Each independent section has Save and last-saved state; no global Save that silently applies unrelated settings. Validate through service settings schema; defaults are display of stored values, not inferred from missing data.

| Section | Controls / exact behavior |
|---|---|
| Session retention | Radios 45 days (default), Never, Other; Other integer N days ≥1 subject to service bound, invalid stays unsaved. Explanation: Xaibo permanently purges eligible inactive unkept history N days after last activity; active/Keep excluded. Session headers show actual purge date. |
| Trash | Auto-empty displays 30 days default; editable whole days ≥1 only if service supports configured policy; otherwise fixed explanatory 30 days. Never/Keep above does not affect Trash. |
| Storage | Used bytes total and measured breakdown: sessions/content, search indexes, usage/context/cost tables and indexes, retained price provenance, spool/backups where measured. Meter labeled `Storage used`, never invented disk capacity; show reported capacity only when measured. Unknown categories Unavailable; no synthetic sum from overlapping measurements. Fixed account usage retention 45 elapsed days, independent of Keep/Never; monthly totals no automatic expiry. |
| Local prices | Current revision + Prices as of [date], bundled/override source; Reveal override file, Validate, Reload. No pricing editor or network refresh. Validate reads private file and shows schema/error code without switching revision; Reload accepts valid immutable revision or retains last valid revision, including across restart, with error banner. Absent override uses bundled table. Missing file Reveal opens its app-data folder with `No override file yet`. |
| Owner-set fallback | Reveal same override file; show read-only current exact model/optional agent scope and rates plus Owner-set fallback. Owner edits scoped rate in that file, then Validate/Reload. No family guess, automatic fallback or additional editor. |
| Usage history | Clear usage history button, §5.4 confirmation. Explains frozen monthly totals plus prior-observation exclusion, new observations still eligible; not a session purge or quota reset. |
| Appearance | Read-only `Appearance: Light / Dark · Follows macOS`; no switch (D7). |
| Startup | Start at login checkbox, off by default; Save, platform failure inline. Closing window leaves collection running; Quit stops it. |
| Status thresholds | Labeled number fields: Turn settle (seconds, default 4); Heuristic wait (seconds, default 5); R1 no-progress (minutes, 5); R2 consecutive tool repeats (4); R3 consecutive errors (3); R4 cycle repeats (3; sequence length 2–3 fixed); R5 tool duration (minutes, 10). Also show service-supported live-window/reconciliation settings only as supplied, not new fields invented here. Integers ≥1 for repeat counts; times >0, bounded by service schema. Preview saved values/units; errors never silently clamp. Suspended time exclusion explained. |
| Notifications | Read-only policy: confirmed permission/input requests only, text limited to agent, approved project label or Project, state. No content opt-in. Show known limitation `macOS notifications may be unavailable in unsigned builds; use Needs attention in the app` (D-P3-22). No notification preferences beyond supported OS permission/status; do not add an unimplemented toggle. |

Settings Tab order follows section order, field order then Save; price actions Reveal → Validate → Reload; confirmations return to invoking button. Save keeps focus on Save and politely reports Saved; failure focuses first invalid field, or error heading for service failure. Storage refresh is passive service data, no model/quota request. Narrow retains every explanation/rate provenance, with wrapped tables converted to labeled records. Invalid price file never hides the last valid revision/value.

Settings validation follows §5.1: associate visible hints/current errors through `aria-describedby` and match `aria-invalid` to displayed state. Do not announce untouched errors on initial focus. Blur/committed change or Save shows the relevant error and corrective constraint while retaining the edit; newly displayed non-submit errors announce once politely. Failed Save focuses the first invalid field for its associated error without a duplicate live announcement; correction removes stale error references and retains ordinary hints. Service schema validation, not browser validity alone, approves a write.

### 6.7 Launch dialog (A7, Phase 7)

**Proposed DD5 amendment — §1.3:** Apply §1.3 and §6.15.3: Close is an icon; Launch/Resume/Fork are icon + one word as the only primary. Keep the selected destination visible in its fieldset and exact accessible submission name (Launch in terminal / Launch embedded, with substituted verbs). Use Agent protocol, never ACP; keep disabled reason visible even if its tooltip repeats it. Project field shows project label; working directory, validated argv and environment grant key names remain visible in the command preview because consent requires them. No helper paragraph can replace that preview. New worktree is unchecked; it opens the full pre-consent write preview, not hidden background Details.

Launch starts from Session's Launch button; Resume/Fork/Open in VS Code start from the open-session header or its Session-list action. Dashboard/Agent Map session actions first open that session in Session, then offer these actions; they do not introduce a second launch surface. Launch opens a form dialog, initial focus Agent. Vertical order: Agent select → Profile → Project → cwd → capability explanation → **Command preview** → Cancel / Launch in terminal. Cwd is explicit, defaults only from chosen evidenced project/profile and is editable; no guessed cwd from title/content. Validate executable/native IDs/cwd/grants before enabling action and again at execution. Preview is read-only wrapped monospace in a named text region: executable and each whole-argument token individually platform-quoted; show working directory separately. Never interpret pasted shell fragments, substitute a raw prompt/title or allow shell/interpreter command templates. Exact command comes from the validated launch layer, not renderer string assembly. Show environment grant key names only, no credential values.

Disabled options remain visible with reasons: `agy interactive launch not verified`, `Gemini interactive launch not verified` (API-key/Vertex catalog eligibility still applies), `Custom resume unsupported` where applicable; only a recorded compatibility pass enables them. Headless mode is never an interactive fallback. For the approved baseline, optional new worktree is a later note. **Proposed DD4, v1-A:** §6.15.3 adds External terminal (default) / Embedded terminal and New worktree; §6.15.5 supplies its preview and confirmation.

On accepted spawn close dialog, add `Starting…` provisional row to Session's list and open its status-only detail, focusing `Starting…` detail heading. Narrow exposes that detail pane; Back to session list reaches the provisional row. It is not a fabricated native session, chat response or Controlled here. Evidence binding replaces provisional identity/detail with the evidenced conversation without losing focus anchor; externally launched sessions are Observed externally. Dashboard may mirror the service-supplied provisional observation, but launch success never navigates away from Session. Failure leaves provisional error detail with Retry launch (prefilled dialog) and Remove provisional row; no retry loop. Removing it returns following/previous/list heading and exposes list on narrow. Unbound launch remains Starting… with elapsed time and `No session evidence yet`; never claim Ended from timeout. Cancel restores exact Session Launch/Resume/Fork trigger; window close before submission behaves as Cancel. Narrow uses standard viewport-bounded dialog, wrapped preview and scrollable body, footer visible.

Launch fields use §5.1 hint/error associations, displayed-state `aria-invalid`, blur/committed-change or attempted submission validation and retained edits; untouched fields do not announce errors on initial focus. New non-submit errors announce once through the dialog-local polite announcer; failed submission focuses the first invalid field without a duplicate live announcement. Corrected errors lose stale references, ordinary hints remain, and service schema validation is authoritative. Native dialog, transaction outcome and restoration rules in §5.1/§5.4 apply; no new timeout or cancellation capability is implied.

### 6.8 Concurrency warning (A8, Phase 7)

**Proposed DD5 amendment — §1.3:** Apply §1.3 without shortening the safety message. Keep Resume may create concurrent work and Silence does not prove the session is safe to resume. Cancel is initial focus; Open in VS Code becomes an external icon with that accessible name/tooltip; Fork and Resume retain words. Resume anyway remains the accessible confirmation name, with visible one-word Resume qualified by the warning. Already controlled here and each disabled reason remain adjacent. One primary at most, never an implicit default destructive action.

From Session's Resume action, before any resume where live elsewhere or liveness uncertain, modal title `Resume may create concurrent work`. Text identifies agent/project (local UI may include title/path), last known state/confidence/health/time and `Silence does not prove the session is safe to resume.` Options in order: Cancel (initial focus), Open in VS Code, Fork instead, Resume anyway. Alternatives unavailable for that capability stay disabled with an adjacent reason; an unverified VS Code route never appears as a working escape hatch. Proceed rechecks native availability, grant and ownership immediately before launch. No checkbox to permanently suppress this warning. **Proposed DD4, v1-A:** a currently Controlled here session has a lock: Resume anyway is unavailable with `Already controlled here`; offer Open terminal for an existing PTY or Open owned controls for a protocol channel, without another spawn. Uncertain authority retains this warning and execution-time rechecks; it never bypasses a live reservation.

Cancel/Escape restores Resume. Open in VS Code closes only after a successful supported handoff and returns focus to Resume when window returns; error stays inside dialog. Fork/Resume spawn use §6.7 provisional anchor. Narrow is the same dialog, buttons stack, never hide the explanation below an inaccessible footer. No cost or context estimate is implied by concurrency.

### 6.9 Ownership badge (A9)

**Proposed DD5 amendment — §1.3:** Apply §1.3 DD5-Q1: the owner kept exact visible ownership words on **every** session row (2026-12-01); FR-23 unchanged, no icon-only ownership. Headers and Details always show full words. About ownership becomes the information icon with the old accessible name and focus/hover tooltip. Health: Detached and Ownership: Detached remain visibly distinct; unavailable/stale ownership never becomes an external or controlled default. No ownership is inferred from hidden defaults, launch origin or an open terminal.

Use §3.2 on every session row (Dashboard/attention, Session list/chat, Agent Map leaves, Trash, search, subagent session links and provisional bound result) and header. 16 px icon + exact words; no hover/active state for the static badge. Explanation disclosure `About ownership` reads `Observation does not grant control. Sessions opened in an external terminal are observed externally, including launches from Xaibo.` Before evidence binds a provisional row use `Ownership unavailable — awaiting session evidence`; it is not yet a session. Unknown or stale authority disables control, not observation. Narrow wraps badge as a whole phrase; font never shrinks. Badge is static readable text, with the separate explanation in Tab order; Close explanation restores its trigger. Detached always includes the visible field label `Ownership: Detached`; the separate health field reads `Health: Detached`. Health Detached is never substituted for ownership without authoritative ownership evidence. **Proposed DD4, v1-A:** §6.15.2 defines reliable PTY/channel binding, authority loss and separate child-exit presentation; an open terminal alone never earns Controlled here.

### 6.10 Tray and notification copy (A10)

**Proposed DD5 amendment — §1.3:** §1.3 does not turn native menu items into unexplained icons. Keep Open Xaibo, Collection: [state] and Quit Xaibo exactly; they are OS menu verbs, not toolbar buttons. Notification content/privacy and confirmed-request eligibility remain unchanged. Proposed Quit warning uses §6.15.6; no extra tray counts or content.

Tray uses original mark; OS renders menu, spacing, fonts, colors and focus. Items, order: **Open Xaibo**; disabled informational **Collection: Running / Starting / Restarting / Stopped / Paused (disk full)**; separator; **Quit Xaibo**. No session content or counts in tray. Opening returns the existing window; if newly created focus Dashboard h1, otherwise restore last focused valid control. Window Close hides without quitting or losing active section/anchor; Quit stops collection. The MVP has no live PTY quit warning. **Proposed DD4, v1-A:** Quit Xaibo from the tray, application menu or keyboard routes to the single main-owned live-terminal warning in §6.15.6 before anything stops. Window Close still hides; no new tray items or content are added.

Notification title only: `[agent] · [approved project label or Project] · Waiting for permission` or `[agent] · [approved project label or Project] · Needs input`. Body empty. No prompt, title, cwd/path, native ID, tool content, model, cost or heuristic state. Generic Project is mandatory until a label is set/confirmed in Xaibo. The queue is the reliable in-app counterpart; unsigned-build limitation appears in Settings. Deliver only new confirmed requests according to service deduplication, not replays/expired waits. macOS supplies notification UI; no custom toast pretending to be an OS notification. No additional notification actions in MVP. Menu keyboard behavior is native; no DOM contrast claim for OS-rendered colors.

### 6.11 App-wide patterns (A11)

Shared collection band, restart/read-only failure, dialogs, Undo, virtual focus and navigation are §5 and §6.0. Service down never replaces the entire window with an error page: readable cached sections remain with Last known/Stale labels, mutations disabled with reason. First run when no data is cached shows `Collection is starting` plus Open Agent Map action; actual Stopped/failed state shows `Collection unavailable` with fixed error code and Retry connection (local service reconnect, not model call). Recovery announces once and resyncs without losing focus. If saved record no longer exists, a local `Session unavailable` block offers Back to source list and explains deletion/suppression only when evidenced. App-level error details show allowlisted error codes, not raw stack/path/secret dumps.

An absent or uncertain mutation result uses §5.1 **Outcome unavailable**, not perpetual Applying changes…. Terminal failure or loss of result shows the known reason and **Close**; unknown outcome states **The result is unavailable. Closing this dialog does not cancel the operation.** Resubmission stays disabled until existing service reconciliation establishes the outcome. Absence of a result means neither success, rollback nor cancellation. Close uses §5.4 restoration and exposes the correct narrow pane. No automatic retry, guessed timeout, new status API or new cancellation capability is implied.

### 6.12 Later surfaces: notes only (A12)

No new MVP navigation entries for these later capabilities. Linked deltas supply their later-phase layouts; otherwise these remain notes only. Each delta requires Codex authorship, Claude review and owner approval before implementation (OQ-X12).

| Later capability | Binding note / reusable patterns |
|---|---|
| Compare S-16 | DD6 §6.16.1: Dashboard local Compare view, filters, per-metric completeness and reused charts. |
| Skills/MCP inspector S-17 | DD6 §6.16.3: independent configured, loaded/connected and called/activated facets with source/scope/time, never an evidence ladder. |
| Embedded terminal S-20 / app-server S-22 / ACP S-30 | Proposed DD4 §6.15: attached terminal, owned protocol requests, authority/disconnect and Quit. External remains default; ACP requires verified per-operation capabilities. Awaiting owner approval. |
| Worktrees S-39 / terminal status S-40 | Proposed DD4 §6.15.5/§6.15.7: write/copy/removal previews and inferred facet. Engine evidence does not qualify interactive copy or OSC reporting. Awaiting owner approval. |
| MCP grant UI S-21 | Proposed DD7 §6.17: per-profile MCP opt-in, disclosure/overhead, scoped grants, revoke and exact interrupt confirmation; awaiting review and owner approval. |
| Usage broker S-41 | Off by default, per-profile/provider disclosure names host, credential source, data, interval and global off action. CRED applies; key entry one-shot broker channel and displayed only as a 4-character suffix; no key input layout now. |
| Local diagnostics S-44 | DD6 §6.16.5: Settings diagnostics, V1B-T12 retention/size, unavailable future rows and existing owner-started masked bundle. |
| Telemetry S-19 / Codex notify S-18 | DD6 §6.16.4: independent default-off profile opt-ins, exporter preservation, diff/port consent and reversible removal. |
| Orchestrator S-42 | Owner grants/limits, stop threshold is not a hard budget; control/kill switch design later, no MVP control addition. |
| Guard hook S-43 | Separate opt-in, selected risky tools, reason, deadline/fail-open; reporting stays silent; no rules editor now. |
| Context composition v1-B | DD6 §6.3.1/§6.16.2: evidence-bound estimates, specific unavailable reasons, mismatch and separate deferred definitions. |

### 6.13 Empty/loading/error/stale/unavailable/estimate contract (B1–B6)

D-P4-10 applies to every B2 and B3 cell below: a Loading line leads with the `loading` glyph. A failed load reads short, like `Couldn't load transcript` (or `Couldn't refresh live sessions` when earlier data stays shown), with a Retry button. Activating Retry disables it (`aria-disabled`, `aria-busy`) and it reads `Retrying…` with the `loading` glyph until the answer arrives. Success shows the content. Failure brings the notice back as `Still couldn't load [thing] · HH:MM`, announced again. No trailing explanation sentence: the collection band already says why.

This table applies to **each** surface, in addition to its detailed content above. Use §5 block/badge/banner styles and exact formatting in §7. A state that cannot apply is explicitly marked N/A; it never becomes invented data. B4 collection staleness has no arbitrary renderer timeout: use service health; B4 usage is >15 min without a newer eligible measurement. No loading state fabricates values or blocks another region.

| Surface | B1 Empty | B2 Loading | B3 Error | B4 Stale | B5 Unavailable | B6 Estimate |
|---|---|---|---|---|---|---|
| A1 Dashboard (Live sessions / Usage and history) | No sessions yet → Add agent in Agent Map; no agents → Open Agent Map. Scope list says No usage observations yet. | Static Loading sessions/Detecting agents/Loading usage independently; preserve painted rows and local view/anchor in the main scrollport. | Collection banner or failed-region Retry; list stays usable. | Last known live-set totals + timestamp, stale rows/scopes; no unqualified live. | Context/cost/window unavailable with source-specific reason, never zero. | Summary/row/scope ~$ and ~est with coverage; partial known subtotal. |
| A2 Dashboard attention | Nothing needs attention → Live sessions view, saved live anchor retained. | Loading attention records; switching to Live sessions remains available. | Could not load attention → Retry, existing records retained. | Last known needs attention + clock-gap/time. | State/since unavailable stays Unknown with evidence reason; no made-up onset. | No cost quantity here; N/A. Heuristic state remains Probably waiting, not numerical estimate. |
| A3 Session Conversation/Timeline/Tools/Subagents/Files/Context/Cost | Choose a session; no recorded turns/tools/files/subagents explains source/coverage. No composer or fake prompt. | Header/selected detail independently; first opening loads latest page for live, first turn for ended/historical. Go to first turn/latest loads only its target; browser remains usable. | Failed chat slice Retry inline; Session unavailable offers Back to session list or Return to source. | Header health and usage times; old context generation never current. | Content incomplete inline gaps; Model unavailable; reasoning/context/cost explanations, no invented agent reply. | Context ~est, cost ~$ known subtotal/provenance; historical exact text stays exact. |
| A4 Session list/history | No sessions / Trash is empty / no suppressed records / no search matches, with Reset/Add agent/collection guidance as relevant. | List/search/project pages independently; keep open chat/previous results. | Could not load results → Retry same cursor; no replacement of open chat. | Query snapshot Last loaded [time] when service lost; records Last known. | Native gone marker, unavailable snippet/source, purged content never reconstructed. | Session ~$ with coverage; exact tokens alongside; no aggregate computed from loaded list. |
| A5 Agent Map Agents list / integration | Choose an agent/profile from Agents; none detected → Rescan/Set path/Import entry. | Loading Agents page / Detecting / Applying changes / Waiting for test receipt, never Connected early; repository tree remains independent. | Validation/transaction/conflict/receipt failure keeps preview/last valid state; fresh recheck before Retry. | Last receipt time + Stale; refresh evidence via passive receipt/rescan only. | Unsupported capability/sign-in Unknown with visible reason. | No cost/context quantity in setup; N/A; coverage never guessed. |
| A6 Settings | No measured storage / No override file yet; reveal folder or wait. | Loading settings/storage/Validating; fields not reset. | Invalid override retains revision; failed Save preserves edit/reason. | Last measured storage time; old price date stays Prices as of, not stale-market claim. | Unsupported storage/setting Unavailable, disabled writes in read-only mode. | Measured bytes only; any displayed cost/fallback amount retains estimate semantics. |
| A7 Session Launch | No launchable agent → Review Agent Map integration, Cancel. | Validating launch / Starting…; prevent duplicate spawn. | Field/grant/spawn failure in dialog/provisional detail, no false bound session. | Revalidate old profile/capability evidence; service down disables Launch. | Disabled agent/resume/native gone with reason. | No launch spend projection, N/A. |
| A8 Session concurrency | No liveness evidence → uncertainty text, never empty safe state. | Checking availability; Cancel before spawn. | Could not verify explains uncertainty; spawn failure stays in dialog. | Last state/time visibly stale; silence not safe. | Missing liveness/unsupported alternative explained. | No numeric estimate, N/A. |
| A9 Ownership | Before binding → Ownership unavailable. | Awaiting session evidence, static text. | Could not verify; disable control. | Last verified time, no inferred new authority. | Ownership unavailable + reason; Detached only evidenced. | Never estimated; N/A. |
| A10 Tray/OS copy | No sessions does not alter menu; no empty notification. | Collection: Starting; no loading notification. | Collection: Stopped/Restarting/Paused (disk full); Settings notification hint. | Never Running when disconnected; qualify last-known state. | Collection: Unknown if unknown; omit notification absent confirmed request. | No estimated quantities, N/A. |
| A11 Global | Missing destination → Back/Dashboard/Agent Map. | Static initial service status, frame retained. | Persistent collection/read-only banner, guarded actions. | Cached content Last known + time. | Fixed error code or detail unavailable, no raw exception dump. | Reused estimates keep label; health never estimated. |
| A12 Later notes | N/A: no implemented surface designed. | N/A: later delta. | N/A: later delta. | Later delta inherits explicit freshness. | Notes retain capability Unknown/limits. | Later Compare/context inherits ~$ / ~est, no invented values. |
| D-PD-01 Dashboard scope history | No observations for day; known gap reason; no zero/backfill before tee. | Loading day/page only; current scope stays, saved Live sessions state and view control remain usable. | Retry day/page with prior observations retained. | Historical records keep original measurement times; collector loss marks last-loaded coverage, not old records as current. | Missing source time/scope attribution explicitly unknown; gaps not interpolated. | Any cost in provenance uses ~$; quota readings stay reported, never inferred from tokens. |
| D-PD-01 Dashboard monthly chart | No observed months yet → collection guidance; months before first observation absent. | Chart/table page Loading months; Live sessions collection continues and its view stays reachable. | Retry same month cursor, old page retained. | Last calculated [time] on collector loss; totals never advertised live then. | Missing month No observations; totals-only detail labels; no eligible cost unavailable. | Every cost bar/table value ~$ with coverage/price provenance and known subtotal where partial. |
| D-PD-01 / D-PD-02 Agent Map hierarchy | No observed repositories/folders → Open Session or wait for source; branch No sessions yet. No agents detected is a separate Agents list state → Add agent/Rescan; known Not detected entries may remain. | Loading children under that branch only; other paths usable. | Retry loading [children] in place; preserve siblings/path/focus. | Last known hierarchy/state + timestamp; no unqualified live/Connected claim on collector loss. | Unreadable/missing/unsupported worktree metadata → cwd group + reason; no guessed repository/count. | Worktree session/live counts and distinct agent inventory exact from service or independently unavailable, never summed from loaded leaves; loaded-child counts are explicitly Observed, not totals; no estimated topology. No cost values here, N/A. |


### 6.14 Missions (v1-M; design delta 3 rev 2, approved by the owner 2026-11-25)

**Proposed DD5 amendment — §1.3:** Apply §1.3 to list, page, run strip, approval, artifacts and Autonomy. List rows are clickable: name, borderless tinted state, nonzero Needs you, then known nonzero progress/spend only when started. No zero PR/blocked/worker columns; Not started appears once at page level before a run. Page before run: one summary sentence, no four empty tiles; Review approval is the one filled action, with exact accessible name. After start use one compact summary line with known progress/spend and visible partial/unavailable qualifiers; Details retains the full FR-70 report, including measured zeros. Pending tasks have no boilerplate Evidence unavailable before any attempt; attempted tasks without evidence still say Evidence unavailable. State words use §3 tinted pills. Stop is danger ghost/outline and danger filled in confirmation; Approve is success filled. Plan/PRD/Audit log remain compact labeled domain links or move together into More, retaining direct access and return anchors; no new tabs. Needs you keeps actual decisions and one explicit action each, using a single primary for the next decision and secondary actions for peers. Stop stays visible/scoped. Approve run is visible Approve with exact accessible name; What/Allowed/Limits, unsafe defaults, overshoot and preloaded Details remain on the sheet. Autonomy retains presets/Advanced, thresholds, visible unsaved/PR-only/overshoot warnings and tightening consequences.

Post-MVP. Adds **Missions** as the fifth destination after Dashboard, Session, Agent Map and Settings (amends D-PD-01 for v1-M only; the MVP keeps four). Built only after S18 qualification, verified at Gate M (PRD v1.4 S-45, FR-60..FR-72). Section numbers below were §2–§8 of the delta; its proposal history and reviews are in git history (`docs/design/xaibo-design-delta-3.md`, folded 2026-11-25).

#### 6.14.2 Revised proposals

All rows reuse existing tokens/components; no new color pair. “Must” is a shipping requirement, not permission to implement.

| ID | Binding design | Rev 2 proposal | Priority |
|---|---|---|---|
| DD3-01 | §§5.3, 6.0–6.2 | Append Missions after the four existing destinations; Dashboard attention links to the exact mission action. | must |
| DD3-02 | §§5.2, 6.12 | Single-line mission inventory; search and state only. | must |
| DD3-03 | §6.12 | One mission page: header, four summary values, Needs you, Tasks. | must |
| DD3-04 | §§5.2, 6.12 | Merge Tasks and Workers into compact task rows with evidence disclosures. | must |
| DD3-05 | §§5.1–5.4 | Plan, PRD and Audit log open read-only views; no mission section selector. | must |
| DD3-06 | §§5.1, 5.4 | One compact approval sheet: What, Allowed, Limits; disclosures in Details. | must |
| DD3-07 | §§5.1, 6.0 | Single-line run strip everywhere; immediate scoped Stop. | must |
| DD3-08 | §6.6 | Three preset cards, two thresholds, collapsed Advanced; narrowing overrides retained. | must |
| DD3-09 | §§5.1, 6.6 | Keep all Advanced policy fields and validation; no JSON editor. | must |
| DD3-10 | §6.6 | Reuse Settings navigation; remove the proposed index/search redesign from this delta. | should |
| DD3-11 | §§2.4, 6.13, 8 | Preserve states, keyboard, reflow, bounds and both themes. | must |
| DD3-12 | §§8.3, 9 | Review simplified synthetic screens and measurable density targets. | should |

#### 6.14.3 Where to start

**Frame.** Preserve Dashboard, Session, Agent Map, Settings; append Missions only after approval. Dashboard uses the existing attention queue, deduplicated by owner action. Its mission entries open the matching Needs you item or task, with a return anchor; no new notification system. Counts are service totals, never sums of loaded pages. Unknown counts say **unavailable**.

**Run strip.** One line at wide widths: **● Running · Navigation polish · 58 min left · Stop**. Mission name opens its page. Stop's accessible name includes the mission/run. Keep the collection band separate. The strip persists on every destination while authority/processes may remain; no strip for a concluded run. Multiple runs use bounded named lines with a Stop each and an explicit **Stop all**. Narrow layouts wrap; controls stay reachable in the frame's keyboard-accessible scrollport if necessary. Stale telemetry replaces the countdown with last-known expiry and observation time; requesting Stop remains available.

**Missions list.** Heading, **New mission**, search and state filter, then rows:

`Navigation polish | Paused | Needs you 3 | 2/4 merged | ~$18.40 subtotal / $30 · total unavailable`

No explanatory sub-lines, cards, meters, worker counts or second token metric. Spend retains coverage/uncertainty words; its observation/source is available in the row's evidence disclosure, with stale/partial qualification visible. Names can expand in place. Search commits on Enter, state on explicit selection; clearing restores the list anchor. This is a proposed exception to §5.1's Apply/Reset filter group, avoiding two extra buttons for two controls. States remain Intake, Awaiting approval, Running, Paused, Done, Failed. Not started is not zero spend. Opening a row lands on Needs you; Back restores query/filter/cursor/focus. New mission spends nothing; intake model use needs separate bounded consent.

#### 6.14.4 One mission page

No section tabs, kanban, separate Workers view or report panels. Stable order:

1. **Header:** mission name, state chip, **Plan**, **PRD**, **Audit log** in one row; **Stop** only for a live/unresolved run. Back link and selected-run checkpoint/time qualify the page. Changing historical run uses a read-only disclosure, not a permanent tab bar.
2. **Summary:** **Merged**, **Needs you**, **Blocked**, **Spend**. Four values only; spend is `~$x / $y`, explicitly **subtotal / total unavailable** when partial. No inferred percentages. Source/coverage words remain adjacent; the common checkpoint supplies as-of time. **Spend details** contains tokens, exact coverage, price provenance, limits, overshoot and latency. Unknown fields retain a reason. Thresholds are not hard budgets.
3. **Needs you:** actual owner decisions, one line and one action each. Use **Review PR**, **Answer question**, **Resolve escalation**, **Accept default**. A price gap uses **Restore coverage**, rather than inventing an escalation. Defaults are accepted individually. Successfully empty says **Nothing needs you.** Loading or failure cannot say this. A collapsed **Run details** beneath the list holds checkpoint, remaining-work and run-wide facts; informative facts do not increase the count.
4. **Tasks:** one compact semantic list, in stable approved dependency order. Each row shows name, state, **author → reviewer**, tier and evidence mark with text (**Current**, **Failed**, **Invalidated**, **unavailable**). A live worker adds **Running · Open session** inline. Expansion reveals checks, review verdict, lead notes, dependencies/dependants and worker evidence. Do not reorder rows as events arrive.

Merged details name the exact target and observed PR/merge result. Checks bind command/arguments/cwd/timeout, attempt, base/head, complete snapshot, order and exit status; review binds the exact integrated diff and distinct family. Later edits/target movement invalidate evidence. No transcript-derived “Verified”; missing large-task notes say **Lead notes unavailable** plus reason. Escalation is permanent for that run even after retry/badge clearance. An incomplete/unresolved PR never appears merged.

Worker details retain role/profile/family, model when observed, lifecycle/confidence, health, ownership/children, limits, spend and exit. Run state is separate from inferred session state. **Open session** requires correlation; otherwise **Session unavailable** plus reason. Session returns to the exact task anchor. Lead/verifier/integrator history is under Run details, so taskless roles are retained without fabricated task rows. Takeover removes that worker from run control explicitly.

Plan opens bounded read-only plan/task/decision facts; PRD opens acceptance/scope. Audit opens bounded chronological events and local evidence. These are temporary read-only views with **Close**, not another section system. Render escaped text/structured fields, no raw JSON presentation or editing, active repository HTML or command replay. Show reviewed versus on-disk revision; changed artifacts expire approval. Public PR links are explicit reviewed destinations; portable evidence references are opaque local locators, never native session IDs, transcripts or home paths.

**Canonical finished sample unchanged:** Navigation polish is Paused; the run ended with two small merges to `mission/integration`, one large PR with lead notes and one security-check escalation. Sentence-case wording was an in-scope runtime default. Tokens 72,000/120,000; known cost ~$18.40 against $30; 5/6 records priced, one reviewer price missing; total and overshoot unavailable. Wall time 1 h 20 min/2 h; interruption 1.2 s; no unresolved conflict or uncertain publication observed. Final observation 2030-04-18 06:20:00 UTC+00:00; atomic report checkpoint 06:20:02. Three owner actions include restoring coverage before resume. Running preview is an earlier checkpoint of these same tasks, explicitly synthetic.

#### 6.14.5 Approve run

Keep the binding native dialog width `min(640px, viewport − 32px)`, transparent backdrop, no shadow, inert background and focus restoration. The mock is an in-flow specimen. Production has a Close control, Escape before submission, and one primary **Approve run** button; no separate Start. Heading receives initial review focus. Only explicit activation grants one run against the exact reviewed artifacts/effective policy; Enter elsewhere, closing, saving or navigation grants nothing.

Three blocks, no introductory policy paragraphs:

- **What:** one sentence plus task count.
- **Allowed:** up to four short **May** bullets and four **Won't** bullets, reflecting actual effective authority.
- **Limits:** workers, wall time, consumed tokens, `~$` stop threshold and exact merge target.

One collapsed **Details** follows Limits. It remains part of the sheet and accessible before approval; it is never fetched only after consent. A short visible helper warns **Thresholds may overshoot; worst-case spend unavailable.** Details contains:

| Disclosure | Required content |
|---|---|
| Binding | Repo/remote identity; artifact and policy revisions/digests; acceptance/claims/exclusions; worktree base/root/template; exact target/creation permission; expiry. |
| Questions | Every unresolved/defaulted question, blocking status, individually accepted intake default and consequences; no bulk acceptance. |
| Data movement | Selected profiles, executable versions, models/providers and final lead work; provider context transport, command networking, research domains, MCP/plugin identities/operations/destinations and publication capability separately, including None. Xaibo helpers stay network/model-free. |
| Checks | Explicit executable/ordered argument/cwd/timeout rows; additive security/performance checks; contained external verifier outside author control, network off; S18 qualification. No setup/install. |
| Remaining limits | Retry/review/turn/integrator bounds, sensitive paths, tiers, spend grace, stop grace; all children/reviews/final synthesis share run caps. |
| Consequences | Known spend/coverage, delayed measurement/overshoot, no guaranteed maximum loss; Stop cannot undo accepted publication; expiry/revocation/pause refuse new work and interrupt owned trees. |

**Locked:** one reason line beside the disabled action; resolve blockers one at a time, with the complete list in Details. Missing cross-family review disables automatic merge; PR-only needs an explicitly reviewed narrowing and qualified execution, never silent fallback. Validating/submitting disables duplicates. Unknown submit outcome provides Close and reconciliation before retry, never a second grant.

**Stop** takes effect immediately without confirmation: revoke authority, invalidate queued actions/publication, interrupt owned trees. Never delete artifacts or undo publication. Keep Stopping, observed remaining trees, measured latency, Stop failed or **Stop result unavailable** explicit; timeout is not proof of Stopped. Retain an idempotent request/recovery path and local audit. The proposed 5 s target is not a guarantee. If the strip disappears, restore focus to surviving mission status.

#### 6.14.6 Settings → Autonomy

Three native radio cards, each one line:

- **Cautious:** 1 worker · 1 h · PR only.
- **Balanced:** 2 workers · 2 h · Small merges.
- **Overnight:** 2 workers · 8 h · Small merges.

Then **Token threshold**, **Cost threshold**, then collapsed **Advanced**, then Save. One helper sentence per field, no policy essay. Balanced initially selected; presets supply no token/dollar budget. Empty finite thresholds lock planning/run consent; sample 120,000/~$30 are owner-entered synthetic values, not defaults. Save never starts a run; loosening affects future grants only, tightening immediately affects/pauses active work with consequences shown before Save.

Advanced preserves qualified agents/routing/provider models; S18 CLI lockdown; MCP/plugin/network allowlists; all limits/checks; sensitive paths; finding/escalation policy; merge tiers/remote/target. Q35..39 values remain: small ≤200 changed lines/5 files; 1 retry, 2 review rounds, 30 turns/30 min per attempt, integrator 15 turns/15 min, spend grace 60 s including initial absence. Mandatory escalation, no same-family merge fallback, unqualified capabilities disabled and agy execution excluded until qualified remain unchanged. Structured check fields, never shell fragments/JSON.

Per-mission **Limits** disclosure shows inherited ceilings beside overrides: only lower limits, remove permissions, add checks/denials or force PR-only. Reject widening with an inline reason, never clamp silently. Effective policy is the intersection. No new remote/default-branch permission through an override. Keep existing Settings sections and per-section saving.

#### 6.14.7 Tokens, states and acceptance

Primary labels use at most three words; each block has at most one short helper sentence. Data titles and necessary uncertainty reasons remain complete; longer explanations belong in Details or Learn more.

Approved DD3 baseline introduced no new colors/pairs/fonts/shadows/icons. Proposed DD5 rev 2 supersedes this presentation with §2 semantic tints, §4 Lucide icons and §5 button colours; no fonts/shadows are added. Reuse binding geometry and 14/22 px body, 13/20 metadata, existing 36 px controls, ≥32 px targets, 184 px rail, spacing/radii, 2 px focus ring/gap. Compact mission/task rows propose a 64 px minimum, growing with content, instead of the generic 104 px record minimum. No truncation of uncertainty, invisible evidence or tooltip-only reasons. Color supplements words; proposed DD5 Stop is danger ghost/outline with danger-filled confirmation. Baseline contrast minima: text **5.21/6.86**, primary **7.65/8.25**, line **3.66/3.79**, focus **6.18/6.86** light/dark. Proposed DD5 rev 2 pairs are added to §8.2.

| Surface | Empty/loading/error | Stale/unavailable |
|---|---|---|
| Inventory/attention | Empty vs no matches; retain filters/anchor while loading; Retry same page. | Last-known timestamp, independently unavailable count/progress/spend. |
| Mission/tasks/workers | Nothing needs you only after successful read; no approved tasks; region-local loading/Retry. | Evidence/notes/dependencies/session/ownership each retain reason; no silence-based completion. |
| Artifacts/audit | Not created vs read failure; Retry, never blank overwrite/replay. | Revision mismatch locks consent; unknown publication remains unknown. |
| Approval/settings | Missing limits lock; retain edits/errors; uncertain submit reconciles. | Capability unavailable disables it; stale policy requires validation. |
| Checkpoint/Stop | Local report + **Retry checkpoint** on write failure; retry only write. | Stopping/failed/unknown remain explicit; Stop survives collection loss. |

Native disclosure Enter/Space; Escape closes nearest disclosure and restores its trigger. Tab follows reading order; no mission selector/arrow-key mode. Skip to main; exact invoker/row restoration with next/previous/heading fallback. No live-update focus theft. Errors associated to fields; urgent containment/Stop failures announced once, ordinary changes politely. Native modal Close/Escape/transaction rules remain. Theme preserves focus/geometry; production follows macOS, review-only selector persists nothing.

Keep 1200/800 breakpoints, 640×560 minimum outer window; 320 CSS px reflow, 200% text and binding combined text-spacing overrides remain fully usable. At narrow widths rows become labeled records, cards stack and chrome wraps. Never force a desktop height or clip content to pass density. Reduced motion disables transitions. Reuse 50-record pages/100 cap, 3 retained pages, 16 KiB slices/4 per open item and focused-record protection. Task/artifact limits do not permit unbounded rendering.

**Checkable targets:** at a 1440×900 CSS viewport, default text, both themes, Details/rows collapsed, including review harness and live strip: mission page through first five task rows for ≤8 tasks and ≤3 owner actions; all four rows in the canonical sample; approval heading through Approve run with no body/page scroll; inventory ≥8 complete rows. More decisions, expanded details, long data and scaled/narrow views scroll naturally; no truncation to force a pass.

Mock uses native [HTML disclosures](https://developer.chrome.com/docs/modern-web-guidance/guides/html/html#5-disclosures-details-and-summary), system fonts and no external assets, persistence or execution. Harness selector is explicitly outside product UI; every screen says **synthetic sample data — design preview**. Runtime containment, budgets, persistence, remote outcomes and screen-reader behavior require implemented-app qualification.

**Rev 2 checks:** scoped privacy scan and `git diff --check` pass; 56 reused contrast pairs pass against the binding palette. HTML IDs/references, native summary structure, nine harness states, both theme events, live-strip persistence, locks, task/view links, disclosure restoration and filters pass static/assert-based DOM checks. Prose is more than 50% shorter than rev 1; static mock text is more than 60% shorter.

**Rendered checks blocked:** Playwright and Chrome DevTools actions returned `MCP tool call requires approval, but approval policy is never`; the in-app browser host is unavailable. Isolated local Chrome exited `SIGABRT`. No rendered fit, visual light/dark, narrow/text-scaling, real keyboard/screen-reader or `_electron` pass is claimed. The density targets above remain unverified; Claude review and owner approval are pending. No package/browser installed.

#### 6.14.8 Removed, mapped and wording changes

**Removed/merged:** five mission section tabs → one page; board + Workers → task rows; seven report panels → summary, owner actions and disclosures; verbose inventory → one-line rows; long approval → three blocks + Details; expanded policy → collapsed Advanced; Settings index/search redesign removed. No new token, dependency, graph or notification feature.

| FR-70 fact | Rev 2 location |
|---|---|
| Merged and where | Merged value + task details/target/outcome. |
| PRs, checks, cross-review, lead notes | Review PR action + matching task expansion. |
| Questions/defaults | Owner actions for blocking items; task decisions/Run details for defaults already taken. |
| Tokens/~$, thresholds, coverage/overshoot/unavailable | Spend value/qualification + Spend details. |
| Escalations, failed/blocked tasks, conflicts, Stop failures | Needs you + state/evidence/details; run-wide failures in Run details. |
| Remaining work/audit | Needs you + dependencies; Audit log in header. |
| Atomic report/checkpoint failure | Run details: saved time, local copy, Retry checkpoint with safe reason. |
| Journal/private evidence | Observed row facts, local evidence; bounded optional lead commentary cannot certify facts. |

| FR-71 requirement | Rev 2 coverage |
|---|---|
| Missions/mission landing | Fifth destination + Needs you first on one mission page. |
| One approval with disclosures | What/Allowed/Limits + preloaded Details, same binding. |
| Kill access everywhere | Header Stop while live + persistent scoped run strip. |
| Presets/Advanced/narrowing | Autonomy cards/fields, Advanced and mission Limits. |
| No JSON; honest disabled/states/A11Y | Structured readouts; reasons, estimates/unavailable; §6.14.7. |
| Design approval/post-MVP | Approved by the owner 2026-11-25; no MVP IA change. |

No permission, evidence, reporting or safety requirement needs weakening. Binding-design adoption must record the compact row height and two-control filter exception above. All approval/disclosure obligations remain on the sheet.

### 6.15 Embedded terminal and owned control (v1-A; design delta 4)

**Approved by the owner 2026-12-01.** Codex authors; Claude reviews; owner approves. Scope: FR-20..FR-26, FR-55; S-20/S-22/S-30/S-39/S-40; EC-68/69/88/111/112; plan V1A-T02..T07/T09..T11 and approved D-A-01/D-A-02. This delta changes no top-level navigation, collection guarantee or native transcript. Static mock: `.handoff/v1a-t02-mock.html`, synthetic data only, five scenes in each theme at the §2.4 initial outer-size baseline 960×640. Static controls illustrate states, not working agent operations.

**Proposed DD5 presentation amendment — §1.3:** all delta-4 subsections below use the shared icon component, tint selectors, §3 tinted status pills, one primary and plain-language Agent protocol copy. Technical ACP references below name the transport only, never a product label. Ownership rows keep visible words under the owner’s 2026-12-01 approval; FR-23 unchanged.

#### 6.15.1 Placement, size and terminal appearance

In Conversation only, the terminal is a bottom row below the transcript utility actions; DD5 removes the `Read-only observation` sentence. Keep the seven-section index above the independently scrollable transcript body. Header, index and utility row remain reachable. Initial terminal output height is 160 px; a named horizontal separator `Resize terminal` sits between utility row and terminal heading, with a ≥32 px hit area containing a decorative 1 px divider. Pointer drag or focused Up/Down changes height by 16 px; Home minimizes to 80 px, End takes available room while preserving at least 80 px of transcript body. Clamp to available space; changes never move focus. These are layout measurements, not new tokens. If chrome/text leaves insufficient room, use natural document scrolling rather than clipping. At narrow widths controls and metadata wrap, terminal stays full width, and transcript/terminal remain stacked; only the terminal grid may scroll horizontally, never the page. Refit rows/columns after layout settles; no stretching glyphs.

Heading order: `Terminal` → agent/profile/session title → ownership → terminal process state → icon buttons named `Enter terminal`, `Accessible output`, `Hide terminal`, then icon + **End** (accessible `End terminal`). Use launch, file, down-chevron and ended geometry respectively; collapsed Show terminal uses up-chevron. All have focus/hover tooltips. Command+Escape help remains visible. End still opens the existing Cancel-default confirmation. Wrapping is allowed. Input focus is opt-in, never taken by output, spawn or reopen. `Hide terminal` collapses the panel to its heading row with status and `Show terminal`, naming the live terminal. It never terminates, detaches or releases a live reservation. Switching Session sections hides the panel without stopping it; `Show terminal` remains in the utility row and returns to Conversation. Switching sessions never routes keys to a background PTY. Multiple PTYs are reached through their Session records, not another global tab strip.

Use system monospace, body 14/22 px; terminal-bg background, terminal-fg default foreground and terminal-blue cursor with no blink in **both** app themes. Separate the block at a glance with a terminal-panel tinted header/gap (8 px inset), rounded 12 px panel / 8 px output corners, and a visible 1 px terminal-line border around the output. Keep it flat with no shadows. Header/help/buttons use terminal-fg/muted/red on terminal-panel; hover uses terminal-tint and focus uses terminal-blue. Terminal appearance remains dark when the page theme changes. xterm 6.0.0 DOM renderer, addon-fit and addon-unicode11 (Unicode 11 widths) per D-A-02; no WebGL. CJK and emoji use their measured cell widths, never UI icons. Production keeps external same-origin CSS and `default-src 'self'; connect-src 'self'`; only the approved xterm style requirement adds renderer `style-src 'self' 'unsafe-inline'`. No inline scripts, remote assets, font downloads or new dependency. Escape sequences cannot open URLs, run commands, access files or write clipboard; links remain inert text. Explicit owner Copy uses the existing clipboard action; pasted text targets only the focused, authorized PTY.

ANSI uses the §2 terminal tokens only. Indices 0–7 and bright 8–15 respectively: **terminal-muted, terminal-red, terminal-green, terminal-yellow, terminal-blue, terminal-red, terminal-cyan, terminal-fg** on terminal-bg (both banks identical). Bold may use weight 600, never brighter untested colors; no dim opacity, blink or invisible text. Inverse is terminal-bg on terminal-fg, overriding foreground/background requests so selected menus remain visible. Every ANSI background, including arbitrary indexed/RGB, maps to terminal-tint with terminal-fg text; never combine an ANSI foreground with that background. Arbitrary indexed/RGB foregrounds normalize to terminal-fg. Selection uses terminal-fg on terminal-tint, including over inverse text; cursor uses terminal-blue on terminal-bg with terminal-bg glyph inside a block cursor. Underline/strike retain the approved foreground. This reduced palette sacrifices ANSI color fidelity for contrast; output words provide meaning. §8.2 inventories every resulting pair. T03 verifies permission/choice menu visibility under inverse and background highlighting.

#### 6.15.2 Focus, bounded history and authority

Visible help beside Enter terminal: **`Command+Escape leaves terminal input`**. This chord is intercepted before xterm in both normal and accessible input modes and focuses Enter terminal; the following Tab reaches Accessible output and the rest of the toolbar. Tab/Shift+Tab and plain Escape inside terminal input continue to reach the agent; the rest of Xaibo's shortcuts do not consume agent keystrokes there. Outside input, ordinary §5.3 navigation applies. Enter terminal moves focus to the named terminal input, described by this help and the destination identity; never auto-focus on an update. Hide terminal first restores Show terminal in the retained heading row; switching section/session focuses its existing destination. Reopen restores the saved non-input control, or terminal heading if absent, never starts a new process.

`Accessible output` selects a read-only, bounded plain-text output view with terminal escapes removed and visible control escapes per §6.3. It has the same history/truncation and separate labeled `Terminal input` field plus explicit Send to terminal button; this sends bytes to the PTY, not a protocol prompt. It is disabled under the same authority rules. No keystroke echo is promised by the terminal program. Native text selection/reading and paging work; `Read latest output` advances explicitly. Do not announce the entire stream: a polite `New terminal output available` announces once until read, with Pause announcements available. Preserve reading anchor on updates. Native xterm screen-reader mode may supplement, not replace this alternative.

Main retains at most 1 MiB replay per PTY, no disk persistence; renderer scrollback 5,000 lines. Reopen displays surviving live output in sequence without gaps/duplicates within that retained range. If anything was evicted show **`Earlier output truncated`** before the oldest retained text, including accessible output; terminal replay is not a durable transcript. Replaying is display-only: no new lifecycle evidence, probes, clipboard/host actions or protocol replies. Xaibo restart offers no claim of surviving terminal history/control.

| Evidence / event | Visible state and permitted actions |
|---|---|
| Spawn accepted, no reliable native-session binding | `Starting…`; `Ownership unavailable — awaiting session evidence`; process fact `Terminal running` if known. No fabricated chat/session; PTY input and session protocol actions disabled until trustworthy binding. Hide/End remain process-scoped. End terminal opens a Cancel-default confirmation naming the agent/profile, terminal and cwd: `End this terminal and its child processes? Unsaved work may be lost.` Confirmed End uses main-owned verified teardown; it never purges retained session history. Failure remains visible, never reported as stopped. |
| This-Xaibo process/channel is live, fresh, reliably bound to agent/profile/native session/current generation | `Controlled here`; Enter terminal or owned protocol actions enabled only for that matching transport. A protocol-only thread does not invent a PTY. |
| Channel/service lost or authority stale | `Control unavailable — connection lost` or `Control unavailable — authority stale`, time and last-known facts; input, Send, permission responses, Interrupt and resume controls disabled. Read retained output; End terminal remains available only through main's verified process handle. Ownership: Detached only when supplied by authoritative ownership projection, otherwise Ownership unavailable. |
| Native app-server thread notLoaded | `Ownership: Detached`; readable history and coverage reason; no attached-control claim. Explicit supported load/resume may be offered after current capability/concurrency/grant checks. |
| Child exits | `Terminal exited · code [code]` or `Terminal exited · signal [signal]`; absent exit detail says unavailable. Input disabled. Session lifecycle/confidence remains separately evidenced; exit alone is not Ended. Retained output readable; fresh Resume/Fork uses launch checks. |

Never reconnect/resume, resend a prompt or approve permission automatically. A newly bound generation requires fresh user action; invalidated requests stay invalid. Typing Ctrl-C is allowed only as owner input into the focused owned PTY: Xaibo does not synthesize an interrupt, and input sent proves neither interruption nor completion. App-server/ACP Interrupt is explicit, names the owned destination, and shows Requested until eligible acknowledgement/evidence; failure stays visible.

#### 6.15.3 Launch, resume and fork

Amends §6.7 only for v1-A. After cwd place a `Launch destination` fieldset: **External terminal** initially checked on every new Launch/Resume/Fork, **Embedded terminal** alongside, and a third radio **Agent protocol** disabled with adjacent `No verified agent protocol support` until individually verified; no persisted preference. Same validated command/args, cwd, capability checks, environment grant key names and separate grant renewal. Embedded uses structured argv without a shell; no plain-shell launcher. Final visible verb is icon + `Launch` (or `Resume`/`Fork`); its accessible name and tooltip name the selected destination: `Launch in terminal` for external, `Launch embedded` for embedded (Resume/Fork substitute their verbs). The selected destination remains visible above. A disabled destination states its exact reason, including terminal capacity reached; proposed maximum 8 live PTYs remains evidence-dependent, not a performance guarantee. Reserve the slot/control before async confirmation and recheck before spawn; no duplicate submission.

Below destination, `New worktree` starts unchecked when cwd is inside a verified git repository; otherwise disabled with `cwd is not in a verified git repository`, `git unavailable`, or checkout-filter reason. Choosing it exposes branch, destination and base revision fields, then `Preview worktree`; never create on toggle. §6.15.5 replaces the ordinary final launch step until creation has a reconciled result. Command preview shows the new cwd. Cancel before mutation returns exact launch trigger; grant renewal never doubles as worktree creation consent. Launch failure preserves a created worktree result.

Resume/Fork preserve native compatibility and §6.8 concurrency warning; a live owned reservation cannot be bypassed by Resume anyway. Reliable binding keeps the same provisional focus anchor. Removing a provisional row never releases or terminates live control; an unbound live PTY remains reachable from its launch result with Show terminal/End terminal, including on narrow views.

#### 6.15.4 Owned protocol prompts and requests

**DD5 presentation:** request dismiss/Details/next-view controls use §1.3 icons. Permission/input state, destination, exact tool/action and paths/arguments remain visible before response; long content scrolls in bounded pages, never tooltip-only. Allow once/Deny/Send answer keep literal protocol scope words. Allow once is success filled; Deny is danger outline until a Cancel-default confirmation owns danger-filled Deny. A displayed request says Waiting for permission when that lifecycle is evidenced. Response sent/expired/disconnected/outcome unavailable stay explicit. Prompt and answer actions are domain actions with words; pending requests never collapse into a status icon.

For Xaibo-owned Codex app-server threads or qualified ACP sessions, show one named **Owned controls** region below the utility row (below terminal if both exist), never inside transcript content. Destination identity is always visible: agent, profile and session title (native identity in a local Details disclosure). `Prompt` textarea → `Send prompt`; preserve draft on error/disconnect, disable submission without current authority or while submission outcome is unknown. No automatic retry; acceptance displays `Prompt sent`, not turn completed. New prompts do not implicitly answer pending permission/user-input requests. Codex shows `Codex Desktop / VS Code visibility not verified for this thread` unless current compatibility evidence supplies the precise known limit; native-picker visibility never promises approval routing.

Pending request card: heading `Permission requested` or `Input requested`; destination identity; exact requested action/tool, cwd/paths/arguments and requested scope/duration when present; request/channel provenance and expiry if known. No raw protocol JSON editor. Long action content uses bounded text continuation with an explicit gap if incomplete; missing/invalid action detail disables approval with reason. Treat all agent questions, options, paths and tool content as untrusted plain text with visible escapes, no markdown/active links/HTML. Request text never becomes instructions for Xaibo.

Permission offers `Deny` and `Allow once` only when those exact protocol choices exist; other offered scopes use literal explicit labels (never silently broaden once to a session grant). No preselected approval; no Enter-to-approve from request body; action needs the owner. User-input request uses labeled fields/choices from the validated request, no guessed/default answer; `Send answer` requires complete valid input. Follow protocol-designated secret masking where supplied, with no content logging/export. Disabled choices carry their reason.

Main/service bind response to the current request ID, agent/profile/session and channel generation; disable actions during Sending and prevent duplicate submission. Successful acknowledgement → `Response sent`; rejected/expired → `Request expired — response not sent`; generation/disconnect → `Request disconnected — response not sent`; a late/duplicate response → `Response rejected — request no longer current`. Unknown delivery → `Response outcome unavailable`, no retry until reconciliation. Resolved cards stay readable with outcomes, then owner can dismiss; never report success from an unknown reply. No focus theft when a request arrives; announce destination and request kind once, not untrusted content. After responding keep focus at the outcome; Next request is explicit.

ACP is a Launch destination (§6.15.3); ACP Load/Resume belong beside the session’s Resume/Fork actions (§6.8), never among launch fields. ACP Start/Load/Resume and permission choices enable only for declared, individually verified agent/version capabilities. Otherwise disabled with `No verified agent protocol support` or `Agent protocol load unsupported`/specific verification reason. Initialize-only advertisements and fake-agent tests do not enable real actions. Never claim attachment to an externally running session or auto-install registry distributions. Protocol controls have no alternate route around launch grants, concurrency locks or stale authority.

#### 6.15.5 Worktree preview, copy and removal

**DD5 presentation:** icon Close/Back/Expand/Collapse/Details; retain Create worktree and Remove worktree words for the exact mutations; git-branch-plus marks creation, Remove is danger outline in the toolbar and danger filled in confirmation. This preview is a consent surface: repository/base/destination/branch, every write category, selected copy/link policy, measurement gaps, shared-content warnings and Branch retained remain inspectable in the dialog. Do not apply the ordinary hide-paths rule here.

One viewport-bounded preview dialog, not a wizard. Order: repository/base/destination/branch → **Writes** → **Ignored files** → **Setup script** → validation/outcome → Cancel / `Create worktree`. The write list explicitly names worktree directory and checkout files (bounded manifest pages with totals or unavailable), new branch and ref, shared git worktree metadata entry, Xaibo pending/ownership manifest, and every selected copied/linked path. Summaries may collapse path pages, never omit a write category; incomplete write preview cannot authorize creation. Bind confirmation to canonical repo identity, base commit, branch, destination and selections/policies. Revalidate before mutation; change invalidates consent and requires a fresh preview/confirmation. Hooks disabled, prompts off, network transports disallowed; checkout filters/external checkout commands refuse creation. Existing branch/path refuses with a reason.

Ignored-file candidates are bounded paged checkboxes, **all initially unchecked**. For each candidate display path, recursively measured logical bytes and entry count, measurement state and selected policy. Never follow symlinks while measuring. Summary displays selected bytes/entries, cap, omitted/skipped reasons and **`may be partial`** whenever enumeration is incomplete. Incomplete selected measurement blocks creation/copy; an acknowledged incomplete candidate inventory may proceed with fully measured selected paths only, without implying all candidates were listed. Proposed cap **2 GiB / 50,000 entries**, enforced during copy too; T10 volume evidence must justify it before shipping, a changed cap returns to owner.

Default policy `Clone if supported; otherwise copy` is explicitly selected and previewed; owner may instead choose `Clone only`, `Copy`, `Hard link` or `Symbolic link` where validated/supported. Hard link warning: `Shared contents: edits affect the source`; symbolic link: `Depends on the source path`. Show fallback explicitly; never silently switch to links. Refuse traversal, reserved git metadata, ancestry/collision/case/Unicode aliases, unsupported types or links escaping approved roots. Setup script path and complete bounded text are inspectable under `Setup script — shown only, never run`; Xaibo offers no Run action. Unreadable script says unavailable rather than displaying guessed content.

During creation show `Creating worktree…`, lock resubmission; Close after dispatch does not cancel/rollback. Reconciled success shows branch/cwd and `Launch embedded` or external equivalent as an explicit next action, rechecking grants. Failure/cancellation/crash retains `Worktree may be partial` with created/failed/skipped/unknown paths and reasons; `Review worktree`, explicit `Launch…` only after safe reconciliation, and `Preview removal`. No automatic launch, cleanup or assumed rollback. Unknown outcome uses §5.1 and blocks launch/removal until reconciled.

Removal uses a fresh per-worktree preview and `Remove worktree` confirmation, Cancel default. Disclose directory and all checkout/ignored/copied files that would be deleted (including ignored files git would otherwise silently delete), bytes/entries when measured, links removed and whether targets remain, shared metadata removal and **`Branch retained`** with ref. Refuse while any owned launch uses it, with `Worktree in use by an owned launch`; do not enable merely because its provisional row was removed. Refuse uncommitted changes, changed copied files, foreign additions, unowned/uncertain paths or incomplete removal inventory. No force; link targets and retained branch are never removed. Stale preview needs re-confirmation. Success focuses result heading; Cancel restores exact Remove trigger, or surviving worktree result heading.

#### 6.15.6 Quit before teardown

**DD5 presentation:** icon Close (accessible Close, Escape = Cancel), visible Cancel and Quit Xaibo; no abbreviated or icon-only destructive consent. Retain full consequence sentence and all live destinations/cwds/process states in the scrollable dialog, one danger-filled primary Quit Xaibo with power icon. No duplicate filled background action.

Application menu, tray and keyboard Quit share **one main-owned** warning when any PTY is live, including hidden, unbound or disconnected ones. Repeated Quit focuses the existing warning; it never creates another dialog. Title **`Quit with live terminals?`**. Text: `Quitting ends these terminals and their child processes. Unsaved work may be lost.` List every live terminal by agent/profile/session or `Awaiting session evidence`, cwd and process state, with bounded paging if needed; no prompt/output excerpts. Footer **Cancel** (default/initial focus; Escape/window close = Cancel) and **Quit Xaibo**. Body scrolls, title/footer stay reachable at narrow/scaled sizes. The warning must precede mission shutdown, service stop or any terminal signal; mission shutdown obligations remain coordinated, never bypassed by this dialog.

Cancel restores normal admission and the prior valid focus/window state, with no child stopped or pending request invalidated. Confirm stops new admission, invalidates pending controls, then tears down verified current PTY processes/descendants with HUP and KILL after the initial 2 s grace per D-A-02, coordinated with mission shutdown before service stop. A teardown failure is visible with a fixed safe reason and unresolved terminal names; never claim a confirmed stop or normal exit without evidence. No warning solely for an already exited PTY's retained output. No added tray content; main can show the warning even when the renderer/window was closed.

#### 6.15.7 Terminal evidence, states and verification

Below session lifecycle show a separate evidence facet **`Terminal report · inferred`**, reported state and observed time, only from eligible OSC 7501 ingress for the bound PTY generation. Never confirmed and never authoritative protocol evidence; any program/descendant can write it. Any hook/report/native-file evidence makes this facet-only, including after reopen. With none, it may provide inferred lifecycle at heuristic tier; delayed reports never override newer evidence. Reset/exit clears its current claim; unsupported state is Unknown. S15 must qualify the exact probe response/version first; replay never reprobes or re-ingests. No external-terminal facet.

| Surface | Empty / loading / failure | Stale / unavailable / estimates |
|---|---|---|
| Terminal | No panel before request; Starting/Connecting process fact; spawn failure gives safe code + explicit Retry via launch dialog | Retained output readable, controls locked on stale authority; terminal exited separate; truncated text explicit; no estimated lifecycle/cost |
| Protocol controls/requests | No pending requests only after successful read; Sending locks duplicates; failed response retains request/draft and safe reason | Disconnect/late/expired outcomes above; missing capability disabled; unknown delivery never success |
| Worktree | Nothing selected; Measuring/Creating local to preview; failure preserves result and manifest facts | Stale preview invalidates confirmation; missing git/filter/cap/measurement disables; bytes/entries measured or unavailable, never guessed |
| Quit | No live PTY means ordinary coordinated Quit; repeated requests coalesce | Unknown process state listed as unknown and reconciled; teardown failure visible, no silence-based stop |

Authoring checks: local HTML parser assertions confirm ten frames/two themes, required scenes/labels, and no scripts, remote assets or resource URLs; token contrast calculations and `git diff --check` pass. Claude rendered the mock in Playwright MCP Chromium via `page.setContent` (file: URLs are blocked there) at 1440 px, both themes and all five scenes, with 0 console errors/warnings; screenshots reviewed. Keyboard and screen-reader behaviour remain unverified because this is a static mock.

Implementation acceptance: §2.4 both themes/all baseline sizes, 200% text, 320 CSS px and combined text spacing; terminal Tab capture and Command+Escape exit; separator keyboard resizing; show/hide/section/session/window focus restoration; accessible output reading without stream flooding; CJK/emoji widths; selection; authority loss/disconnect/late/duplicate requests; slot/resume races; child exit vs lifecycle; truncation and display-only replay; one Cancel-default warning before teardown, repeated Quit and descendant cleanup; complete write/copy/removal previews and refused/partial cases. EC-68/69/88/111/112 and app egress canaries remain implementation checks, not mock evidence. Resource metrics with one PTY do not certify eight. Claude diff-only review then owner approval precede implementation/baselines; this authoring task does not run app, agents, sudo or network.

### 6.16 Usage insight, telemetry opt-ins and diagnostics (v1-B; design delta 6)

**Approved by the owner 2026-12-04.** Codex designs; Claude reviews the diff without editing design content; owner approves. Binding: plan v1-B Phase setup record V1B-T00 (2026-12-04, D-B-01), PRD S-16..S-19/S-33/S-44, FR-35/46..48/59, §5.11/5.12/6.5/6.9/7.6, US-10/17/18/28, EC-29/30/31/89/98/118. T00 overrides older task wording. Revision 2 applies all 15 Claude r1 findings; none rejected. Scope: T04/T06 opt-in UI, T07 Compare, T08 categories, T09 inspector and T12 view. This proposal neither accepts S8 nor enables a producer. Static review mock: `.handoff/v1b-t02-mock.html`, five labeled scenes × light/dark, each 960×640, entirely synthetic. Controls illustrate states; they do not configure agents or export data.

**Reach and presentation.** No new top-level destination: keep the five shipped areas including Missions (§6.14). Compare is a Dashboard view; context stays in Session; inspector stays in the selected Agent Map profile; diagnostics stays in Settings. Reuse §1.3/§2–5: system-controlled light/dark, system fonts, flat navy/white, 8 px controls/12 px panels, 1 px decorative dividers, no shadows or pixel UI beyond the logo. Universal actions use the shared IconButton with real installed Lucide nodes, contextual accessible names and focus/hover tooltips. Charts alone are hand-written SVG; no new icon, chart, tokenizer or TOML dependency is authorized by design. DD6 mock tooltips appear only on hover/focus of the ⓘ icon, with no always-visible bubble or explanatory caption; this supersedes the static-tooltip specimen convention in §1.3/§8.1 for DD6 only. Primary copy uses **Telemetry**, **Data completeness**, **Conversation available**, **Tools and skills**; OTLP/HTTP JSON, OTel and MCP protocol details may appear in secondary technical evidence. Every displayed estimate carries `~est` or `~$`; unknown numerical values read `unavailable` with a reason, never a blank or zero. Inspector knowledge facets use the required **Unknown**.

#### 6.16.1 Compare: one local Dashboard view

Append **Compare** to the existing Dashboard view group after Usage and history; no new global link, nested tab bar or leaderboard. This single additional local choice makes US-10 directly reachable without burying four filters in the quota view. The active Compare body replaces other Dashboard bodies; only its bounded query/chart mounts. Preserve each view's filters, cursor/selection and scroll anchor on switching or return from Session. Keep collection health; omit live-set tiles inside Compare because their scope differs. The fixed visible sentence under Compare is **observed workload, not a quality benchmark**.

Order: heading/qualifier → compact fieldset **Compare filters** (Agent, Model, Project, Time range) → selection summary/as-of → one selected-metric chart → metric table. Default all agents/models/projects and current calendar month to date in the displayed local zone; Time range offers that preset or explicit start/end with offset in Details. A missing date or end before start retains input and disables Apply with associated error. Native selects/date fields, one **Apply** primary and secondary **Reset**; changes query only on Apply. Reset restores defaults, retains focus and announces result range. Do not add automatic ranking, scores, percentage improvements or a quality/efficiency implication.

Use a semantic table with agent rows, or agent/model/project grouped rows for the applied scope; no simultaneous multi-series plot. A labeled **Metric** select chooses one metric for single-series vertical bars. Reuse `overview/charts.ts` geometry, monthly ledger bar/value/table patterns and ledger/tokens/cost accounting. One shared metric table supplies all exact values, units, source/as-of and metric-specific covered/eligible counts and percentage; the selected metric is not repeated in another chart. Up to 12 comparison rows per chart page; subdivide to six/three/one marks as width requires, with explicit page controls. Larger result tables follow §5.2 bounds; worker queries are indexed, bounded `runWorker` jobs, never renderer history scans. All comparison groups stay in stable text order, not best-to-worst order.

| Metric rows (PRD §6.5) | Required meaning / independent completeness |
|---|---|
| Sessions; Turns | Distinct eligible records in applied scope, not loaded page lengths; each has its own covered/eligible record basis. |
| Wall time; Active time | Reported/eligible durations in seconds/minutes, active time only where reported. Missing duration is unavailable, not idle time or zero. |
| Input (uncached); Cache read; Cache write; Output | Each token component has its own coverage %. Claude cache classes stay distinct in Details; Codex cached input is subtracted from inclusive input, not added twice; reasoning already in output is not added. Codex cache-write relation-unverified and agy reasoning remain unavailable. |
| Estimated cost | `~$` estimate; eligible non-overlapping scope only; priced/eligible session counts, component gaps and own coverage %. Partial reads `~$[amount] known subtotal`; total unavailable stays explicit. |
| Tool calls; Tool errors; Failed turns | Each has its own eligible evidence/denominator, not a shared “tools complete” percentage. Absence of error records is not observed zero without complete coverage. |
| Permission requests; Permission denials | Separate metrics and coverage; an observed request does not prove a recorded response. |
| Interventions; Findings | Independently evidenced counts and coverage; no inferred intervention from prompt wording, elapsed time or missing progress. |

Every table metric and chart mark shows **Data completeness [percent]% · [covered]/[eligible] [basis]**, defined by service evidence for that metric/scope. Details spells out that eligible population, missing/unsupported records and provenance. Never reuse sessions coverage for timing, costs or errors. Unknown population → **Data completeness unavailable**, no percentage; empty eligible population → unavailable with `No eligible records`, not 100%. Below 80% adds warning icon + **Below 80%** next to that metric, including valid 0% coverage; exactly 80% has no badge. A complete observed zero value stays 0 (cost `~$0.00`). Values from a covered subset remain labeled **Observed subtotal** when appropriate, not an implied full count. No imputation.

Cost follows §6.3.2/PRD §5.12: prefer compatible agent estimate for the same scope, otherwise eligible normalized tokens/local immutable prices. Source/time, basis, revision/date and Owner-set fallback remain accessible from each cost value, with partial/priced count visible. Opaque session totals cannot be prorated across model/time/project scopes; filtered portions say unavailable with that reason. Never add parent estimates to included children or overlapping sources; uncertain inclusion says **Aggregate coverage uncertain**. agy cost stays unavailable under the current contract. Category byte estimates never feed cost.

**Account histories remain separate.** A secondary link **Observed quota history** returns to the existing Usage and history view, selects only an evidenced agent/scope, and restores Compare on Back. Project/model/time filters do not silently apply to account quotas; visible copy: **Account history uses its own scope and range**. Reuse the existing scoped history and quota peaks, never a copied chart in Compare. Keep account epochs, Account scope unverified, gaps, expired/reset/stale/source-time rules and 45-day account history retention. No blended quota, efficiency score or quota inferred from consumed tokens.

Keyboard: Dashboard manual selector arrows/Home/End then Enter/Space; focus stays on Compare. Tab follows filters → Apply/Reset → Metric → chart page controls → table disclosures/continuation → quota-history link. SVG is one concise named image; exact units/values/completeness are in visible text/table, never hover-only. Bar selection uses the existing roving record controls, not SVG mouse-only targets; drill-through opens retained Session results with the same filters and an exact Return to Compare anchor. Expired details explain totals-only rather than offering an empty session list. At <800 px filter fields and table rows stack into named records; chart subdivisions avoid horizontal page scroll.

#### 6.16.2 Current context composition

The proposed §6.3.1 table replaces the blanket “arrive in v1-B” explanation. Keep reported used/window meter distinct from this **Estimated composition** ledger; the used meter never becomes a colored category mosaic. When valid, a second single-series horizontal SVG uses one separate cyan bar per disjoint category against the same reported-used scale, zero origin, neutral gaps and `~est` numeric labels. Every bar has a visible category name and ~est value, including Unattributed used, which also has its own labeled row; no stacked color legend or false precision. The ledger is the exact text alternative. Missing total or mismatch means no composition graphic.

Eligible inputs are only version-tested current request-shape text/schema plus ordered inventory deltas, using S13 category evidence and recorded evidence deltas. Deduplicate overlapping system/memory/skill/instruction/definition material, honor generation/compaction ordering and exclude deferred definitions. A missing fragment makes that affected category size unavailable; other disjoint known rows may remain. Messages/residual ~est requires sufficient non-message coverage and compatible total; otherwise Unattributed used, never a guessed messages label. A remainder involving estimates stays `~est`, even when reported used is exact. Exact/Observed/Partial counts describe inventory evidence, not guaranteed active membership or activation.

Current limits are visible per field: Claude request shape, tool deltas, attachments and skill/agent listings are partial; Codex base instructions may be present, world-state inventory is partial and observed tool definitions absent. Do not depict those complete in the default fixture. A separate synthetic sufficient-coverage disclosure outside both current-state panels illustrates the residual branch, not qualification of a real producer; the mismatch panel never contains a Messages/residual disclosure. Buffer inputs are absent for both; buffer and free space remain unavailable. agy context stays unavailable; Gemini stays disabled pending its own verification. §6.3.1 retains all twelve rows with specific reasons, including missing loaded definitions, unknown generation or incompatible total. An over-total case reads **Composition mismatch — estimates exceed reported used**; reported meter survives, composition and residual disappear, source estimates remain in Details for diagnosis. No rescaling. Deferred table is outside occupied context and cannot be included in cost.

Tab reaches existing Details, row evidence disclosures and deferred ledger continuation only; static SVG/numbers are not new stops. Loading current occupancy and categories independently must never mix generations: pending composition reads **Loading composition…**, with generation shown. After compaction show Awaiting next usage; older category rows stay historical in Details, never current. Error offers local Retry and retains qualified historical evidence; unavailable is not a loading skeleton.

#### 6.16.3 Tools and skills inspector

In Agent Map → Agents → selected profile, add one **Tools and skills** disclosure below Activity received / Conversation available and before opt-ins. No new Map mode or Session section. Opening reveals a bounded semantic list and named evidence drawer; filters **All / Skills / Tool servers** are a manual selector, not new top-level navigation. An optional **Session evidence** select narrows runtime/invocation scope to one already correlated session/generation; profile-wide configuration remains explicitly labeled Profile configuration. Never imply a cross-session configuration inventory is loaded in the selected session.

Each item has three independent labeled facets: **Configured**, **Loaded** (skill/definition) or **Connected** (server), **Called** (tool) or **Activated** (skill). Each facet is `Observed` with its own source, scope and observation time, or **Unknown — [reason]**. These are not a progression or a single badge: a call may be observed while current connection is Unknown; missing evidence never means absent/disconnected. Show configured evidence separately even after a call. Details may distinguish loaded tool definitions from actual connection health; a listing alone never earns Connected. Static facets have no button styling. Primary scope copy is **This profile** or **Selected session**; keep source and observed time beside each facet, with generation identifiers and full mapping evidence in Details. Named per-item Details uses §1.3's drawer/focus restoration and §5.2 paging.

| Agent | Honest evidence contract |
|---|---|
| Claude | Approved user/plugin config and validated manifests establish Configured only. Version-tested request/tool-definition deltas or explicit runtime inventory may establish Loaded. Connected needs explicit runtime connection evidence. Correlated native tool-use/Skill records establish Called/Activated only with verified schema/name mapping. |
| Codex | Parsed user `mcp_servers` and verified skill config/manifests establish Configured. `world_state.state.host_skills.body` is partial inventory, not activation. Actually collected, version-tested runtime inventory/status may establish Loaded/Connected; an app-server schema declaration is not a runtime observation. Only verified native invocation mapping establishes Called/Activated. |
| agy | **Unknown — no verified inventory evidence** for configured/loaded/connected facets under current contract; invocation also Unknown unless independently mapped and verified. No inherited Gemini semantics. |
| Gemini | **Unknown — Gemini qualification deferred** for every inspector facet; no active inspector claims until relevant S11 checks. |
| Generic | Only explicitly validated catalog/report mappings establish the matching facet; otherwise Unknown with a reason. |

No prompt, response text, skill name mention or guessed tool prefix proves configuration, loading, health or activation. Approved profile/config roots only; no credential-store reads, agent commands, remote catalog or active health probes. Time stamps mean observed then, not healthy now; stale runtime evidence is **Last observed [time] · Stale**, not current Connected. Empty list says **No eligible inventory observations**, with source gaps, never “No tools installed”. Initial loading and read failure preserve facet-level Unknown and source reasons (§6.16.6).

#### 6.16.4 Integration and Connect opt-ins

Extend §6.5.2 inside each selected agent/profile panel and Add agent prerequisites/coverage step. **Connect never selects or enables optional rows.** After base Connect, each row opens its own preview transaction; completing Connect returns to the panel with them still Off. Clause applies equally to a generic producer with a validated contract. Existing Claude statusLine tee stays a separate default-off row.

| Row / initial state | Visible explanation / action |
|---|---|
| Claude Telemetry · Off | Local usage and timing; qualification/version/auth gaps visible. **Preview** only when S8-verified. |
| Codex Telemetry · Off | Local usage and timing; **IDE unavailable** remains visible when unverified. CLI exec/app-server distinctions and qualification evidence go in Details. |
| Generic Telemetry · Off | **Content incomplete** unless a verified content channel exists; validated contract, profile binding and version go in Details; never implies every producer is qualified. |
| Codex notify · Off | **Existing notifier preserved** only when an original notifier was detected; otherwise **Optional activity capture**. Independent preview, not enabled by Telemetry or Connect. |
| Gemini Telemetry · unavailable | **Gemini qualification deferred**. Reason only, with no action; no sign-in/start-qualification action in this delta. |
| agy Telemetry · unavailable | **No verified telemetry contract**. Reason only, with no action; source/document discovery does not enable telemetry. |

No instant toggle writes configuration. Off row uses a secondary Preview action (accessible `Preview [agent] telemetry` / `Preview Codex notify`). One open modal owns the single primary **Apply selected changes**; background actions are inert. After Apply show **Configured · waiting for first data** until eligible receipt, separately from conversation completeness and session lifecycle. Never invoke a model or active quota call to test it. Unknown outcome uses §5.1 Close/reconciliation; no blind repeat. Pending/failed apply does not leave an authorized orphan registration.

**Current telemetry destination (existing exporter).** Detect all semantic existing configurations, including dotted/inline/nested TOML. Default radio **Keep current telemetry destination** makes no exporter/config/registration change and leaves Xaibo telemetry Off; closing retains the outcome **Kept current telemetry destination**. **Apply selected changes** is disabled with adjacent **No changes selected** until an actual supported change is selected; no no-op Apply transaction is recorded. Alternative **Send this profile’s telemetry to Xaibo** must be explicitly selected. Before Apply state **Existing export destination will stop receiving this profile’s telemetry.** Preview exact affected settings/owned spans and before/after destinations (credentials masked; sensitive token/header material replaced by placeholders), content flags and consequences. No implicit fan-out, second `[otel]` block, wholesale rewrite or silent merge. Codex technical diff sets `metrics_exporter` explicitly. Unsupported/ambiguous layouts read **Cannot safely edit this configuration** and disable Apply; no “try anyway”.

**Receiver value and consent.** Receiver state, port and technical errors go in Details; the panel shows only **Port changed — review configuration** when applicable. Details facts: **Local receiver: Off / Starting / Listening / Unavailable**; **Port: [value]**, plus observation time and safe fixed error code/reason. Port is a plain value, never a suggested live public-doc number: use `<port>` in docs/mock. Local Details may show actual IPv4 loopback endpoint at runtime, no token. Eight candidate endpoints, first free, never stop another process. If a configured endpoint changes, show **Port changed — review configuration** and fresh before/after endpoint diff for every affected selected exporter; no endpoint config update until explicit consent. Waiting opt-ins remain incomplete; base socket hooks continue unaffected. Receiver listens only while at least one valid applied telemetry registration exists; Off after the last revocation. One producer's Off does not imply receiver Off if others remain enabled.

**Binding and content.** Preview names the agent, selected profile, producer version/verified signal contract and private local registration being created; identity comes from its registration/token, never producer `service.name`. Credentials are provisioned privately, never revealed in UI diff/copy/export. Reinstall rotates only that opt-in token; Disconnect revokes only that registration. Show **Activity received**, **Conversation available** and **Session correlation** as independent facts. **Content incomplete — [missing/unsupported/truncated channel]** and **Session correlation unavailable — reliable identity missing** remain visible. No time-proximity joins, no telemetry-driven lifecycle. Content flags default Off; one helper line: **Telemetry does not complete conversation history.** Details explains that conversation comes from verified local sources. Source-exposed content that nevertheless arrives is retained privately under ordinary history policy; metrics, diagnostics and errors stay content-free. Technical Details names logs/metrics/traces and specific verified content limits, never promises completeness from a receipt.

**Codex notify.** Preview root `notify` insertion/replacement and marker-owned span, preserving original command as structured arguments; no shell string, no notification JSON text in UI/log/export. When an original notifier exists, one helper line **Existing notifier preserved, even if capture fails.** Secondary technical detail: original arguments, input, output and exit result preserved; original JSON appended byte-for-byte once, inherited invocation/output/exit/signal semantics, foreign runtime not time-limited by Xaibo. Reuse existing forwarder SEA notify mode/stable shim; no third binary or runtime install. TOML preview/parse validation never reserializes the full file, preserves unrelated comments and inserts a missing root assignment before table headers.

**Removal/conflict.** Telemetry row offers **Preview removal** independently from notify; profile Disconnect previews every owned change separately. **Existing history remains available.** Unchanged configuration restores original bytes; after unrelated edits restore only independently verified unchanged owned spans and preserve those edits. Changed or ambiguous spans show **Configuration conflict — your changes were kept** with exact local affected spans and disabled destructive overwrite. **Access removed; configuration needs review** distinguishes revocation from unresolved cleanup; receiver/token state never claims restored exporter health. Removing Telemetry does not remove notify, tee or another profile's registration; removing notify restores its original argv only when safe. Full Uninstall remains the existing separate preview/action. Cancel restores row trigger; success focuses profile panel heading/receipt; conflict stays in modal with Close and a fresh preview path, no force button.

#### 6.16.5 Settings diagnostics (V1B-T12)

Place **Diagnostics** as a ruled read-only section directly after Storage in Settings. Summary shows latest sample time, retention/storage and a secondary **View diagnostics** link that opens the existing Settings main body as a temporary detail view with Back to settings. Preserve Settings edit state/anchor; no sixth global destination, telemetry preference or new bundle mechanism. On opening focus Diagnostics heading; Back restores the exact section link (section heading fallback). Detail order: heading/Back → interval and as-of → health/gap notice → metric tables → retention/size and export. One primary **Export masked bundle**, invoking the existing owner-started sanitized diagnostics bundle/save action; no upload, scheduler or automatic export. Cancellation returns to Export; success/failure stays there with safe result and existing outcome handling. Never export merely by opening the view.

| Table group | Displayed metric / unit / provenance |
|---|---|
| Collection latency | **Hook to screen** and **File to screen** separately; internal IDs M1/M2 and fixed stage names in Details, milliseconds, sample counts, interval start/end and observed source. Show supplied summaries (e.g. p50/p95 only when actually computed); no averages invented from a current sample. |
| Queue | Oldest queue age in ms; backlog in events; separate intake/dispatch sources when supplied. |
| Process resources | Memory in MiB (exact bytes in Details), CPU % with process and sampling basis/interval; no app/system conflation. |
| Events and errors | Accepted/processed event rates in events/s over the displayed interval; fixed error-code counts in events with source. No raw error messages or payload strings. |
| Usage broker | Request status and latency in ms: **unavailable — not available yet**. |
| Guard | Decision latency in ms: **unavailable — not available yet**. |

Each row has Value, Unit, Interval, Source and Completeness/gap. A measured zero is 0 with valid interval; no samples is **unavailable — no samples in interval**. Unknown interval/source makes the affected statistic unavailable. Gaps explicitly list missing interval and known safe reason (restart, disk full, pruned or collection interruption); do not fill with zero, interpolate or flatten intervals. Historical samples keep their original times. Query range defaults to latest available interval, with bounded previous/next interval paging through retained samples; `Load more` uses §5.2 page limits and typed IPC, never a raw log viewer. Service loss retains **Last known · [time]**, and a failed query offers local Retry without deleting current table.

Retention line: **Local metrics · up to 30 days · 16 MiB maximum** plus measured size or unavailable. Details gives elapsed-day semantics, storage overhead and retained sample range. These caps are conjunctive: size pruning may remove data sooner; Keep/Never do not extend metrics. Startup/ongoing bounded pruning, schema allowlisting before private persistence and numeric validation are T12 obligations, not UI filtering. No prompts, paths, titles, secrets, raw errors or arbitrary strings; needed identifiers are locally hashed, not displayed as identity claims. Disk-full reads **Metrics recording paused — disk full** with last retained interval and gap; do not suggest deleting native stores. Masked export reuses sanitize/bundle egress, never a new telemetry upload. “Content-free” means excluded before storage, not masked only at export.

#### 6.16.6 States, acceptance and owner disposition

| Surface | Empty / loading / error | Stale / unavailable / estimates |
|---|---|---|
| Compare | No observations in this range, distinct from No matching groups; Loading comparison only in region; query error retains filters/last result plus Retry. | Last calculated time; each metric independently unavailable/completeness/below-80%; estimates/subtotals never silently become totals. |
| Context | Loading composition independently; unavailable generation/used total suppresses graphic; failed categories preserve reported occupancy and Retry. | Compaction awaits next usage; missing categories specific; mismatch omits composition; ~est sizes, qualified counts, deferred separate. |
| Inspector | No eligible inventory observations, not empty installed set; Loading evidence; read failure keeps prior facets qualified and Retry. | Each facet source/scope/time; stale runtime never current health; Unknown does not mean absent; no estimated activation. |
| Opt-in / removal | Off until explicit preview/apply; Applying changes… locks duplicates; receipt wait is not Connected; invalid config/conflict/lost-result states §5.1. | Unsupported/unverified rows disabled with reason; port change needs consent; separate incomplete content/correlation; no estimated receipt. |
| Diagnostics | No samples in interval; Loading metrics; failed query Retry; failed export retains table and safe reason. | Last known/time, visible gaps/unavailable future rows; measured values/units only, ~ if a source itself supplies an estimate. |

All inherit §6.13, §5.4 focus restoration, one batched polite announcer and independent collection health. No update steals focus, reorders the selected comparison group or rewinds context generation. Native disclosures use Enter/Space; Close/Escape restores exact invoker. Modal exporter/port/remove previews use native dialog, Cancel initially focused for every telemetry/notify preview, including first install, replacement, port change, conflict and removal, full diff available before consent, no implicit Return approval. Standard fields follow §5.1 errors/associations. At narrow widths use a single column with full wording and labeled records, retain all metrics through paging; ≥32 px targets, 2 px focus/neutral gap, 200% text, 320 CSS px and combined §2.4 text spacing remain implementation acceptance. Production follows system theme; fixed light/dark frames are review harness only.

**Authoring/implementation boundary.** Static HTML has no scripts, remote assets, external requests or real-machine data. Inline CSS/SVG is for this standalone review file only; production keeps bundled same-origin CSS, `default-src 'self'`, existing renderer policy and zero non-loopback/model calls. No CSP loosening is proposed. **Authoring checks:** ten 960×640 frames, balanced HTML, unique IDs/resolved references, no scripts/external resource references, inline-style CSP hash, scoped synthetic-data pattern checks and 36 reused contrast-pair calculations pass. `git diff --check` passes. **Rendered review r1 (Claude, 2026-12-04):** Playwright Chromium loaded the mock via `page.setContent` with its own CSP; all ten scenes (five × light/dark) rendered at 960×640 with no console/CSP errors or external requests. Full-height `.handoff/v1b-t02-full-*.png` screenshots inspected for revision 2. That result covers r1, not the revised mock; revision-2 checks and render limits follow. Static mock controls cannot certify keyboard restoration, screen-reader announcements, receiver/config security or metrics persistence. T07/T08/T09/T12 implementation needs their U/I/E and both-theme visual checks, including EC-29/30/31/89/98/118 and egress canaries; no package installation, agents, live data or config write is part of T02.

**Revision-2 checks (Codex, 2026-12-04):** HTML structure, ten paired frames, unique IDs/references, offline resource rules, refreshed style CSP hash, 36 reused contrast pairs and targeted whitespace/diff checks pass. Revision-2 browser verification is blocked: Playwright MCP returned `MCP tool call requires approval, but approval policy is never`; installed local Chrome closed during launch. No revision-2 rendered fit, tooltip interaction, keyboard or screen-reader pass is claimed. The r1 screenshots are review evidence only. Later, Claude’s revision-2 render in Chromium (Playwright) passed with no console/CSP errors (progress V1B-T02); the blocked Codex attempt above stays as dated history.

**Owner open points (resolved: approved by the owner 2026-12-04, D-B-03).** Approve or revise the local Compare placement, profile inspector disclosure and Settings diagnostics placement as one design delta after Claude's diff-only review. No setup-record exception is requested; source qualification, implementation and acceptance checks remain outstanding. S8 producer/version/auth/content/IDE qualification, fuller S13 category evidence and T12 instrumentation remain prerequisites, never design promises. Gemini remains deferred; broker/guard rows remain unavailable. Approval does not waive any unrun or negative evidence.

### 6.17 Xaibo MCP server (v1-C; design delta 7)

**Status: Approved by the owner 2026-12-08 (D-C-02).** Revision 3: owner-directed simplification using 21st reference structures (structure only). Codex design for V1C-T02; Claude review (13 diff + 4 visual findings, all applied); browser-checked mock.
Binding scope: plan v1-C, Phase setup record V1C-T01 (owner-approved 2026-12-08), decisions A–I; S-21, FR-40..43, P1, §11 and M10.
This delta changes presentation only. The setup record overrides older task text: Claude/Codex registration only; interrupt only; no resume or standing control permission.
References (structure only, 21st.dev): settings [Server Settings Toggle](https://21st.dev/@cnippet-dev/components/v-toggle-14), [Field with Switch Toggle](https://21st.dev/@cnippet-dev/components/v-field-18); access [Permission Grant](https://21st.dev/@syeddhasnainn/components/permission-grant); consent [OAuth Consent Card](https://21st.dev/@supabase/components/oauth-consent-react); picker [Checkbox](https://21st.dev/@originui/components/checkbox).
Take row/card/table/checklist structure only: Xaibo §2 fonts, colors, spacing and flat surfaces remain; no source component installation, shadows or dependencies.

#### 6.17.1 Placement and row states

Agent Map → Agents → selected agent/profile → integration panel → **Optional sources**, following §6.16.4.
Add **Xaibo MCP** after existing optional rows; no new area, navigation tab, inspector facet or Connect default.
Each registration belongs to one requesting agent+profile. The grant's readable agents/profiles/projects are separate destination scopes.
Base Connect, hooks, telemetry and notify never enable MCP; MCP removal never removes those integrations.
The panel header retains agent/profile. Each settings row has name + state, one short description and one trailing action; no extra hint lines or stacked buttons. Details carries registration, route, scope, qualification/version evidence and last verified time; credentials never appear.

| State | Compact row / action |
|---|---|
| Off | `[agent] · [profile] · Off` / `Read selected history.` → **Preview**. |
| Preview | `Preview` / `No changes applied.` The open sheet owns consent; Cancel leaves Off. |
| On | `On`, with short `Interrupts on` suffix only when enabled → **Edit**. On means verified registration plus a valid grant, not a tool receipt. Revoke and Preview removal move to editor Details. |
| Needs attention / pending request | `Needs attention` or `Interrupt requested`, one specific short reason → **Review**; never silently reapply or auto-open confirmation. |
| Unavailable / Claude route pending | One muted line `Not verified: Claude, Gemini CLI, agy`; Details gives each agent’s specific reason, including `Claude support not verified yet`. No enable action until the route qualifies. |

Claude C1 is offered only after disposable-profile qualification proves the complete transactional route; no direct `.claude.json` edit.
If C1 cannot qualify, use qualified C2 (separate `xaibo-mcp@xaibo` plugin), otherwise `Claude registration unavailable — [reason]`.
The pending state does not start qualification or ask for sign-in. Record the qualified route in the preview, never silently switch routes after consent.
Codex uses the owned `[mcp_servers.xaibo]` block in profile `config.toml`; Claude's hooks plugin remains separate.
Registration scope is local/user only, with its exact target shown. `Local` never authorizes a repository file write: no `.mcp.json` or other repo file changes.

#### 6.17.2 Opt-in sheet, disclosure and overhead

**Preview** opens a Permission Grant structure: small §4 history icon, question **Let [agent] read Xaibo history?**, sentence `Choose what [agent] can read.`, tinted **Can** / **Can't** box, compact project checklist, **Allow interrupts** switch Off, overhead line, collapsed **Details**, then **Cancel** / **Allow access**.
Visible scope line names readable agents/profiles and duration: `[agent] / [profile] · Until revoked`. Changing those selections and opting into separate usage-history scopes are available in Details; no default All. Turning usage history On reveals explicit scope choices before consent; no scope is preselected. The project list is always visible.
The complete P1 disclosure is dense but visible before Allow access, including re-enable; it is split across the capability box and caution, never hidden in Details:

| Block | Literal content / selection-aware behavior |
|---|---|
| Can (read-only) | `In the projects you pick:` then `Read session titles, project names and paths`; `Read short excerpts (up to 500 characters) of prompts, responses, thinking and tool input/output`; `Read usage and cost, agent/profile names, models, times and live status`. |
| Can't (read-only) | `Change anything`; `See projects you did not pick`; `Interrupt unless you allow it`. |
| Caution | `Results go to the agent's model provider. Masking is best effort; agents may act on text in results.` Masking is not a guarantee of confidential-content removal; retain that exact clarification in Details. |

The box follows the current selection: no session scope means no session-read Can items; with interrupts On add `Request an interrupt after your confirmation`, replace `Change anything` with `Change configuration or grants`, and replace the interrupt restriction with `Interrupt without your confirmation or resume a session`. Usage history adds `Read selected account usage history across projects`; never imply that account history is project-filtered.
Details retains same-uid disclosure `Registration grants do not isolate other programs running as your OS user.` and `Xaibo itself makes no model calls or non-loopback connections.` These are technical limits; provider movement, data categories, masking and injection risk remain visible above consent.

Details summary: `4 read tools: sessions, session, search, usage.` Control adds one tool only when enabled; it permits interrupt requests only.
Results are marked as data; agents may still follow text in them. Excerpts are pageable, not a bound on cumulative disclosure. Responses remain sanitized and bounded: 20 items/page by default, item text ≤500 characters, snippets ≤200 characters, serialized responses ≤8 KiB including metadata/errors, with truncation and progressing pagination.

| Overhead field | Exact display / evidence |
|---|---|
| Overhead line | `~[N] tokens ~est per request (~[M] with interrupts)`, N from four-tool `tools/list`, M from all five definitions; each is a full total. The mock computes ~859 and ~1003 from synthetic fixtures. |
| Method (design/Details only) | UTF-8 bytes ÷ 4, rounded up to a whole token; compute each variant independently from the serialized definitions to be registered. Actual prompt overhead varies by agent. |
| Definition availability | Both estimates are computed locally from built-in definitions before Preview; no live call needed. Integrity/computation failure → `Token overhead unavailable — tool definitions unavailable`, Needs attention, Apply disabled. |
| Measured prompt-token delta | `Measured prompt-token delta: [N] tokens` only from the qualified per-agent T11 source, with enabled/disabled conditions, cache treatment and attribution limits. Otherwise `Measured prompt-token delta unavailable — not qualified`. |

The definition estimate and measured prompt delta are distinct. Never label the estimate measured, project dollars from it, or call a model/API to fill the UI.
M10 live measurement is an owner-started T11 activity: Claude `message.usage`, Codex `token_count`; unavailable sources require an explicit gate disposition.
The overhead line appears in sheet/editor; with interrupts selected, lead with the five-tool total and put the read-only total in parentheses. “Per request” means a model request including these definitions, not measured tokens per tool call; caching/deferred loading may change actual overhead (Details). Show a required route reload note only when applicable. Missing live measurement never blocks Allow access/Save; the selected definition estimate must exist.

Collapsed native **Details** in the opt-in sheet holds **Configuration preview**: all affected files outside repositories, route/argv (credential-free), registration scope, owned additions/removals, grant scope before/after and Control Off/On before/after. Keep the visible Can/Can’t and project checklist complete without opening it; errors/conflicts appear outside Details and block consent.
Show a wrapped unified diff plus text summary using existing preview components. Private credential values/paths exposing credentials are omitted; label `Credential: stored privately; not displayed`.
A foreign entry with the same name refuses Apply. Changed executable/config/grant evidence invalidates the preview and requires a fresh Preview; no overwrite or automatic fallback.
**Allow access** invokes the existing Apply transaction: FR-32 pending intent/private backup/postcondition/restart reconciliation and main-owned native confirmation for real-profile configuration changes (`apply-confirm.ts`), Cancel / Allow access and 750 ms click guard. Its service-owned offer items explicitly list all grant scopes before/after and Control Off/On, in addition to the configuration changes.
No authorized orphan may remain after partial apply: access stays denied until registration and grant reconcile. While applying, prevent duplicate actions; unknown result → `Outcome unavailable — review current state`, no blind Retry.
After verified apply, show `Xaibo MCP enabled`; **Revoke** covers undoing access. No Keep/Undo step. Safe configuration restoration remains the separate Preview removal transaction; `Access removed; configuration needs review` distinguishes revoke from unresolved cleanup.
An agent restart/reload note appears only when required by that qualified route: `Reload the agent to use the updated tools.` No active test prompt.

#### 6.17.3 Grant editor

Use the same permission-card structure with question **Change [agent] access?**, sentence `Choose what [agent] can read.`, selection-aware Can/Can’t box, explicit scope/duration line, then **Cancel** / **Save grants**. These MCP data grants remain separate from root/probe/setup-write and launch grants.
Project checkbox rows follow Origin UI’s label/check structure with Xaibo native checkboxes. Usage history and interrupts use settings rows with one labeled switch each; no repeated hints. Requesting registration and readable agent/profile remain identifiable in the scope line; editable identities and technical facts sit in Details. Fields:

| Field | Selection and helper copy |
|---|---|
| Agents | Explicit allowed destination agents; no default All. `Only selected agents are readable.` |
| Profiles | Explicit profiles belonging to those agents. Changing agent clears incompatible selections with `[n] selections removed` announced; no silent clearing or cross-profile expansion. |
| Projects | Explicit effective project identities, with human labels and **Why grouped** detail; `Project moves change access on the next call.` |
| Usage history | **Usage history** switch Off initially; description `Selected account scopes, across projects.` On reveals explicit **Usage scopes** choices with agent/profile binding and scope label/time evidence. No selected scope means no grant; missing/ambiguous scopes are unavailable, never All. |
| Control | **Allow interrupts** switch Off on a new grant; editing reflects saved state. Description `Ask before each interrupt.` No resume; Save never confirms an outstanding request. |

Scope lists stay bounded/paged with `[n] selected` (§5.2); show a project filter only when more than 8 projects are available. Filtering/paging retains selections and never selects unseen items. `New projects are not included.` sits in Details, with grouping/move facts; clearing incompatible selections still announces `[n] selections removed`.
Readable projects follow the persisted effective grouping: manual project override first, else repository identity, else exact cwd. Do not rediscover repositories during a call.
Why grouped exposes the grouping source and exact identity locally; duplicate display labels remain distinguishable. Manual moves override repository membership, including authorization.
A valid session grant needs an agent, profile and project; otherwise no session access. A usage-only grant is valid with an explicit unambiguous usage scope and no session scope; it grants no session reads or interrupt. Disable Apply/Save only when neither scope is valid: `Select session access or a usage scope.`
No profiles/projects → `No profiles available` / `No projects available`; explain the unavailable source with no automatic broad grant.
A separate usage-scope grant authorizes account-level history; it does not expand session/project access. Session/project grants alone never expose account history or its counts.
Session usage aggregates use retained, visible, grant-filtered session rows, never the monthly ledger's purged contributions. Trash, purging and uncleared suppressions stay excluded from every result/count/aggregate.
`Filters can only narrow this grant.` Server-side validation intersects requested filters with current grants on every call, before querying; saved scope is not a client-side filter.
Control enablement does not widen data scope. Interrupt also needs current session visibility and live ownership; PTY-only, external and detached sessions are unavailable for this action.
**Save grants** first validates a service-owned proposal and rechecks the registration. Any added agent/profile/project/usage scope or enabling interrupt (including mixed widen/narrow edits) requires main-owned confirmation; renderer sends registration/proposal ids only.
The editor does not duplicate the before/after scope summary. Main shows it in the native confirmation on widening Save: fetch the bound offer from the service and follow `grants.ts` grantFlow: native warning, Cancel default, 750 ms click guard, complete scope before/after and Control Off/On. Recheck current grant/proposal binding immediately before commit; missing/oversize/stale offer refuses the save.
Pure narrowing and Revoke go directly to the service, with current-revision validation. Retain edits on failure; conflicting/stale grant → `Grant changed — review current scope`, fresh evidence before another save.
Saving any grant change expires pending confirmations; do not silently carry consent across revisions.
**Revoke**, in editor Details alongside **Preview removal**, immediately denies new calls and pending control, then reports `Access revoked`. Already returned content cannot be recalled from the agent/provider.
Revoke does not require config deletion or an additional confirmation. **Preview removal** separately previews safe removal; revoke first, then delete only still-owned unchanged entries; conflicts preserve edits.
Re-enable requires a new explicit preview and grant; no undo silently restores revoked access. Existing local Xaibo history remains available.

#### 6.17.4 Interrupt confirmation and expiry

Incoming control requests never focus the dialog automatically. Each request has an `Interrupt requested` entry in Dashboard attention queue (A2) and the requesting registration’s agent/profile integration panel row (D-C-05; destination facts stay in Review), with **Review**; announce kind/destination once, without untrusted content.
Review passes only the pending-request id to main; main fetches the authoritative offer. One native dialog at a time; other entries stay queued, and a busy flow retains its entry for explicit Review, never automatic opening. There is no time limit; identity/grant changes still expire requests.
Client `notifications/cancelled` for the pending tool call expires that request; requester disconnect does likewise. Hidden/minimized windows retain entries without focus theft or automatic modal opening. No OS notification unless §6.10 eligibility/copy rules apply.
Review opens one main-owned native warning, reusing `grants.ts`/`apply-confirm.ts` safe quoting, bounded complete details, Cancel default and protected explicit click; over-budget/missing identity refuses consent rather than truncating.
The native dialog (compact OAuth Consent Card structure in the specimen) is titled **Interrupt this turn?** with three key/value rows; no duplicated question or separate transport/action row:

| Row | Complete consent facts |
|---|---|
| Session | Full safely escaped title + exact session identity, destination agent/profile and `Controlled here`. No transport name; never print ACP in UI. Current channel/generation stays verified internally. |
| Turn | Exact authoritative current turn/request identity; optional minimal identifying excerpt. Missing identity refuses consent; never truncate consent facts to fit. |
| Requested by | Requesting registration label + exact registration identity + requesting agent/profile, fetched from the authoritative offer. |

Consequence: `Only this turn stops.` Buttons **Cancel**, **Interrupt**; Cancel focused/default, Enter from details never confirms. This one-shot consent grants no future requests or standing permission.

No editing or substituting the action/target in this dialog. Interrupt approves only this one request, once; no always-allow choice.
Internally bind registration id, grant revision, exact session identity, control generation, action, and targeted turn/request identity. The control schema is version 1, action interrupt only; reject other versions/actions.
Immediately before execution main resolves the authoritative channel and rechecks authorization, visibility, control enabled, current ownership/generation and exact turn. Renderer/MCP-supplied IDs alone never establish authority.
Turn/grant/authority change → main aborts/closes the native dialog via its AbortSignal (`confirmGrant`/`confirmEnd` pattern) and sends nothing; native buttons cannot be changed while open. The panel/attention entry shows `Request expired — nothing interrupted`. Main’s final binding recheck refuses a late Interrupt click; a fresh request needs fresh Review, never interrupts a replacement turn.
Requester disconnect or service restart also expires/cancels the request; late/replayed confirmation is rejected and cannot apply to a newer request. No response or Cancel means no action.
Dispatch → `Requested`, aligned with §6.15.2; acceptance alone never proves `Turn stopped`. Retain Requested until eligible acknowledgement/outcome evidence, with failure explicit. Lost execution reply → `Interrupt outcome unavailable`; reconcile before any new action, never retry automatically.

#### 6.17.5 Offline, states and accessibility

App quit/service unavailable: reads return timestamped history with `as_of`; `Live state unavailable — Xaibo is not running`. Never display cached live state as current.
Control returns `App not running — nothing interrupted`; do not launch Xaibo or queue execution automatically. A running service permits live reads under a valid read grant with control Off.
The MCP process is a stdio reader, opens SQLite read-only, validates the private grant on every call even while Xaibo is quit, and never writes the database.
Revocation already persisted remains effective offline. UI grant changes require the service; show `Grant changes unavailable — service not running` until it returns.
Store-version mismatch → `Xaibo version mismatch`; no query or guessed compatibility. Unknown/malformed/missing grants fail closed, including counts and usage history.

| §6.13 state | Applied MCP contract |
|---|---|
| Empty | No session matches → `No sessions in this grant`; narrowing filters may offer Reset filters, never expand the grant. Scope lists use the empty copy in §6.17.3. |
| Loading | `Loading MCP state` / `Loading grants` / `Applying changes`; retain previous labeled state and drafts. No On state before verification. |
| Error | `Couldn't load MCP state` / `Couldn't load grants` + **Retry**; after failure `Still couldn't load [thing] · HH:MM`. Transaction/unknown-outcome errors require reconciliation and fresh preview, not resubmission. |
| Stale | `Last verified [time]`; disable writes/control without fresh service evidence. Historical `as_of` is a snapshot, never a live claim. |
| Unavailable | Always a visible specific reason: route not qualified, service down, grant invalid, scope ambiguous, version mismatch or missing definition estimate. Never blank/0/false Off. |
| Estimate | Definition overhead uses `~[N] tokens · ~est`; monetary read results preserve `~$`, basis, data completeness, as_of and price revision/date. Unknown amounts remain unavailable/null. |

Native fieldsets/legends name Agents, Profiles, Projects and Usage scopes; checkboxes have unique labels. Usage history / Allow interrupts use a labeled native checkbox with `role="switch"` (checked state), Space toggles, Tab follows DOM order; descriptions/errors use `aria-describedby`, `aria-invalid` only after validation.
Panel rows are a semantic list with visible state and one description/action; unavailable reasons are readable in native `<details>` / `<summary>Details</summary>`. Disclosure supports Enter/Space without a custom role, and closing preserves focus on its summary. No status word is a button. Universal dismiss is **×** (accessible **Close [surface]**, §4 x icon); domain choices keep their literal words.
Sheet/editor use the shared named modal dialog, inert background and scrollable body with persistent title/footer (§5/§8); only one modal active. On narrow/200% text, stack fields and wrap the diff; no clipped consent.
Initial focus follows §5.1: first project checkbox in sheet/editor (or the first available scope field); native confirmation Cancel. Associate the visible capability box and caution with the sheet. Details is collapsed initially; its hidden controls are not tab stops until expanded. Tab order follows visible DOM order; Shift+Tab reverses, Space checks, Enter activates focused button only.
Escape/× cancel before mutation; active transaction dismissal follows §5.1. Return to exact Preview/Edit grants/Review trigger; if removed/disabled, nearest enabled row action then selected profile heading (§5.4).
Background arrival never steals focus. Expiry keeps readable facts and outcome; after response focus returns to outcome/Review entry, never a newly arrived request.
The single app-wide `role="status"` remains the health band. MCP outcomes use one `aria-live="polite"` region per active surface: panel when no modal is open, dialog-local inside sheet/editor (§5.1); native confirmation uses OS announcements. No per-row regions, inert/background speech or duplicate outcome announcement on close.
Batch background state changes; announce action outcome once; no live token counters, excerpts or diff text. Associate inline errors locally, focus the first invalid field on submission without duplicate speech.
Use §2 tokens and §8 checked pairs unchanged, no shadows/new fonts; one filled primary per active surface, neutral disabled text with visible reason, ≥32 px targets and unclipped focus rings.

#### 6.17.6 Review specimen and approval boundary

`.handoff/v1c-t02-mock.html` contains independent static panel/opt-in/grant/confirmation specimens on light/dark boards at 1280 px wide using §2 literals. Boards grow vertically; no clipped specimens or inner scroll for owner review.
Synthetic profiles/projects/titles only; no network resources or scripts, no real registration/config/grant/control operation. Multiple specimens do not represent simultaneously active modals.
The specimen displays locally computed estimates from explicit synthetic four-/five-tool definition fixtures embedded as inert comments, not claimed production measurements. Only the T11 measured delta remains unavailable; no measured-delta gate. Technical specimen notes stay in captions/design prose, outside UI copy; switch state/capability copy represents each initial static specimen, not live grant changes.
Implementation reaches Optional sources/preview, MCP-specific grant fieldsets, main confirmation flow and MCP authorization/transactions; no code change is authorized by this document.
Acceptance: T04/T05 grant/cap/cost tests; T06 offline/revocation/version checks; T08 binding/expiry/replay and exact-dialog E2E; T09 registration/no-repo-write/restore and opt-in E2E; T11 agent measurements and zero-network audit.
Implemented-app keyboard, native confirmation, screen-reader, 320 px/200% reflow and light/dark baselines remain required. Static rendering cannot qualify a route, grant enforcement or interruption.
C1 qualification, T11 and unavailable M10 gate dispositions remain owner steps.

## 7. Formats and fixed labels

### 7.1 Formatting contract (D1, D3)

UI language is English. Numeric formatting uses `en-US` grouping/decimal punctuation explicitly, with tabular digits. Display times use the owner's current local time zone; always expose absolute time and offset in details and accessible text. Monthly accounting buckets use their stored event-time local month/offset; changing the viewing zone never silently rebuckets frozen totals. No format needs a model or network call.

| Quantity | Visible format / rounding | Accessible text and edge cases |
|---|---|---|
| Exact number / count | `12,000`; integers, no decimals. Percent coverage one decimal only when not integral. | Full integer and unit; unknown is Unknown/Unavailable with reason, not a dash. No negative count used to represent missing. |
| Tokens (D1) | Below 1,000 full integer; ≥1,000 use k, ≥1,000,000 M, ≥1,000,000,000 B; one decimal, round half up, omit trailing .0. Promote suffix if rounded value reaches 1,000 (999,950 → 1M). Synthetic examples: 12,000 → 12k; 1,200,000 → 1.2M. | Always exact integer tokens in accessible name and Details, even when abbreviation appears in row. Estimated category tokens explicitly `~est 12k`; accessible `Estimated tokens, approximately 12,000`, not an exact measurement. |
| Context | `20% · 40k / 200k`; percent to one decimal, drop .0. Nonzero <0.1% reads `<0.1%`; no forced zero. | Exact used/window integer values, source, estimate state, generation/freshness. Percentage unavailable retains known integers individually. |
| Estimated USD | `~$0.00` for valid zero; nonzero <0.01 `~$<0.01`; otherwise two decimals, half-up. A positive value never renders ~$0.00. Thousands comma-grouped. Partial suffix `known subtotal`, no eligible `~$ unavailable`. Details preserve source numeric precision without claiming billing accuracy. | Every occurrence has accessible text starting **Estimated cost**, including each row, total, chart value, tool detail and component estimate. Example `Estimated cost: less than 0.01 US dollars; known subtotal; [coverage]`. Numeric zero: `Estimated cost: 0 US dollars`. Unavailable: `Estimated cost unavailable: [reason]`. The tilde is never the only estimate cue. |
| Price rates | Exact source decimal rate, USD per 1,000,000 tokens, no k/M cost rounding; label `Price rate`, not session cost. | Name scope/model/component, currency, unit and revision. These are table rates, not a calculated bill. Owner-set fallback visible. |
| Credits / gateway spend | Source units/currency, supported source precision, words Reported credits / Reported spend limit; no conversion to cost. | Source/time and scope; percentages may exceed 100. Never add to ~$ session totals or imply subscription balance from a cost estimate. |
| Clock time | `HH:mm` 24-hour, local. Reset same day: `Resets HH:mm`; other day: `Resets YYYY-MM-DD HH:mm`. | Absolute `YYYY-MM-DD HH:mm:ss UTC±HH:mm` plus zone label in detail; no ambiguous reset on a different date. Unknown reset has no countdown. |
| Last activity / since | <60 s `Just now`; <1 h `[n] min ago`; <24 h `[n] h ago`; thereafter local date/time. Relative units floor elapsed magnitude. Queue Since includes clock/date immediately plus elapsed duration. | Absolute source time always available in detail/name. Future timestamps say `Source clock ahead · [absolute time]`, never a negative “ago”. Unknown onset is Since Unknown. |
| Duration | <1 s `<1 s`; <1 min `[n] s`; <1 h `[m] min [s] s`; <1 day `[h] h [m] min`; ≥1 day `[d] d [h] h`. Floor units, retain exact milliseconds in detail. | Full words, e.g. 5 minutes 0 seconds. Unknown/ongoing labeled; never zero to imply no data. |
| Countdown | `in [h] h [m] min [s] s` (omit zero leading units, retain seconds); ≥1 day `[d] d [h] h [m] min`. Positive <1 s `in <1 s`. | Update at most once/second while window visible using local clock; not a live region. At reset replace current % and countdown with Reset passed; awaiting observation, never −1/0% fabricated. |
| Date | `YYYY-MM-DD`; full date/time in details. Purge and auto-empty show date and time in disclosure, date in row. | Read date as words in accessible label; distinguish scheduled from completed deletion. Never call retention a backup guarantee. |
| Month | `Jan 2030` style English short month + four-digit year; exact bucket `2030-01` and recorded offset in detail. | Current bucket appends month to date. No before-first-observation months; No observations is not zero. |
| Source freshness | Known: `Measured [absolute time] · observed [absolute time]`; unknown: `Source time unknown; observed [absolute time]`. | Claude statusLine **always** unknown-source-time wording, including cost/context/quota records. Stale glyph + Stale + time after >15 min without eligible newer measurement; repeated cached emission is not new measurement. If source measurement is unknown use first observation of that measurement's unchanged identity for age and show latest receipt separately as receipt only. |

Live relative/countdown text updates do not announce every second; source/state transitions announce through one batched polite region. Suspend/resume recomputes local countdown and service freshness, never requests quota. `~est` is the visible suffix/prefix for estimated token/context values; do not use it for cost (which already uses ~$ and Estimated cost). Exact measurements are not relabeled estimated because they are old; they become stale.

### 7.2 Fixed-label placement and accessible copy (C1–C34; DD4/DD5 and DD6 labels)

All labels below are literal, case and ellipsis included. `[value]`, `[model]`, `[effort]`, `[time]` and `[date]` are substitutions, not on-screen brackets. Proposed DD5 icon and label dispositions at the end of this subsection supersede older visible placement instructions after approval. Every named component follows §5 states; baseline uses semantic foreground on neutral; proposed DD5 rev 2 status pills use matching §2 tint/foreground. Static text is its own accessible text unless an expansion is given. No additional tooltip is required to discover it.

| ID | Literal label / pattern | Component, position, style | Accessible text |
|---|---|---|---|
| C1 | Probably waiting | Status line in live/attention/header; permission/input + warning | Probably waiting, heuristic; never OS notification |
| C2 | Finishing… | Reason after unchanged lifecycle; settle/muted | Finishing, turn settling; existing lifecycle/confidence still read |
| C3 | Background work | Busy reason in row/header; branch/accent | Background work |
| C4 | Unknown | Lifecycle/sign-in and later inspector field; unknown/muted | `[field]: Unknown`; lifecycle also confidence |
| C5 | Model unavailable | Model position in row/header/delegate/agent model list; muted; complete phrase once, no additional Model label in visible or accessible text (§5.1); Context unavailable follows the same rule | Model unavailable, no model evidence |
| C6 | `<model> · <effort>` | Model position; ink, effort muted; e.g. Opus 5.5 · high; raw reported ID fallback | Model [model], effort [effort]; omit entire effort separator when absent |
| C7 | ~$… | Summary/row/Cost/month values; tabular ink | Estimated cost: [amount] US dollars, plus scope |
| C8 | Estimated cost | Visible Cost/summary headings; accessible prefix on **every** ~$ instance | Estimated cost [value/unavailable and coverage] |
| C9 | ~$… known subtotal | Partial session/aggregate/month value; warning coverage disclosure adjacent | Estimated cost: [amount] US dollars, known subtotal, [coverage] |
| C10 | ~$ unavailable | Normal value position, muted + information glyph, reason below; Estimated cost remains a visible quantity label (§5.1) | Estimated cost unavailable: [reason] |
| C11 | Owner-set fallback | Applied rate/revision row in Cost and Settings; warning badge | Owner-set fallback, [exact configured scope] |
| C12 | ~est | Estimated token/context number, same line, muted | Estimated [quantity], approximately [full integer] [unit] |
| C13 | Content incomplete | Conversation/Timeline gap and section banner; finding/warning | Content incomplete: [named missing channel and reason] |
| C14 | Transcript only, not resumable | Session header under native availability; Session list row detail; information/muted | Transcript only, not resumable; [native availability evidence] |
| C15 | native deleted/archived | Session list/open-session native-state marker, not overlay state; file/muted | native deleted/archived; native file-state evidence [detail] |
| C16 | Account scope unverified | Scope heading/observation/quota-peak row; finding/warning | Account scope unverified; observations kept separate |
| C17 | Unavailable from passive sources | Unsupported quota/context field in scope/Context; information/muted; retain its quantity label and source-specific reason (§5.1) | [quantity]: Unavailable from passive sources; [agent and capability] |
| C18 | Source time unknown; observed … | Every Claude statusLine-derived reading's provenance line; muted | Source time unknown; observed [absolute local time and offset] |
| C19 | Reset passed; awaiting observation | Replace current quota utilization/countdown, clock-gap/warning | Reset passed; awaiting observation; last reset [time] |
| C20 | Stale · [time] | Clock-gap + timestamp beside health/reading, warning; unknown source time retains C18 | Stale, last eligible measurement/observation [absolute time] |
| C21 | Awaiting next usage | Context value/meter replacement following compaction; hourglass/muted | Awaiting next usage after compaction |
| C22 | month to date | Current month axis caption, numeric table row, detail; muted | [month], month to date |
| C23 | some details expired | Month detail-state line beneath numeric value and table; information/muted | [month], some details expired |
| C24 | details expired, totals only | Month detail-state line/table; information/muted | [month], details expired, totals only |
| C25 | Source format drift detected | Dashboard banner above quantities; affected session detail; finding/warning | Source format drift detected for [agent], [known impact], observed [time] |
| C26 | Coverage gap | Banner heading above quantities; per-reason agent rows per §6.1; finding/warning | Coverage gap: [reason], [agent], [interval or unknown], [count if known]; explicit cap caveat |
| C27 | Observed externally / Controlled here / Detached | Ownership field on every row/header, §3.2; Detached always visibly prefixed Ownership: | Ownership: [exact label] |
| C28 | R1 Possibly inactive; R2 Repeated tool; R3 Repeated error; R4 Possible loop; R5 Long-running tool; expected inactivity; long-running tool | Finding disclosure after status, §3.3; finding/warning | Show evidence for [rule and visible wording]; alternatives retain rule ID |
| C29 | Untitled | Primary row/header title when no native title; ink, ordinary weight | Untitled, [agent], [project], open session (button only) |
| C30 | Prices as of … | Each applied price revision and Settings current table; muted | Prices as of [date], revision [revision] |
| C31 | observed workload, not a quality benchmark | DD6: visible below Compare heading, §6.16.1 | Same literal words, always readable |
| C32 | Starting… | Provisional Session launch record, hourglass/muted | Starting [agent], awaiting session evidence |
| C33 | Messages/residual ~est; Unattributed used | DD6: Context ledger §6.3.1/§6.16.2 | Estimated residual messages, approximately [tokens]; Unattributed used context, [estimate state], [tokens]; source/generation and limits |
| C34 | Project | OS notification project slot and attention approved-label slot until confirmation; ink | Project (never derive notification label from path/title) |

Proposed DD4 additions (v1-A only); exact visible wording is also the accessible text, with destination identity included in control names where needed:

| Label / pattern | Placement and semantics |
|---|---|
| Ownership unavailable — awaiting session evidence | Provisional result and terminal header, muted; no session/control claim |
| Control unavailable — connection lost / Control unavailable — authority stale | Disabled-control reason, warning; retain last-known time |
| Terminal running / Terminal exited · code [code] / Terminal exited · signal [signal] | Process fact next to ownership, not lifecycle; absent details unavailable |
| Earlier output truncated | Oldest retained output boundary in both output modes, warning |
| Terminal report · inferred | Separate facet with state/time and untrusted-source explanation |
| Command+Escape leaves terminal input | Visible help and input description; chord reserved locally |
| Permission requested / Input requested / Response sent | Owned request heading/outcome, destination always visible |
| Request expired — response not sent / Request disconnected — response not sent / Response rejected — request no longer current / Response outcome unavailable | Request outcome, no automatic retry or success claim |
| External terminal / Embedded terminal / Agent protocol / New worktree | Launch fieldsets; external default, Agent protocol disabled with visible reason until verified, new worktree unchecked; proposed DD5 wording |
| Load / Resume (Agent protocol) | Session actions beside Resume/Fork (§6.8), in labeled Agent protocol group, disabled with adjacent capability reason; proposed DD5 wording |
| Enter terminal / Accessible output / Hide terminal / End terminal / Show terminal | Four terminal toolbar actions; Hide retains heading/status and Show terminal; utility-row Show terminal remains when the section is switched |
| No verified agent protocol support / Agent protocol load unsupported | Disabled capability's adjacent reason; proposed DD5 wording |
| may be partial / Worktree may be partial / Branch retained | Candidate inventory/result/removal preview; qualify exact affected paths |
| Quit with live terminals? / Cancel / Quit Xaibo | Main-owned warning, Cancel default |

**Proposed DD5 label disposition — §1.3 overrides older placement prose under the owner approval 2026-12-01.** Literal honesty/safety words below stay exact; “moved” never means removed from accessibility or unavailable before consent.

| Disposition | Labels / destination |
|---|---|
| Removed from default primary UI | confirmed suffix (accessible tier/Details retained); normal row Connected (integration state Connected retained); Origin CLI; Coverage —; Active; retention paused; Read-only observation; End of available records; Needs you 0; 0 PR ready; zero blocked/live/worker counters; default pending-task Evidence unavailable before an attempt. No valid measured quantity is reclassified missing. |
| Moved to Details | Full cwd/path, native ID, origin, normal retention/purge policy, full provenance and grouping evidence; healthy row receipt/completeness facts. Keep and policy controls remain available. Abnormal gaps/unknowns and required reading source/time stay adjacent to claims. |
| Moved to More/filter disclosure | Trash, Suppressed; Projects and folders under Filters; Plan/PRD/Audit log may share More on tight mission headers. Search Apply removed; complex-filter Apply/Reset retained. |
| Moved from visible button text to accessible name + tooltip | Close; Back / Back to map / Back to session list / Return to Dashboard; More actions; Details / Session details / About ownership; Search; Filters; Copy visible text; Refresh/Rescan; Go to first turn; Go to latest; Expand/Collapse; Hide terminal/Show terminal; Open in new view / Open in Session / Open in VS Code; Set path…. No title-only tooltips. |
| Short visible domain verbs, exact names retained | Launch in terminal / Launch embedded → Launch; Fork instead → Fork; Resume anyway → Resume; Approve run → Approve; End terminal → End. Resume, Fork, Stop remain words. Destination/consequence/scope stays visible nearby. |
| Plain-language replacements | ACP (agent protocol) → Agent protocol; no verified ACP agent → No verified agent protocol support; ACP Load / ACP Resume → Load / Resume in an Agent protocol context; ACP Load unsupported → Agent protocol load unsupported; Coverage → Data completeness except literal C26; Membership evidence → Why grouped; Lifecycle receipt / Content coverage → Activity received / Conversation available. Data model names unchanged. |
| Kept C1–C17 | Probably waiting; Finishing…; Background work; Unknown; Model unavailable; Context unavailable; model · effort; ~$; Estimated cost; known subtotal; ~$ unavailable; Owner-set fallback; ~est; Content incomplete; Transcript only, not resumable; native deleted/archived; Account scope unverified; Unavailable from passive sources. C11 can be in price Details, but applied fallback remains qualified. |
| Kept C18–C34 | Source time unknown; observed …; Reset passed; awaiting observation; Stale · [time]; Awaiting next usage; month to date; some details expired; details expired, totals only; Source format drift detected; Coverage gap; all C27 ownership words under Q1; R1–R5 findings and expected-work alternatives; Untitled; Prices as of …; observed workload, not a quality benchmark; Starting…; Messages/residual ~est; Unattributed used; Project. Findings keep evidence access. |
| Kept DD4 safety/authority | Ownership unavailable — awaiting session evidence; Control unavailable — connection lost / authority stale; Terminal running/exited; Earlier output truncated; Terminal report · inferred; Command+Escape leaves terminal input; Permission requested / Input requested; Response sent and all expired/disconnected/rejected/unknown outcomes; may be partial; Worktree may be partial; Branch retained; Quit with live terminals?; Cancel; Quit Xaibo. |
| Kept other consent/operational labels | Collection: [state]; Health: Detached / Ownership: Detached; Waiting for permission; Controlled here; unavailable; Applying changes…; Outcome unavailable and closing consequence; disabled-with-reason text; Allow once / Deny / Send answer; Create worktree / Remove worktree; Purge; concurrency title and silence warning; Stop/Stop failed/Stop result unavailable. |

DD6 fixed labels (v1-B; approved by the owner 2026-12-04). Visible words are also accessible text; bracketed fields expand to their full unit/source/time, not a truncated abbreviation.

| Label / pattern | Placement / accessible copy |
|---|---|
| Data completeness [percent]% · [covered]/[eligible] [basis]; Below 80% | Every Compare metric/chart mark; accessible `Data completeness for [metric], [percent] percent, [covered] of [eligible] [basis]`; warning also reads Below 80%. |
| Data completeness unavailable; No eligible records; Observed subtotal | Affected Compare cell, with exact missing population/reason. Never announced as zero or total. |
| Account history uses its own scope and range | Beside Compare's Observed quota history link; same literal accessible text. |
| Estimated composition; Composition mismatch — estimates exceed reported used | Context ledger/graphic or its replacement; accessible description names reported used and source-estimate sum when known. |
| Exact [n] [items]; Observed [n] [items]; Partial [n] [items] | Context inventory counts; exact only with complete generation inventory; accessible words retained, not an exact active count. |
| Configured; Loaded; Connected; Called; Activated; Unknown — [reason] | Independent inspector facets, accessible `[item], [facet]: [value]; source [source], scope [scope], observed [absolute time]`; unknown time is unavailable. |
| Telemetry; Codex notify; Off; Configured · waiting for first data | Integration row and receipt outcome, always agent/profile-scoped; no Connected claim from config alone. |
| Keep current telemetry destination; Send this profile’s telemetry to Xaibo | Explicit radio choices; Keep current telemetry destination is default; no change disables Apply with No changes selected. Replacement described by `Existing export destination will stop receiving this profile’s telemetry.` |
| Local receiver: [state]; Port: [value]; Port changed — review configuration | State/value in Details; only the changed-port warning in the panel. Public artifacts use `<port>`; accessible port expands actual local value only at runtime. |
| Content incomplete; Session correlation unavailable — reliable identity missing | Distinct visible content/identity gaps, each with source/time/reason. |
| Gemini qualification deferred; No verified telemetry contract | Adjacent disabled Gemini/agy row reasons; no tooltip-only limitation. |
| Cannot safely edit this configuration; Configuration conflict — your changes were kept | Preview failure/conflict, safe reason and exact local spans before any write. |
| Access removed; configuration needs review | Removal with incomplete safe cleanup; neither a full Disconnect-success claim nor continued authorization. |
| Diagnostics; Export masked bundle | Settings view/action; accessible export name `Export masked bundle`; no upload. |
| Local metrics · up to 30 days · 16 MiB maximum | Diagnostics retention line with measured size; elapsed days, overhead and sample range in Details; units expanded accessibly. |
| unavailable — no samples in interval; Metrics recording paused — disk full | Diagnostics missing data/recording gap; interval and last-known time remain visible. |
| unavailable — not available yet | Dedicated diagnostics rows with units intact, no fake zeros. |
| Compare; Compare filters; Metric | Dashboard view choice, filter fieldset legend and metric select; accessible Compare / Compare filters / Metric, expanded to Comparison metric when needed. |
| Observed quota history | Secondary Compare link; accessible Observed quota history for [agent/scope]. |
| Tools and skills; All / Skills / Tool servers | Profile disclosure and manual inspector filter selector; same accessible names and selected state. |
| Session evidence; Profile configuration; This profile; Selected session | Inspector scope select and scope labels; accessible names preserve words, selected scope and full session identity in Details. |
| Preview [agent] telemetry; Preview Codex notify; Preview removal | Independent row preview actions; visible Preview / Preview removal; full contextual accessible names start with visible words. |
| Kept current telemetry destination; No changes selected | Keep outcome and adjacent disabled Apply reason; same accessible text. |
| Off / Starting / Listening / Unavailable | Local receiver states in Details; accessible Local receiver: [state], with source/time and reason. |
| Session correlation | Profile preview fact label; accessible Session correlation: [value], including missing-identity reason. |
| Existing notifier preserved; Optional activity capture | Notify row helper, first only when original notifier detected; same accessible text. Never instruct the owner to run a notifier. |
| Existing history remains available | Removal preview; same accessible text before consent. |
| View diagnostics; Back to settings | Settings section link and diagnostics return action; accessible names identical to visible words. |
| Last known · [time]; Last observed [time] · Stale | Retained diagnostics samples and stale inspector evidence; accessible absolute time with offset plus Last known / Last observed and Stale. |
| Loading composition…; Loading comparison; Loading evidence; Loading metrics | Affected context/Compare/inspector/diagnostics region only; same accessible status, batched polite announcement. |
| No observations in this range; No matching groups; No eligible inventory observations | Distinct Compare empty states and inspector empty state; same accessible text with source-gap reasons. |
| Hook to screen; File to screen | Diagnostics metric rows; identical accessible metric names, M1/M2 and stage definitions in Details. |

DD7 fixed copy (proposed; §6.17): literal sentences, error reasons, state names and field labels are specified at their flow location; the following action/format inventory completes §7.2. Substitutions follow the existing escaping and formatting rules.

| ID | Literal label / pattern | Placement / accessible text |
|---|---|---|
| DD7-C1 | Xaibo MCP; Off; Preview; On; Interrupts on; Needs attention; Not verified: Claude, Gemini CLI, agy | Panel names/states; individual qualification reasons in Details. |
| DD7-C2 | Preview; Edit; Review; Revoke; Preview removal | One trailing row action; accessible `Preview [agent] MCP`, `Edit [agent] MCP grants`, `Review [agent] MCP`; Revoke/removal in editor Details. |
| DD7-C3 | Let [agent] read Xaibo history?; Change [agent] access?; Choose what [agent] can read. | Card title + one sentence, followed by selected capabilities. |
| DD7-C4 | Can; Can't; In the projects you pick:; Projects; [n] selected; Filter projects; Usage history; Usage scopes; Allow interrupts; Until revoked | Capability box, scope line and native controls; field identities/grouping/removed-selection copy remains specified in §6.17.3. |
| DD7-C5 | ~[N] tokens ~est per request (~[M] with interrupts) | Four-/five-tool definition totals; accessible full estimated token values; when On lead with `~[M] tokens ~est per request (~[N] read-only)`. |
| DD7-C6 | Measured prompt-token delta: [N] tokens | Details only; qualified measurement/method/limits or unavailable sentence in §6.17.2. |
| DD7-C7 | Selected account scopes, across projects.; Ask before each interrupt. | One short description beside each switch; capability box carries no-resume/per-call limits. |
| DD7-C8 | Cancel; Allow access; Save grants; Interrupt | Two visible card buttons; native widening Save remains Cancel / Save grants; no preselected consent. |
| DD7-C9 | Interrupt requested; Interrupt this turn?; Only this turn stops. | Attention/panel entry, native title and one consequence line. |
| DD7-C10 | Session; Turn; Requested by; Controlled here | Three native consent rows; complete destination/turn/requester facts per §6.17.4. |
| DD7-C11 | Request expired — nothing interrupted; Requested; Interrupt outcome unavailable | Distinct outcomes announced once; no success from an unknown reply. |
| DD7-C12 | Xaibo MCP enabled; Access revoked; Access removed; configuration needs review | Apply/revoke/cleanup outcomes; history/disclosure rules unchanged. |
| DD7-C13 | ×; Details | Named dismiss icon; native details summary for technical facts, config preview and editor revoke/removal. |
| DD7-C14 | Results go to the agent's model provider. Masking is best effort; agents may act on text in results. | Visible caution; full Can/Can’t categories and conditional behavior in §6.17.2 are also fixed copy. |

## 8. Accessibility and pair inventory

### 8.1 Applied screen requirements

**Proposed DD5 additions — §1.3:** every universal icon button keeps its former action name and associated focus/hover tooltip; 16 px SVG, ≥32 px target, unclipped 2 px focus/gap. One exposed tooltip per scene/theme demonstrates its local icon action, including Close, Details and Go to latest. Escape dismisses real tooltips without executing actions; production behavior must be verified. Ownership keeps Q1 visible words as approved by the owner 2026-12-01, so no new keyboard stop is needed on every static row; no icon-only ownership. Cards use one primary link plus sibling actions; Enter opens, Space activates buttons, no nested control. Search updates keep typing focus, discard stale replies and announce once; segmented groups retain manual keyboard activation. Details opens at its heading, Close/Escape restores its exact trigger. Modal bodies retain all consent facts, Cancel default and prior transaction semantics. No text shrinks or clips to meet 1280×800; production retains 320 px reflow/200%/text spacing. Selected section uses approved tint pair already in §8.2. Rev 2 pairs are explicitly added and computed in §8.2. This static authoring task does not certify real keyboard, screen reader, renderer, authority or baseline behavior.


| Surface | Semantic structure / names (F1–F4) | Focus and reflow verification (F5–F6) |
|---|---|---|
| Four-area frame | Named refined A Xaibo detective SVG and plain system-UI text wordmark; nav links Dashboard, Session, Agent Map, Settings as their areas ship; aria-current; collection band stays in frame. | §5.3/§6.0 destination focus; natural-width links wrap with a fifth fixture link without adding a real fifth area. Verify the ≥1200 leading rail and smaller wrapping top band; no focus ring clipped by wrapped nav. |
| Dashboard + attention + scope history | Main h1, one four-tile definition summary (4/2/1 columns) with exact categorical microbar alternatives, scoped observed-history line/area and arc, then current-state/Agents/monthly regions in DOM order and local Live sessions/Needs attention/Usage and history controls; full status/confidence/health words; named scope history day controls; separate live regions. | §6.1–6.2 single main scrollport, compact two-line/full narrow rows and Session details disclosure; local view/source anchors restored on Return from Session/Map; scope Close/day/page targets; live regions unaffected by chart fetch. Narrow preserves all fields. |
| Dashboard monthly ledger | Chart title/description, visible number every bar/point, exact semantic table; distinct quota peaks; no chart in Session list. | §6.1.1 metric/filter/page/month/detail order; retained-session link goes to Session query then Return to Dashboard month; narrow 3-month subdivision/reflow. |
| Session chat/open detail | Session h1 and selected title h2; Conversation role labels Owner prompt/Agent response; collapsed Available reasoning/tool result controls; no transcript composer/Send (proposed v1-A owned input is a separate region §6.15); each message's provenance/model. | §6.3 source/list returns, 7 wrapping controls (Conversation, Timeline, Tools, Subagents, Files, Context, Cost); live latest/ended first initial anchor, explicit Go to first turn/latest and stable tool/result disclosure anchor; hidden narrow pane never receives focus; deletion/Undo reveals proper pane. |
| Session list/history tools | Labeled search/filters/modes; semantic project/folder lists and results; Trash/purge/Re-import scope explicit. | §6.4 Apply/result, mode/record/paging, chat selection/title; Back list query/anchor and §5.4 mutation targets; narrow list/chat swap, stacked filters. |
| Agent Map hierarchy | One repository → worktree → sessions ARIA tree with root cwd/Project override groups; level/expanded/selected semantics, roving treeitems; session agent/profile text and service worktree session/live/agent summaries; bounded aria-hidden decorative connectors only on wide layouts; one semantic tree, no inaccessible canvas or duplicated graph. | §6.5.1 bounded root/branch/leaf pages, arrow/Home/End/typeahead, focused ancestor on collapse, Return from Session restores Repositories mode/path; narrow indent cap/wrapped cwd. |
| Agent Map integration/Add agent | Separate Agents list, one row per agent/profile with FR-06 state, Lifecycle receipt, Content coverage and Open integration; named scoped panel; distinct lifecycle/content facts; wizard step headings; diff checkbox/caption/conflicts; native trust instructions. | §6.5.2 panel/wizard/modal restoration, scoped Profile select, Back to map restores Agents row/action or prior Map mode for Dashboard invocations; narrow panel instead of leading pane, wrapped unified diff. |
| Settings | Section fieldsets/labels/units; price status retains current revision; read-only OS theme. | Save invalid field; Clear-dialog invoker; all unchanged Settings flows §6.6; stacked narrow labels/tables. |
| Session Launch/concurrency | Named dialog fields, disabled reasons, command text preview; explicit no prompt sending in read-only transcript. | Session trigger → first field/Cancel → provisional detail/title; cancel restores exposed Session trigger; narrow footer reachable. |
| Ownership/tray/notifications/global | Ownership words on Dashboard, Session and Map; visible Ownership: Detached / Health: Detached even when shown alone; native OS menu/minimal notification copy; collection/read-only band. | §5.4 explanation/modal targets; tray reopens prior valid control/area; global errors keep readable content. |
| Later notes | No rendered surface/certification. Future input attaches at §6.3 utility-row boundary only after approved delta. | Later design defines input/terminal semantics; no empty MVP composer or fake input affordance. |

Every focusable target has a stable accessible name, including Open session, More actions, About ownership, Show evidence, Copy visible text, Close, Load more, Load previous, Retry, Go to first turn, Go to latest and chart month controls. Repeated actions include the local item ordinal/agent/project where needed; never put an entire prompt/tool result in a label. Status/action icons duplicate visible text and are aria-hidden; the static brand SVG is separately named Xaibo detective. Decorative connector lines are hidden. SVG chart has a concise title/description and text-table equivalent, not hundreds of redundant SVG accessibility nodes. Static exact numbers are in text or associated detail, never only SVG title or hover.

Do not put entire streaming content in a live region. Coalesce polite state announcements within 1 second into a concise changed-session count and currently focused session's state if relevant; urgent service loss announces once. User-requested action results may announce immediately. Focus rings remain fully visible at scroll edges; no sticky header obscures the target. At 200% text, rows measure again; no clipped fixed line counts. At 320 CSS px, all page content reflows except inherently native OS chrome; wrapped text/diffs and the chart subdivision avoid two-dimensional scrolling.

Dialogs use `dialog.showModal()` named by the visible heading, browser focus containment/top layer/inert outside content and no additional manual trap (§5.1). Keep first-field/Cancel initial focus and no destructive implicit submit. Use the bundled stylesheet, existing neutral/line tokens, transparent backdrop and no open/close animation. Transaction status/error announcements occur locally inside the active dialog while outside content is inert; avoid duplicates on close. Native focus return suffices for a surviving visible invoker; otherwise explicitly restore the §5.4 fallback, exposing the correct narrow pane. Known active transactions block dismissal; terminal failure/lost result offers Close with the §5.1 outcome explanation and resubmission restriction.

Forms use §5.1 `aria-describedby` hint/current-error associations and displayed-state `aria-invalid`, with no untouched error on initial focus. Non-submit errors announce once politely on the active surface; failed submission focuses the first invalid field to read its associated error without a duplicate announcement. Preserve edits and hints, remove corrected error references and retain authoritative service validation (§6.5.2, §6.6–6.7).

Dashboard view, Session section, Session list mode and Agent Map mode are programmatically named selector groups (§5.1, §6.1, §6.3–6.5). Native buttons retain `aria-pressed`, manual activation and `aria-controls` only to mounted controlled-body containers with corresponding visible headings. Wrapped Left/Right follows DOM order; Up/Down scrolls normally; Tab/Shift+Tab exits into the existing sequence. Arrows alone neither fetch a different section nor move focus into it; no piecemeal tablist/tab roles.

Apply §2.4's four text-spacing test overrides together in both themes, including 320 CSS px and 200% text. All content/actions remain available without overlap or clipping; navigation, dialog footer, records and virtual text remeasure and preserve focus/anchor. Use the existing same-origin stylesheet/CSSOM route; these overrides never become default tokens.

Proposed DD4 accessibility additions: named terminal region/input and keyboard separator; visible escape help; plain-text accessible output with opt-in bounded announcements; labeled protocol fields and untrusted action region; native main-owned Quit modal with Cancel default; worktree checkboxes/measurement descriptions and dialog restoration as §5.4/§6.15. No color-only ownership/process/request state. Preserve request and reading anchors on updates; no auto-focus into input. Production screen-reader and keyboard behavior require implemented-app verification.

DD6 applied requirements (approved by the owner 2026-12-04):

| Surface | Semantics and accessible facts | Focus / reflow acceptance |
|---|---|---|
| Compare | Dashboard view button; named filter fieldset/Metric select; single named SVG + semantic table, per-metric units/coverage/badge, estimated costs and quota link. | Manual selector; Apply/Reset/metric/page/table order; return from Session/quota restores exact anchor; stacked records and chart subdivision at narrow widths. |
| Current context | Reported meter separate from Estimated composition SVG/ledger; exact integer accessible totals, ~est category sizes, independent count qualifiers, deferred table and mismatch reason. | No focusable decorative marks; generation updates preserve row anchor; mismatch/missing total removes no focused control without heading fallback. |
| Tools and skills | Named profile disclosure; three separate facet labels with source/scope/time, Unknown reasons; list with contextual Details icons. | Enter/Space disclosure, manual facet filters, drawer heading and Close/Escape return; paged rows wrap, no state conveyed by color alone. |
| Telemetry / notify | Native row/choice labels; Off separate from receiver/receipt; disabled reasons, existing-exporter radio default, masked exact config/port diff and consequences before consent. | Preview → Cancel-first native dialog → scoped outcome; stale preview invalidates Apply; narrow diff wraps, controls and gaps remain reachable. |
| Diagnostics | Named Settings detail; table captions/headers include unit/interval/source/gaps; unavailable broker/guard; explicit owner export. | Back restores Settings link; paging/Retry/export keeps invoker; no sample live-region flood; labeled records at narrow widths. |

### 8.2 Closed pair inventory (F7)

Dark inverse tooltip (including terminal tooltips): foreground `#102443` on background `#F4F7FF`, **14.46:1** (minimum 4.5:1, Pass). The pointer uses the same `#F4F7FF` background; radius and pointer geometry are unchanged.

WCAG sRGB channels normalized to 0–1, linearization threshold 0.04045, luminance weights 0.2126/0.7152/0.0722, (lighter+.05)/(darker+.05). Test the unrounded result before rounding to 2 decimals. **Baseline 66/66 checks pass: 23 general text pairs + 9 neutral UI/focus/chart pairs + 1 chart/area-composite pair per theme. Proposed rev 2 adds 14 passing checks (7 pairs × 2 themes): 80/80 general checks. The separate terminal inventory below adds 20 pairs per app theme (40/40 passing checks); 120/120 total.**

| Foreground | Background | Minimum | Light | Dark | Result |
|---|---|---:|---:|---:|---|
| `ink` | `canvas` | 4.5:1 | 13.89:1 | 17.80:1 | Pass / Pass |
| `ink` | `surface` | 4.5:1 | 15.49:1 | 15.35:1 | Pass / Pass |
| `ink` | `tint` | 4.5:1 | 12.52:1 | 12.75:1 | Pass / Pass |
| `surface` | `ink` | 4.5:1 | 15.49:1 | 15.35:1 | Pass / Pass |
| `muted` | `canvas` | 4.5:1 | 6.61:1 | 11.37:1 | Pass / Pass |
| `muted` | `surface` | 4.5:1 | 7.37:1 | 9.80:1 | Pass / Pass |
| `muted` | `tint` | 4.5:1 | 5.96:1 | 8.15:1 | Pass / Pass |
| `accent` | `canvas` | 4.5:1 | 6.86:1 | 9.58:1 | Pass / Pass |
| `accent` | `surface` | 4.5:1 | 7.65:1 | 8.25:1 | Pass / Pass |
| `accent` | `tint` | 4.5:1 | 6.18:1 | 6.86:1 | Pass / Pass |
| `surface` | `accent` | 4.5:1 | 7.65:1 | 8.25:1 | Pass / Pass (D-P4-06: filled primary buttons, selected section tab) |
| `cyan` | `canvas` | 4.5:1 | 5.78:1 | 12.87:1 | Pass / Pass |
| `cyan` | `surface` | 4.5:1 | 6.45:1 | 11.10:1 | Pass / Pass |
| `cyan` | `tint` | 4.5:1 | 5.21:1 | 9.22:1 | Pass / Pass |
| `success` | `canvas` | 4.5:1 | 6.78:1 | 12.22:1 | Pass / Pass |
| `success` | `surface` | 4.5:1 | 7.56:1 | 10.53:1 | Pass / Pass |
| `success` | `tint` | 4.5:1 | 6.11:1 | 8.75:1 | Pass / Pass |
| `warning` | `canvas` | 4.5:1 | 6.11:1 | 13.23:1 | Pass / Pass |
| `warning` | `surface` | 4.5:1 | 6.81:1 | 11.41:1 | Pass / Pass |
| `warning` | `tint` | 4.5:1 | 5.50:1 | 9.48:1 | Pass / Pass |
| `danger` | `canvas` | 4.5:1 | 6.31:1 | 10.77:1 | Pass / Pass |
| `danger` | `surface` | 4.5:1 | 7.04:1 | 9.28:1 | Pass / Pass |
| `danger` | `tint` | 4.5:1 | 5.69:1 | 7.72:1 | Pass / Pass |
| `line` | `canvas` | 3:1 | 4.06:1 | 5.29:1 | Pass / Pass |
| `line` | `surface` | 3:1 | 4.53:1 | 4.56:1 | Pass / Pass |
| `line` | `tint` | 3:1 | 3.66:1 | 3.79:1 | Pass / Pass |
| `focus` | `canvas` | 3:1 | 6.86:1 | 9.58:1 | Pass / Pass |
| `focus` | `surface` | 3:1 | 7.65:1 | 8.25:1 | Pass / Pass |
| `focus` | `tint` | 3:1 | 6.18:1 | 6.86:1 | Pass / Pass |
| `chart` | `canvas` | 3:1 | 5.78:1 | 12.87:1 | Pass / Pass |
| `chart` | `surface` | 3:1 | 6.45:1 | 11.10:1 | Pass / Pass |
| `chart` | `tint` | 3:1 | 5.21:1 | 9.22:1 | Pass / Pass |
| `chart` | `area-composite` | 3:1 | 5.38:1 | 8.32:1 | Pass / Pass |

**Proposed DD5 rev 2 additions:** semantic foreground aliases retain the existing foreground-on-neutral checks; only matching semantic foreground/tint pairs are permitted. Chip/badge edges are decorative; words/dots/icons supply meaning. Success/danger filled boundaries also exceed 3:1 on canvas/surface/tint via the existing semantic-on-neutral rows. Focus uses a neutral offset, never an unlisted ring-on-fill pair.

| Foreground | Background | Minimum | Light | Dark | Result |
|---|---|---|---:|---:|---|
| `accent-fg` | `accent-tint` | 4.5:1 text (also ≥3:1 UI dot/icon) | 6.33:1 | 5.13:1 | Pass / Pass |
| `cyan-fg` | `cyan-tint` | 4.5:1 text (also ≥3:1 UI dot/icon) | 5.38:1 | 6.28:1 | Pass / Pass |
| `success-fg` | `success-tint` | 4.5:1 text (also ≥3:1 UI dot/icon) | 6.29:1 | 6.13:1 | Pass / Pass |
| `warning-fg` | `warning-tint` | 4.5:1 text (also ≥3:1 UI dot/icon) | 5.72:1 | 6.60:1 | Pass / Pass |
| `danger-fg` | `danger-tint` | 4.5:1 text (also ≥3:1 UI dot/icon) | 5.84:1 | 5.73:1 | Pass / Pass |
| `surface` | `success` | 4.5:1 filled-action text (also ≥3:1 boundary) | 7.56:1 | 10.53:1 | Pass / Pass |
| `surface` | `danger` | 4.5:1 filled-action text (also ≥3:1 boundary) | 7.04:1 | 9.28:1 | Pass / Pass |

Derived backgrounds (not new CSS tokens): 12% cyan over surface is approximately `#E0EDEF` light and `#1B374F` dark. Ratios use the unrounded composited channels. This area has no independent information/contrast requirement; only the opaque cyan data marks on it do.

Minima including rev 2: light text cyan/tint **5.21:1**; dark text accent-fg/accent-tint **5.13:1** (baseline dark neutral minimum 6.86:1). Light UI line/tint **3.66:1**; dark UI line/tint **3.79:1**. These are token calculations, not runtime accessibility certification or native-control contrast measurements.


Meaningful line/track boundaries and opaque chart data retain neutral gaps. Decorative dividers and the 12% history area carry no independent information. Focus retains 2 px neutral offset. Native OS contrast remains outside these CSS calculations. Verify both-theme logo, rail/top-band switch, 4/2/1 tiles, chart gaps/exact alternatives, focus clearance, text spacing, 200% text and 320 px reflow in the rendered app.

Terminal pair inventory (approved by the owner 2026-12-01): both ANSI banks use the same seven foregrounds below. All ratios are identical in light and dark app themes. Text pairs must reach 4.5:1; the border also exceeds 4.5:1.

| Terminal foreground | Background | Use | Light | Dark |
|---|---|---|---|---|
| `muted` `#B9C9E2` | `bg` `#0B1526` | ANSI both banks / default | 10.89:1 | 10.89:1 |
| `red` `#FFACB9` | `bg` `#0B1526` | ANSI both banks / default | 10.31:1 | 10.31:1 |
| `green` `#8DDFC0` | `bg` `#0B1526` | ANSI both banks / default | 11.70:1 | 11.70:1 |
| `yellow` `#FFD166` | `bg` `#0B1526` | ANSI both banks / default | 12.67:1 | 12.67:1 |
| `blue` `#93B8FF` | `bg` `#0B1526` | ANSI both banks / cursor / focus | 9.17:1 | 9.17:1 |
| `cyan` `#63E6F5` | `bg` `#0B1526` | ANSI both banks / default | 12.33:1 | 12.33:1 |
| `fg` `#F4F7FF` | `bg` `#0B1526` | ANSI both banks / default | 17.05:1 | 17.05:1 |
| `bg` `#0B1526` | `fg` `#F4F7FF` | Inverse | 17.05:1 | 17.05:1 |
| `fg` `#F4F7FF` | `tint` `#2E4164` | ANSI backgrounds / selection / hover text | 9.53:1 | 9.53:1 |
| `bg` `#0B1526` | `blue` `#93B8FF` | Block cursor glyph | 9.17:1 | 9.17:1 |
| `fg` `#F4F7FF` | `panel` `#1A2E4B` | Header/help/controls | 12.75:1 | 12.75:1 |
| `muted` `#B9C9E2` | `panel` `#1A2E4B` | Header/help/controls | 8.15:1 | 8.15:1 |
| `red` `#FFACB9` | `panel` `#1A2E4B` | Header/help/controls | 7.72:1 | 7.72:1 |
| `blue` `#93B8FF` | `panel` `#1A2E4B` | Header/help/controls | 6.86:1 | 6.86:1 |
| `muted` `#B9C9E2` | `tint` `#2E4164` | Hover controls / focus | 6.09:1 | 6.09:1 |
| `red` `#FFACB9` | `tint` `#2E4164` | Hover controls / focus | 5.76:1 | 5.76:1 |
| `blue` `#93B8FF` | `tint` `#2E4164` | Hover controls / focus | 5.13:1 | 5.13:1 |
| `line` `#B9C9E2` | `bg` `#0B1526` | 1 px boundary | 10.89:1 | 10.89:1 |
| `line` `#B9C9E2` | `panel` `#1A2E4B` | 1 px boundary | 8.15:1 | 8.15:1 |
| `line` `#B9C9E2` | `tint` `#2E4164` | 1 px boundary | 6.09:1 | 6.09:1 |

Only the listed terminal pairs are permitted; all backgrounds normalize to tint, inverse overrides ANSI, and selection overrides inverse. No dim/blink or arbitrary RGB pairs. ANSI meaning also appears in output text. Calculations close the palette; runtime xterm/menu qualification remains required.

**DD6 pair reuse:** no new pair or color. Compare/context marks use opaque cyan on canvas/surface/tint, axes/empty-zero outlines use line with a neutral gap; labels use ink/muted. Below-80%, content/port/conflict/mismatch warnings use warning-fg/warning-tint, Unknown uses muted/tint, selected filters accent-fg/accent-tint, primary export/Apply surface/accent. Per-theme minima from the inventory remain 5.21/5.13:1 text and 3.66/3.79:1 meaningful UI. Semantic fills are decorative with explicit words; do not put ink/muted text inside semantic tints or overlay cyan/line data. Validate each actual rendered pair, focus offset and disabled native control in implementation; decorative dividers carry no scale/state information.

### 8.3 Implementation verification boundary

Phase 4 must parse the literal token values and test every pair in both themes, all 21 lifecycle/confidence mappings and keyboard/focus logic before TSX per plan. Playwright verifies roles/names, exact integer accessible values, no unqualified live on collection loss, all restoration targets, each narrow layout and rendered focus clearance. Synthetic long-content and 50-session runs measure performance; virtualization is a design constraint, not proof of M5/M12/M13/M14. Browser/console/visual checks and owner baseline approval happen on implemented screens, not on this Markdown. No new axe, font, chart or styling dependency is implied; proposed DD5 rev 2 uses only the already approved Lucide installation (D-A-04).

Verification also covers §5.1 fallback composition (quantity named once, visible Estimated cost and retained reasons); native dialog focus/announcements and terminal failure/lost-result Close without duplicate mutation; field validation timing/associations; mounted selector relationships and wrapped keyboard order; and §2.4 text-spacing overrides in both themes, including 320 CSS px and 200% text. DD1-07's 65ch CSS reading measure is assessed in Phase 4 P4-T05/P4-T09 with P4-T16 visual baselines and ships only after its visual comparison; preserve outer geometry, plain-text/chunk bounds and anchors. Repeat shared interaction and spacing cases for Phase 5–7 consumers as introduced, without moving work across phase boundaries.

## 9. Coverage matrix

Each original brief ID and each amendment requirement has an explicit destination below. PD01-1–PD01-9 are local coverage IDs for D-PD-01, with PD02/PD03 for its owner amendments; none are new PRD IDs. §6.13 supplies B1–B6 for every A surface; N/A states and deferred surfaces are explained rather than treated as missing design. No known in-scope specification gap remains; §10 lists unrendered/approval/source-comparison gaps explicitly. D-PD-01 is applied with the D-PD-02 repository-first and D-PD-03 plain-name amendments; original History and Integrations capabilities are relocated, not removed.

| ID | Design section |
|---|---|
| A1 | §6.1 Dashboard available-height views and compact records, §6.0 health, §7 formats |
| A2 | §6.2 Needs attention inside Dashboard |
| A3 | §6.3 Session Conversation/Timeline/Tools/Subagents/Files/Context/Cost, live latest/ended first and Go to first turn/latest; §6.3.1 context, §6.3.2 cost, §5.2 long content |
| A4 | §6.4 Session list/history tools; §6.1.1 Dashboard monthly ledger |
| A5 | §6.5.2 Agent Map integration/Add agent panel; §6.5 Agents list selection/mode restoration |
| A6 | §6.6 Settings |
| A7 | §6.7 Launch dialog from Session |
| A8 | §6.8 Concurrency warning from Session Resume |
| A9 | §6.9 Ownership, §3.2 encoding |
| A10 | §6.10 Tray / OS copy |
| A11 | §5.3–5.4, §6.0, §6.11 global patterns |
| A12 | §6.12 later notes; proposed DD4 v1-A surfaces specified in §6.15 |
| B1 | §6.13 Empty column; §5.1 block |
| B2 | §6.13 Loading column; §5.2 independent fetches |
| B3 | §6.13 Error column; §5.4 transactions; §6.11 recovery |
| B4 | §6.13 Stale column; §3.2, §6.1, §7.1 freshness |
| B5 | §6.13 Unavailable column; §6.3.1–6.3.2 |
| B6 | §6.13 Estimate column; §7.1 money/tokens |
| C1 | §3.1, §6.2, §7.2 C1 |
| C2 | §3.2, §7.2 C2 |
| C3 | §3.2, §7.2 C3 |
| C4 | §3.1, §6.5, §7.2 C4 |
| C5 | §6.1, §6.3, §6.5.1 session leaves, §7.2 C5 |
| C6 | §6.1, §6.3 Conversation/Subagents, §6.5.1 session leaves, §7.2 C6 |
| C7 | §6.3.2, §7.1, §7.2 C7 |
| C8 | §6.3.2, §7.1, §7.2 C8 |
| C9 | §6.1, §6.3.2, §7.2 C9 |
| C10 | §6.3.2, §7.2 C10 |
| C11 | §6.3.2, §6.6, §7.2 C11 |
| C12 | §6.3.1, §7.1–7.2 C12 |
| C13 | §6.3, §7.2 C13 |
| C14 | §6.3–6.4, §7.2 C14 |
| C15 | §6.3–6.4, §7.2 C15 |
| C16 | §6.1, §6.1.1, §7.2 C16 |
| C17 | §6.3.1, §7.2 C17 |
| C18 | §6.1, §7.1, §7.2 C18 |
| C19 | §6.1, §7.1, §7.2 C19 |
| C20 | §3.2, §6.13, §7.2 C20 |
| C21 | §6.3.1, §7.2 C21 |
| C22 | §6.1.1, §7.2 C22 |
| C23 | §6.1.1, §7.2 C23 |
| C24 | §6.1.1, §7.2 C24 |
| C25 | §6.1, §7.2 C25 |
| C26 | §6.1, §7.2 C26 |
| C27 | §3.2, §6.3, §6.5.1, §6.9, §7.2 C27 |
| C28 | §3.3, §7.2 C28 |
| C29 | §6.1, §6.3, §7.2 C29 |
| C30 | §6.3.2, §6.6, §7.2 C30 |
| C31 | DD6 §6.16.1, §7.2 C31, visible Compare qualifier |
| C32 | §6.7, §7.2 C32 |
| C33 | DD6 §6.3.1/§6.16.2, §7.2 C33, residual/unattributed evidence rules |
| C34 | §6.2, §6.10, §7.2 C34 |
| D1 | §7.1 token abbreviation/exact text |
| D2 | §6.3.1 category order/grouping |
| D3 | §7.1 formats |
| D4 | §2.3 minimum/breakpoints; §6 screen-specific narrow layouts |
| D5 | §2.3 ring, §5.1 states, §8.2 alias pairs |
| D6 | §2.3 no live animations / reduced motion |
| D7 | §2.1 and §6.6 OS theme, no preference |
| D8 | §4 baseline inline SVG set; proposed DD5 rev 2 real Lucide replacements (D-A-04) |
| D9 | §5.1 meter, §6.3.1 context, §6.1.1 hand-written SVG chart |
| D10 | §2.4 baseline window sizes/themes |
| E1 | §2.2 system fonts, §4 SVG, §5.2 React/virtual primitive |
| E2 | §2.1 one bundled stylesheet, §5.2 CSP-safe dynamic geometry |
| E3 | §1.1, §5.2 text/visible escape contract |
| E4 | §5.2 page/slice/DOM bounds; §6.1 live list/month summaries; §6.4 list; §6.5.1 bounded tree |
| E5 | §1.2, §4, §8.3 no new install; already approved virtual package and Lucide (D-A-04) |
| F1 | §5.1–5.4, §6 per-screen order, §8.1 |
| F2 | §2.3, §5.1, §8.2 |
| F3 | §4 names, §5.1 controls, §8.1 repeated-action names |
| F4 | §3 exhaustive status encodings |
| F5 | §5.2–5.4, §6 per-screen targets, §8.1 |
| F6 | §2.3–2.4, §6 per-screen narrow layout, §8.1 |
| F7 | §8.2 computed inventory, §8.3 future implementation check |
| G1 | §1.1 identity, §10.1 originality |
| H1 | §10.2 privacy/example rules, throughout numeric examples |
| PD01-1 | D-PD-01 four areas/extensible navigation and precedence: introduction, §1.2, §5.3, §6.0 |
| PD01-2 | Dashboard in-place scope usage/quota history, 45 days by day and gaps: §6.1, §6.13, §8.1 |
| PD01-3 | Dashboard monthly usage chart, C22–C24, provenance/quota separation: §6.1.1, §6.13 |
| PD01-4 | Session read-only chat, inline reasoning/tools/subagents/switches/gaps/findings: §5.1–5.2, §6.3 |
| PD01-5 | Session live/past list and history/search/projects/folders/Trash/restore/purge/Re-import: §6.4 |
| PD01-6 | Session launch/resume/concurrency origin; future input boundary without MVP composer: §6.3, §6.7–6.8 |
| PD01-7 | Agent Map repository/worktree/session hierarchy (D-PD-02); root Project override/cwd fallback groups, session agent/profile text, service session/live/agent summaries, counts/bounds/tree keys: §6.5.1 |
| PD01-8 | Separate Agents list/modes, per-profile FR-06 state and Lifecycle receipt/Content coverage, Open integration/restoration (D-PD-02): §6.5; unchanged selected integration/Add agent panel, diff/trust/opt-ins/sign-in: §6.5.2 |
| PD01-9 | Cross-area and narrow pane keyboard/focus restoration, B states and accessibility: §5.3–5.4, §6.1–6.5, §6.13, §8.1 |
| PD02 | Owner D-PD-02 repository-first Map and separate Agents list: §6.5–6.5.2, §6.13, §8.1, PD01-7–PD01-8 |
| PD03 | Owner D-PD-03 Conversation/Timeline/Tools/Subagents/Files/Context/Cost section names: §5.1, §6.3, §6.12–6.13, §8.1, §10.1 |
| DD1-01 | D-P4-04 quantity named once, visible Estimated cost and retained fixed wording/reasons: §5.1, §6.1 missing data, §7.2 C5/C10/C17; verification §8.3 |
| DD1-02 | D-P4-04 Applying changes / terminal failure / Outcome unavailable, Close/restoration and reconciliation before resubmission; no new cancellation, timeout or status API: §5.1, §5.4, §6.11; verification §8.1, §8.3 |
| DD1-03 | D-P4-04 native showModal, heading name, browser modality, dialog-local announcer, transparent backdrop/no animation and fallback restoration: §5.1, §5.4, §8.1; verification §8.3 |
| DD1-04 | D-P4-04 field hint/error associations, validation timing, retained edit, single announcement/focus and authoritative service schema: §5.1, §6.5.2, §6.6–6.7, §8.1; verification §8.3 |
| DD1-05 | D-P4-04 combined 1.5× line / 2× paragraph / 0.12em letter / 0.16em word spacing test overrides, both themes including 320 CSS px and 200% text, remeasure/focus/anchor; no default token changes: §2.4, §8.1, §8.3 |
| DD1-06 | D-P4-04 Dashboard view / Session section / Session list mode / Agent Map mode group names, mounted aria-controls/visible heading, manual activation and wrapped keyboard order: §5.1, §6.1, §6.3–6.5, §8.1; verification §8.3 |
| DD1-07 | D-P4-04 65ch/available-width CSS cap only on message/reasoning text bodies, unchanged outer geometry/plain text/chunk bounds, remeasure/anchor; ships only after visual comparison: §2.2, §6.3; P4-T05/P4-T09 and P4-T16 verification §8.3 |
| DD2-01 | Rev 3, owner approved 2026-11-14, applied: §1.1, §2.1–2.4, §8.2, §10.1; Modern flat navy/white system themes; 8 px controls / 12 px panels; tonal surfaces and subtle decorative 1 px separators; system UI text and plain Xaibo wordmark. No shadows on cards or panels. Phase 4 after approval. |
| DD2-02 | Rev 3, owner approved 2026-11-14, applied: §5.3, §6.0, §8.1; Refined pixel mark + plain text Xaibo; 184 px leading rail at ≥1200, wrapping ordinary nav below; persistent collection band. Only shipped areas appear in app. Phase 4 frame. |
| DD2-03 | Rev 3, owner approved 2026-11-14, applied: §6.1–6.1.1, §7.1, §8.1; Four fact tiles with slim categorical microcharts; large observed-quota line/translucent-area panel and continuous arc gauge in Usage and history; lower current-state, Agents and monthly regions. Keep honest source/coverage rules below. Phase 4 presentation; monthly ledger Phase 5. |
| DD2-04 | Rev 3, owner approved 2026-11-14, applied: §5.1 Hierarchy outline, §6.5–6.5.1, §8.1; Rounded repository → worktree count nodes → session leaves, smooth decorative connectors, right detail. Retain one semantic tree, all paging/virtualization and keyboard rules. Design only; Phases 5–6. |
| DD2-05 | Rev 3, owner approved 2026-11-14, applied: §1.1, §4–4.1, §6.0, §6.10; Owner-selected A, calibrated on 16×16 rect grid. It is the only pixel element. All status/nav/action icons become simple round-stroke hand-written vectors with unchanged meanings and labels. No pixel wordmark. Phase 4 icons; tray separately reviewed. |
| DD2-06 | Rev 3, owner approved 2026-11-14, applied: §2.3–2.4, §5.1–5.4, §8.1–8.3; Fully visible 2 px focus + 2 px neutral gap, words with status, opaque states, exact chart alternatives, text-spacing/200%/320 px reflow and reduced motion. Preserve all behavior and selector contracts. Every affected phase. |
| DD2-07 | Rev 3, owner approved 2026-11-14, applied: §2.3, §6.0, §10.1; Remove checker trim, bevels, stepped corners, pixel icons, block charts and hard/offset/drop shadows. No replacement ornament. Logo pixels alone remain. All affected surfaces after approval. |


DD4 traceability (approved by the owner 2026-12-01):

| ID / scope | Design section / required evidence |
|---|---|
| DD4-01 S-20, FR-24, EC-69 | §6.15.1–.2/.6: terminal, widths, replay, focus/accessibility and Quit; S2 accepted, product E2E still required |
| DD4-02 FR-20..25, EC-20/76/84/85 | §6.15.2–.3, §6.7–.9: embedded launch/resume/fork, external default, grants, provisional/authority locks |
| DD4-03 S-22/S-30, EC-68/88 | §6.15.4: owned prompts, permission/input, late/disconnected outcomes, visibility limit and qualification |
| DD4-04 S-39, FR-26, EC-111 interactive/copy | §6.15.5: creation/copy/removal, measured candidates/policies/cap, partial outcomes; no claim from engine-only pass |
| DD4-05 S-40, FR-55, EC-112 | §6.15.7: inferred facet, evidence precedence/reset/replay, S15 prerequisite |
| DD4-06 labels, A11Y, pair inventory | §5.4, §7.2, §8.1–.2; all §2.4 implementation baselines and privacy/egress checks pending |

DD5 traceability (approved by the owner 2026-12-01):

| ID / requirement | Design / mock coverage |
|---|---|
| DD5-01 US-1/2, M8, FR-04/08/55 | §1.3, §3 presentation override, §6.1–.4/.15, §7.2; non-default confidence/gaps/unknowns visible, defaults accessible; Dashboard/Session/request specimens |
| DD5-02 A11Y, FR-50 | §1.3/§4/§8.1; real Lucide 16 px vectors, ≥32 px targets, former names/focus tooltips; one exposed specimen per scene/theme |
| DD5-03 D-P4-06 proposed selector amendment | §1.3, §6.0–.10/.14/.15; one primary, tint selectors, clickable records; all nine scenes in light/dark |
| DD5-04 FR-08/13/23/25/26, EC-76/111 | §1.3 Q1 and honesty exceptions, §6.5/.7/.9/.15.4–.6; Details versus explicit pre-consent paths; Map/Launch/request/Quit specimens |
| DD5-05 FR-46..48/52, US-16/18 | §1.3, §6.1/.3/.14, §7.2; partial subtotal/priced counts, source/time, unavailable/estimate labels survive; Dashboard/Session/mission specimens |
| DD5-06 FR-60..72, MIS1..7, EC-133/134 | §6.14 amendment; no-run summary, genuine Needs you, complete report/approval/policy preserved; Missions list/page/Autonomy specimens |
| DD5-07 FR-20..26/55, EC-68/69/88/111/112 | §6.15 approved by the owner 2026-12-01; terminal toolbar/destination/requests/worktree/Quit; Session/Launch/request/Quit specimens |
| DD5-R2 D-A-04 | §2/§3/§4/§5/§6/§8.2/§10; Lucide map, five semantic tint pairs, success/danger filled actions, measured-only delta badges; nine scenes × both themes |
| DD5-Q1 FR-23 | §1.3, §6.9, §7.2, §10.3; owner kept visible ownership words 2026-12-01; FR-23 unchanged; no icon-only ownership |

DD6 traceability (**approved by the owner 2026-12-04**):

| ID / binding scope | Design and mock coverage / implementation evidence still required |
|---|---|
| DD6-01 S-16, US-10, PRD §6.5/6.9, FR-46/48 | §6.16.1/.6; Compare mixed coverage, own percentages, below-80%, unavailable vs 0, all metric rows, ~$/subtotal; bounded T07 unit/E2E/keyboard checks. |
| DD6-02 S-33, FR-47, US-17, EC-98 | §6.3.1/§6.16.2; valid partial composition/unattributed, sufficient residual specimen and mismatch, counts, missing buffer, deferred table; T08 dedup/generation/latency tests. |
| DD6-03 S-17, FR-35 | §6.16.3; independent Claude/Codex facets and agy Unknown, evidence/time; T09 no-text-inference and mapped-invocation tests. |
| DD6-04 S-19, EC-30/31/89, PRD §7.6 | §6.16.4; separate default-off Claude/Codex/generic, existing exporter/default, replacement consequence, port consent, Gemini deferred; S8 acceptance and T03/T04/T05 transaction/security/coverage checks. |
| DD6-05 S-18, EC-29 | §6.16.4; independent Codex notify preview, original argv/input/output/exit/signal preservation and removal/conflict; T06 runtime/packaging/failure tests. |
| DD6-06 S-44, FR-59, US-28, EC-118 | §6.16.5; units/intervals/source/gaps, unavailable broker/guard, 30 days/16 MiB, owner-started existing masked export; T12 persistence/allowlist/canaries/export and view E2E. |
| DD6-07 US-18, PRD §5.12, D-13 | §6.16.1, §6.3.2; own priced coverage, immutable revision/source, no overlapping cost/prorating/category-derived billing. |
| DD6-08 DD5, FR-50, accessibility, B1–B6 | §6.12/6.16.6/7.2/8; five scenes × two 960×640 themes, shared icons/native controls/hand-written SVG, no dependency or new navigation; implemented-app reflow/focus/screen-reader checks outstanding. |

DD7 traceability (**Proposed, not approved**):

| ID / binding scope | Design / required acceptance evidence |
|---|---|
| DD7-01 S-21, FR-43, EC-37 | §6.17.1–.3: per-profile qualified routes, separate hooks, config/scope confirmation, no repo writes; T09 registration/restore/recursive-checksum and opt-in E2E. |
| DD7-02 FR-40, FR-41, EC-34 | §6.17.2/.3/.5: four reads, size/pagination caps, scoped usage and cost metadata; T05 cap/cursor/metadata tests. |
| DD7-03 P1, EC-36 | §6.17.2: full provider disclosure, short pageable excerpts, marked data/injection risk; T07 injection and default-off control, T10 egress canaries; T09 disclosure E2E. |
| DD7-04 FR-43, EC-75 | §6.17.3/.5: widening native confirmation, effective projects, usage-only/separate scopes, narrowing/revoke, counts and aggregates; T04 grants/visibility/moves/offline revocation tests, T09 grant-editor E2E. |
| DD7-05 FR-40, FR-42 | §6.17.4: interrupt only, authoritative exact request, queue/cancel/AbortSignal/late reply/binding; T08 unit and native-dialog E2E; T04 revision tests, T07 absent-by-default schema. |
| DD7-06 FR-42, EC-65 | §6.17.5: read-only DB, timestamped offline reads, live unavailable, no offline control; T06 offline/revocation/version checks. |
| DD7-07 M10 | §6.17.2/.3/.6: independent 4/5-tool estimates before enable/control change, measured delta separate; T05 caps, T09 overhead/reload E2E, T11 per-agent measurement and audit. |

## 10. Originality and open points

### 10.1 Originality statement (G1)

This is an original Xaibo design authored from requirements. References provide capabilities only: agent-flow informs observation/integration capability; harp and deer-flow inform the need to navigate session work; Claude Code's context view motivates readable categories; the owner's delta-2 images supply layout rhythms (four factual tiles, work panels, leading navigation and branching map) and detective theme only. Their colors, fonts, artwork, branding and icon paths are not adopted. Xaibo's chosen form is the navy/white modern observation desk, original rect-grid detective, extensible four-area text navigation (Dashboard, Session, Agent Map, Settings), read-only chat, repository-first evidence outline, separate Agents list and plain Session section index (Conversation, Timeline, Tools, Subagents, Files, Context, Cost), separate evidence margin, horizontal used/unoccupied context meter and single-series numbered monthly bars. In particular there is no colored-square context grid/category legend reproduction, vendor color identity, reference header/tab arrangement or copied reference-product icon path. Proposed DD5 rev 2 adopts attributed open-source Lucide paths under §4 as the explicit icon-source exception.

Originality is a design claim for review, not proof of a completed side-by-side comparison. The four delta-2 reference images were viewed locally before this restyle. Historical baseline reference checks remain recorded at Gate D; Claude and the owner review this new delta separately. If a visual collision is found, revise the affected design choice before approval; do not silently waive FR-50.

### 10.1.1 DD5 rev 2 icon source and attribution

Lucide Icons and Contributors, lucide-react 1.85.0, https://github.com/lucide-icons/lucide. Owner-approved install D-A-04; retain the PRD Appendix C approval note unchanged. This delta edits no PRD or manifest and authorizes no further install. Paths are read locally from installed ESM modules; no network reference fetch or 21st.dev code import. The supplied 21st.dev references (pulled 2026-12-01) are diceui “Status” (id 25393) and shadcn-style “Stats Card” (id 8321). Adapt their pill/dot, metric icon/header and measured-only trend concepts in plain Xaibo CSS; omit the reference status border under DD5’s no-border rule. Keep 36 px chips under §5.1, five semantic colours, tinted active navigation and focus/hover tooltips; count badges appear only above zero. The brief's described soft badges, tinted metric chips and ghost-hover treatment inspire plain Xaibo CSS only; no Tailwind/shadcn dependency or live 21st.dev comparison is claimed.

The installed license is ISC with MIT notices for Feather-derived icons (including arrow-left, check, chevrons-up/down, info, search, target and x). Preserve both notices when redistributing paths. The self-contained mock embeds the complete installed LICENSE in an HTML comment. Notices from that installed file:

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.


The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 10.2 Public-document privacy (H1)

All examples are synthetic: example-app, home-relative `~/projects/example-app`, round token values and a fictional month. The only model-name example is the PRD's Opus 5.5; other models use their actual evidenced display name/raw ID at runtime, no invented model identity in this document. No usernames, email addresses, account IDs, absolute home paths, network endpoints/ports, session IDs, prompts or transcript samples are included. Runtime local UI may display its owner's actual conversation and provenance, but no such data enters this design, fixtures, screenshots, logs or public review evidence. Runtime full content stays local; safe display is not masking at source. Egress uses the existing best-effort sanitizer; no content-bearing log is designed. Tests isolate all agent homes/config/data paths with synthetic stores and never open real stores.

### 10.3 Open points and proposed defaults

| Point / explicit gap | Proposed default / boundary |
|---|---|
| DD6 proposal / review | §6.16 and marked §6.3.1/6.12/7/8/9 amendments approved by the owner 2026-12-04 (D-B-03) after Claude diff-only review. Five paired 960×640 scenes in `.handoff/v1b-t02-mock.html`; no setup-record exception requested. |
| DD6 verification | Claude’s r1 Chromium render: ten 960×640 light/dark scenes, no console/CSP errors or external requests; full-height screenshots inspected in revision 2. See §6.16.6 for revision-2 verification and limits. S8/S13/T12 evidence and implemented-app checks remain required. |
| DD5 proposal / review | Simplify rev 2 approved by the owner 2026-12-01. Only design prose and self-contained synthetic mock change; no implementation/baseline update. |
| DD5-Q1 ownership words | Owner kept visible ownership words on every row 2026-12-01; FR-23 unchanged; no icon-only ownership. Headers and Details retain full words. |
| DD5 verification | Static HTML structure/token/resource checks and whitespace checks pass; 18 fixed 1280×800 specimens (9 scenes × 2 themes), one exposed tooltip each, real Lucide nodes matched against installed modules, and all seven new contrast pairs recomputed in both themes. An offline file-only Playwright visual check was blocked before execution because the tool requires approval and session policy forbids approval. No app, live agent, sudo or network was run. Rendered fit, keyboard/screen-reader/reflow and implementation acceptance remain unverified. |
| DD5 design tools | UI UX Pro Max local accessibility/interaction lens only. Navy/white base and system fonts override generic generated palettes, fonts and marketing layouts; only the explicit rev 2 semantic tints are added. No Hallmark or modern-web-guidance. |
| DD4 proposal / review | §6.15 and marked amendments approved by the owner 2026-12-01; static mock is review evidence only. No product/baseline or live-agent check claimed. |
| DD4 original design / tools | Existing navy/white base, flat panels and system fonts; proposed DD5 rev 2 replaces hand-written UI icons with Lucide, preserving the pixel logo. UI UX Pro Max local lens used for focus, keyboard and semantic forms; its generic marketing, font and palette recommendations discarded in favor of binding §2. No Hallmark or modern-web-guidance used. |
| DD4 capacity and copy cap | 8 PTYs and 2 GiB / 50,000 entries remain setup proposals subject to T03/T10 evidence and owner disposition, not settled performance facts. |
| DD4 qualification and palette tradeoff | ACP actions stay disabled until verified per operation; S15 gates probe replies. Owner approval includes the reduced ANSI palette and Command+Escape convention; no unresolved layout choice delegated to implementation. |
| Delta-2 references viewed locally | Layout/theme inspiration only; original logo and base palette authored locally; DD5 rev 2 UI icons are attributed Lucide. New rendered comparison and owner review do not certify later map/tray implementations. |
| Historical baseline reference review | Gate D baseline is approved; delta 2 rev 3 is owner approved; implementation still requires Claude review. No remote assets or copied artwork. |
| Visual geometry/type not yet rendered | Implement these exact tokens/sizes first; test all §2.4 sizes and keyboard flows. Any material design change returns for Codex delta/Claude review/owner approval; no claim that this Markdown is a browser test. |
| Native platform minimum/title-bar difference | Set the specified outer sizes, assert recorded content viewport uses intended breakpoint; preserve all required fields through wrapping. If OS chrome reduces room, scroll rather than clip. |
| Service does not yet expose every planned fact/action | Unavailable + named reason; never infer identity, ownership, cost, native capability, price attribution or measurement time in renderer. Deliver phase-owned APIs in the planned phase before enabling corresponding action. |
| Gemini and agy unverified interactive/runtime capabilities | Disabled with the precise reason; only their own compatibility checks enable them. No inherited semantics, headless fallback, guessed quotas or inferred context windows. |
| D-PD-01 area naming | Retain Session; Dashboard/Agent Map/Settings exactly as approved. No alternative name, fifth area or composer is implemented by this draft. |
| New chat/map geometry not rendered | Verify both themes at all §2.4 sizes; test two-pane/one-pane restoration, collapsed content, partial/error tree pages, fifth-link wrapping via isolated fixture only and unchanged contrast pairs. No visual/runtime pass claimed. |
| Later screens and context composition | Notes only (§6.12); no hidden navigation or speculative editor. Small reviewed design delta before implementation. |
| Delta 2 implementation review pending | Rev 3 is approved by the owner 2026-11-14 and applied under the apply brief; Claude reviews the applied diff and runs build/E2E/Electron/visual checks. No commit/push, new gate approval or later-phase implementation is implied. |

No unresolved aesthetic decision is delegated to the implementer: palette, type, icon geometry, spacing, screen order, states, keyboard/focus, formats, responsive behavior and baseline sizes are specified above. These verification/approval gaps remain visible until their designated review; they do not certify Gate D or runtime behavior.
