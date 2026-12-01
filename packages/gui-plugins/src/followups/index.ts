import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"
import en from "./i18n/en"

const Prefs = Schema.Struct({
  enabled: Schema.Boolean,
  // The model variant asked for when generating suggestions, so they skip slow reasoning; "" keeps the model's own.
  variant: Schema.String,
})

export default Plugin.define({
  stores: {
    prefs: Store.global(Prefs, { enabled: true, variant: "fast" }),
  },
  i18n: { en },
})
