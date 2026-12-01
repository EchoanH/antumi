import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Task, canCancel, canMarkDone, startBlocker, startMode, taskWhere } from '../model/task';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { MarkdownView } from '../common/MarkdownView';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { EmptyState, StatusPill, TypeSize } from '../common/Ui';
import { confirmTap } from '../platform/Haptics';
import { statusName, statusTone } from './Tasks';

@Builder
export function TaskBuilder(name: string, param: Object) {
  TaskPage({ taskId: typeof param === 'string' ? param : '' })
}

// One task: its details, and what a phone that operates may do with it, as on the computer.
@Component
struct TaskPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  taskId: string = '';
  @State version: number = 0;
  @State busy: string = '';
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private task(): Task | null {
    return this.live().tasks.get(this.taskId) ?? null;
  }

  private operates(): boolean {
    return this.live().status === 'online' && this.live().canOperate();
  }

  // The words of the computer's start button for the mode it starts in.
  private startLabel(task: Task): string {
    const mode = startMode(task, this.live().tasks);
    if (mode === 'plan') return say('start_planning');
    if (mode === 'readOnly') return say('start_analysis');
    return say('execute_directly');
  }

  // Why a pending task does not start here; empty when it does, or when that is not news.
  private blockerText(task: Task): string {
    const blocker = startBlocker(task, this.live().tasks);
    if (blocker === 'missing-repo') return say('needs_repo');
    if (blocker === 'missing-agent') return say('needs_agent');
    if (blocker === 'dependencies-unfinished') return say('needs_dependencies');
    if (blocker === 'planning') return say('planning_waits');
    return '';
  }

  private async act(kind: string, run: () => Promise<Task | null>): Promise<Task | null> {
    confirmTap();
    this.busy = kind;
    const done = await run();
    this.busy = '';
    return done;
  }

  private async start(): Promise<void> {
    const task = this.task();
    if (task === null) return;
    const mode = startMode(task, this.live().tasks);
    const started = await this.act('start', () => this.live().startTask(task.id, mode));
    // As on the computer, a start opens the task's chat, where its plan comes for approval.
    if (started !== null && started.conversationId !== null && this.pathStack !== null) this.pathStack.pushPathByName('chat', started.conversationId);
  }

  private askCancel(): void {
    const task = this.task();
    if (task === null) return;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.cancel_task'),
      message: say('cancel_task_confirm', task.title, task.status === 'running' ? say('agent_will_stop') : ''),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.cancel_task'),
        fontColor: this.colors.danger,
        action: () => {
          this.act('cancel', () => this.live().cancelTask(this.taskId));
        }
      }
    });
  }

  // The Android app's buttons: the one main action in the accent, the rest quiet, cancelling on
  // a soft red.
  @Builder
  ActionButton(kind: string, label: string, primary: boolean, danger: boolean, action: () => void) {
    Button(label)
      .width('100%')
      .height(46)
      .fontSize(15)
      .fontWeight(FontWeight.Medium)
      .borderRadius(Radius.md)
      .fontColor(primary ? this.colors.accentText : danger ? this.colors.danger : this.colors.text)
      .backgroundColor(primary ? this.colors.accent : danger ? this.colors.dangerSoft : this.colors.raised)
      .enabled(this.busy.length === 0)
      .opacity(this.busy === kind ? 0.5 : 1)
      .onClick(action)
  }

  build() {
    NavDestination() {
      if (this.task() === null) {
        EmptyState({ icon: $r('sys.symbol.checkmark_square_on_square'), title: say('task_gone') })
      } else {
        Scroll() {
          Column({ space: Space.lg }) {
            Column({ space: Space.md }) {
              Text(this.task()!.title)
                .fontSize(22)
                .lineHeight(29)
                .fontWeight(FontWeight.Bold)
                .fontColor(this.colors.text)
                .copyOption(CopyOptions.LocalDevice)
              Row({ space: Space.sm }) {
                StatusPill({ label: statusName(this.task()!.status), tone: statusTone(this.task()!.status) === 'muted' ? 'neutral' : statusTone(this.task()!.status) })
                Text(taskWhere(this.task()!))
                  .fontSize(TypeSize.secondary)
                  .fontColor(this.colors.textMuted)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
              }
              .width('100%')
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
            if (this.task()!.details.trim().length > 0) {
              Column() {
                MarkdownView({ text: this.task()!.details })
              }
              .width('100%')
              .padding(Space.lg)
              .borderRadius(Radius.lg)
              .backgroundColor(this.colors.surface)
              .border({ width: 0.5, color: this.colors.border })
            }
            Column({ space: Space.sm }) {
              if (this.operates() && startBlocker(this.task()!, this.live().tasks) === null) {
                this.ActionButton('start', this.startLabel(this.task()!), true, false, () => {
                  this.start();
                })
              }
              if (this.operates() && this.task()!.status === 'pending' && this.blockerText(this.task()!).length > 0) {
                Text(this.blockerText(this.task()!))
                  .fontSize(13)
                  .fontColor(this.colors.textMuted)
              }
              if (this.task()!.conversationId || this.task()!.sourceInvestigationConversationId) {
                this.ActionButton('open', say('open_conversation'), false, false, () => {
                  const task = this.task();
                  const conversationId = task?.conversationId ?? task?.sourceInvestigationConversationId;
                  if (this.pathStack !== null && conversationId) this.pathStack.pushPathByName('chat', conversationId);
                })
              }
              if (this.operates() && canMarkDone(this.task()!)) {
                this.ActionButton('done', this.task()!.status === 'review' ? say('accept') : say('mark_done'), this.task()!.status === 'review', false, () => {
                  this.act('done', () => this.live().finishTask(this.taskId));
                })
              }
              if (this.operates() && canCancel(this.task()!)) {
                this.ActionButton('cancel', say('cancel_task'), false, true, () => this.askCancel())
              }
            }
            .width('100%')
          }
          .alignItems(HorizontalAlign.Start)
          .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.xxl })
        }
        .align(Alignment.Top)
        .height('100%')
      }
    }
    .title(say('task'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
