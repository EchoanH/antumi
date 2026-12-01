import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { folderName } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { AgentChips, StartOptionsView, StartPick, loadModels } from '../common/StartOptions';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { confirmTap, tap } from '../platform/Haptics';
import { LOCKED_KEY } from '../platform/AppLock';

@Builder
export function NewTaskBuilder(name: string, param: Object) {
  NewTaskPage()
}

// A task to start later, from its page here or on the computer: written down now, run when ready.
@Component
struct NewTaskPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @State title: string = '';
  @State details: string = '';
  @State projects: string[] | null = null;
  @State picked: string[] = [];
  @State agents: string[] | null = null;
  @State agentsFailed: boolean = false;
  @State pick: StartPick = new StartPick();
  @State choosingProjects: boolean = false;
  @State busy: boolean = false;
  private session: Session | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.load();
  }

  private async load(): Promise<void> {
    if (this.session === null) return;
    const projects = await this.session.recentProjects();
    this.projects = projects;
    if (this.picked.length === 0 && projects.length > 0) this.picked = [projects[0]];
    const agents = await this.session.readyAgents();
    this.agentsFailed = agents === null;
    this.agents = agents ?? [];
    if (agents !== null && agents.length > 0) this.pickAgent(agents[0]);
  }

  private pickAgent(agent: string): void {
    const pick = new StartPick();
    pick.agent = agent;
    this.pick = pick;
    if (this.session !== null) loadModels(this.session, pick);
  }

  private toggleProject(path: string): void {
    tap();
    if (this.picked.indexOf(path) < 0) this.picked = this.picked.concat([path]);
    else if (this.picked.length > 1) this.picked = this.picked.filter((each: string) => each !== path);
  }

  private ready(): boolean {
    return this.picked.length > 0 && this.pick.agent !== null && this.title.trim().length > 0 && !this.busy;
  }

  private async create(): Promise<void> {
    const session = this.session;
    const agent = this.pick.agent;
    if (session === null || agent === null || !this.ready()) return;
    confirmTap();
    this.busy = true;
    const task = await session.createTask({
      title: this.title.trim(), details: this.details.trim(), repos: this.picked, agent: agent,
      modelProvider: this.pick.provider, model: this.pick.pickedModel(), effort: this.pick.pickedEffort()
    });
    this.busy = false;
    if (task !== null && this.pathStack !== null) this.pathStack.replacePathByName('task', task.id);
  }

  private projectsLine(): string {
    if (this.picked.length === 0) return '…';
    const first = folderName(this.picked[0]);
    return this.picked.length > 1 ? `${first} · ${say('also_projects', this.picked.slice(1).map(folderName).join('、'))}` : first;
  }

  @Builder
  ProjectsSheet() {
    Scroll() {
      Column({ space: Space.md }) {
        Text($r('app.string.projects_hint'))
          .fontSize(13)
          .lineHeight(19)
          .fontColor(this.colors.textMuted)
        Column() {
          ForEach(this.projects ?? [], (path: string) => {
            Row({ space: Space.md }) {
              Column({ space: 2 }) {
                Text(this.picked.length > 0 && this.picked[0] === path ? say('primary_project_name', folderName(path)) : folderName(path))
                  .fontSize(16)
                  .fontColor(this.colors.text)
                Text(path)
                  .fontSize(12)
                  .fontColor(this.colors.textMuted)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              if (this.picked.indexOf(path) >= 0) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(18)
                  .fontColor([this.colors.accent])
              }
            }
            .width('100%')
            .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
            .onClick(() => this.toggleProject(path))
          }, (path: string) => `${path}:${this.picked.indexOf(path)}`)
        }
        .borderRadius(Radius.lg)
        .backgroundColor(this.colors.surface)
        .border({ width: 0.5, color: this.colors.border })
      }
      .alignItems(HorizontalAlign.Start)
      .padding({ left: Space.lg, right: Space.lg, bottom: Space.xxl })
    }
    .align(Alignment.Top)
  }

  build() {
    NavDestination() {
      if (this.projects !== null && this.projects.length === 0) {
        Text($r('app.string.no_recent_projects'))
          .fontSize(15)
          .fontColor(this.colors.textMuted)
          .padding(Space.xl)
      } else {
        Scroll() {
          Column({ space: Space.lg }) {
            Column() {
              TextInput({ text: this.title, placeholder: $r('app.string.task_title_placeholder') })
                .fontSize(16)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.text)
                .backgroundColor(Color.Transparent)
                .maxLength(200)
                .defaultFocus(true)
                .onChange((value: string) => {
                  this.title = value;
                })
              Divider()
                .color(this.colors.border)
              TextArea({ text: this.details, placeholder: $r('app.string.task_details_placeholder') })
                .fontSize(15)
                .fontColor(this.colors.text)
                .backgroundColor(Color.Transparent)
                .constraintSize({ minHeight: 96 })
                .onChange((value: string) => {
                  this.details = value;
                })
            }
            .width('100%')
            .padding({ left: Space.sm, right: Space.sm, top: Space.xs, bottom: Space.xs })
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 1, color: this.colors.border })
            Column({ space: Space.sm }) {
              Text($r('app.string.assignee'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.textMuted)
                .padding({ left: Space.xs })
              if (this.agentsFailed) {
                Text($r('app.string.agents_unavailable'))
                  .fontSize(13)
                  .fontColor(this.colors.textMuted)
              } else if (this.agents !== null && this.agents.length === 0) {
                Text($r('app.string.no_agents'))
                  .fontSize(13)
                  .fontColor(this.colors.textMuted)
              }
              AgentChips({ agents: this.agents ?? [], picked: this.pick.agent ?? '', onPick: (agent: string) => this.pickAgent(agent) })
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
            if (this.pick.agent !== null) {
              StartOptionsView({ pick: this.pick, session: this.session })
            }
            Column({ space: Space.sm }) {
              Text($r('app.string.project'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.textMuted)
                .padding({ left: Space.xs })
              Row({ space: Space.md }) {
                SymbolGlyph($r('sys.symbol.folder'))
                  .fontSize(18)
                  .fontColor([this.colors.accent])
                Text(this.projectsLine())
                  .fontSize(15)
                  .fontColor(this.colors.text)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(14)
                  .fontColor([this.colors.text3])
              }
              .width('100%')
              .padding({ left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md })
              .borderRadius(Radius.lg)
              .backgroundColor(this.colors.surface)
              .border({ width: 0.5, color: this.colors.border })
              .onClick(() => {
                this.choosingProjects = true;
              })
              .bindSheet(this.choosingProjects && !this.locked, this.ProjectsSheet(), {
                height: SheetSize.MEDIUM,
                title: { title: $r('app.string.projects') },
                backgroundColor: this.colors.bg,
                onDisappear: () => {
                  this.choosingProjects = false;
                }
              })
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
            Button($r('app.string.create_task'))
              .height(46)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .borderRadius(Radius.md)
              .width('100%')
              .enabled(this.ready())
              .opacity(this.busy ? 0.5 : 1)
              .backgroundColor(this.ready() ? this.colors.accent : this.colors.raised)
              .fontColor(this.ready() ? this.colors.accentText : this.colors.text3)
              .onClick(() => {
                this.create();
              })
          }
          .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.xxl })
        }
        .align(Alignment.Top)
        .height('100%')
      }
    }
    .title($r('app.string.new_task'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
