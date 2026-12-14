import { readFileSync } from "node:fs"

const MANIFEST = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

export const PROVIDERS = Object.keys(MANIFEST.magpie.providers)
export const PROVIDER = PROVIDERS[0]
const META = MANIFEST.magpie.providers[PROVIDER]
export const NAME = META.name
export const WEBSITE = META.website
export const ICON = META.icon
export const BASE_URL = String(META.api ?? META.website).replace(/\/+$/, "")
export const USER_AGENT = META.userAgent
export const SESSION_HEADER = `x-${PROVIDER}-session`
