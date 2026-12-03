import { DEFAULT_INVESTIGATION_PROMPT, SOURCE_REPORT_TOOL, SOURCE_TASK_CREATE_TOOL, SOURCE_TASK_READ_TOOLS, untrustedSource, type SnapshotImagePath, type SourceSnapshot, type TaskSource } from '@antumi/protocol'

// What a conversation opened from an inbox issue reads first: the issue, fenced off as the
// tracker's words, and what to do with it. Opened by hand it starts read-only, so it stops at a
// finding and a plan, whatever kind of issue it is; the user decides whether to go on there.
// pending: images still being downloaded, sent as a later message.
// automatic: the user's prompt, sent after this, says what to do, so the brief only hands over the issue.
export function investigationBrief(source: TaskSource, snapshot: SourceSnapshot, images: readonly SnapshotImagePath[], pending = 0, automatic = false): string {
  return [
    '# 待分析的事项',
    untrustedSource(source, snapshot, images),
    ...(pending > 0 ? [`附件里还有 ${pending} 张图片在下载，下载好后会作为下一条消息发给你。先根据文字分析；只有看图才能确定的地方，说明需要看图，不要猜。`] : []),
    ...(automatic ? [] : ['## 请这样分析', [
      '1. 先弄清事项：它是缺陷、需求还是 PR，要解决什么，能否从代码或现有记录里确认，缺什么信息就问我。',
      '2. 查清现状，给出相关代码的文件和行号、影响范围：缺陷要定位根因（怎么复现、为什么会这样）；需求要看现在是怎么实现的、要动哪些地方、是否合理可行；PR 要评审它的改动。',
      '3. 给出结论和方案：改哪里、怎么改、有什么风险，以及怎么验证。不建议做或做不了时说明理由。',
      '4. 到这里停下，不要修改代码，等我确认后再动手。'
    ].join('\n')])
  ].join('\n\n')
}

// An automatic investigation's first message: the user's prompt, then how it works with Antumi,
// which the user does not edit so that it always matches what core does.
export function automaticInstructions(prompt: string, tasks: boolean): string {
  const rules = tasks
    ? `需要改代码时，先用 ${SOURCE_TASK_READ_TOOLS[0]} 查已登记的项目、可用的执行 Agent 和服务商，用 ${SOURCE_TASK_READ_TOOLS[1]} 查模型和推理强度，再调用 ${SOURCE_TASK_CREATE_TOOL} 为当前事项提交执行方案。分析结束后，Antumi 会为执行创建 worktree，并在独立工作区继续使用这条会话。方案被退回时按错误修正后再试。PR 类事项只做审查。`
    : `这个来源由用户在会话里确认后才开始执行。只有在确认需要修复的 Bug 时，先用 ${SOURCE_TASK_READ_TOOLS[0]} 选已登记的项目和执行 Agent，再用 ${SOURCE_TASK_CREATE_TOOL} 保存执行方案。只有工具返回方案待确认时，才提示用户可在结论下点「开始执行」。用户也可直接在会话里要求开始执行。PR 类事项只做审查。`
  return [
    prompt.trim() || DEFAULT_INVESTIGATION_PROMPT['zh-CN'],
    '## 和 Antumi 的配合',
    rules,
    `如果用户在会话中明确要求开始执行或修复，按最新要求确认要修改的仓库和仅供参考的仓库，并用 ${SOURCE_TASK_CREATE_TOOL} 提交执行方案。直接接受现有方案时可以沿用它。项目不清楚时先问用户，不要猜，也不要直接在分析目录里改代码。`,
    `事项的状态和评论由 Antumi 按回写规则处理，不要自己去改。结束前用 ${SOURCE_REPORT_TOOL} 写一条结论；仅需回答或审查时用 answered，缺少信息时用 needs_input。最终回复直接说明结论和用户需要关注的事项，省略工具调用和内部结果字段。`
  ].join('\n\n')
}
