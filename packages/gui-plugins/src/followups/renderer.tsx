import { lazy, onCleanup, Suspense } from "solid-js"
import { createStore } from "solid-js/store"
import type { ModelRef } from "@opencode/client/promise"
import { ComposerPill, createKeyed, SettingsPage, type MountedSession, type Plugin, type SessionScreen } from "@opencode/plugin/gui"
import { onIdle } from "@opencode/plugin/gui/builtin"
import type definition from "./index"
import { buildPrompt, lastModel, limits, parseFollowUps, toTurns } from "./model"

// `parseFollowUps` keeps at most this many suggestions; each gets its own pill.
const MAX_CHIPS = limits.count

// A suggestion request that takes longer is abandoned. The first one after the server starts also loads the server's
// global location, which can take tens of seconds; a turn starting meanwhile cancels it anyway.
const timeout = 45_000

const setup: Plugin.Setup<typeof definition> = (ctx) => {

  // Suggestions per session, by `session.key`. A session's turn starting clears them.
  const [chips, setChips] = createStore<Record<string, readonly string[]>>({})
  const running = new Map<string, AbortController>()

  onCleanup(() => running.forEach((controller) => controller.abort()))

  const clear = (key: string) => {
    running.get(key)?.abort()
    running.delete(key)
    setChips(key, [])
  }

  const suggest = async (session: MountedSession) => {
    const key = session.key
    const server = session.server
    const messages = server.data.session.message.list(session.id)
    const turns = toTurns(messages)

    if (!turns.some((turn) => turn.role === "assistant")) return

    const model = lastModel(messages)
    const variant = ctx.stores.prefs.value.variant
    const prompt = buildPrompt(turns)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)

    const generate = (ref: ModelRef | undefined) =>
      server.client.generate.text({ prompt, model: ref ?? null }, { signal: controller.signal })

    running.get(key)?.abort()
    running.set(key, controller)

    try {
      // A model without the variant rejects it; ask again with the model's own settings.
      const result = await generate(model && variant ? { ...model, variant } : model).catch((error: Error) => {
        if (controller.signal.aborted || !model || !variant) throw error

        return generate(model)
      })

      if (ctx.signal.aborted || controller.signal.aborted) return
      setChips(key, parseFollowUps(result.text))
    } catch {
      // Suggestions are optional: a timeout, a model error or an unreadable reply shows none.
    } finally {
      clearTimeout(timer)

      if (running.get(key) === controller) running.delete(key)
    }
  }

  // Server events for the routed session's server: a turn starting clears its suggestions, a turn finishing asks
  // for new ones. Subagent sessions never get any.
  createKeyed(
    () => ctx.sessions.current()?.server.data,
    (data) => {
      onCleanup(
        data.on("session.execution.started", (event) => {
          const session = ctx.sessions.current()

          if (session?.id === event.data.sessionID) clear(session.key)
        }),
      )
      onCleanup(
        data.on("session.execution.succeeded", (event) => {
          const session = ctx.sessions.current()

          if (!ctx.stores.prefs.value.enabled || session?.id !== event.data.sessionID) return

          if (data.session.get(session.id)?.parentID) return
          void suggest(session)
        }),
      )
    },
  )

  // Each suggestion is a pill in the row above the composer, so the chips float over the timeline like the host's own
  // pills and never resize the composer. The host shows no pills in a subagent's session.
  const fill = (screen: SessionScreen, text: string) => {
    const composer = screen.composer

    // Never replaces what the user typed: an empty draft takes the text, a draft gets it on a new line.
    if (composer.text().trim()) composer.insert(`\n${text}`)
    else composer.setText(text)
    composer.focus()
  }

  const shown = (key: string) => (ctx.stores.prefs.value.enabled ? (chips[key] ?? []) : [])

  Array.from({ length: MAX_CHIPS }, (_, index) =>
    ctx.add(ComposerPill, {
      id: `chip-${index}`,
      order: 100 + index,
      show: (input) => {
        const text = shown(input.session.key)[index]

        if (text === undefined) return

        return { label: text, title: ctx.t("chip.title"), run: () => fill(input.screen, text) }
      },
    }),
  )

  ctx.add(ComposerPill, {
    id: "dismiss",
    order: 100 + MAX_CHIPS,
    show: (input) => {
      if (shown(input.session.key).length === 0) return

      return { label: "", icon: "close-small", title: ctx.t("dismiss"), run: () => clear(input.session.key) }
    },
  })

  const EnabledRow = lazy(() => import("./settings"))
  // Settings rows are small; load them while idle so settings opens without a blank row.
  onCleanup(onIdle(() => void EnabledRow.preload()))

  ctx.add(SettingsPage, {
    id: "followups",
    page: "general",
    section: "general",
    get title() {
      return ctx.t("settings.enabled.title")
    },
    get entries() {
      return [
        {
          id: "settings-followups-enabled",
          title: ctx.t("settings.enabled.title"),
          keywords: "follow-up suggestions prompts",
        },
      ]
    },
    render: () => (
      <Suspense>
        <EnabledRow />
      </Suspense>
    ),
  })

  return undefined
}

export default setup
