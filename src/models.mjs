export const MODEL_ID = "hy4-flash-free"
export const DEEPSEEK_MODEL_ID = "deepseek-v4.1-flash"
export const DEEPSEEK_PRO_MODEL_ID = "deepseek-v4-pro"
export const AUTO_MODEL_ID = "auto"
const CONTEXT_LIMIT = 1000000
const DEEPSEEK_PRO_CONTEXT_LIMIT = 300000
const OUTPUT_LIMIT = 40000

function capabilitiesOf({ reasoning, image, toolcall }) {
  return {
    reasoning,
    input: { text: true, image },
    output: { text: true },
    toolcall,
  }
}

function modelEntry(id, name, context, capabilities) {
  return {
    id,
    name,
    limit: { context, output: OUTPUT_LIMIT },
    capabilities,
  }
}

export function providerModels() {
  return {
    [MODEL_ID]: modelEntry(MODEL_ID, MODEL_ID, CONTEXT_LIMIT, capabilitiesOf({ reasoning: true, image: true, toolcall: true })),
    [DEEPSEEK_MODEL_ID]: modelEntry(DEEPSEEK_MODEL_ID, "Deepseek-V4.1-Flash", CONTEXT_LIMIT, capabilitiesOf({ reasoning: true, image: true, toolcall: true })),
    [DEEPSEEK_PRO_MODEL_ID]: modelEntry(DEEPSEEK_PRO_MODEL_ID, DEEPSEEK_PRO_MODEL_ID, DEEPSEEK_PRO_CONTEXT_LIMIT, capabilitiesOf({ reasoning: false, image: false, toolcall: false })),
  }
}
