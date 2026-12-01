import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Conversation, ago, conversationAsking, conversationCrashed, conversationWaiting, conversationWorking, isCommandRequest, listed,
  relativePath, where } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor, statusText } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { BackdropView } from '../common/BackdropView';
import { QuotaStrip } from '../common/QuotaView';
import { askToUnlock } from '../platform/AppLock';
import { AgentAvatar, FloatingButton, IconButton, SectionLabel, StatusPill, TypeSize } from '../common/Ui';
import { confirmTap, tap } from '../platform/Haptics';
import { MOTION_KEY, arrival } from '../common/Motion';
import { barGlass } from '../common/Glass';
import { withAlpha } from '../model/backdrops';

interface Groups {
  waiting: Conversation[];
  running: Conversation[];
  recent: Conversation[];
}

// The computer's conversations: what waits on the user first, with a plain approval answered right
// here, then what runs, then the rest. Hosts the app's Navigation: pairing and each chat are its
// destinations (resources/base/profile/route_map.json), side by side on a wide screen.
@Entry
@Component
struct Index {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) @Watch('breatheWaiting') motion: boolean = true;
  @State version: number = 0;
  // How far the waiting cards' slow breath is in, 0 to 1 and back (DESIGN.md: what waits on the
  // user breathes in the list); one loop for every card, still with motion off.
  @State waitingBreath: number = 0;
  @State now: number = Date.now();
  @State busy: string = '';
  private pathStack: NavPathStack = new NavPathStack();
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private clockTimer: number = -1;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.openTapped();
    });
    this.version = session.version;
    // A push tapped with the app closed: its chat once the list is up.
    setTimeout(() => this.openTapped(), 0);
    setTimeout(() => this.breatheWaiting(), 0);
    this.clockTimer = setInterval(() => {
      this.now = Date.now();
    }, 60000);
  }

  breatheWaiting(): void {
    if (!this.motion) {
      this.getUIContext().animateTo({ duration: 0 }, () => {
        this.waitingBreath = 0;
      });
      return;
    }
    this.waitingBreath = 0;
    this.getUIContext().animateTo({ duration: 2400, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }, () => {
      this.waitingBreath = 1;
    });
  }
  // The session, read through the change counter so that whatever shows it redraws on a change:
  // ArkUI redraws only what read a state that changed.
  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
    clearInterval(this.clockTimer);
  }

  onPageShow(): void {
    this.now = Date.now();
    this.version = this.live().version;
  }

  private groups(): Groups {
    const groups: Groups = { waiting: [], running: [], recent: [] };
    const shown: Conversation[] = [];
    this.live().conversations.forEach((conversation: Conversation) => {
      if (listed(conversation)) shown.push(conversation);
    });
    shown.sort((a: Conversation, b: Conversation) => b.updatedAt - a.updatedAt);
    for (const conversation of shown) {
      if (conversationWaiting(conversation) || conversationAsking(conversation)) groups.waiting.push(conversation);
      else if (conversationWorking(conversation)) groups.running.push(conversation);
      else if (groups.recent.length < 100) groups.recent.push(conversation);
    }
    return groups;
  }

  // The conversation a tapped push names, over whatever was open.
  private openTapped(): void {
    const id = this.live().takeOpening();
    if (id === null) return;
    this.pathStack.clear(false);
    this.pathStack.pushPathByName('chat', id, false);
  }

  private open(conversation: Conversation): void {
    tap();
    this.pathStack.pushPathByName('chat', conversation.id);
  }

  private pair(): void {
    this.pathStack.pushPathByName('pair', '');
  }

  private reconnect(): void {
    const session = this.live();
    const current = session.current;
    if (session.status === 'online') session.refresh();
    else if (current !== null) session.connect(current);
  }

  private async answer(conversation: Conversation, decision: string): Promise<void> {
    const request = conversation.request;
    if (request === null) return;
    confirmTap();
    this.busy = `${conversation.id}:${decision}`;
    await this.live().respond(conversation.id, request.requestId, decision, null, null, null);
    this.busy = '';
  }

  private quickAnswer(conversation: Conversation): boolean {
    const request = conversation.request;
    if (request === null || !this.live().canOperate()) return false;
    return request.kind === 'approval' && request.decisions.indexOf('allow') >= 0 && request.tool !== null && !/ExitPlanMode|plan/i.test(request.tool);
  }

  private titleOf(): string {
    const computer = this.live().computer();
    return computer !== null ? computer.name : say('app_name');
  }

  private statusTone(): string {
    const status = this.live().status;
    return status === 'online' ? 'success' : status === 'connecting' ? 'running' : 'neutral';
  }

  @Builder
  Menu() {
    if (this.live().computers.length > 0) {
      Row({ space: Space.sm }) {
        IconButton({ icon: $r('sys.symbol.checkmark_square_on_square'), label: say('tasks'), onTap: () => this.pathStack.pushPathByName('tasks', '') })
        IconButton({ icon: $r('sys.symbol.list_bullet'), label: say('switch_computer'), onTap: () => this.pathStack.pushPathByName('computers', '') })
        IconButton({ icon: $r('sys.symbol.gearshape'), label: say('settings'), onTap: () => this.pathStack.pushPathByName('settings', '') })
      }
      .padding({ right: Space.md })
    }
  }

  private commandRequest(conversation: Conversation): boolean {
    return isCommandRequest(conversation.request !== null ? conversation.request.tool : null);
  }

  @Builder
  Waiting(conversation: Conversation) {
    Column({ space: Space.md }) {
      Row({ space: Space.md }) {
        AgentAvatar({ agent: conversation.agent, side: 34, status: 'waiting' })
        Column({ space: 2 }) {
          Text(conversation.title.length > 0 ? conversation.title : $r('app.string.untitled'))
            .fontSize(TypeSize.rowTitle)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(`${where(conversation)} · ${ago(conversation.updatedAt, this.now)}`)
            .fontSize(TypeSize.caption)
            .fontColor(this.colors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      Column({ space: 2 }) {
        Text(conversation.request !== null && conversation.request.kind === 'question' ? $r('app.string.asks_you') : $r('app.string.needs_approval'))
          .fontSize(13)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.waiting)
        Text(conversation.request !== null ? relativePath(conversation.request.title, conversation.projectPaths) : $r('app.string.waiting_short'))
          .fontSize(this.commandRequest(conversation) ? 13 : 14)
          .fontFamily(this.commandRequest(conversation) ? 'monospace' : undefined)
          .fontColor(this.colors.text)
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .backgroundColor(this.colors.waitingSoft)
      // The tint deepens and fades as the card breathes, behind words that stay put.
      .background(this.Breath(), { align: Alignment.Center })
      if (this.quickAnswer(conversation)) {
        Row({ space: Space.sm }) {
          Button($r('app.string.deny'))
            .layoutWeight(1)
            .backgroundColor(this.colors.raised)
            .fontColor(this.colors.text)
            .enabled(this.busy.length === 0)
            .opacity(this.busy === `${conversation.id}:deny` ? 0.5 : 1)
            .onClick(() => {
              this.answer(conversation, 'deny');
            })
          Button($r('app.string.allow'))
            .layoutWeight(1)
            .backgroundColor(this.colors.accent)
            .fontColor(this.colors.accentText)
            .enabled(this.busy.length === 0)
            .opacity(this.busy === `${conversation.id}:allow` ? 0.5 : 1)
            .onClick(() => {
              this.answer(conversation, 'allow');
            })
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding(Space.lg)
    .borderRadius(Radius.lg)
    .backgroundColor(this.colors.surface)
    .border({ width: 0.5, color: this.colors.border })
    .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT, scale: 0.98 } : null)
    .transition(arrival())
    .onClick(() => this.open(conversation))
  }

  // A second layer of the waiting tint over the first, its strength the breath's.
  @Builder
  Breath() {
    Column()
      .width('100%')
      .height('100%')
      .borderRadius(Radius.md)
      .backgroundColor(this.colors.waitingSoft)
      .opacity(this.motion ? this.waitingBreath : 0)
      .hitTestBehavior(HitTestMode.Transparent)
  }
  @Builder
  Line(conversation: Conversation, running: boolean, first: boolean) {
    Column() {
      if (!first) {
        // A hairline that starts where the text does.
        Divider()
          .color(this.colors.border)
          .strokeWidth(0.5)
          .margin({ left: 68 })
      }
      Row({ space: Space.md }) {
        AgentAvatar({ agent: conversation.agent, side: 40, status: running ? 'running' : conversationCrashed(conversation) ? 'failed' : '' })
        Column({ space: 3 }) {
          Text(conversation.title.length > 0 ? conversation.title : $r('app.string.untitled'))
            .fontSize(TypeSize.rowTitle)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(running && conversation.doing !== null ? conversation.doing : where(conversation))
            .fontSize(TypeSize.secondary)
            .fontColor(running ? this.colors.running : this.colors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        if (!running) {
          Text(ago(conversation.updatedAt, this.now))
            .fontSize(TypeSize.caption)
            .fontColor(this.colors.text3)
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 64 })
      .padding({ top: Space.md, bottom: Space.md, left: Space.lg, right: Space.lg })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.raised) }, normal: { .backgroundColor(Color.Transparent) } })
    .transition(arrival())
    .onClick(() => this.open(conversation))
  }

  // A section reads its conversations as it draws (a builder's arguments are taken once), so a
  // conversation that starts or stops running moves between them.
  @Builder
  Section(running: boolean) {
    Column({ space: Space.sm }) {
      SectionLabel({ title: running ? say('section_running') : say('section_recent') })
      Column() {
        ForEach(running ? this.groups().running : this.groups().recent, (conversation: Conversation, index: number) => {
          this.Line(conversation, running, index === 0)
        }, (conversation: Conversation, index: number) => `${index === 0}:${conversation.id}:${conversation.updatedAt}:${conversation.title}:${conversation.turn}:${conversation.doing ?? ''}:${conversation.lastExitCode ?? ''}:${this.now}`)
      }
      .width('100%')
      .borderRadius(Radius.lg)
      .backgroundColor(this.colors.surface)
      .border({ width: 0.5, color: this.colors.border })
      .clip(true)
    }
    .width('100%')
  }

  @Builder
  Empty() {
    Column({ space: Space.md }) {
      Image($r('app.media.start_icon'))
        .width(88)
        .height(88)
        .borderRadius(22)
        .margin({ bottom: Space.sm })
      Text($r('app.string.no_computer_title'))
        .fontSize(TypeSize.title)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.text)
      Text($r('app.string.no_computer_body'))
        .fontSize(TypeSize.secondary)
        .lineHeight(20)
        .fontColor(this.colors.textMuted)
        .textAlign(TextAlign.Center)
      Button() {
        Row({ space: Space.sm }) {
          SymbolGlyph($r('sys.symbol.qrcode'))
            .fontSize(18)
            .fontColor([this.colors.accentText])
          Text($r('app.string.pair_computer'))
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accentText)
        }
      }
      .width('100%')
      .height(46)
      .margin({ top: Space.sm })
      .borderRadius(Radius.md)
      .backgroundColor(this.colors.accent)
      .onClick(() => this.pair())
    }
    .width('100%')
    .padding({ top: 48, left: Space.xxl, right: Space.xxl })
  }

  // The large title's under-line: the link's state as a pill, then each agent's usage.
  @Builder
  Heading() {
    Column({ space: Space.sm }) {
      Text(this.titleOf())
        .fontSize(TypeSize.largeTitle)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Row() {
        StatusPill({ label: say(`status_${this.live().status}`), tone: this.statusTone() })
      }
      if (this.live().usage !== null) {
        QuotaStrip({ usage: this.live().usage!, now: this.now })
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  // The link when it is not simply up, with what to do about it.
  @Builder
  LinkBanner() {
    Column({ space: Space.sm }) {
      Row({ space: Space.sm }) {
        if (this.live().status === 'connecting') {
          LoadingProgress()
            .width(18)
            .height(18)
            .color(this.colors.textMuted)
        } else {
          SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
            .fontSize(18)
            .fontColor([this.live().status === 'revoked' ? this.colors.danger : this.colors.textMuted])
        }
        Text(statusText(this.live().status))
          .fontSize(TypeSize.secondary)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.text)
          .layoutWeight(1)
      }
      .width('100%')
      if (this.live().status === 'offline') {
        Text($r('app.string.offline_hint'))
          .fontSize(TypeSize.caption)
          .lineHeight(18)
          .fontColor(this.colors.textMuted)
        Button($r('app.string.refresh'))
          .height(38)
          .fontSize(14)
          .borderRadius(Radius.md)
          .backgroundColor(this.colors.raised)
          .fontColor(this.colors.text)
          .onClick(() => this.reconnect())
      } else if (this.live().status === 'revoked') {
        Text($r('app.string.revoked_hint'))
          .fontSize(TypeSize.caption)
          .fontColor(this.colors.textMuted)
        Button($r('app.string.pair_computer'))
          .height(38)
          .fontSize(14)
          .borderRadius(Radius.md)
          .backgroundColor(this.colors.raised)
          .fontColor(this.colors.text)
          .onClick(() => this.pair())
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(Space.md)
    .borderRadius(Radius.lg)
    .backgroundColor(this.live().status === 'revoked' ? this.colors.dangerSoft : this.colors.surface)
    .border({ width: 0.5, color: this.colors.border })
  }

  @Builder
  Conversations() {
    Scroll() {
      Column({ space: Space.lg }) {
        this.Heading()
        if (this.live().status === 'offline' || this.live().status === 'revoked' || this.live().status === 'connecting') {
          this.LinkBanner()
        }
        if (this.live().notice !== null) {
          Text(this.live().notice)
            .fontSize(TypeSize.caption)
            .fontColor(this.colors.danger)
            .width('100%')
            .onClick(() => this.live().dismissNotice())
        }
        if (this.groups().waiting.length > 0) {
          Column({ space: Space.sm }) {
            SectionLabel({ title: say('section_waiting_label'), count: this.groups().waiting.length, tone: 'waiting' })
            ForEach(this.groups().waiting, (conversation: Conversation) => {
              this.Waiting(conversation)
            }, (conversation: Conversation) => `${conversation.id}:${conversation.updatedAt}:${conversation.title}:${conversation.turn}:${conversation.request !== null ? conversation.request.requestId : ''}:${this.busy}`)
          }
        }
        if (this.groups().running.length > 0) {
          this.Section(true)
        }
        if (this.groups().recent.length > 0) {
          this.Section(false)
        }
        if (this.live().status === 'online' && this.live().conversations.size === 0) {
          Column({ space: Space.md }) {
            Column() {
              SymbolGlyph($r('sys.symbol.ellipsis_message'))
                .fontSize(28)
                .fontColor([this.colors.accent])
            }
            .width(64)
            .height(64)
            .borderRadius(32)
            .backgroundColor(this.colors.accentSoft)
            .justifyContent(FlexAlign.Center)
            Text($r('app.string.no_conversations'))
              .fontSize(TypeSize.title)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.text)
          }
          .width('100%')
          .padding({ top: 48 })
        }
      }
      // Room under the last row for the floating button.
      .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: 96 })
    }
    .scrollBar(BarState.Off)
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
  }

  private async unlock(): Promise<void> {
    if (await askToUnlock()) this.live().unlock();
  }

  @Builder
  Locked() {
    Column({ space: Space.lg }) {
      SymbolGlyph($r('sys.symbol.lock'))
        .fontSize(40)
        .fontColor([this.colors.accent])
      Text($r('app.string.app_name'))
        .fontSize(22)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.text)
      Button($r('app.string.unlock'))
        .backgroundColor(this.colors.accent)
        .fontColor(this.colors.accentText)
        .onClick(() => {
          this.unlock();
        })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor(this.colors.bg)
    .onAppear(() => {
      this.unlock();
    })
  }

  build() {
    Stack() {
      // The user's background, behind every page; the pages' ground is see-through over it.
      BackdropView()
      Navigation(this.pathStack) {
        Stack({ alignContent: Alignment.Bottom }) {
          if (this.live().computers.length === 0) {
            this.Empty()
          } else {
            this.Conversations()
          }
          if (this.live().computers.length > 0 && this.live().status === 'online' && this.live().canOperate()) {
            FloatingButton({ icon: $r('sys.symbol.plus'), label: say('new_conversation'), onTap: () => this.pathStack.pushPathByName('new', '') })
              .margin({ bottom: Space.xl })
          }
        }
        .width('100%')
        .height('100%')
      }
      .titleMode(NavigationTitleMode.Mini)
      .title('', { barStyle: BarStyle.SAFE_AREA_PADDING, backgroundColor: withAlpha(this.colors.bg, 0.6), backgroundBlurStyle: BlurStyle.COMPONENT_THICK, systemMaterial: barGlass() })
      .menus(this.Menu())
      .mode(NavigationMode.Auto)
      .backgroundColor(this.colors.bg)
      if (this.live().locked) {
        this.Locked()
      }
    }
  }
}
