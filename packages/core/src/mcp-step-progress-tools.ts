import { MAX_STEP_PROGRESS_ITEMS, STEP_PROGRESS_TOOL, StepProgressInput, type StepProgressItem } from '@antumi/protocol'

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }
const result = (text: string, isError = false): ToolResult => ({ content: [{ type: 'text', text }], isError })

function summaryText(steps: readonly StepProgressItem[]): string {
  if (steps.length === 0) return '已清空当前步骤进度清单。'
  const completed = steps.filter((step) => step.status === 'completed').length
  const current = steps.find((step) => step.status === 'in_progress')
  const detail = current
    ? `；进行中：${current.activeForm ?? current.content}`
    : completed === steps.length
      ? '；全部步骤已完成'
      : ''
  return `已更新步骤进度清单（已完成 ${completed}/${steps.length}${detail}）。`
}

// Reports the agent's own step checklist for the current work; its stream driver renders the list
// in-place in the chat and dock from the tool call itself, separate from user_todo_*.
export function stepProgressTools() {
  return [{
    spec: {
      name: STEP_PROGRESS_TOOL,
      title: '更新当前步骤进度清单',
      description:
        '在会话里展示并原地更新你当前多步骤任务的实时执行进度（未开始 pending、进行中 in_progress、已完成 completed），同时固定在输入框上方供长会话随时查看。' +
        '仅在需要 3 步及以上的多步骤任务中使用；一两步就能完成的简单任务不要调用。' +
        '每次调用都传入完整的 steps 数组（按执行顺序排列），原地替换上一版清单而不会在消息流里重复追加：' +
        '开始执行前先传入全部步骤并将第一步标为 in_progress；每完成一步并推进到下一步时再次传入完整列表更新状态；全部完成时将所有步骤标为 completed。' +
        '注意：这只展示你自己当前工作的执行进度，留给用户之后处理的事项请用 user_todo_add，不要混用。',
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            maxItems: MAX_STEP_PROGRESS_ITEMS,
            description: '完整步骤列表（每次传入当前全部步骤，原地替换上一版；传空数组可清空）',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: '步骤名称，如「扫描大文件目录」「运行单元测试」' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: '未开始 pending、进行中 in_progress、已完成 completed' },
                activeForm: { type: 'string', description: '可选，进行中时展示的短语，如「正在扫描大文件目录」' }
              },
              required: ['content', 'status'],
              additionalProperties: false
            }
          }
        },
        required: ['steps'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    run: async (raw: Record<string, unknown>): Promise<ToolResult> => {
      const parsed = StepProgressInput.safeParse(raw)
      if (!parsed.success) {
        return result(`参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
      }
      return result(summaryText(parsed.data.steps))
    }
  }]
}
