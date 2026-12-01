import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Conversation, agentName } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { AgentChips, StartOptionsView, StartPick, loadModels } from '../common/StartOptions';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';

@Builder
export function HandoffBuilder(name: string, param: Object) {
  HandoffPage({ conversationId: typeof param === 'string' ? param : '' })
}

// The chat goes on with another agent in the same folders, handed what was said and a note, as on
// the Android app. The provider and mode carry over where the new agent takes them.
@Component
struct HandoffPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  conversationId: string = '';
  @State note: string = '';
  @State agents: string[] | null = null;
  @State agentsFailed: boolean = false;
  @State pick: StartPick = new StartPick();
  @State busy: boolean = false;
  private session: Session | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.loadAgents();
  }

  private conversation(): Conversation | null {
    return this.session === null ? null : this.session.conversations.get(this.conversationId) ?? null;
  }

  private async loadAgents(): Promise<void> {
    if (this.session === null) return;
    this.agentsFailed = false;
    this.agents = null;
    const ready = await this.session.readyAgents();
    const current = this.conversation();
    const others = ready === null ? null : ready.filter((agent: string) => current === null || agent !== current.agent);
    this.agentsFailed = others === null;
    this.agents = others ?? [];
    if (others !== null && others.length > 0) this.pickAgent(others[0]);
  }

  private pickAgent(agent: string): void {
    const pick = new StartPick();
    pick.agent = agent;
    const current = this.conversation();
    pick.provider = current === null ? null : current.modelProvider;
    this.pick = pick;
    if (this.session !== null) loadModels(this.session, pick);
  }

  private ready(): boolean {
    return this.pick.agent !== null && !this.pick.loading && !this.busy;
  }

  private async go(stopRunning: boolean): Promise<void> {
    const session = this.session;
    const agent = this.pick.agent;
    const current = this.conversation();
    if (session === null || agent === null) return;
    this.busy = true;
    const done = await session.handOff(this.conversationId, {
      agent: agent, note: this.note.trim(), stopRunning: stopRunning,
      permissionMode: this.pick.shownMode(current === null ? null : current.permissionMode),
      modelProvider: this.pick.provider, model: this.pick.pickedModel(), effort: this.pick.pickedEffort()
    });
    this.busy = false;
    if (done && this.pathStack !== null) this.pathStack.pop();
  }

  private submit(): void {
    const current = this.conversation();
    const agent = this.pick.agent;
    if (!this.ready() || current === null || agent === null) return;
    // A turn under way, or work left in the background, ends with the agent doing it.
    const running = current.sessionId !== null && current.turn !== null && current.turn !== 'idle';
    if (!running) {
      this.go(false);
      return;
    }
    this.getUIContext().showAlertDialog({
      title: $r('app.string.handoff'),
      message: say('stop_and_hand_off_confirm', agentName(current.agent), agentName(agent)),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.stop_and_hand_off'),
        fontColor: this.colors.danger,
        action: () => {
          this.go(true);
        }
      }
    });
  }

  build() {
    NavDestination() {
      if (this.conversation() === null) {
        Text($r('app.string.no_such_conversation'))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .padding(Space.xl)
      } else {
        Scroll() {
          Column({ space: Space.lg }) {
            Column({ space: Space.sm }) {
              TextArea({ text: this.note, placeholder: $r('app.string.handoff_note_placeholder') })
                .fontSize(16)
                .fontColor(this.colors.text)
                .backgroundColor(Color.Transparent)
                .constraintSize({ minHeight: 72, maxHeight: 220 })
                .onChange((value: string) => {
                  this.note = value;
                })
              Row() {
                Blank()
                Button({ type: ButtonType.Circle }) {
                  if (this.busy) {
                    LoadingProgress()
                      .width(20)
                      .height(20)
                      .color(this.colors.accentText)
                  } else {
                    SymbolGlyph($r('sys.symbol.arrow_up'))
                      .fontSize(18)
                      .fontColor([this.ready() ? this.colors.accentText : this.colors.text3])
                  }
                }
                .width(38)
                .height(38)
                .enabled(this.ready())
                .backgroundColor(this.ready() ? this.colors.accent : this.colors.raised)
                .accessibilityText($r('app.string.handoff'))
                .onClick(() => this.submit())
              }
              .width('100%')
            }
            .width('100%')
            .padding({ left: Space.md, right: Space.md, top: Space.md, bottom: Space.sm })
            .borderRadius(Radius.xl)
            .backgroundColor(this.colors.surface)
            .border({ width: 1, color: this.colors.border })
            Text(say('handoff_hint', agentName(this.conversation()!.agent)))
              .fontSize(13)
              .lineHeight(19)
              .fontColor(this.colors.textMuted)
            Column({ space: Space.sm }) {
              Text($r('app.string.hand_off_to'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.textMuted)
                .padding({ left: Space.xs })
              if (this.agentsFailed) {
                Text($r('app.string.agents_unavailable'))
                  .fontSize(13)
                  .fontColor(this.colors.textMuted)
                Button($r('app.string.retry'))
                  .height(46)
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .borderRadius(Radius.md)
                  .backgroundColor(this.colors.raised)
                  .fontColor(this.colors.text)
                  .onClick(() => {
                    this.loadAgents();
                  })
              } else if (this.agents !== null && this.agents.length === 0) {
                Text($r('app.string.no_other_agents'))
                  .fontSize(13)
                  .fontColor(this.colors.textMuted)
              }
              AgentChips({ agents: this.agents ?? [], picked: this.pick.agent ?? '', onPick: (agent: string) => this.pickAgent(agent) })
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
            if (this.pick.agent !== null) {
              StartOptionsView({ pick: this.pick, session: this.session, preferredMode: this.conversation()!.permissionMode })
            }
          }
          .alignItems(HorizontalAlign.Start)
          .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.xxl })
        }
        .align(Alignment.Top)
        .height('100%')
      }
    }
    .title($r('app.string.handoff'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
