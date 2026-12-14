# 腾讯文档任务接口调查

调查日期：2026-12-13。账号余额：22.64。调查对象：`%USERPROFILE%\AppData\Roaming\Tencent\xwechat\radium\users\...\OUTPUT\腾讯文档` 全部 JS、`docs/reverse/tdocs/endpoints.json`、`protocol.md`。

只做静态提取与只读请求：`quick_entries`、`aiasset`、`promotion ai-task`、`runtime artifacts`、导出/转换状态接口。没有创建生成任务，没有调用可能扣积分的接口。余额调查前后都是 22.64。

## 0. 结论速览

| 任务类型 | 可用接口 | 能否接成 magpie 标准任务 | 结论 |
|---|---|---|---|
| 生图 | 没有 `/v1/images/generations` 对应接口；只有 PDF→图片快照、图片上传、文档插图 | 否 | 不实现 |
| 视频 | 没有视频生成接口；live2 聊天实测上游明确拒绝生成视频 | 否 | 不实现 |
| PPT / 文档生成 | `quick_entries` 的 `generate_ppt` / `generate_document` 只是聊天快捷入口；实际生成走 `/api/v6/agentgateway/chat`，产物走 `ARTIFACTS` / `runtime/artifacts` | 否 | 不实现为任务；聊天 provider 已覆盖 |
| 导出 / 转换 / 导入 | 多组异步接口：`/v1/export/*`、`/v1/import/*`、`/api/smartdoc/*`、`/api/v6/pdf/pdf2image/*`、`/v2/drive/preview/*` | 否（宿主无对应标准任务） | 可做自定义 tool，但不值得本轮实现 |
| 模板 / 资产 | `/api/v6/aiasset/template/read`、`/api/v6/aiasset/skillcategory/get`、`quick_entries` | 否 | 只是模板/提示词目录 |
| 任务奖励 / 协作任务 | `/api/v6/promotion/ai-task/list`、`/api/v6/team/task/list` | 否 | 不是生成执行接口 |

## 1. 静态检索

检索范围：全部 `OUTPUT/腾讯文档` JS（537 个），以及 `docs/reverse/tdocs/endpoints.json`、`protocol.md`。

检索词：`task`、`task_id`、`taskId`、`job`、`jobs`、`async`、`poll`、`progress`、`status`、`video`、`image`、`generate`、`ppt`、`slide`、`export`、`convert`、`download`、`aiasset`、`artifact`、`template`、`file/upload`、`get_temp_cred`、`pre_sign`。

关键结果：

- `task_id` / `taskId` 只出现在协作任务、分享任务、埋点与 `promotion/ai-task/list`；没有 AI 生成任务执行器。
- `job` / `jobs` / `get_temp_cred` / `pre_sign` 全包 0 命中。
- `export` 的 268 个文件大多是 ES module `export` 关键字；URL 路径里的导出接口只有 `/v1/export/*` 与 `/v2/drive/downloadURL`。
- `video` 没有生成接口；`image/generate` 只有 `/api/v6/pdf/pdf2image/*`（PDF→图片），不是文生图。
- `ppt` / `slide` 只有快捷入口、模板、页面路由（`https://docs.qq.com/ai/slide?...`），没有独立 PPT 生成 API。

### 1.1 异步任务 / 导出 / 转换接口

| 接口 | 方法 | 来源 | 请求 | 响应 | 用途 / 能否接 |
|---|---|---|---|---|---|
| `/api/create/clone_async` + `/api/create/clone_loop` | POST | `packages/miniapp-home/deps/53.js:2695`、`:2702` | `{file_id,parent_id,title}`；轮询 `{file_id}` | `{retcode,result:{fileId,finish,docTitle,docUrl,parentId,ext}}`；`313405` 表示未完成 | 文档复制异步任务；非 AI，无宿主标准 |
| `/v1/export/export_office` + `/v1/export/query_progress` | POST / GET | `53.js:7804`、`:7814` | form `{docId: domain_id$pad_id}`；轮询 `?operationId=` | `{operationId}`；`{progress,file_url}` | Office 导出异步任务；无宿主标准 |
| `/v1/export/batch_export` + `/v1/export/query_batch_progress` | POST / GET | `53.js:1603`、`:1625` | form `{fileId:"id1,id2",exportType:3}`；轮询 `?fileId=&exportType=3` | 查询返回 `{ret,status,progress,totalCount,successCount,failCount,filteredCount}` | 批量导出异步任务；无宿主标准 |
| `/v1/import/file` + `/v1/import/queryImportProgress` | POST / GET | `packages/miniapp-home/deps/49.js:307`、`:333` | form `{folder_Id,operation_id,filename,md5,cos_file_key,password,async:"1",createSource,source1}`；轮询 `?operationId=` | 查询返回 `docInfo`（代码只读该键） | 异步导入；无宿主标准 |
| `/v1/import/third` + `/v1/import/query_bind_scene` / `/v1/import/bind_scene` | POST | `49.js:381`、`:436`、`:456` | `{operation_id,folder,file_id,business_type,filename,createSource,source1}`；场景绑定 | `docInfo` / 绑定结果 | 第三方文件导入；非 AI |
| `/api/smartdoc/urltosc` + `/api/smartdoc/get/import/progress` | POST | `49.js:585`、`:608` | `{url,parentId,operationId,title?}`；轮询 `{operationId,padId}` | `{result:{padId,docUrl}}`；`{result:{progress:{status}}}`，`done` 结束 | HTML→智能文档；转换任务，无宿主标准 |
| `/api/space/node/import/url` + `/api/space/node/query/progress` | POST | `49.js:637`、`:668` | `{wikiId,parentId,isBefore,toWikiFile,appId,link:{title?,linkUrl,embedUrl,linkIcon,linkDescription}}`；轮询 `{nodeId,wikiId}` | `{result:{nodeInfo:{node:{id,props:{docUrl,docId}}}}`；`{result:{isFinished}}` | HTML→空间节点；转换任务，无宿主标准 |
| `/api/v6/pdf/pdf2image/generate_snap_shot` + `/api/v6/pdf/pdf2image/get_snap_shot` | POST | `deps/94.js:19`、`:38` | 两次都是 `{file_id}` | 生成返回原始 data；查询返回 `{result:{images:[]}}` | PDF→图片快照；不是文生图 |
| `/api/drive/preview/third` + `/v2/drive/preview/query` | POST | `49.js:217`、`:259` | `{app_id,download_url,file_identifier,filename,ext,scene_type,expire}`；轮询 `{file_id,obj_key,password,should_retry}` | 查询按 retcode `NOT_FINISH` / `SUCCESS` | 文件预览转换；无宿主标准 |
| `/v2/drive/tmp/cred`；`/v2/drive/applyUpload`；`/v2/drive/completeUpload`；`/v2/drive/downloadURL` | POST | `49.js:167`、`deps/35.js:24`、`:71`、`49.js:238` | 空 body；`{file_size,is_multipart,md5,parent_id,tmp_upload?,ext?}`；`{name,parent_id,parent_name,file_size,storage_obj_id,password,tmp_upload,preview_only,ext}`；`{file_id}` | COS 临时凭据；`{result:{objKey,bucket,region,credential,expireTime}}`；`{result:{tencentDocUrl,fileId,parentId}}`；`{result:{downloadUrl}}` | 上传/下载支撑，不是任务 |
| `/api/v6/importexport/importexport/imp/get_wxmp_data?url=` | POST | `49.js:479` | `{target:url}` | `{title}`（代码只读 title） | 微信文章导入；不是 AI |
| `/api/v6/aicanvas/page/artifact/list` | POST | `53.js:7770` | `{file_id}` | `{result:{url,artifacts:[{path}]}}` | 页面 HTML 产物列表；导出用 |
| `/api/v6/agentgateway/runtime/artifacts` | POST | `packages/miniapp-home/deps/74.js:16906` | `{runtime_id}` | `{artifacts:[]}`（实测文本 thread） | 会话产物；PPT/文档生成结果通道 |
| `/api/v6/aiasset/skillcategory/get` | POST | `74.js:9080` | `{skill}` | `{result:{configs:[{skill,categories,hidden_category_section,default_category_name}]}}` | 技能分类目录 |
| `/api/v6/aiasset/template/read` | POST | `74.js:9504` | `{skill,skill_category|general_category}` | `{result:{templates:[{type,name,title,prompt,skill,template_id,covers,file_urls,...}]}}` | PPT/文档模板目录 |
| `/api/v6/recommend/ai/quick_entries` | POST | `74.js:1983` | `{channel,platform,form_view?}` | `{result:{entries:[{title,prompt,interactionType,subEntries,skill,hiddenPrompt,hintText,...}]}}` | 聊天快捷入口；`generate_ppt`/`generate_document` 只预填聊天提示 |
| `/api/v6/promotion/ai-task/list` | POST | `packages/miniapp-home/deps/78.js:1967` | 空 body（实测） | `{result:{task_groups:[{type,title,tasks:[{task_id,name,points,status,...}]}],daily_earned_points,...}}` | AI 任务奖励列表，不是执行器 |
| `/api/v6/team/task/list` | POST | `packages/miniapp-home/deps/85.js:195` | `{teamId,taskIds:[id]}` | `{tasks:[{taskType:notification|info_check|...}]}` | 团队协作任务；非 AI |
| `/api/editorapi/doc/insert_images`；`/api/file/lookup/batch/download/check`；`/api/avatar/credential/get` | POST | `deps/18.js:5736`、`packages/miniapp-home/deps/53.js:1553`、`deps/18.js:6858` | 插图 / 批量下载检查 / 头像凭据 | 文档编辑、下载、头像上传 | 图片上传/插入，不是生成 |

`get_temp_cred` / `pre_sign` 没有命中；COS 临时凭据对应 `/v2/drive/tmp/cred`。

## 2. 动态只读探测

全部经插件 `src/http.mjs` 的 `apiPost` / `apiGet`，凭据来自 `~/.config/magpie/plugin-auth.json` 的 `tdocs`，只读。没有创建生成任务。

| 请求 | HTTP | retcode | 响应键 / 结果 |
|---|---|---|---|
| `POST /api/v6/agentgateway/runtimes` `{page:1,page_size:5,channel:"home",file_id:""}` | 200 | 0 | `items`、`pagination`；取到一个 thread ID |
| `POST /api/v6/recommend/ai/quick_entries` `{channel:"home",platform:2}` | 200 | 0 | 4 条：生成PPT、撰写文档、创建收集表、生成表格 |
| 同上 `{channel:"home",platform:1}` | 200 | 0 | 6 条：增加生成网页、数据分析 |
| 同上 `{channel:"desktop",platform:1}` | 200 | 0 | 5 条：总结文档、数据处理、创建收集、文件整理、内容改写 |
| `POST /api/v6/aiasset/skillcategory/get` `{skill:"generate_ppt"}` | 200 | 0 | `configs:[]` |
| 同上 `{skill:"generate_document"}` | 200 | 0 | `configs:[]` |
| `POST /api/v6/aiasset/template/read` `{skill:"generate_ppt",skill_category:""}` | 200 | 0 | 65 个 `pptx` 模板，含 `prompt`、`file_urls`、`covers` |
| 同上 `{skill:"generate_document",skill_category:""}` | 200 | 0 | 18 个 `docx` 模板 |
| `POST /api/v6/promotion/ai-task/list` 空 body | 200 | 0 | `task_groups`；含 `task_id:3`「使用 AI 生成一份 PPT」，`points:"40"`，`status:1` |
| `POST /api/v6/agentgateway/runtime/artifacts` `{runtime_id}` | 200 | 0 | `{artifacts:[]}`（文本 thread） |
| `GET /v1/export/query_progress?operationId=probe-nonexistent` | 200 | 404 | `{"ret":404,"msg":"文档可能已被删除...","attachments":[]}` |
| `GET /v1/export/query_batch_progress?fileId=probe-nonexistent&exportType=3` | 200 | 10339 | `{ret:10339,msg:"task not exist",status:"",progress:0,totalCount:0,...}` |
| `POST /api/v6/pdf/pdf2image/get_snap_shot` `{file_id:"probe-nonexistent"}` | 200 | 11510 | `{retcode:11510,msg:"资源不存在"}` |
| `POST /api/v6/aicanvas/page/artifact/list` `{file_id:"probe-nonexistent"}` | 200 | 11510 | `{retcode:11510,msg:"资源不存在"}` |
| `POST /api/smartdoc/get/import/progress` `{operationId:"probe",padId:"probe"}` | 200 | 11510 | `{retcode:11510,msg:"资源不存在"}` |
| `POST /api/space/node/query/progress` `{nodeId:"probe",wikiId:"0"}` | 404 | — | nginx 404 HTML，路径/基址需复核 |

余额：22.64 → 22.64，调查消耗 0。

### 2.1 原始响应摘录

`quick_entries`（`channel:"home", platform:2`）：

```json
{"retcode":0,"result":{"entries":[
  {"title":"生成PPT","interactionType":3,"skill":"generate_ppt","hiddenPrompt":"这是一个创作 PPT 的任务，请优先使用 PPT 相关的 SKILL 或 工具","subEntries":[{"title":"帮我做一份年终汇报 PPT","prompt":"帮我做一份年终总结PPT...","interactionType":1}]},
  {"title":"撰写文档","interactionType":3,"skill":"generate_document","hiddenPrompt":"这是一个创作 DOC文档 的任务..."},
  {"title":"创建收集表","interactionType":3,"skill":"generate_form"},
  {"title":"生成表格","interactionType":3,"skill":"generate_excel"}
]}}
```

`promotion/ai-task/list`（空 body）：

```json
{"retcode":0,"result":{"task_groups":[{"type":1,"title":"新手任务","tasks":[
  {"task_id":2,"name":"体验第一次 AI 问答","points":"40","status":2},
  {"task_id":4,"name":"体验 AI 解析一份文档","points":"40","status":2},
  {"task_id":3,"name":"使用 AI 生成一份 PPT","points":"40","status":1}
]}],"daily_earned_points":"20","today_task_earned_points":"100"}}
```

`aiasset/template/read`（`skill:"generate_ppt"`）第一条：

```json
{"type":"pptx","title":"3D医疗风","skill":"generate_ppt","template_id":"363ba21a-...","prompt":"创建一个关于脑机接口技术的学术汇报 PPT...","covers":["https://artifact.docs.qq.com/..."],"file_urls":["https://artifact.docs.qq.com/templates/pptx/.../THEME.md"]}
```

## 3. 任务类型判定

### 3.1 生图

- 没有 `/v1/images/generations` 或 `text2image` / `t2i` / `image/generate` 文生图 REST 接口。
- 只有：`/api/v6/pdf/pdf2image/*`（PDF→图片快照）、`/api/editorapi/doc/insert_images`（文档插图）、`/v1/image/upload?usage=5`（图片上传，已有）、`/api/avatar/credential/get`（头像凭据）。
- **但 chat 服务端有 `ImageGen` 工具（2026-12-13 实测）**：`TOOL_CALL_START.toolCallName="ImageGen"`，args 为 `{"params":{"aspect_ratio":"1:1","name":"...","prompt":"..."},"toolName":"ImageGen"}`；`TOOL_CALL_RESULT.content` 为 `{"credit":7.14,"images":[{"localPath":"/workspace/generated-images/红色圆形图标.png"}],"mode":"generate","model":"hy-image-3.5","prompt":"...","status":"completed","task_id":"mmt_...","type":"image_gen_tool_result"}`；最终文本给 `[红色圆形图标.png](/workspace/generated-images/红色圆形图标.png)`。
- 阻塞：`localPath` 是服务端沙箱路径，不是公网 URL；`/api/v6/agentgateway/runtime/artifacts` 返回 `artifacts:[]`；`https://docs.qq.com/workspace/generated-images/...png` 返回 404；全包没有 `mmt_` / `generated-images` / `image_gen_tool_result` 的查询处理，没有按 `task_id` 取图的接口。插件拿不到图片字节或可访问 URL。
- 宿主 `/v1/images/generations` 需要图片字节或公网 URL；当前没有可用出口。**不能接**，除非后续找到沙箱文件下载/上传通道。图生成本身可用，单次工具结果标 `credit:7.14`（当时账户余额读数仍为 22.64）。

### 3.2 视频

- 全包没有视频生成 URL/任务接口。
- `live2.md` §3.7 实测聊天直接拒绝生成视频，无工具、无产物。
- 宿主 `/v1/videos` 需要创建/查询/下载视频任务；没有。**不能接**。

### 3.3 PPT / 文档生成

- `quick_entries` 的 `generate_ppt` / `generate_document` 是聊天输入框快捷入口：返回 `prompt`、`subEntries`、`hiddenPrompt`、`hintText`，点击后把提示词送进 `/api/v6/agentgateway/chat`。
- 没有独立 PPT/文档生成 API；实际生成由 agentgateway 服务端工具完成，结果走 `CUSTOM/ARTIFACTS` 或 `/api/v6/agentgateway/runtime/artifacts`。
- 宿主没有文档/PPT 标准任务类型（只有 chat、image、video、audio、embeddings、rerank）。**不能接成标准任务**；聊天 provider 已能让用户用提示词生成。

### 3.4 导出 / 转换 / 导入

- 存在多组异步任务接口，模式都是“创建 + 轮询”：
  - 导出：`export_office` + `query_progress`，`batch_export` + `query_batch_progress`。
  - 导入：`/v1/import/file` + `queryImportProgress`，`/v1/import/third`，`bind_scene`。
  - 转换：`smartdoc/urltosc` + `import/progress`，`space/node/import/url` + `query/progress`，`pdf2image/*`，`drive/preview/*`。
- 这些都需要真实 `file_id` / `docId` / `operationId` / `taskId`，且导出/转换结果多为文件 URL 或文档链接。
- 宿主没有导出/转换任务类型。可以写成自定义 `tool`（如“导出为 PDF”“PDF 转图”），但需要处理文件 ID、轮询、URL 过期和积分；本轮不做。

### 3.5 模板 / 任务奖励 / 协作任务

- `aiasset/template/read`：65 个 PPT 模板、18 个文档模板；只是提示词/模板目录，不执行生成。
- `skillcategory/get`：本账号 `configs:[]`，没有可用分类。
- `promotion/ai-task/list`：任务奖励列表，例如“使用 AI 生成一份 PPT”是任务 3、40 积分；它统计完成情况，不提供生成接口。
- `team/task/list`：团队协作任务（通知、信息收集、作业、打卡、投票等），与 AI 生成无关。

## 4. 是否值得实现

**本轮不建议改生产代码。**

| 方向 | 判断 | 原因 |
|---|---|---|
| `/v1/images/generations` | 不实现 | 没有文生图接口；PDF2image 是转换，不是生成 |
| `/v1/videos` | 不实现 | 没有视频任务接口；聊天也拒绝 |
| PPT/文档任务 | 不实现 | 只有聊天快捷入口，没有独立 API；宿主无对应任务类型 |
| 导出/转换 tool | 暂不实现 | 有真实异步接口，但需要真实 file_id、轮询、URL 过期处理；收益低于成本 |
| 模板目录 | 不实现 | 只影响聊天提示词，不是任务 |

## 5. 未决

1. 没有真实 `file_id` / `docId` / `operationId`，导出、导入、PDF 快照、smartdoc、space 转换只做了静态读取和假 ID 状态探测；没有创建任务。
2. `POST /api/space/node/query/progress` 用假 ID 返回 nginx 404；基址或路径可能与其它接口不同，未复核。
3. PPT/文档生成没有实际执行（会扣积分并创建文档）；只验证到快捷入口和模板列表。
4. 图片/视频生成只能确认客户端包没有接口；服务端是否另有内部工具未证明，不能据此实现。
5. `get_temp_cred` / `pre_sign` 字面量不存在；COS 临时凭据等价接口是 `/v2/drive/tmp/cred`。