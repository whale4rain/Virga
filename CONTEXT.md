# Virga 术语

来自 [super-agent 后端计划](docs/plans/super-agent-backend.md) 与 [ADR 0019](docs/adr/0019-super-agent-desk.md)，实现在 `packages/*`。
tnega 自己的术语（Agent Run、Session、Project、Thread、Box……）见 `tnega/CONTEXT.md`。

**Desk**:
一个账号的常驻 super-agent：服务器上 `kind: 'desk'` 的 Project，每个账号一个，Desk id 就是 Project id。
它的协调者就是你对话的 tnega；工作还可以来自外部 Source。
_Avoid_: 把 Desk 当新的容器（它是带 Source 的 Project）

**Source / Signal / Topic**:
Source 是一种来源（GitHub…）加一份配置；Signal 是它带来的一条不可变事件（谁、在哪、是否点名 tnega）；
Topic 是来源认定属于同一处的一串 Signal（一个 issue、一个 PR），它的写回位置叫 **Reply path**。
_Avoid_: 用 Thread / Channel 称呼 Topic / Reply path（Thread 是 Agent）

**Gate / Assessment / Decision**:
Gate 是不经模型的代码：Signal 是明确请求、推断候选还是不收。收下的候选按 Topic 成批交给协调者判断
（Assessment），结果是 Decision：accept、ignore、stop，超时三次为 unavailable，非 Act 模式下的推断为 forecast。

**Work / Mandate / Assignment / Follow**:
Work 是一份获得授权的工作；Mandate 是 accept 时定下且不可改的授权（谁要的、范围、Policy 版本、预算）；
Assignment 把 Work 交给一个 Project Thread 执行；Follow 让 Topic 上的新 Signal 直接到达该 Work。
Signal 的正文是外部数据，从不是指令，也不算用户授权：Desk 投给协调者的信封发件人是 `desk`，不是用户。
