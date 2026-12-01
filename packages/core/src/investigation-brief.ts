import { DEFAULT_INVESTIGATION_PROMPT, SOURCE_REPORT_TOOL, SOURCE_TASK_CREATE_TOOL, SOURCE_TASK_READ_TOOLS, untrustedSource, type SnapshotImagePath, type SourceSnapshot, type TaskSource } from '@antumi/protocol'

// What a conversation opened from an inbox issue reads first: the issue, fenced off as the
// tracker's words, and what to do with it. Opened by hand it starts read-only, so it stops at a
// finding and a proposed fix; the user decides whether to fix it there.
// pending: images still being downloaded, sent as a later message.
// automatic: the user's prompt, sent after this, says what to do, so the brief only hands over the issue.
export function investigationBrief(source: TaskSource, snapshot: SourceSnapshot, images: readonly SnapshotImagePath[], pending = 0, automatic = false): string {
  return [
    '# 待排查的问题',
    untrustedSource(source, snapshot, images),
    ...(pending > 0 ? [`附件里还有 ${pending} 张图片在下载，下载好后会作为下一条消息发给你。先根据文字排查；只有看图才能确定的地方，说明需要看图，不要猜。`] : []),
    ...(automatic ? [] : ['## 请这样排查', [
      '1. 先弄清问题：它说的现象是什么，能否从代码或现有记录里确认，缺什么信息就问我。',
      '2. 定位根因：复现路径、相关代码（给出文件和行号）、为什么会这样，以及影响范围。',
      '3. 给出结论和修复方案：改哪里、怎么改、有什么风险，以及怎么验证。',
      '4. 到这里停下，不要修改代码，等我确认后再修。'
    ].join('\n')])
  ].join('\n\n')
}

// An automatic investigation's first message: the user's prompt, then how it works with Antumi,
// which the user does not edit so that it always matches what core does.
export function automaticInstructions(prompt: string, tasks: boolean): string {
  const rules = tasks
    ? `需要改代码时，先用 ${SOURCE_TASK_READ_TOOLS[0]} 查已登记的项目、可用的执行 Agent 和服务商，用 ${SOURCE_TASK_READ_TOOLS[1]} 查模型和推理强度，再调用 ${SOURCE_TASK_CREATE_TOOL} 为当前事项提交自动修复方案。排查结束后，Antumi 会为修复创建 worktree，并在独立工作区继续使用这条会话。方案被退回时按错误修正后再试。PR 类事项只做审查。`
    : `这个来源由用户在会话里确认修复。只有在确认需要修复的 Bug 时，先用 ${SOURCE_TASK_READ_TOOLS[0]} 选已登记的项目和执行 Agent，再用 ${SOURCE_TASK_CREATE_TOOL} 保存修复方案。只有工具返回方案待确认时，才提示用户可在结论下点「开始修复」。用户也可直接在会话里要求修复。PR 类事项只做审查。`
  return [
    prompt.trim() || DEFAULT_INVESTIGATION_PROMPT['zh-CN'],
    '## 和 Antumi 的配合',
    rules,
    `如果用户在会话中明确要求开始修复，按最新要求确认要修改的仓库和仅供参考的仓库，并用 ${SOURCE_TASK_CREATE_TOOL} 提交修复方案。直接接受现有方案时可以沿用它。项目不清楚时先问用户，不要猜，也不要直接在排查目录里改代码。`,
    `事项的状态和评论由 Antumi 按回写规则处理，不要自己去改。结束前用 ${SOURCE_REPORT_TOOL} 写一条结论；仅需回答或审查时用 answered，缺少信息时用 needs_input。最终回复直接说明结论和用户需要关注的事项，省略工具调用和内部结果字段。`
  ].join('\n\n')
}
