---
id: control-center-agent-browser-v1
type: workflow
status: proposed
created: 2026-12-18
updated: 2026-12-18
topics: [pritha-control-center, agent-browser, agents, task-chat, responsive-design]
tools: [Pritha, Next.js, WebView]
sources:
  - interfaces/control-center/manifest.json
  - interfaces/control-center/src/components/agents/AgentCard.tsx
  - interfaces/control-center/src/components/codex/CodexMarkdown.tsx
  - interfaces/control-center/src/components/codex/link-policy.ts
  - interfaces/control-center/src/lib/access-mode.ts
  - interfaces/control-center/src/lib/control-center/types.ts
  - interfaces/control-center/next.config.mjs
related:
  workflows:
    - 07_workflows/control-center-staged-release.md
    - docs/tailscale-private-access.md
  standards:
    - 04_standards/agent-interface-experience.md
supersedes: []
superseded_by: []
freshness_status: current
source_published: unknown
source_updated: unknown
source_version: Pritha 08efbe113a47 and Agent Browser v1 product requirements
retrieved: 2026-12-18
verified: 2026-12-18
valid_for: Agent Browser v1 design for native Mac, native phone and web clients
temporal_status: version-bound
memory_domain: pritha-self
memory_domains: [pritha-self, agent-building-knowledge]
subject:
  kind: workflow
  id: control-center-agent-browser-v1
privacy: public
retention: design-draft
review_status: proposed
confidence: high
---

# Pritha Agent Browser v1

An operator opens an agent from **Agents**, follows a link to a report from **Task Chat**, and returns to the same conversation and draft. Each agent displayed inside Pritha has one named tab per Control Center instance on this device. Mac and phone applications display web links inside Pritha. The web client displays compatible agents inside Pritha and opens other destinations in a new browser tab.

## What opens where

| What the operator opens | Native Mac and phone apps | Web Control Center |
| --- | --- | --- |
| Registered agent with a compatible web UI | Show its page in the agent tab. | Embed its page in the agent tab. |
| Registered agent whose page requires top-level browsing | Load the page as the main document of its in-app web view. | The original click opens the destination in a new browser tab. |
| Agent without a web UI, or an explicit link to its Pritha interaction form or status page | Show the existing Pritha view in the agent tab. | Render the same view as part of Control Center. |
| Ordinary website or submitted web search | Open an ordinary in-app tab labeled with the site domain. | Open a new browser tab, keeping the source conversation or agent open. |

The same routing applies to an agent card, a Markdown link, a bare web URL in a chat message and the address field. Native apps also handle user-initiated links requesting a new window inside Pritha. Named Control Center routes keep their normal in-app navigation. The chat renderer preserves code samples and local file paths as text. **Copy link** and explicit browser actions remain available.

## Agent identity and connection

- Use the current instance and its stable agent identity to find the tab. For older agents, use the existing registry entry and its unambiguous aliases. Match a pasted URL by its registered origin, port and base path. Where several agents share a host, match the most specific complete path prefix. An ambiguous match offers the ordinary website action without displaying any agent identity.
- **Open in Browser** on a card resumes the existing tab at the page the operator left. A link to a particular page opens that page in the same tab. Preserve the relative path, query and fragment, including when mapping between declared equivalent Local and Tailscale addresses. Two quick clicks create one agent tab.
- Honor the selected connection when it applies to this device. Offer **Local** for an agent on this host. A phone or a remote Mac uses that agent’s configured **Tailscale** address. **External** denotes an explicitly registered HTTPS address. Opening an external link or selecting this route is an explicit choice. If private access fails, show the failed route, **Retry** and any configured alternatives.
- If an agent is stopped, has no UI, or has only an API endpoint, use the existing status or **Try agent** view as applicable. Starting an agent remains a separate operator action. Confine web content to its own browsing context and credentials. Privileged Control Center operations belong to the shell.

## Browser controls and agent info

**On Mac**, the Browser section has a tab strip, Back, Forward, Reload and a single address/search field. Each agent tab uses the registry name and icon. Its **ⓘ** opens a side panel even when a different tab is active. When space runs out, a tab list exposes full names. Ordinary web tabs show a globe and the site domain.

**On the phone**, show the active name, **ⓘ** and the tab count. Tapping the count opens a list with full names and actions to select, inspect, close or add a tab. Agent info opens as a dismissible bottom sheet. Closing info returns to the same page. Closing an agent tab leaves the agent running.

**In both native clients**, a user link from an agent to an unrelated site opens an ordinary in-app tab. Further same-window links reuse that tab. A new-window link opens another in-app tab. If a redirect lands on an unrelated origin, the browser shows the actual domain and removes the agent badge for that page.

**Navigation** belongs to each tab. The **+** button focuses the address field. Switching between Browser, Agents and Task Chat within the session preserves open tabs and page position. Returning to the source chat restores its thread, scroll position and unsent draft. On native apps Back and Forward follow the actual page history. For a cross-origin web embed, the shell shows its last requested address and offers history it can verify. A cooperating agent can report its current page from its expected origin. [Browser same-origin policy](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy)

**Search** suggests matching open agents first, followed by other agents from this instance. A URL opens the requested destination. A text query offers **Search the web** through one configured search provider. Typing and agent suggestions stay on the device. Only submitting a web search sends the query to the provider.

**Agent info** uses the same identity and operational data as Agents. Show the name, purpose, version when known, reported runtime state, selected connection, and reachability observed on this device. For **Last activity**, show the last attributable event and its time, for example “Run completed · 8 min ago”, with the exact timestamp available. Show **No activity recorded** when evidence is missing. Periodic health checks and visits to the tab do not establish agent work. A running agent can have an unreachable route. **View in Agents** opens the full record.

## How the web fallback works

Resolve embedding compatibility for the agent UI, target route and current Control Center origin before the click where possible. Compatibility can come from the agent’s declared support for this origin or a previously verified integration. The page’s current framing policy still applies. Older agents with established compatibility can use the embedded path. If compatibility is unknown at click time, v1 opens a normal new browser tab directly from that click. This gives the operator a working destination without an empty intermediate tab. [W3C framing policy](https://www.w3.org/TR/CSP3/#directive-frame-ancestors)

A redirect, sign-in page or later policy change can interrupt an already open embed. Keep **Open in new tab** available with the last known destination. The initial click can open a known external destination immediately. A failure discovered later needs a fresh click if the browser blocks pop-ups. An iframe load event alone cannot establish that the agent UI appeared. Keep Control Center’s own framing protection and render its status/form as components. [Iframe load behavior](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#error_and_load_event_behavior) · [Browser window activation](https://developer.mozilla.org/en-US/docs/Web/API/Window/open) · [Current Control Center headers](../../interfaces/control-center/next.config.mjs)

## Delivery order

1. Connect the existing card action and chat renderer to one destination resolver. Reuse the registry, access mode, status and interaction views. Add optional metadata for external addresses and web embedding. Exercise the resolver with existing agent records. [Agent card](../../interfaces/control-center/src/components/agents/AgentCard.tsx) · [Chat links](../../interfaces/control-center/src/components/codex/link-policy.ts) · [Access mode](../../interfaces/control-center/src/lib/access-mode.ts)
2. Deliver a complete path on all three clients with one agent and one report. Mac and iPhone share an Apple application target. The target presents Control Center and its isolated native browsing views. The existing Next.js client implements both web destinations. [Apple application project](../../interfaces/apple/Pritha.xcodeproj) · [Web client manifest](../../interfaces/control-center/manifest.json) · [Apple web view](https://developer.apple.com/documentation/webkit/wkwebview)
3. Finish the tab picker, address/search, info, return to chat and recovery states. Validate with the following journeys on the corresponding devices before calling v1 ready.

## Acceptance journeys

| Try this | Expected result |
| --- | --- |
| Open an agent from Agents. Follow its report URL from Task Chat, first as Markdown and then as plain text. | One agent tab opens the requested report with its query and fragment. Back returns to the previous agent page. Returning to Task Chat restores the draft and scroll position. |
| On the host Mac, open an agent through Local. On a trusted phone, tap the equivalent Local link in the chat. | The Mac displays the local app. The phone reaches the same report inside Pritha through the agent’s configured Tailscale route. Confirm on the phone itself. |
| Open a registered external agent address, then an ordinary website and a web search from each native app. | The agent keeps its identity. The other destinations open inside Pritha with their site domains, including a user link requesting a new window. |
| In web, open a compatible agent, a framing-denied page and a legacy agent whose embedding support is unknown. | The compatible page works inside Pritha. Each of the other links opens one new browser tab on the click. An embed interrupted later offers an actionable fallback. |
| Open info for a second agent while reading a report. On the phone, use the tab picker and dismiss info. | The agent names stay identifiable. Inspecting info preserves the page being read. An agent without recorded events shows the empty activity state. |
| Disconnect a test phone’s private route while its agent is running. Then open an API-only or stopped agent. | Runtime and device reachability display separately. The operator can retry the failed route. The API-only or stopped agent shows its available Pritha interaction or status view. |
| Type a partial agent name and then submit an unrelated search. Open links for two agents sharing a host. | Typing produces local suggestions. Only the submitted query reaches the search provider. Each registered path opens the correct agent tab. |
