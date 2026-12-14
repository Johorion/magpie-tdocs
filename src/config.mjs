import { BASE_URL } from "./manifest.mjs"

export const PATHS = Object.freeze({
  CHAT: `${BASE_URL}/api/v6/agentgateway/chat`,
  CANCEL: `${BASE_URL}/api/v6/agentgateway/cancel`,
  AITOKEN: `${BASE_URL}/v2/vipcenter/aitoken/get-v2`,
  VIPCENTER_INFO: `${BASE_URL}/api/vipcenter/info/all`,
  USER_INFO: `${BASE_URL}/cgi-bin/online_docs/user_info`,
  IMAGE_UPLOAD: `${BASE_URL}/v1/image/upload`,
  AI_TASK_LIST: `${BASE_URL}/api/v6/promotion/ai-task/list`,
  AITOKEN_ACK: `${BASE_URL}/v2/vipcenter/aitoken/ack`,
})
