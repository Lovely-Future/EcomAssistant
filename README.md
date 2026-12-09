**项目概述：**

- 围绕商品、订单与买家评价的自然语言分析助手，采用 Vue3 + FastAPI + MySQL 搭建整体框架；界面主要包含：整体数据概览、数据分析助手、运行历史、诊断报告、观测看板、商品/订单/评价数据、用户管理等功能；
- 前端主体流程：结构化问题通过只读 SQL 查询，语义类问题依靠向量检索获取带来源证据，据此生成诊断报告、触发预警与商品待复核动作，预警及复核操作需人工确认，同时记录运行过程；
- 后端主体流程：提供登录认证、运行历史、报告、预警、反馈等接口，自然语言查询走只读通道，业务动作执行前完成归属、状态校验与事务控制，长耗时分析通过 SSE 流式返回。



**技术栈：**
Python、FastAPI、SQLAlchemy、MySQL、LangGraph、Chroma、MCP、JWT、SSE、Vue、Element Plus、ECharts。



**核心逻辑：**

v1.0.0版本：
- 实现自然语言查询链路，通过业务表结构提示、sqlglot 查询树校验、表与函数白名单及只读连接控制 SQL 执行；仅对规定的数据库执行错误进行一次修复重试；
- 为商品与评价建立向量索引，将语义候选回查 MySQL 记录，按商品范围、相关性和评价编号过滤、去重并保留来源，供回答与动作规划复用；
- 使用 LangGraph 组织查询分析和报告决策，按规则规划报告、预警与待复核动作；高风险计划暂停等待本人确认，恢复原检查点后执行同组业务事务；
- 使用 MCP 封装 MySQL、向量库、历史摘要三个查询工具，通过 stdio 子进程调用；处理工具错误、调用超时与进程清理；
- 通过 SSE 展示查询阶段与回答片段，将最终执行 SQL、回答摘要和步骤耗时关联到同一运行；接入晒图描述作为评价检索线索，并核验图片来源是否变化。

v1.0.1版本：
- 多会话数据分析对话：
  实现 L0 内存 / L1 sessionStorage / L2 服务端快照 三层会话数据存储；会话 CRUD、并行 SSE、切换落盘；LangGraph SQLite 检查点支撑人工确认续跑；多会话靠 `conversation_id` + 快照 版本化；
- 弱网/断流恢复：
  SSE 早期下发 `run_id` / `thread_id`、刷新与切会话 reconcile、按会话维护 PATCH 失败重试队列、侧栏「未同步」角标；每问独立 `thread_id`，恢复的是可展示终态 + 运行记录对齐，不是 SSE 断点续播；中断/失败轮提供「重新提问」（新 `thread_id`）；
- 对话性能优化：
  LangGraph 在生成报告前，生成流式回答；工具链进程内调用MCP方式改为直调（MCP 冷启动通过配置保留） ；分阶段耗时日志支撑优化验收；


**整体架构：**
<img width="956" height="559" alt="全景" src="https://github.com/user-attachments/assets/3562be8d-4118-45f4-8db6-be83cb4656cf" />


**LangGrap编排图：**
<img width="949" height="1197" alt="LangGraph图" src="https://github.com/user-attachments/assets/6197cf88-3201-47bd-b70b-f231c2dc35c3" />



**系统首页：**
<img width="2552" height="1308" alt="系统首页" src="https://github.com/user-attachments/assets/6dd8493a-9568-4202-a636-c22eebd3275b" />


**智能助手：**

v1.0.1版本：
<img width="2552" height="1308" alt="多会话1" src="https://github.com/user-attachments/assets/cad19f3e-d6d4-4da1-a0f1-5e49e9683a2a" />
v1.0.0版本：
<img width="2552" height="1308" alt="对话1" src="https://github.com/user-attachments/assets/bb6c26c1-020e-478d-8a3c-89cab8e2dd24" />
<img width="2552" height="1308" alt="对话2" src="https://github.com/user-attachments/assets/cb49185a-acd6-49df-9cb5-96fb963f57f1" />
<img width="2552" height="1308" alt="对话3" src="https://github.com/user-attachments/assets/ae08316c-eaa6-428d-ba66-a7a9ab62f4da" />
<img width="2552" height="1308" alt="对话4" src="https://github.com/user-attachments/assets/53c6a6d9-ff3e-4ff4-bfe7-a302a25a9675" />
<img width="2552" height="1308" alt="对话5" src="https://github.com/user-attachments/assets/69ba84ba-f261-4290-b948-1d6a044169c9" />


**运行历史：**
<img width="2552" height="1308" alt="运行历史" src="https://github.com/user-attachments/assets/0f04e6c0-1e28-49cd-80db-81816497a0e3" />


**诊断报告：**
<img width="2552" height="1308" alt="诊断报告" src="https://github.com/user-attachments/assets/cb9fcc99-224f-40ff-ba6a-b4ae3fb47d26" />


**观测看板：**
<img width="2552" height="1308" alt="观测看板" src="https://github.com/user-attachments/assets/0f8d6161-5c02-4a31-a679-1acd0d0aebe0" />


**商品数据：**
<img width="2552" height="1308" alt="商品数据" src="https://github.com/user-attachments/assets/225318d1-76a5-40d6-907a-c64681186f7d" />


**订单数据：**
<img width="2552" height="1308" alt="订单数据" src="https://github.com/user-attachments/assets/f16475e5-11cc-49db-b7d7-21783b622481" />


**评价数据：**
<img width="2552" height="1308" alt="评价数据" src="https://github.com/user-attachments/assets/671c72ee-e2b4-4212-bab9-8d1b0d4fec5a" />


**用户管理：**
<img width="2552" height="1308" alt="用户管理" src="https://github.com/user-attachments/assets/140f7d84-88f1-411d-be62-915fa5ef52ab" />
