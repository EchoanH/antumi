import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { TASK_STATUSES, Task, taskWhere } from '../model/task';
import { ago } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { EmptyState, FloatingButton, LargeTitle, RowIcon, TypeSize } from '../common/Ui';
import { tap } from '../platform/Haptics';

@Builder
export function TasksBuilder(name: string, param: Object) {
  TasksPage()
}

export function statusName(status: string): string {
  return say(`task_status_${status}`);
}

// The symbol and tone a task's status shows with, as the Android app's StatusIcon.
export function statusIcon(status: string): Resource {
  if (status === 'running') return $r('sys.symbol.dot_circle');
  if (status === 'review') return $r('sys.symbol.eye');
  if (status === 'done') return $r('sys.symbol.checkmark_circle');
  if (status === 'abandoned') return $r('sys.symbol.xmark_circle');
  return $r('sys.symbol.circle_dashed');
}

export function statusTone(status: string): string {
  if (status === 'running') return 'running';
  if (status === 'review') return 'waiting';
  if (status === 'done') return 'success';
  return 'muted';
}

export function statusColor(status: string, colors: PaletteColors): string {
  if (status === 'running') return colors.running;
  if (status === 'review') return colors.waiting;
  if (status === 'done') return colors.success;
  return colors.textMuted;
}

// The task board, grouped by status; each task opens its page, where a phone that operates starts
// or closes it.
@Component
struct TasksPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @State version: number = 0;
  @State now: number = Date.now();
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

  private statuses(): string[] {
    return TASK_STATUSES.filter((status: string) => this.inStatus(status).length > 0);
  }

  private inStatus(status: string): Task[] {
    const out: Task[] = [];
    this.live().tasks.forEach((task: Task) => {
      if (task.status === status) out.push(task);
    });
    return out.sort((a: Task, b: Task) => b.updatedAt - a.updatedAt);
  }

  private operates(): boolean {
    return this.live().status === 'online' && this.live().canOperate();
  }

  build() {
    NavDestination() {
      Stack({ alignContent: Alignment.Bottom }) {
        Scroll() {
          Column({ space: Space.lg }) {
            LargeTitle({ title: say('tasks') })
            if (this.statuses().length === 0) {
              EmptyState({ icon: $r('sys.symbol.checkmark_square_on_square'), title: say('no_tasks') })
            }
            ForEach(this.statuses(), (status: string) => {
              Column({ space: Space.sm }) {
                Text(`${statusName(status)} · ${this.inStatus(status).length}`)
                  .fontSize(TypeSize.caption)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.textMuted)
                  .padding({ left: Space.xs })
                Column() {
                  ForEach(this.inStatus(status), (task: Task, index: number) => {
                    Column() {
                      if (index > 0) {
                        Divider()
                          .color(this.colors.border)
                          .strokeWidth(0.5)
                          .margin({ left: 60 })
                      }
                      Row({ space: Space.md }) {
                        RowIcon({ icon: statusIcon(task.status), tone: statusTone(task.status), side: 32 })
                        Column({ space: 3 }) {
                          Text(task.title)
                            .fontSize(TypeSize.rowTitle)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.colors.text)
                            .maxLines(2)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                          if (taskWhere(task).length > 0) {
                            Text(taskWhere(task))
                              .fontSize(TypeSize.secondary)
                              .fontColor(this.colors.textMuted)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                          }
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1)
                        Text(ago(task.updatedAt, this.now))
                          .fontSize(TypeSize.caption)
                          .fontColor(this.colors.text3)
                        SymbolGlyph($r('sys.symbol.chevron_right'))
                          .fontSize(16)
                          .fontColor([this.colors.text3])
                      }
                      .width('100%')
                      .constraintSize({ minHeight: 64 })
                      .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
                    }
                    .width('100%')
                    .stateStyles({ pressed: { .backgroundColor(this.colors.raised) }, normal: { .backgroundColor(Color.Transparent) } })
                    .onClick(() => {
                      tap();
                      if (this.pathStack !== null) this.pathStack.pushPathByName('task', task.id);
                    })
                  }, (task: Task, index: number) => `${index}:${task.id}:${task.updatedAt}:${task.status}:${task.title}:${this.now}`)
                }
                .width('100%')
                .borderRadius(Radius.lg)
                .backgroundColor(this.colors.surface)
                .border({ width: 0.5, color: this.colors.border })
                .clip(true)
              }
              .alignItems(HorizontalAlign.Start)
            }, (status: string) => `${status}:${this.version}`)
          }
          .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: 96 })
        }
        .align(Alignment.Top)
        .width('100%')
        .height('100%')
        if (this.operates()) {
          FloatingButton({ icon: $r('sys.symbol.plus'), label: say('new_task'), onTap: () => {
            if (this.pathStack !== null) this.pathStack.pushPathByName('newTask', '');
          } })
            .margin({ bottom: Space.xl })
        }
      }
      .width('100%')
      .height('100%')
    }
    .title('')
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
