export const MODEL_ID = "hy4-flash-free"
export const DEEPSEEK_MODEL_ID = "deepseek-v4.1-flash"
export const DEEPSEEK_PRO_MODEL_ID = "deepseek-v4-pro"
export const AUTO_MODEL_ID = "auto"
const CONTEXT_LIMIT = 1000000
const OUTPUT_LIMIT = 40000

function capabilitiesOf({ reasoning, image, toolcall }) {
  return {
    reasoning,
    input: { text: true, image, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    toolcall,
  }
}

function modelEntry(id, name, context, capabilities, { free = false } = {}) {
  const image = capabilities.input.image === true
  return {
    id,
    name,
    ...(free ? { free: true } : {}),
    limit: { context, output: OUTPUT_LIMIT },
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    tool_call: capabilities.toolcall === true,
    capabilities,
  }
}

export function providerModels() {
  return {
    [MODEL_ID]: modelEntry(MODEL_ID, "Hy4 flash Free", CONTEXT_LIMIT, capabilitiesOf({ reasoning: true, image: true, toolcall: true }), { free: true }),
    [DEEPSEEK_MODEL_ID]: modelEntry(DEEPSEEK_MODEL_ID, "DeepSeek V4.1 Flash", CONTEXT_LIMIT, capabilitiesOf({ reasoning: true, image: true, toolcall: true })),
    [DEEPSEEK_PRO_MODEL_ID]: modelEntry(DEEPSEEK_PRO_MODEL_ID, "DeepSeek V4 Pro", CONTEXT_LIMIT, capabilitiesOf({ reasoning: true, image: true, toolcall: true })),
  }
}
